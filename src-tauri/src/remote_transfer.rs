use std::{
    collections::HashMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};

use crate::local_transfer::{Conflict, Decision, Incoming, Options, PlannedTarget};
use crate::{local, local_transfer, message, Result};

pub trait Entry: PartialEq {
    fn name(&self) -> &str;
    fn is_directory(&self) -> bool;
    fn is_file(&self) -> bool;
    fn size(&self) -> Option<u64>;
    fn modified(&self) -> Option<SystemTime>;
}

pub trait Session {
    const SOURCE: &'static str;
    type Entry: Entry;

    fn stat(&mut self, segments: &[String]) -> Result<Option<Self::Entry>>;
}

pub trait DownloadSession: Session {
    fn preserve_download_timestamps(&self) -> bool {
        true
    }
    fn children(&mut self, segments: &[String]) -> Result<Vec<Self::Entry>>;
    fn skip_symbolic_link(&mut self, _entry: &Self::Entry, _root: bool) -> bool {
        false
    }
    fn matches_file(&mut self, segments: &[String], expected: &Self::Entry) -> Result<bool> {
        Ok(self.stat(segments)?.as_ref() == Some(expected))
    }
    // Providers with validated, private output can hand it to the transfer
    // without writing a second copy. The target must still be created exclusively.
    fn take_staged_file(
        &mut self,
        _segments: &[String],
        _target: &Path,
        _progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<Option<fs::File>> {
        Ok(None)
    }
    fn download(
        &mut self,
        segments: &[String],
        output: &mut fs::File,
        progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<()>;
}

pub trait UploadSession: Session {
    fn absolute(segments: &[String]) -> Result<String>;
    fn parse_path(path: &str) -> Result<Vec<String>>;
    fn check_publication(&self, overwrite: bool) -> Result<()>;
    fn mkdir(&mut self, segments: &[String]) -> Result<()>;
    fn upload_to_stage(
        &mut self,
        target: &[String],
        input: &mut (impl Read + io::Seek),
        progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<String>;
    fn remove_stage(&mut self, stage: &str);
    fn rename_stage(&mut self, stage: &str, target: &[String], overwrite: bool) -> Result<()>;
}

pub fn child(segments: &[String], name: &str) -> Vec<String> {
    let mut child = segments.to_vec();
    child.push(name.to_owned());
    child
}

type Progress<'a> = dyn FnMut(&Path, u64, Option<u64>) -> io::Result<()> + 'a;
type Ask<'a> = dyn FnMut(Conflict) -> io::Result<Decision> + 'a;

pub fn download<S: DownloadSession>(
    session: &mut S,
    segments: &[String],
    target: &Path,
    options: &local_transfer::Options,
    mut progress: impl FnMut(&Path, u64, Option<u64>) -> io::Result<()>,
    mut ask: impl FnMut(Conflict) -> io::Result<Decision>,
    mut committed: impl FnMut(&Path, &Path),
) -> Result<bool> {
    let parent = target
        .parent()
        .ok_or("Choose a local destination folder.")?
        .canonicalize()
        .map_err(message)?;
    let target = parent.join(target.file_name().ok_or("Enter a destination name.")?);
    let name = segments.last().ok_or("Choose a source item.")?;
    let entry = session
        .stat(segments)?
        .ok_or("The source item no longer exists.")?;
    if !include_entry(session, &entry, true)? {
        return Ok(false);
    }
    let Some(plan) =
        local_transfer::plan_target(&target, Incoming::remote(&entry), None, options, &mut ask)
            .map_err(message)?
    else {
        return Ok(false);
    };
    let workspace = local::staging_directory(&parent).map_err(message)?;
    let staged = workspace
        .path()
        .join(local::name_component(name).map_err(message)?);
    let mut transfer = Download {
        session,
        options,
        progress: &mut progress,
        ask: &mut ask,
    };
    let prepared = transfer.stage(segments, &entry, staged, plan)?;
    if entry.is_file() && !transfer.session.matches_file(segments, &entry)? {
        return Err(file_changed::<S>());
    }
    prepared
        .publish(&mut progress, &mut committed)
        .map_err(message)
}

fn include_entry<S: DownloadSession>(
    session: &mut S,
    entry: &S::Entry,
    root: bool,
) -> Result<bool> {
    if session.skip_symbolic_link(entry, root) {
        return Ok(false);
    }
    if entry.is_directory() || entry.is_file() {
        Ok(true)
    } else {
        Err("Choose regular files and folders without symbolic links.".to_owned())
    }
}

fn file_changed<S: Session>() -> String {
    format!("The {} file changed during the download.", S::SOURCE)
}

struct StagedDownload {
    source: PathBuf,
    remote: PathBuf,
    target: PlannedTarget,
    children: Vec<StagedDownload>,
    complete: bool,
}

impl StagedDownload {
    fn publish(
        self,
        progress: &mut Progress<'_>,
        committed: &mut impl FnMut(&Path, &Path),
    ) -> io::Result<bool> {
        progress(&self.source, 0, None)?;
        let PlannedTarget {
            path,
            replace,
            merge,
        } = self.target;
        let mut complete = self.complete;
        if let Some(folder) = merge {
            local_transfer::verify_folder(&path, &folder)?;
            for child in self.children {
                local_transfer::verify_folder(&path, &folder)?;
                complete &= child.publish(progress, committed)?;
            }
        } else {
            let moved = if let Some(file) = &replace {
                file.verify(&path)?;
                local::replace_file(&self.source, &path)
            } else {
                local::move_item(&self.source, path.clone())
            };
            match moved {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
                    local::copy_to(&self.source, &path, replace.is_some(), |entry, _, total| {
                        progress(entry, 0, None)?;
                        if entry == self.source && total.is_none() {
                            if let Some(file) = &replace {
                                file.verify(&path)?;
                            }
                        }
                        Ok(())
                    })?;
                }
                Err(error) => return Err(error),
            }
            committed(&self.remote, &path);
        }
        Ok(complete)
    }
}

struct Download<'a, S> {
    session: &'a mut S,
    options: &'a Options,
    progress: &'a mut Progress<'a>,
    ask: &'a mut Ask<'a>,
}

impl<S: DownloadSession> Download<'_, S> {
    fn stage(
        &mut self,
        segments: &[String],
        entry: &S::Entry,
        source: PathBuf,
        target: PlannedTarget,
    ) -> Result<StagedDownload> {
        let mut prepared = StagedDownload {
            source,
            remote: PathBuf::from(format!("/{}", segments.join("/"))),
            target,
            children: Vec::new(),
            complete: true,
        };
        if let Some(folder) = &prepared.target.merge {
            (self.progress)(&prepared.source, 0, None).map_err(message)?;
            local_transfer::verify_folder(&prepared.target.path, folder).map_err(message)?;
            fs::create_dir(&prepared.source).map_err(message)?;
            let children = self.session.children(segments)?;
            let mut downloaded = Vec::new();
            for entry in children {
                if !include_entry(self.session, &entry, false)? {
                    continue;
                }
                let name = local::name_component(entry.name()).map_err(message)?;
                let child = child(segments, entry.name());
                local_transfer::verify_folder(&prepared.target.path, folder).map_err(message)?;
                let target = prepared.target.path.join(name);
                if let Some(plan) = local_transfer::plan_target(
                    &target,
                    Incoming::remote(&entry),
                    None,
                    self.options,
                    self.ask,
                )
                .map_err(message)?
                {
                    prepared.children.push(self.stage(
                        &child,
                        &entry,
                        prepared.source.join(name),
                        plan,
                    )?);
                    if entry.is_file() {
                        downloaded.push(entry);
                    }
                } else {
                    prepared.complete = false;
                }
            }
            self.verify_files(segments, &downloaded)?;
        } else {
            self.stage_contents(segments, entry, &prepared.source)?;
        }
        Ok(prepared)
    }

    fn stage_contents(
        &mut self,
        segments: &[String],
        entry: &S::Entry,
        target: &Path,
    ) -> Result<()> {
        (self.progress)(target, 0, None).map_err(message)?;
        if entry.is_directory() {
            fs::create_dir(target).map_err(message)?;
            let children = self.session.children(segments)?;
            for entry in &children {
                if !include_entry(self.session, entry, false)? {
                    continue;
                }
                let child = child(segments, entry.name());
                let destination =
                    target.join(local::name_component(entry.name()).map_err(message)?);
                self.stage_contents(&child, entry, &destination)?;
            }
            self.verify_files(segments, &children)?;
            return Ok(());
        }
        let size = entry.size();
        (self.progress)(target, 0, size).map_err(message)?;
        let mut report = |bytes| (self.progress)(target, bytes, size).map_err(message);
        let staged = match self
            .session
            .take_staged_file(segments, target, &mut report)?
        {
            Some(file) => file,
            None => {
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(target)
                    .map_err(message)?;
                self.session.download(segments, &mut file, report)?;
                file
            }
        };
        let actual = staged.metadata().map_err(message)?.len();
        if size.is_some_and(|size| size != actual) {
            return Err(file_changed::<S>());
        }
        if let Some(time) = entry
            .modified()
            .filter(|_| self.session.preserve_download_timestamps())
        {
            staged.set_modified(time).map_err(message)?;
        }
        staged.sync_all().map_err(message)?;
        Ok(())
    }

    fn verify_files(&mut self, segments: &[String], expected: &[S::Entry]) -> Result<()> {
        if !expected.iter().any(Entry::is_file) {
            return Ok(());
        }
        let current = self.session.children(segments)?;
        let by_name: HashMap<_, _> = current.iter().map(|entry| (entry.name(), entry)).collect();
        if expected
            .iter()
            .filter(|entry| entry.is_file())
            .any(|entry| by_name.get(entry.name()).copied() != Some(entry))
        {
            return Err(file_changed::<S>());
        }
        Ok(())
    }
}

pub fn upload_destination<S: UploadSession>(
    session: &mut S,
    directory: &str,
    name: &str,
    multiple: bool,
) -> Result<Vec<String>> {
    let target = S::parse_path(directory)?;
    if target.is_empty()
        || session
            .stat(&target)?
            .is_some_and(|entry| entry.is_directory())
    {
        return Ok(child(&target, name));
    }
    if multiple || directory.ends_with('/') {
        return Err(format!(
            "Choose an existing {} destination folder.",
            S::SOURCE
        ));
    }
    Ok(target)
}

pub fn upload<S: UploadSession>(
    session: &mut S,
    source: &Path,
    target: &[String],
    policy: local_transfer::Policy,
    progress: &mut impl FnMut(&Path, u64, Option<u64>) -> io::Result<()>,
    ask: &mut impl FnMut(local_transfer::Conflict) -> io::Result<local_transfer::Decision>,
    committed: &mut impl FnMut(&Path, &Path),
) -> Result<bool> {
    use local_transfer::{Decision, Policy};
    progress(source, 0, None).map_err(message)?;
    let incoming = fs::symlink_metadata(source).map_err(message)?;
    if local::is_link(&incoming) || (!incoming.is_file() && !incoming.is_dir()) {
        return Err("Choose local files and folders without symbolic links.".to_owned());
    }
    let existing = session.stat(target)?;
    if let Some(entry) = existing
        .as_ref()
        .filter(|entry| !incoming.is_dir() || !entry.is_directory())
    {
        if policy == Policy::Skip {
            return Ok(false);
        }
        let replaceable = incoming.is_file() && entry.is_file();
        if policy != Policy::Overwrite || !replaceable {
            let conflict = local_transfer::Conflict::network(
                S::absolute(target)?,
                &incoming,
                local_transfer::EntryDetails::network(
                    entry.size(),
                    entry.modified(),
                    entry.is_directory(),
                ),
                replaceable,
            );
            if matches!(ask(conflict).map_err(message)?, Decision::Skip) {
                return Ok(false);
            }
        }
        if !replaceable {
            return Err(format!("The {} destination cannot be replaced.", S::SOURCE));
        }
    }

    if incoming.is_dir() {
        let folder = same_file::Handle::from_path(source).map_err(message)?;
        if existing.is_none() {
            session.mkdir(target)?;
            committed(source, Path::new(&format!("/{}", target.join("/"))));
        }
        let mut complete = true;
        for item in fs::read_dir(source).map_err(message)? {
            let item = item.map_err(message)?;
            local_transfer::verify_folder(source, &folder).map_err(message)?;
            let name = item.file_name();
            let name = name
                .to_str()
                .ok_or("A local filename cannot be represented as Unicode.")?;
            complete &= upload(
                session,
                &item.path(),
                &child(target, name),
                policy,
                progress,
                ask,
                committed,
            )?;
        }
        return Ok(complete);
    }

    session.check_publication(existing.is_some())?;
    let revision = local_transfer::FileRevision::capture(source, &incoming).map_err(message)?;
    let mut input = fs::File::open(source).map_err(message)?;
    let size = incoming.len();
    progress(source, 0, Some(size)).map_err(message)?;
    let staged = session.upload_to_stage(target, &mut input, |bytes| {
        progress(source, bytes, Some(size)).map_err(message)
    })?;
    let result = (|| {
        progress(source, size, Some(size)).map_err(message)?;
        revision.verify(source).map_err(message)?;
        if session.stat(target)? != existing {
            return Err(format!(
                "The {} destination changed during the upload.",
                S::SOURCE
            ));
        }
        session.rename_stage(&staged, target, existing.is_some())
    })();
    if result.is_err() {
        session.remove_stage(&staged);
    }
    result.map(|()| {
        committed(source, Path::new(&format!("/{}", target.join("/"))));
        true
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_transfer::Policy;

    #[derive(Clone, Copy, PartialEq)]
    enum DownloadKind {
        File,
        Directory,
        Link,
        Unsupported,
    }

    #[derive(Clone, Copy, PartialEq)]
    struct DownloadEntry(&'static str, DownloadKind);

    impl Entry for DownloadEntry {
        fn name(&self) -> &str {
            self.0
        }
        fn is_file(&self) -> bool {
            self.1 == DownloadKind::File
        }
        fn is_directory(&self) -> bool {
            self.1 == DownloadKind::Directory
        }
        fn size(&self) -> Option<u64> {
            self.is_file().then_some(3)
        }
        fn modified(&self) -> Option<SystemTime> {
            None
        }
    }

    #[derive(Default)]
    struct DownloadFixture {
        skip_links: bool,
        skipped: Vec<(&'static str, bool)>,
        unsupported: bool,
        denied: bool,
    }

    impl Session for DownloadFixture {
        const SOURCE: &'static str = "fixture";
        type Entry = DownloadEntry;

        fn stat(&mut self, segments: &[String]) -> Result<Option<Self::Entry>> {
            match segments.first().map(String::as_str) {
                Some("sites-enabled") => Ok(Some(DownloadEntry(
                    "sites-enabled",
                    DownloadKind::Directory,
                ))),
                Some("dangling") => Ok(Some(DownloadEntry("dangling", DownloadKind::Link))),
                _ => unreachable!(),
            }
        }
    }

    impl DownloadSession for DownloadFixture {
        fn children(&mut self, segments: &[String]) -> Result<Vec<Self::Entry>> {
            use DownloadKind::*;
            match segments.last().map(String::as_str) {
                Some("sites-enabled") => Ok(vec![
                    DownloadEntry("site.conf", File),
                    DownloadEntry("file-link", Link),
                    DownloadEntry("directory-link", Link),
                    DownloadEntry("nested", Directory),
                ]),
                Some("nested") if self.denied => Err("Permission denied.".to_owned()),
                Some("nested") => Ok(vec![
                    DownloadEntry("cycle", Link),
                    DownloadEntry("dangling", Link),
                    DownloadEntry(
                        "nested.conf",
                        if self.unsupported { Unsupported } else { File },
                    ),
                ]),
                _ => panic!("The download entered a symbolic link."),
            }
        }

        fn skip_symbolic_link(&mut self, entry: &Self::Entry, root: bool) -> bool {
            if self.skip_links && entry.1 == DownloadKind::Link {
                self.skipped.push((entry.0, root));
                true
            } else {
                false
            }
        }

        fn download(
            &mut self,
            segments: &[String],
            output: &mut fs::File,
            mut progress: impl FnMut(u64) -> Result<()>,
        ) -> Result<()> {
            use std::io::Write;
            assert!(matches!(
                segments.last().map(String::as_str),
                Some("site.conf" | "nested.conf")
            ));
            output.write_all(b"new").map_err(message)?;
            progress(3)
        }
    }

    #[test]
    fn download_skips_only_symbolic_links_before_staging_or_merging() {
        let fixture = tempfile::tempdir().unwrap();
        let mut remote = DownloadFixture::default();
        let run = |remote: &mut DownloadFixture, source: &str, name: &str| {
            download(
                remote,
                &[source.to_owned()],
                &fixture.path().join(name),
                &Options {
                    moving: false,
                    policy: Policy::Ask,
                    ask_read_only: false,
                    copy: Default::default(),
                },
                |_, _, _| Ok(()),
                |_| panic!("Unexpected conflict"),
                |_, _| {},
            )
        };
        assert!(run(&mut remote, "sites-enabled", "unchanged")
            .unwrap_err()
            .contains("without symbolic links"));
        assert!(!fixture.path().join("unchanged").exists());

        remote.skip_links = true;
        let existing = fixture.path().join("merged");
        fs::create_dir_all(existing.join("nested")).unwrap();
        fs::write(existing.join("file-link"), b"untouched").unwrap();
        for target in ["fresh", "merged"] {
            remote.skipped.clear();
            assert!(run(&mut remote, "sites-enabled", target).unwrap());
            assert_eq!(
                remote.skipped,
                [
                    ("file-link", false),
                    ("directory-link", false),
                    ("cycle", false),
                    ("dangling", false)
                ]
            );
            let target = fixture.path().join(target);
            assert_eq!(fs::read(target.join("site.conf")).unwrap(), b"new");
            assert_eq!(fs::read(target.join("nested/nested.conf")).unwrap(), b"new");
            assert!(!target.join("directory-link").exists());
            assert!(!target.join("nested/cycle").exists());
            assert!(!target.join("nested/dangling").exists());
        }
        assert!(!fixture.path().join("fresh/file-link").exists());
        assert_eq!(fs::read(existing.join("file-link")).unwrap(), b"untouched");
        remote.skipped.clear();
        assert!(!run(&mut remote, "dangling", "link-only").unwrap());
        assert_eq!(remote.skipped, [("dangling", true)]);
        assert!(!fixture.path().join("link-only").exists());

        remote.denied = true;
        assert_eq!(
            run(&mut remote, "sites-enabled", "denied").unwrap_err(),
            "Permission denied."
        );
        assert!(!fixture.path().join("denied").exists());
        remote.denied = false;
        remote.unsupported = true;
        assert!(run(&mut remote, "sites-enabled", "unsupported").is_err());
        assert!(!fixture.path().join("unsupported").exists());
    }

    #[derive(PartialEq)]
    struct TestEntry(bool);

    impl Entry for TestEntry {
        fn name(&self) -> &str {
            unreachable!()
        }
        fn is_directory(&self) -> bool {
            self.0
        }
        fn is_file(&self) -> bool {
            !self.0
        }
        fn size(&self) -> Option<u64> {
            None
        }
        fn modified(&self) -> Option<SystemTime> {
            None
        }
    }

    #[derive(Default)]
    struct UploadFixture {
        staged: Vec<u8>,
        files: HashMap<Vec<String>, Vec<u8>>,
    }

    impl Session for UploadFixture {
        const SOURCE: &'static str = "fixture";
        type Entry = TestEntry;

        fn stat(&mut self, segments: &[String]) -> Result<Option<TestEntry>> {
            match segments {
                [folder] if folder == "target" => Ok(Some(TestEntry(true))),
                [folder, nested] if folder == "target" && nested == "nested" => {
                    Ok(Some(TestEntry(true)))
                }
                _ => Ok(self
                    .files
                    .contains_key(segments)
                    .then_some(TestEntry(false))),
            }
        }
    }

    impl UploadSession for UploadFixture {
        fn absolute(segments: &[String]) -> Result<String> {
            Ok("/".to_owned() + &segments.join("/"))
        }
        fn parse_path(_: &str) -> Result<Vec<String>> {
            unreachable!()
        }
        fn check_publication(&self, _: bool) -> Result<()> {
            Ok(())
        }
        fn mkdir(&mut self, _: &[String]) -> Result<()> {
            panic!("The target directories already exist")
        }
        fn upload_to_stage(
            &mut self,
            _: &[String],
            input: &mut (impl Read + io::Seek),
            _: impl FnMut(u64) -> Result<()>,
        ) -> Result<String> {
            input.read_to_end(&mut self.staged).map_err(message)?;
            Ok("staging".to_owned())
        }
        fn remove_stage(&mut self, _: &str) {
            self.staged.clear();
        }
        fn rename_stage(&mut self, _: &str, target: &[String], _: bool) -> Result<()> {
            self.files
                .insert(target.to_vec(), std::mem::take(&mut self.staged));
            Ok(())
        }
    }

    #[test]
    fn upload_merges_existing_folders_and_prompts_only_for_file_conflicts() {
        let fixture = tempfile::tempdir().unwrap();
        let folder = fixture.path().join("nested");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("collision"), b"incoming").unwrap();
        fs::write(folder.join("created"), b"new").unwrap();
        let target = vec!["target".to_owned()];
        let nested = child(&target, "nested");
        let collision = child(&nested, "collision");
        let preserved = child(&nested, "preserved");
        let mut remote = UploadFixture::default();
        remote.files.insert(collision.clone(), b"existing".to_vec());
        remote
            .files
            .insert(preserved.clone(), b"unrelated".to_vec());
        let mut conflicts = 0;
        assert!(upload(
            &mut remote,
            fixture.path(),
            &target,
            Policy::Ask,
            &mut |_, _, _| Ok(()),
            &mut |conflict| {
                assert!(!conflict.directory && conflict.replaceable);
                conflicts += 1;
                Ok(Decision::Overwrite)
            },
            &mut |_, _| {},
        )
        .unwrap());
        assert_eq!(conflicts, 1);
        assert_eq!(remote.files[&collision], b"incoming");
        assert_eq!(remote.files[&child(&nested, "created")], b"new");
        assert_eq!(remote.files[&preserved], b"unrelated");
    }
}
