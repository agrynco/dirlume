use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    ops::Range,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
};

use ring::digest::{Context, Digest, SHA256};
use tauri::State;

use crate::{
    archives::Archive,
    desktop::{self, Encoding, TEXT_LIMIT},
    ftp, local,
    local_transfer::FileRevision,
    message, remote_transfer, ssh, Result as AppResult,
};

const PAGE_BYTES: u64 = 128 * 1024;
const CHANGED: &str = "The file changed on disk. Reopen it before saving.";

#[derive(Default)]
pub(crate) struct Documents {
    next: AtomicU32,
    sessions: Mutex<HashMap<u32, Arc<Mutex<Document>>>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PageInfo {
    pub(crate) id: u32,
    pub(crate) encoding: Encoding,
    pub(crate) length: u64,
    pub(crate) page_count: u64,
}

impl Documents {
    pub(crate) fn insert(&self, document: Document) -> AppResult<PageInfo> {
        let key = self.next.fetch_add(1, Ordering::Relaxed);
        let info = document.pages.info(key);
        self.sessions
            .lock()
            .map_err(message)?
            .insert(key, Arc::new(Mutex::new(document)));
        Ok(info)
    }

    fn get(&self, id: u32) -> AppResult<Arc<Mutex<Document>>> {
        self.sessions
            .lock()
            .map_err(message)?
            .get(&id)
            .cloned()
            .ok_or_else(|| "The text document is closed.".into())
    }
}

#[tauri::command]
pub(crate) async fn open_diagnostic_text(
    archive: Option<u8>,
    state: State<'_, Documents>,
) -> AppResult<PageInfo> {
    let document = desktop::blocking(move || {
        let path = crate::diagnostics::log_path(archive)
            .ok_or("The requested error log is unavailable.")?;
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if archive.is_none() && error.kind() == io::ErrorKind::NotFound => {
                tempfile::tempfile().map_err(message)?
            }
            Err(error) => return Err(message(error)),
        };
        let mut document = Document::new(Source::Diagnostics, file, None)?;
        document.pages.diagnostic_source = true;
        Ok(document)
    })
    .await?;
    state.insert(document)
}

#[tauri::command]
pub(crate) async fn read_diagnostic_entries(
    id: u32,
    cursor: Option<crate::diagnostics::EntryCursor>,
    state: State<'_, Documents>,
) -> AppResult<crate::diagnostics::LogPage> {
    let session = state.get(id)?;
    desktop::blocking(move || {
        let mut document = session.lock().map_err(message)?;
        if !matches!(document.source, Source::Diagnostics) {
            return Err("This document is not an error log.".into());
        }
        let pages = &mut document.pages;
        crate::diagnostics::read_entries(&mut pages.original, pages.bytes, cursor).map_err(message)
    })
    .await
}

#[tauri::command]
pub(crate) async fn search_local_file_text(
    directory: String,
    name: String,
    text: String,
    request: Option<uuid::Uuid>,
    requests: State<'_, crate::netbox_connection::Requests>,
) -> AppResult<bool> {
    if text.is_empty() || text.encode_utf16().count() > 1024 {
        return Err("Enter up to 1,024 characters to search for.".into());
    }
    let cancel = requests.token(request)?;
    desktop::blocking(move || {
        let path = desktop::selected(&directory, &name).map_err(message)?;
        let file = desktop::open_regular_file(&path)?;
        TextPages::open(file)
            .and_then(|mut pages| {
                pages.contains_literal(&text, || {
                    cancel
                        .as_ref()
                        .is_some_and(tokio_util::sync::CancellationToken::is_cancelled)
                })
            })
            .map_err(message)
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_local_text_pages(
    directory: String,
    name: String,
    editing: bool,
    state: State<'_, Documents>,
) -> AppResult<Option<PageInfo>> {
    let document = desktop::blocking_for("open_local_text_pages", move || {
        let path = desktop::selected(&directory, &name).map_err(message)?;
        Document::open_local(path, editing)
    })
    .await?;
    document.map(|document| state.insert(document)).transpose()
}

#[tauri::command]
pub(crate) async fn open_ftp_text_pages(
    id: u32,
    segments: Vec<String>,
    editing: bool,
    ftp: State<'_, ftp::FtpState>,
    state: State<'_, Documents>,
) -> AppResult<Option<PageInfo>> {
    let connection = ftp.connection(id)?;
    let document = desktop::blocking_for("open_ftp_text_pages", move || {
        let mut session = connection.open()?;
        let before = session.regular(&segments)?;
        if before.size() as u64 <= TEXT_LIMIT {
            return Ok(None);
        }
        let (file, baseline) = snapshot(editing, |writer| {
            session.download(&segments, writer, |_| Ok(()))
        })?;
        if before != session.regular(&segments)?
            || before.size() as u64 != file.metadata().map_err(message)?.len()
        {
            return Err("The FTP file changed while it was being opened.".into());
        }
        Document::new(Source::Ftp(connection, segments), file, baseline).map(Some)
    })
    .await?;
    document.map(|document| state.insert(document)).transpose()
}

#[tauri::command]
pub(crate) async fn open_ssh_text_pages(
    id: u32,
    segments: Vec<String>,
    editing: bool,
    sudo_password: Option<String>,
    ssh: State<'_, ssh::SshState>,
    state: State<'_, Documents>,
) -> AppResult<Option<PageInfo>> {
    let connection = ssh.connection(id)?;
    let document = desktop::blocking_for("open_ssh_text_pages", move || {
        let sudo = sudo_password.map(zeroize::Zeroizing::new);
        let result = connection.text_operation(sudo, true, |session| {
            let target = session.text_target(&segments)?;
            let before = session.regular(&target.segments)?;
            let length = remote_transfer::Entry::size(&before)
                .ok_or("The SSH server did not report the file size.")?;
            if length <= TEXT_LIMIT {
                return Ok(None);
            }
            let mut file = tempfile::tempfile()?;
            let baseline = if editing {
                let mut writer = HashWriter {
                    writer: &mut file,
                    digest: Context::new(&SHA256),
                };
                session.download_file(&target.segments, &mut writer, |_| Ok(()))?;
                Some(writer.digest.finish())
            } else {
                session.download_file(&target.segments, &mut file, |_| Ok(()))?;
                None
            };
            if session.regular(&target.segments)? != before
                || length != file.metadata().map_err(message)?.len()
            {
                return Err("The SSH file changed while it was being opened.".into());
            }
            session.verify_text_target(&segments, &target)?;
            Ok(Some((file, baseline, target)))
        })?;
        result
            .map(|(file, baseline, target)| {
                Document::new(Source::Ssh(connection, segments, target), file, baseline)
            })
            .transpose()
    })
    .await?;
    document.map(|document| state.insert(document)).transpose()
}

#[tauri::command]
pub(crate) async fn read_text_window(
    id: u32,
    start: u64,
    count: u64,
    state: State<'_, Documents>,
) -> AppResult<Vec<TextPage>> {
    let session = state.get(id)?;
    desktop::blocking_for("read_text_window", move || {
        let mut document = session.lock().map_err(message)?;
        let pages = &mut document.pages;
        let end = start.saturating_add(count.min(24)).min(pages.page_count());
        (start..end)
            .map(|index| pages.page(index).map_err(message))
            .collect()
    })
    .await
}

#[tauri::command]
pub(crate) async fn find_text_in_pages(
    id: u32,
    query: String,
    from: TextPoint,
    state: State<'_, Documents>,
) -> AppResult<Option<TextMatch>> {
    let session = state.get(id)?;
    desktop::blocking_for("find_text_in_pages", move || {
        let mut document = session.lock().map_err(message)?;
        document.pages.find(&query, from).map_err(message)
    })
    .await
}

#[tauri::command]
pub(crate) async fn edit_text_page(
    id: u32,
    index: u64,
    text: String,
    state: State<'_, Documents>,
) -> AppResult<bool> {
    let session = state.get(id)?;
    desktop::blocking_for("edit_text_page", move || {
        let mut document = session.lock().map_err(message)?;
        if document.baseline.is_none() {
            return Err("The text document is read-only.".into());
        }
        document.pages.replace(index, &text).map_err(message)
    })
    .await
}

#[tauri::command]
pub(crate) async fn replace_text_range(
    id: u32,
    from: TextPoint,
    to: TextPoint,
    text: String,
    state: State<'_, Documents>,
) -> AppResult<bool> {
    let session = state.get(id)?;
    desktop::blocking_for("replace_text_range", move || {
        let mut document = session.lock().map_err(message)?;
        if document.baseline.is_none() {
            return Err("The text document is read-only.".into());
        }
        document
            .pages
            .replace_range(from, to, &text)
            .map_err(message)
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_text_pages(
    id: u32,
    sudo_password: Option<String>,
    state: State<'_, Documents>,
) -> AppResult<PageInfo> {
    let session = state.get(id)?;
    desktop::blocking_for("save_text_pages", move || {
        let mut document = session.lock().map_err(message)?;
        document.save(sudo_password.map(zeroize::Zeroizing::new))?;
        Ok(document.pages.info(id))
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_text_pages_copy(
    id: u32,
    path: String,
    state: State<'_, Documents>,
) -> AppResult<()> {
    let session = state.get(id)?;
    desktop::blocking_for("save_text_pages_copy", move || {
        let mut document = session.lock().map_err(message)?;
        desktop::write_text_copy(&path, |file| document.pages.write_to(file))
    })
    .await
}

#[tauri::command]
pub(crate) fn close_text_pages(id: u32, state: State<'_, Documents>) -> AppResult<()> {
    state.sessions.lock().map_err(message)?.remove(&id);
    Ok(())
}

pub(crate) enum Source {
    Local(PathBuf),
    Ftp(Arc<ftp::Connection>, Vec<String>),
    Ssh(Arc<ssh::Connection>, Vec<String>, ssh::TextTarget),
    Archive(Arc<Mutex<Archive>>, Vec<String>, String),
    ReadOnly,
    Diagnostics,
}

pub(crate) struct Document {
    source: Source,
    pages: TextPages,
    baseline: Option<Digest>,
}

impl Document {
    fn open_local(path: PathBuf, editing: bool) -> AppResult<Option<Self>> {
        let mut file = desktop::open_regular_file(&path)?;
        let metadata = file.metadata().map_err(message)?;
        if metadata.len() <= TEXT_LIMIT {
            return Ok(None);
        }
        let (file, baseline) = if editing {
            let revision = FileRevision::capture(&path, &metadata).map_err(message)?;
            let mut snapshot = tempfile::tempfile().map_err(message)?;
            let digest = copy_and_hash(&mut file, &mut snapshot).map_err(message)?;
            revision.verify(&path).map_err(message)?;
            (snapshot, Some(digest))
        } else {
            (file, None)
        };
        Self::new(Source::Local(path), file, baseline).map(Some)
    }

    pub(crate) fn new(source: Source, file: File, baseline: Option<Digest>) -> AppResult<Self> {
        Ok(Self {
            source,
            pages: TextPages::open(file).map_err(message)?,
            baseline,
        })
    }

    fn save(&mut self, sudo_password: Option<zeroize::Zeroizing<String>>) -> AppResult<()> {
        let expected = self
            .baseline
            .as_ref()
            .ok_or("The text document is read-only.")?;
        if self.pages.edits.is_empty() {
            return Ok(());
        }
        let (mut snapshot, digest) =
            snapshot(true, |writer| self.pages.write_to(writer).map_err(message))?;
        // Build the replacement view before publishing, leaving the original edit session intact on failures.
        let pages = TextPages::open(snapshot.try_clone().map_err(message)?).map_err(message)?;
        snapshot.seek(SeekFrom::Start(0)).map_err(message)?;
        match &mut self.source {
            Source::Local(path) => save_local(path, &mut snapshot, expected)?,
            Source::Ftp(connection, segments) => {
                save_ftp(connection, segments, &mut snapshot, expected)?
            }
            Source::Ssh(connection, segments, target) => save_ssh(
                connection,
                segments,
                target,
                &mut snapshot,
                expected,
                sudo_password,
            )?,
            Source::Archive(archive, segments, revision) => {
                let mut archive = archive.lock().map_err(message)?;
                let length = snapshot.metadata().map_err(message)?.len();
                *revision = archive.save_paged_member(
                    segments,
                    revision,
                    &mut snapshot,
                    length,
                    expected,
                    digest.as_ref().expect("editing snapshot digest"),
                )?;
            }
            Source::ReadOnly | Source::Diagnostics => {
                return Err("The text document is read-only.".into())
            }
        }
        self.pages = pages;
        self.baseline = digest;
        Ok(())
    }
}

fn save_local(path: &Path, snapshot: &mut File, expected: &Digest) -> AppResult<()> {
    let _guard = desktop::lock_local_save(path)?;
    let metadata = fs::symlink_metadata(path).map_err(message)?;
    let revision = FileRevision::capture(path, &metadata).map_err(message)?;
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .map_err(message)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o6000 != 0 {
            return Err("Edit this file with a tool that supports special permissions.".into());
        }
    }
    let parent = path.parent().ok_or("Choose a parent folder.")?;
    let workspace = local::staging_directory(parent).map_err(message)?;
    let mut staged = tempfile::NamedTempFile::new_in(workspace.path()).map_err(message)?;
    #[cfg(windows)]
    local::preserve_access(path, staged.path(), &metadata).map_err(message)?;
    io::copy(snapshot, &mut staged).map_err(message)?;
    #[cfg(unix)]
    local::preserve_access(path, staged.path(), &metadata).map_err(message)?;
    staged.as_file().sync_all().map_err(message)?;
    let mut current = desktop::open_regular_file(path)?;
    let on_disk = copy_and_hash(&mut current, io::sink()).map_err(message)?;
    drop(current);
    if on_disk.as_ref() != expected.as_ref() {
        return Err(CHANGED.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let current = fs::symlink_metadata(path).map_err(message)?;
        if (current.ctime(), current.ctime_nsec()) != (metadata.ctime(), metadata.ctime_nsec()) {
            return Err(CHANGED.into());
        }
    }
    revision.verify(path).map_err(message)?;
    desktop::publish_local_replacement(path, staged)
}

fn save_ftp(
    connection: &ftp::Connection,
    segments: &[String],
    snapshot: &mut File,
    expected: &Digest,
) -> AppResult<()> {
    let mut session = connection.open()?;
    let original = session.regular(segments)?;
    let stage = session.upload_to_stage(segments, snapshot, |_| Ok(()))?;
    let outcome = (|| {
        let actual = hash(|writer| session.download(segments, writer, |_| Ok(())))?;
        if actual.as_ref() != expected.as_ref() || session.regular(segments)? != original {
            return Err("The FTP file changed on the server. Reopen it before saving.".into());
        }
        session.rename_stage(&stage, segments)
    })();
    if outcome.is_err() {
        session.remove_stage(&stage);
    }
    outcome
}

fn save_ssh(
    connection: &ssh::Connection,
    segments: &[String],
    target: &ssh::TextTarget,
    snapshot: &mut File,
    expected: &Digest,
    sudo_password: Option<zeroize::Zeroizing<String>>,
) -> AppResult<()> {
    let snapshot: &File = snapshot;
    connection.text_operation(sudo_password, false, |session| {
        session.verify_text_target(segments, target)?;
        let mut content = snapshot.try_clone()?;
        content.seek(SeekFrom::Start(0))?;
        let original = session.regular(&target.segments)?;
        session.replace_text(&target.segments, &original, content, |session| {
            let mut writer = HashWriter {
                writer: io::sink(),
                digest: Context::new(&SHA256),
            };
            session.download_file(&target.segments, &mut writer, |_| Ok(()))?;
            let actual = writer.digest.finish();
            if actual.as_ref() != expected.as_ref()
                || session.regular(&target.segments)? != original
            {
                return Err(ssh::TEXT_CHANGED.into());
            }
            session.verify_text_target(segments, target)
        })
    })
}

pub(crate) fn snapshot(
    editing: bool,
    write: impl FnOnce(&mut (dyn Write + Send)) -> AppResult<()>,
) -> AppResult<(File, Option<Digest>)> {
    let mut file = tempfile::tempfile().map_err(message)?;
    let digest = if editing {
        let mut output = HashWriter {
            writer: &mut file,
            digest: Context::new(&SHA256),
        };
        write(&mut output)?;
        Some(output.digest.finish())
    } else {
        write(&mut file)?;
        None
    };
    Ok((file, digest))
}

pub(crate) fn hash(
    write: impl FnOnce(&mut (dyn Write + Send)) -> AppResult<()>,
) -> AppResult<Digest> {
    let mut output = HashWriter {
        writer: io::sink(),
        digest: Context::new(&SHA256),
    };
    write(&mut output)?;
    Ok(output.digest.finish())
}

struct HashWriter<W> {
    writer: W,
    digest: Context,
}

impl<W: Write> Write for HashWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.writer.write(bytes)?;
        self.digest.update(&bytes[..written]);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.writer.flush()
    }
}

fn copy_and_hash(mut source: impl Read, destination: impl Write) -> io::Result<Digest> {
    let mut output = HashWriter {
        writer: destination,
        digest: Context::new(&SHA256),
    };
    io::copy(&mut source, &mut output)?;
    Ok(output.digest.finish())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextPage {
    pub(crate) text: String,
    first_line: u64,
}

#[derive(
    Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, serde::Deserialize, serde::Serialize,
)]
pub(crate) struct TextPoint {
    page: u64,
    offset: usize,
}

#[derive(serde::Serialize)]
pub(crate) struct TextMatch {
    from: TextPoint,
    to: TextPoint,
}

#[derive(Clone)]
struct TextEdit {
    bytes: Range<u64>,
    line_delta: i64,
}

pub(crate) struct TextPages {
    original: File,
    encoding: Encoding,
    bytes: u64,
    bom_bytes: u64,
    edited: Option<File>,
    edits: BTreeMap<u64, TextEdit>,
    original_lines: Vec<u64>,
    diagnostic_source: bool,
}

impl TextPages {
    pub(crate) fn open(mut original: File) -> io::Result<Self> {
        original.seek(SeekFrom::Start(0))?;
        let bytes = original.metadata()?.len();
        let mut prefix = Vec::new();
        (&mut original).take(3).read_to_end(&mut prefix)?;
        let (encoding, bom_bytes) = match prefix.as_slice() {
            [0xef, 0xbb, 0xbf] => (Encoding::Utf8Bom, 3),
            [0xff, 0xfe, ..] => (Encoding::Utf16Le, 2),
            [0xfe, 0xff, ..] => (Encoding::Utf16Be, 2),
            _ => (Encoding::Utf8, 0),
        };
        Ok(Self {
            original,
            encoding,
            bytes,
            bom_bytes,
            edited: None,
            edits: BTreeMap::new(),
            original_lines: vec![0],
            diagnostic_source: false,
        })
    }

    fn info(&self, id: u32) -> PageInfo {
        PageInfo {
            id,
            encoding: self.encoding,
            length: self.bytes,
            page_count: self.page_count(),
        }
    }

    pub(crate) fn page_count(&self) -> u64 {
        (self.bytes - self.bom_bytes).div_ceil(PAGE_BYTES).max(1)
    }

    pub(crate) fn page(&mut self, index: u64) -> io::Result<TextPage> {
        let original = self.bounds(index)?;
        let text = self.page_text(index, original)?;
        let first_line = if self.diagnostic_source {
            1
        } else {
            self.first_line(index)?
        };
        Ok(TextPage { text, first_line })
    }

    fn page_text(&mut self, index: u64, original: Range<u64>) -> io::Result<String> {
        let data = if let Some(edit) = self.edits.get(&index) {
            read_range(self.edited.as_mut().expect("edit file"), edit.bytes.clone())?
        } else {
            read_range(&mut self.original, original)?
        };
        self.decode(data)
    }

    fn first_line(&mut self, index: u64) -> io::Result<u64> {
        while (self.original_lines.len() as u64) <= index {
            let page = self.original_lines.len() as u64 - 1;
            let bounds = self.bounds(page)?;
            let bytes = read_range(&mut self.original, bounds)?;
            let breaks = match self.encoding {
                Encoding::Utf8 | Encoding::Utf8Bom => {
                    count_breaks(bytes.into_iter().map(u16::from))
                }
                Encoding::Utf16Le | Encoding::Utf16Be => {
                    let (words, tail) = bytes.as_chunks::<2>();
                    if !tail.is_empty() {
                        return Err(invalid_text());
                    }
                    count_breaks(words.iter().map(|&word| read_word(self.encoding, word)))
                }
            };
            let before = *self.original_lines.last().expect("first page line offset");
            self.original_lines.push(before + breaks);
        }
        let delta: i64 = self
            .edits
            .range(..index)
            .map(|(_, edit)| edit.line_delta)
            .sum();
        Ok((self.original_lines[index as usize] + 1).saturating_add_signed(delta))
    }

    pub(crate) fn replace(&mut self, index: u64, text: &str) -> io::Result<bool> {
        let bounds = self.bounds(index)?;
        let original = read_range(&mut self.original, bounds)?;
        let original = self.decode(original)?;
        if original == text {
            self.edits.remove(&index);
        } else {
            if text.contains('\0') {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "The text contains a NUL character.",
                ));
            }
            if self.edited.is_none() {
                self.edited = Some(tempfile::tempfile()?);
            }
            let file = self.edited.as_mut().expect("edit file");
            let offset = file.seek(SeekFrom::End(0))?;
            match self.encoding {
                Encoding::Utf8 | Encoding::Utf8Bom => file.write_all(text.as_bytes())?,
                Encoding::Utf16Le | Encoding::Utf16Be => {
                    let mut writer = io::BufWriter::new(&mut *file);
                    for word in text.encode_utf16() {
                        writer.write_all(&word_bytes(self.encoding, word))?;
                    }
                    writer.flush()?;
                }
            }
            self.edits.insert(
                index,
                TextEdit {
                    bytes: offset..file.stream_position()?,
                    line_delta: count_breaks(text.encode_utf16()) as i64
                        - count_breaks(original.encode_utf16()) as i64,
                },
            );
        }
        Ok(!self.edits.is_empty())
    }

    fn replace_range(&mut self, from: TextPoint, to: TextPoint, text: &str) -> io::Result<bool> {
        if from > to || text.contains('\0') {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "The text selection is invalid.",
            ));
        }
        let start = self.bounds(from.page)?;
        let head = self.page_text(from.page, start)?;
        let start_byte = original_offset(&head, from.offset)?;
        if from.page == to.page {
            let end_byte = original_offset(&head, to.offset)?;
            return self.replace(
                from.page,
                &format!("{}{text}{}", &head[..start_byte], &head[end_byte..]),
            );
        }
        let end = self.bounds(to.page)?;
        let tail = self.page_text(to.page, end)?;
        let end_byte = original_offset(&tail, to.offset)?;
        let before = self.edits.clone();
        let length = self
            .edited
            .as_ref()
            .map(|file| file.metadata().map(|data| data.len()))
            .transpose()?;
        let result = (|| {
            self.replace(from.page, &format!("{}{text}", &head[..start_byte]))?;
            for index in from.page + 1..to.page {
                self.replace(index, "")?;
            }
            self.replace(to.page, &tail[end_byte..])
        })();
        if result.is_err() {
            self.edits = before;
            match length {
                Some(length) => {
                    let _ = self
                        .edited
                        .as_ref()
                        .expect("existing edit file")
                        .set_len(length);
                }
                None => self.edited = None,
            }
        }
        result
    }

    fn find(&mut self, query: &str, from: TextPoint) -> io::Result<Option<TextMatch>> {
        let pattern: Vec<_> = query.chars().map(search_character).collect();
        if pattern.is_empty() || pattern.len() > 1024 {
            return Ok(None);
        }
        let mut prefixes = vec![0; pattern.len()];
        for index in 1..pattern.len() {
            let mut prefix = prefixes[index - 1];
            while prefix > 0 && pattern[index] != pattern[prefix] {
                prefix = prefixes[prefix - 1];
            }
            if pattern[index] == pattern[prefix] {
                prefix += 1;
            }
            prefixes[index] = prefix;
        }
        let mut starts = vec![TextPoint::default(); pattern.len()];
        let mut position = 0;
        let mut matched = 0;
        for page in from.page..self.page_count() {
            let bounds = self.bounds(page)?;
            let raw = self.page_text(page, bounds)?;
            let text = normalize_text(&raw);
            if matched == 0 && pattern[0].is_ascii() && text.is_ascii() {
                let first = pattern[0] as u8;
                if !text.as_bytes().contains(&first)
                    && !text.as_bytes().contains(&first.to_ascii_uppercase())
                {
                    continue;
                }
            }
            let mut offset = 0;
            for character in text.chars() {
                let start = offset;
                offset += character.len_utf16();
                if page == from.page && start < from.offset {
                    continue;
                }
                let character = search_character(character);
                while matched > 0 && character != pattern[matched] {
                    matched = prefixes[matched - 1];
                }
                if character == pattern[matched] {
                    starts[position] = TextPoint {
                        page,
                        offset: start,
                    };
                    matched += 1;
                }
                position = (position + 1) % pattern.len();
                if matched == pattern.len() {
                    return Ok(Some(TextMatch {
                        from: starts[position],
                        to: TextPoint { page, offset },
                    }));
                }
            }
        }
        Ok(None)
    }

    fn contains_literal(&mut self, query: &str, cancelled: impl Fn() -> bool) -> io::Result<bool> {
        let mut overlap = String::new();
        let mut found = false;
        for index in 0..self.page_count() {
            if cancelled() {
                return Ok(false);
            }
            let bounds = self.bounds(index)?;
            let page = match self.page_text(index, bounds) {
                Ok(page) => page,
                Err(error) if error.kind() == io::ErrorKind::InvalidData => return Ok(false),
                Err(error) => return Err(error),
            };
            if page
                .chars()
                .any(|value| value.is_control() && !matches!(value, '\r' | '\n' | '\t' | '\u{c}'))
            {
                return Ok(false);
            }
            if !found {
                overlap.push_str(&page);
                found = overlap.contains(query);
                let min_start = overlap.len().saturating_sub(query.len().saturating_sub(1));
                let start = overlap.ceil_char_boundary(min_start);
                overlap.drain(..start);
            }
        }
        Ok(found)
    }

    pub(crate) fn write_to(&mut self, mut destination: impl Write) -> io::Result<()> {
        let mut cursor = 0;
        let changes: Vec<_> = self
            .edits
            .iter()
            .map(|(&index, edit)| (index, edit.bytes.clone()))
            .collect();
        for (index, replacement) in changes {
            let bounds = self.bounds(index)?;
            copy_range(&mut self.original, cursor..bounds.start, &mut destination)?;
            copy_range(
                self.edited.as_mut().expect("edit file"),
                replacement,
                &mut destination,
            )?;
            cursor = bounds.end;
        }
        copy_range(&mut self.original, cursor..self.bytes, &mut destination)
    }

    fn bounds(&mut self, index: u64) -> io::Result<Range<u64>> {
        if index >= self.page_count() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "The text page is outside the file.",
            ));
        }
        let start = self.boundary(self.bom_bytes + index * PAGE_BYTES)?;
        let end = self.boundary(
            self.bom_bytes
                .saturating_add((index + 1).saturating_mul(PAGE_BYTES)),
        )?;
        Ok(start..end)
    }

    fn boundary(&mut self, offset: u64) -> io::Result<u64> {
        if offset <= self.bom_bytes || offset >= self.bytes {
            return Ok(offset.min(self.bytes));
        }
        match self.encoding {
            Encoding::Utf8 | Encoding::Utf8Bom => {
                let data =
                    read_range(&mut self.original, offset - 1..(offset + 4).min(self.bytes))?;
                let previous = data[0];
                if previous == b'\r' && data[1] == b'\n' {
                    return Ok(offset + 1);
                }
                let continuation = data[1..]
                    .iter()
                    .take_while(|byte| **byte & 0xc0 == 0x80)
                    .count();
                if continuation > 3 {
                    return Err(invalid_text());
                }
                Ok(offset + continuation as u64)
            }
            Encoding::Utf16Le | Encoding::Utf16Be => {
                let data =
                    read_range(&mut self.original, offset - 2..(offset + 2).min(self.bytes))?;
                let [last_a, last_b, next_a, next_b] = data.as_slice() else {
                    return Err(invalid_text());
                };
                let last = read_word(self.encoding, [*last_a, *last_b]);
                let next = read_word(self.encoding, [*next_a, *next_b]);
                let surrogate =
                    (0xd800..=0xdbff).contains(&last) && (0xdc00..=0xdfff).contains(&next);
                Ok(if surrogate || (last == 13 && next == 10) {
                    offset + 2
                } else {
                    offset
                })
            }
        }
    }

    fn decode(&self, bytes: Vec<u8>) -> io::Result<String> {
        if self.diagnostic_source && matches!(self.encoding, Encoding::Utf8 | Encoding::Utf8Bom) {
            return Ok(String::from_utf8_lossy(&bytes).into_owned());
        }
        let text = match self.encoding {
            Encoding::Utf8 | Encoding::Utf8Bom => {
                String::from_utf8(bytes).map_err(|_| invalid_text())?
            }
            Encoding::Utf16Le | Encoding::Utf16Be => {
                let (words, remainder) = bytes.as_chunks::<2>();
                if !remainder.is_empty() {
                    return Err(invalid_text());
                }
                char::decode_utf16(words.iter().map(|&pair| read_word(self.encoding, pair)))
                    .collect::<Result<_, _>>()
                    .map_err(|_| invalid_text())?
            }
        };
        if text.contains('\0') {
            return Err(invalid_text());
        }
        Ok(text)
    }
}

fn count_breaks(words: impl Iterator<Item = u16>) -> u64 {
    let mut breaks = 0;
    let mut previous = 0;
    for word in words {
        if word == 13 || word == 10 && previous != 13 {
            breaks += 1;
        }
        previous = word;
    }
    breaks
}

fn normalize_text(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

fn original_offset(text: &str, offset: usize) -> io::Result<usize> {
    let mut characters = text.char_indices().peekable();
    let mut position = 0;
    while let Some((index, character)) = characters.next() {
        if position == offset {
            return Ok(index);
        }
        position += character.len_utf16();
        if character == '\r' && characters.peek().is_some_and(|(_, next)| *next == '\n') {
            characters.next();
        }
        if position > offset {
            break;
        }
    }
    if position == offset {
        Ok(text.len())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The text selection is invalid.",
        ))
    }
}

fn search_character(character: char) -> char {
    if character.is_ascii() {
        character.to_ascii_lowercase()
    } else {
        let mut lowercase = character.to_lowercase();
        let first = lowercase.next().expect("lowercase character");
        if lowercase.next().is_none() {
            first
        } else {
            character
        }
    }
}

fn read_word(encoding: Encoding, bytes: [u8; 2]) -> u16 {
    if encoding == Encoding::Utf16Le {
        u16::from_le_bytes(bytes)
    } else {
        u16::from_be_bytes(bytes)
    }
}

fn word_bytes(encoding: Encoding, word: u16) -> [u8; 2] {
    if encoding == Encoding::Utf16Le {
        word.to_le_bytes()
    } else {
        word.to_be_bytes()
    }
}

fn invalid_text() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "The file is outside the supported UTF-8 and UTF-16 text formats.",
    )
}

fn read_range(file: &mut File, range: Range<u64>) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(range.start))?;
    let length = usize::try_from(range.end - range.start).map_err(io::Error::other)?;
    let mut result = vec![0; length];
    file.read_exact(&mut result)?;
    Ok(result)
}

fn copy_range(file: &mut File, range: Range<u64>, destination: &mut impl Write) -> io::Result<()> {
    file.seek(SeekFrom::Start(range.start))?;
    let expected = range.end - range.start;
    if io::copy(&mut file.take(expected), destination)? != expected {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "The file changed while it was being saved.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_literal_text_across_pages_and_supported_encodings() {
        let needle = "Їжак [test]*";
        let mut file = tempfile::tempfile().unwrap();
        io::copy(&mut io::repeat(b'x').take(PAGE_BYTES * 72 - 3), &mut file).unwrap();
        file.write_all(needle.as_bytes()).unwrap();
        let mut pages = TextPages::open(file).unwrap();
        assert!(pages.contains_literal(needle, || false).unwrap());
        assert!(!pages.contains_literal("їжак", || false).unwrap());
        assert!(!pages.contains_literal(needle, || true).unwrap());

        for encoding in [Encoding::Utf16Le, Encoding::Utf16Be] {
            let mut file = tempfile::tempfile().unwrap();
            for word in format!("\u{feff}start {needle} end").encode_utf16() {
                file.write_all(&word_bytes(encoding, word)).unwrap();
            }
            assert!(TextPages::open(file)
                .unwrap()
                .contains_literal(needle, || false)
                .unwrap());
        }
        let mut binary = tempfile::tempfile().unwrap();
        binary.write_all(needle.as_bytes()).unwrap();
        binary.write_all(b"\0").unwrap();
        assert!(!TextPages::open(binary)
            .unwrap()
            .contains_literal(needle, || false)
            .unwrap());
    }

    #[test]
    fn diagnostic_source_reads_and_searches_the_tail_without_a_line_index() {
        let mut file = tempfile::tempfile().unwrap();
        file.seek(SeekFrom::Start(2 * 1024 * 1024 * 1024)).unwrap();
        file.write_all(b"{\"operation\":\"unique_tail_record\"}\n")
            .unwrap();
        let mut pages = TextPages::open(file).unwrap();
        pages.diagnostic_source = true;
        let index = pages.page_count() - 1;
        assert!(pages
            .page(index)
            .unwrap()
            .text
            .contains("unique_tail_record"));
        let found = pages
            .find(
                "unique_tail_record",
                TextPoint {
                    page: index,
                    offset: 0,
                },
            )
            .unwrap()
            .unwrap();
        assert_eq!(found.from.page, index);
        assert_eq!(pages.original_lines, [0]);
    }

    #[test]
    fn saves_large_local_edits_atomically_and_keeps_an_external_change() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("large.txt");
        let length = TEXT_LIMIT + 2;
        {
            let mut file = File::create(&path).unwrap();
            io::copy(&mut io::repeat(b'x').take(length), &mut file).unwrap();
        }
        let mut document = Document::open_local(path.clone(), true).unwrap().unwrap();
        let middle = document.pages.page_count() / 2;
        let last = document.pages.page_count() - 1;
        for (index, value) in [(0, "start"), (middle, "middle"), (last, "end")] {
            let mut page = document.pages.page(index).unwrap().text;
            page.push_str(value);
            assert!(document.pages.replace(index, &page).unwrap());
        }
        document.save(None).unwrap();
        assert_eq!(document.pages.bytes, length + 14);
        let mut saved = File::open(&path).unwrap();
        let first = read_range(&mut saved, PAGE_BYTES - 2..PAGE_BYTES + 7).unwrap();
        assert_eq!(first, b"xxstartxx");
        let middle_end = (middle + 1) * PAGE_BYTES + 5;
        assert_eq!(
            read_range(&mut saved, middle_end..middle_end + 8).unwrap(),
            b"middlexx"
        );
        assert_eq!(
            read_range(&mut saved, length + 9..length + 14).unwrap(),
            b"xxend"
        );
        drop(saved);

        assert!(document.pages.replace(0, "would overwrite").unwrap());
        let mut outside = fs::OpenOptions::new().write(true).open(&path).unwrap();
        outside.write_all(b"outside").unwrap();
        drop(outside);
        assert_eq!(document.save(None).unwrap_err(), CHANGED);
        let mut file = File::open(&path).unwrap();
        assert_eq!(read_range(&mut file, 0..7).unwrap(), b"outside");
        drop(file);

        fs::remove_file(&path).unwrap();
        let recovered = directory.path().join("recovered.txt");
        let recovered_path = recovered.to_str().unwrap();
        desktop::write_text_copy(recovered_path, |file| document.pages.write_to(file)).unwrap();
        let mut file = File::open(&recovered).unwrap();
        assert_eq!(read_range(&mut file, 0..15).unwrap(), b"would overwrite");
        assert!(desktop::write_text_copy(recovered_path, |file| file.write_all(b"no")).is_err());
        assert_eq!(read_range(&mut file, 0..15).unwrap(), b"would overwrite");
    }

    #[test]
    fn retains_utf8_bom_and_does_not_split_characters_or_crlf_between_pages() {
        let mut source = tempfile::tempfile().unwrap();
        let prefix = "x".repeat(PAGE_BYTES as usize - 1);
        write!(source, "\u{feff}{prefix}🦊").unwrap();
        source
            .write_all(&vec![b'y'; PAGE_BYTES as usize - 4])
            .unwrap();
        source.write_all(b"\r\nlast").unwrap();
        let mut document = TextPages::open(source).unwrap();
        assert!(document.encoding == Encoding::Utf8Bom);
        assert_eq!(document.page_count(), 3);
        assert_eq!(document.page(0).unwrap().text, prefix + "🦊");
        assert!(document.page(1).unwrap().text.ends_with("\r\n"));
        assert_eq!(document.page(2).unwrap().text, "last");
        assert!(document.replace(2, "updated").unwrap());
        let mut output = Vec::new();
        document.write_to(&mut output).unwrap();
        assert!(output.starts_with(&[0xef, 0xbb, 0xbf]));
        assert!(output.ends_with(b"\r\nupdated"));
        assert_eq!(output.len() as u64, document.bytes + 3);
    }

    #[test]
    fn retains_both_utf16_encodings_and_keeps_surrogate_pairs_together() {
        for encoding in [Encoding::Utf16Le, Encoding::Utf16Be] {
            let mut source = tempfile::tempfile().unwrap();
            let first = "x".repeat(PAGE_BYTES as usize / 2 - 1) + "🦊";
            let remainder = "\r\nlast";
            let original = first.clone() + remainder;
            source
                .write_all(&crate::desktop::encode_text(encoding, &original))
                .unwrap();
            let mut document = TextPages::open(source).unwrap();
            assert!(document.encoding == encoding);
            assert_eq!(document.page(0).unwrap().text, first);
            assert_eq!(document.page(1).unwrap().text, remainder);
            assert!(document.replace(1, "\r\nchanged").unwrap());
            let mut output = Vec::new();
            document.write_to(&mut output).unwrap();
            assert_eq!(
                output,
                crate::desktop::encode_text(encoding, &(first + "\r\nchanged"))
            );
        }
    }

    #[test]
    fn finds_and_replaces_a_match_across_the_buffer_boundary() {
        let mut file = tempfile::tempfile().unwrap();
        let prefix = "header\r\n".to_owned() + &"a".repeat(PAGE_BYTES as usize - 13);
        file.write_all((prefix.clone() + "CrOsSBoundary\r\nfinal 😀\r\n").as_bytes())
            .unwrap();
        let mut pages = TextPages::open(file).unwrap();
        assert_eq!(pages.page(1).unwrap().first_line, 2);
        let matched = pages
            .find("crossboundary", TextPoint::default())
            .unwrap()
            .unwrap();
        assert_eq!((matched.from.page, matched.to.page), (0, 1));
        assert!(pages
            .replace_range(matched.from, matched.to, "replacement\r\nsecond line")
            .unwrap());
        assert_eq!(pages.page(1).unwrap().first_line, 3);
        assert!(pages
            .find("SECOND LINE\nfinal 😀", TextPoint::default())
            .unwrap()
            .is_some());
        let mut output = Vec::new();
        pages.write_to(&mut output).unwrap();
        assert_eq!(
            output,
            (prefix + "replacement\r\nsecond line\r\nfinal 😀\r\n").as_bytes()
        );
    }

    #[test]
    #[ignore = "writes a 2 GiB temporary file"]
    fn reads_the_beginning_middle_and_end_of_a_multi_gigabyte_text_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("large.txt");
        let mut source = File::create(&path).unwrap();
        let half = 1024 * 1024 * 1024;
        source.write_all(b"start\r\n").unwrap();
        io::copy(&mut io::repeat(b'x').take(half - 7), &mut source).unwrap();
        source.write_all(b"middle\r\n").unwrap();
        io::copy(&mut io::repeat(b'y').take(half - 8), &mut source).unwrap();
        source.write_all(b"end\r\n").unwrap();
        drop(source);
        for editing in [false, true] {
            let mut document = Document::open_local(path.clone(), editing)
                .unwrap()
                .unwrap();
            let pages = &mut document.pages;
            assert!(pages.page(0).unwrap().text.starts_with("start\r\n"));
            assert!(pages
                .page(half / PAGE_BYTES)
                .unwrap()
                .text
                .starts_with("middle\r\n"));
            assert_eq!(pages.page(pages.page_count() - 1).unwrap().text, "end\r\n");
            let matching = pages.find("end", TextPoint::default()).unwrap().unwrap();
            assert_eq!(matching.from.page, pages.page_count() - 1);
            assert_eq!(pages.page(matching.from.page).unwrap().first_line, 3);
        }
    }

    #[test]
    fn retains_existing_document_handling_at_and_just_below_the_paging_threshold() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("threshold.txt");
        for length in [TEXT_LIMIT - 1, TEXT_LIMIT, TEXT_LIMIT + 1] {
            let file = File::create(&path).unwrap();
            file.set_len(length).unwrap();
            drop(file);
            assert_eq!(
                Document::open_local(path.clone(), false).unwrap().is_some(),
                length > TEXT_LIMIT
            );
        }
    }
}
