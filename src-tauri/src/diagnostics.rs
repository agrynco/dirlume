use std::{
    cell::RefCell,
    collections::{HashMap, HashSet, VecDeque},
    fs::{self, OpenOptions},
    io::Write,
    panic::{self, AssertUnwindSafe, PanicHookInfo},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const LOG_LIMIT: u64 = 8 * 1024 * 1024;
const ARCHIVE_COUNT: u8 = 3;
const BACKGROUND_WINDOW: Duration = Duration::from_secs(60);

pub(super) fn log_path(archive: Option<u8>) -> Option<PathBuf> {
    let log = LOG.get()?;
    match archive {
        None => Some(log.path.clone()),
        Some(slot) if (1..=ARCHIVE_COUNT).contains(&slot) => Some(log.archive_path(slot)),
        _ => None,
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EntryCursor {
    before: u64,
    skip_partial: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LogEntry {
    offset: u64,
    text: Option<String>,
}

#[derive(Serialize)]
pub(super) struct LogPage {
    entries: Vec<LogEntry>,
    older: Option<EntryCursor>,
}

pub(super) fn read_entries(
    file: &mut fs::File,
    length: u64,
    cursor: Option<EntryCursor>,
) -> std::io::Result<LogPage> {
    use std::io::{Read, Seek, SeekFrom};

    const WINDOW: u64 = 512 * 1024;
    const ENTRIES: usize = 100;
    let cursor = cursor.unwrap_or(EntryCursor {
        before: length,
        skip_partial: false,
    });
    let before = cursor.before.min(length).min(file.metadata()?.len());
    let start = before.saturating_sub(WINDOW);
    let mut entries = Vec::new();
    if before == 0 {
        return Ok(LogPage {
            entries,
            older: None,
        });
    }
    file.seek(SeekFrom::Start(start.saturating_sub(1)))?;
    let starts_at_boundary = if start == 0 {
        true
    } else {
        let mut previous = [0];
        file.read_exact(&mut previous)?;
        previous[0] == b'\n'
    };
    let mut data = vec![0; (before - start) as usize];
    file.read_exact(&mut data)?;
    let mut end = before;
    if data.last() == Some(&b'\n') {
        data.pop();
        end -= 1;
    }
    let mut skip_partial = cursor.skip_partial;
    let mut next = before;
    for raw in data.rsplit(|byte| *byte == b'\n') {
        let offset = end - raw.len() as u64;
        if offset == start && !starts_at_boundary {
            if next == before {
                if !skip_partial {
                    entries.push(LogEntry {
                        offset: before,
                        text: None,
                    });
                }
                next = start;
                skip_partial = true;
            }
            break;
        }
        next = offset;
        end = offset.saturating_sub(1);
        if skip_partial {
            skip_partial = false;
            continue;
        }
        let text = String::from_utf8_lossy(raw);
        if !text.trim().is_empty() {
            entries.push(LogEntry {
                offset,
                text: Some(text.into_owned()),
            });
        }
        if entries.len() == ENTRIES {
            break;
        }
    }
    Ok(LogPage {
        entries,
        older: (next > 0).then_some(EntryCursor {
            before: next,
            skip_partial,
        }),
    })
}

#[tauri::command]
pub async fn error_log() -> crate::desktop::Result<Option<String>> {
    crate::desktop::blocking(|| {
        let log = LOG
            .get()
            .ok_or("The diagnostics directory is unavailable.")?;
        let length = match fs::metadata(&log.path) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
            Err(error) => return Err(crate::desktop::message(error)),
        };
        if length == 0 && log.archives().is_empty() {
            return Ok(None);
        }
        crate::local::display_path(&log.path)
            .map(Some)
            .map_err(crate::desktop::message)
    })
    .await
}

#[tauri::command]
pub async fn diagnostic_archives() -> crate::desktop::Result<Vec<u8>> {
    crate::desktop::blocking(|| Ok(LOG.get().map(Diagnostics::archives).unwrap_or_default())).await
}

#[tauri::command]
pub async fn clear_error_log() -> crate::desktop::Result<()> {
    crate::desktop::blocking(|| {
        let log = LOG
            .get()
            .ok_or("The diagnostics directory is unavailable.")?;
        log.clear().map_err(crate::desktop::message)
    })
    .await
}

pub(crate) fn is_log_file(path: &Path) -> bool {
    LOG.get().is_some_and(|log| {
        path == log.path
            || fs::canonicalize(path).is_ok_and(|path| {
                fs::canonicalize(&log.path).is_ok_and(|log_path| path == log_path)
            })
    })
}

const HISTORY_SIZE: usize = 32;
const ACTIONS: &[&str] = &[
    "list_directory",
    "file_attributes",
    "update_file_attributes",
    "operate",
    "create_folders",
    "archive_capabilities",
    "create_archive",
    "cancel_archive",
    "open_archive",
    "list_archive",
    "read_archive_text",
    "read_archive_bytes",
    "save_archive_text",
    "delete_archive_entries",
    "open_file",
    "rename_item",
    "create_file",
    "create_folder",
    "recycle_item",
    "delete_item",
    "delete_selection",
    "connect_server",
    "list_server",
    "list_google_drive",
    "list_extension_folder",
    "connect_smb",
    "list_connected_computer_drives",
    "connect_ftp",
    "list_ftp",
    "search_ftp",
    "cancel_ftp_search",
    "save_ftp_profile",
    "remove_ftp_profile",
    "rename_ftp",
    "delete_ftp",
    "read_text",
    "save_text",
    "read_ftp_text",
    "save_ftp_text",
    "read_server_text",
    "copy_file_references",
    "clipboard_files",
    "begin_transfer",
    "transfer_item",
    "resolve_transfer",
    "cancel_transfer",
    "measure_folders",
    "open_terminal",
    "complete_command",
    "close_terminal",
    "check_for_update",
    "install_update",
    "open_elevated",
    "windows_startup",
    "open_web_link",
    "list_kswitcher",
    "terminate_processes",
];
const OTHER_OPERATIONS: &[&str] = &[
    "build_version",
    "locations",
    "requested_location",
    "take_shell_location",
    "disk_space",
    "list_processes",
    "process_icons",
    "file_icons",
    "locking_processes",
    "windows_item_menu",
    "windows_drag_files",
    "disconnect_server",
    "ftp_profiles",
    "test_ftp_connection",
    "ftp_windows_code_page",
    "disconnect_ftp",
    "read_ftp_bytes",
    "resolve_text_link",
    "read_bytes",
    "read_server_bytes",
    "kswitcher_peers",
    "installed_fonts",
    "show_window",
    "write_terminal",
    "resize_terminal",
    "watch_directory",
    "unwatch_directory",
    "cancel_measurement",
    "finish_transfer",
    "desktop_action",
    "javascript",
    "react_render",
    "render_mermaid",
    "folder_picker",
    "load_preferences",
    "load_workspace",
    "save_workspace",
    "watch_events",
    "measure_sizes",
    "read_terminal",
    "wait_terminal",
    "native_runtime",
];

static LOG: OnceLock<Diagnostics> = OnceLock::new();
static FRONTEND_ASSETS: OnceLock<HashSet<String>> = OnceLock::new();
static FRONTEND_VOCABULARY: OnceLock<FrontendVocabulary> = OnceLock::new();
const FRONTEND_FRAME_LIMIT: usize = 4;
pub const PANIC_REJECTION: &str = "An internal operation panicked.";

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureCode {
    NativeError,
    OsError,
    PermissionDenied,
    NotFound,
    Timeout,
    Panic,
    Io,
    Incomplete,
    JavascriptError,
    TypeError,
    SyntaxError,
    RangeError,
    UnhandledRejection,
    PreviewFallback,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Action {
    timestamp_ms: u64,
    operation: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    timestamp_ms: u64,
    operation: &'static str,
    code: FailureCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    os_code: Option<i32>,
    recent_actions: &'a VecDeque<Action>,
    #[serde(flatten)]
    detail: Option<EntryDetail<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum EntryDetail<'a> {
    Panic(&'a PanicDetails),
    Frontend(&'a FrontendDetails),
    FileRead(&'a FileReadDetails),
    UpdateCheck(&'a crate::updates::UpdateCheckDetails),
    Background(&'a BackgroundDetails),
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum TerminalDebugEvent {
    Layout,
    Focus,
    Blur,
    ResizeRequested,
    ResizeApplied,
    ResizeFailed,
    PtyResized,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum TerminalMode {
    Compact,
    Expanded,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TerminalSize {
    rows: u32,
    columns: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TerminalDebug {
    #[serde(skip_serializing)]
    timestamp_ms: u64,
    session: u32,
    event: TerminalDebugEvent,
    mode: TerminalMode,
    visible: bool,
    rows: u32,
    columns: u32,
    cursor_row: u32,
    cursor_column: u32,
    viewport_row: u32,
    buffer_base_row: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested: Option<TerminalSize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalDebugEntry {
    timestamp_ms: u64,
    operation: &'static str,
    code: &'static str,
    terminal: TerminalDebug,
}

#[derive(Deserialize)]
pub(crate) struct BackgroundFailure {
    scope: u32,
    fingerprint: u32,
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
struct BackgroundKey {
    scope: u32,
    fingerprint: u32,
    operation: &'static str,
    code: FailureCode,
    os_code: Option<i32>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackgroundDetails {
    scope: u32,
    fingerprint: u32,
    first_timestamp_ms: u64,
    last_timestamp_ms: u64,
    count: u32,
    summary: bool,
}

struct BackgroundWindow {
    started: Instant,
    details: BackgroundDetails,
    actions: VecDeque<Action>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReadSurface {
    QuickView,
    Viewer,
    Editor,
    Compare,
    SortMetadata,
    Mcp,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReadReason {
    MissingFile,
    AccessDenied,
    SharingViolation,
    NonRegularFile,
    SizeLimit,
    BinaryContent,
    UnsupportedEncoding,
    Io,
    Unknown,
    NotBinary,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReadStage {
    Select,
    Open,
    Read,
    Decode,
    ByteProbe,
    Unknown,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadCause {
    pub(crate) stage: ReadStage,
    pub(crate) reason: ReadReason,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) os_code: Option<i32>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum ReadOutcome {
    Failed,
    Recovered,
}

#[derive(Serialize)]
struct FileReadDetails {
    surface: Option<ReadSurface>,
    platform: &'static str,
    outcome: ReadOutcome,
    #[serde(flatten)]
    cause: ReadCause,
    #[serde(skip_serializing_if = "Option::is_none")]
    fallback: Option<ReadCause>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum FrontendOrigin {
    WindowError,
    UnhandledRejection,
    React,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct FrontendSource {
    asset: String,
    line: u32,
    column: u32,
}

impl FrontendSource {
    fn valid(&self, assets: &HashSet<String>) -> bool {
        self.asset.len() <= 112
            && (1..=1_000_000).contains(&self.line)
            && (1..=10_000_000).contains(&self.column)
            && assets.contains(&self.asset)
    }
}

#[derive(Deserialize)]
struct FrontendVocabulary {
    names: Vec<String>,
    messages: HashMap<String, String>,
}

#[derive(Serialize)]
struct FrontendException {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrontendReport {
    origin: FrontendOrigin,
    source: Option<FrontendSource>,
    #[serde(default)]
    frames: Vec<FrontendSource>,
    exception_name: Option<String>,
    exception_summary: Option<String>,
}

#[derive(Serialize)]
struct FrontendDetails {
    build: &'static str,
    platform: &'static str,
    architecture: &'static str,
    origin: FrontendOrigin,
    surface: Option<&'static str>,
    source: Option<FrontendSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exception: Option<FrontendException>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    frames: Vec<FrontendSource>,
}

impl FrontendDetails {
    fn from_report(report: FrontendReport, window: &tauri::WebviewWindow) -> Self {
        let assets = FRONTEND_ASSETS.get_or_init(|| {
            window
                .app_handle()
                .asset_resolver()
                .iter()
                .filter_map(|(path, _)| {
                    let asset = path.trim_start_matches('/').strip_prefix("assets/")?;
                    let name = asset.strip_suffix(".js")?;
                    name.bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
                        .then(|| asset.to_owned())
                })
                .collect()
        });
        let surface = match window.label() {
            "main" => Some("main"),
            "options" => Some("options"),
            label if label.starts_with("compare-") => Some("compare"),
            _ => None,
        };
        Self::checked(report, surface, assets)
    }

    fn checked(
        report: FrontendReport,
        surface: Option<&'static str>,
        assets: &HashSet<String>,
    ) -> Self {
        let mut frames = Vec::new();
        for frame in report.frames.into_iter().take(32) {
            if frame.valid(assets) && !frames.contains(&frame) {
                frames.push(frame);
                if frames.len() == FRONTEND_FRAME_LIMIT {
                    break;
                }
            }
        }
        let source = report
            .source
            .filter(|source| source.valid(assets))
            .or_else(|| frames.first().cloned());
        let vocabulary = FRONTEND_VOCABULARY.get_or_init(|| {
            serde_json::from_str(include_str!("../../src/frontendDiagnosticVocabulary.json"))
                .expect("frontend diagnostic vocabulary")
        });
        let name = report.exception_name.as_ref().and_then(|name| {
            vocabulary
                .names
                .iter()
                .find(|known| *known == name)
                .map(String::as_str)
        });
        let message = report
            .exception_summary
            .as_ref()
            .and_then(|key| vocabulary.messages.get(key).map(String::as_str));
        Self {
            build: crate::BUILD_VERSION,
            platform: std::env::consts::OS,
            architecture: std::env::consts::ARCH,
            origin: report.origin,
            surface,
            source,
            exception: (name.is_some() || message.is_some())
                .then_some(FrontendException { name, message }),
            frames,
        }
    }
}

#[derive(Serialize)]
struct PanicSource {
    path: String,
    line: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum PanicOutcome {
    Unknown,
    Recovered,
}

#[derive(Serialize)]
struct PanicDetails {
    build: &'static str,
    platform: &'static str,
    architecture: &'static str,
    source: Option<PanicSource>,
    subsystem: Option<&'static str>,
    command: Option<&'static str>,
    outcome: PanicOutcome,
}

struct WorkerScope {
    command: Option<&'static str>,
    panics: Vec<(u64, PanicDetails, VecDeque<Action>)>,
}

thread_local! {
    static WORKER_SCOPE: RefCell<Option<WorkerScope>> = const { RefCell::new(None) };
}

fn panic_source(file: &str, line: u32) -> Option<PanicSource> {
    if file.len() > 512 || line == 0 {
        return None;
    }
    let normalized = file.replace('\\', "/");
    let manifest = env!("CARGO_MANIFEST_DIR").replace('\\', "/");
    let relative = normalized.strip_prefix("src-tauri/").unwrap_or_else(|| {
        normalized
            .strip_prefix(&manifest)
            .and_then(|path| path.strip_prefix('/'))
            .unwrap_or(&normalized)
    });
    let known = include_str!(concat!(env!("OUT_DIR"), "/panic-sources.txt"));
    if relative.len() > 160 || !known.lines().any(|path| path == relative) {
        return None;
    }
    Some(PanicSource {
        path: format!("src-tauri/{relative}"),
        line,
    })
}

struct Diagnostics {
    path: PathBuf,
    rotate_at: u64,
    actions: Mutex<VecDeque<Action>>,
    background: Mutex<HashMap<BackgroundKey, BackgroundWindow>>,
}

impl Diagnostics {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            rotate_at: LOG_LIMIT,
            actions: Mutex::new(VecDeque::with_capacity(HISTORY_SIZE)),
            background: Mutex::new(HashMap::new()),
        }
    }

    fn clear(&self) -> std::io::Result<()> {
        self.background
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        let _lock = self.lock_file()?;
        match OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&self.path)
        {
            Ok(_) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    fn archive_path(&self, slot: u8) -> PathBuf {
        self.path
            .with_file_name(format!("diagnostics.{slot}.jsonl"))
    }

    fn archives(&self) -> Vec<u8> {
        (1..=ARCHIVE_COUNT)
            .filter(|&slot| self.archive_path(slot).is_file())
            .collect()
    }

    fn lock_file(&self) -> std::io::Result<fs::File> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))?;
        lock.lock()?;
        Ok(lock)
    }

    fn rotate(&self) -> std::io::Result<()> {
        for slot in (1..ARCHIVE_COUNT).rev() {
            match fs::rename(self.archive_path(slot), self.archive_path(slot + 1)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        fs::rename(&self.path, self.archive_path(1))
    }

    fn append(&self, entry: &impl Serialize) -> std::io::Result<()> {
        let mut line = serde_json::to_vec(entry)?;
        line.push(b'\n');
        let _lock = self.lock_file()?;
        if fs::metadata(&self.path).is_ok_and(|metadata| {
            metadata.len() > 0 && metadata.len().saturating_add(line.len() as u64) > self.rotate_at
        }) {
            // Keep recording in the active file if an archive is temporarily locked.
            let _ = self.rotate();
        }
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?
            .write_all(&line)
    }

    fn background_failure(&self, key: BackgroundKey, now: u64) -> Option<Instant> {
        let started = Instant::now();
        let actions = self.actions.lock().ok()?.clone();
        let details = BackgroundDetails {
            scope: key.scope,
            fingerprint: key.fingerprint,
            first_timestamp_ms: now,
            last_timestamp_ms: now,
            count: 1,
            summary: false,
        };
        let evicted = {
            let mut windows = self.background.lock().ok()?;
            if let Some(window) = windows.get_mut(&key) {
                window.details.last_timestamp_ms = now;
                window.details.count = window.details.count.saturating_add(1);
                window.actions = actions;
                return None;
            }
            let evicted = (windows.len() >= 64).then(|| {
                let key = *windows
                    .iter()
                    .min_by_key(|(_, value)| value.started)
                    .expect("background window")
                    .0;
                (key, windows.remove(&key).expect("background window"))
            });
            windows.insert(
                key,
                BackgroundWindow {
                    started,
                    details,
                    actions: actions.clone(),
                },
            );
            evicted
        };
        if let Some((old_key, old_window)) = evicted {
            self.write_background_summary(old_key, old_window);
        }
        self.write_background(key, details, &actions);
        Some(started)
    }

    fn finish_background(&self, key: BackgroundKey, started: Instant) {
        let window = self.background.lock().ok().and_then(|mut windows| {
            if windows
                .get(&key)
                .is_some_and(|window| window.started == started)
            {
                windows.remove(&key)
            } else {
                None
            }
        });
        if let Some(window) = window {
            self.write_background_summary(key, window);
        }
    }

    fn write_background_summary(&self, key: BackgroundKey, window: BackgroundWindow) {
        if window.details.count > 1 {
            self.write_background(
                key,
                BackgroundDetails {
                    summary: true,
                    ..window.details
                },
                &window.actions,
            );
        }
    }

    fn write_background(
        &self,
        key: BackgroundKey,
        details: BackgroundDetails,
        actions: &VecDeque<Action>,
    ) {
        let _ = self.append(&Entry {
            timestamp_ms: details.last_timestamp_ms,
            operation: key.operation,
            code: key.code,
            os_code: key.os_code,
            recent_actions: actions,
            detail: Some(EntryDetail::Background(&details)),
        });
    }

    fn remember(&self, operation: &'static str) {
        if let Ok(mut actions) = self.actions.lock() {
            if actions.len() == HISTORY_SIZE {
                actions.pop_front();
            }
            actions.push_back(Action {
                timestamp_ms: timestamp(),
                operation,
            });
        }
    }

    fn write(
        &self,
        operation: &'static str,
        code: FailureCode,
        os_code: Option<i32>,
        actions: &VecDeque<Action>,
        detail: Option<EntryDetail<'_>>,
    ) {
        let entry = Entry {
            timestamp_ms: timestamp(),
            operation,
            code,
            os_code,
            recent_actions: actions,
            detail,
        };
        let _ = self.append(&entry);
    }

    fn write_panic(&self, timestamp_ms: u64, details: &PanicDetails, actions: &VecDeque<Action>) {
        let entry = Entry {
            timestamp_ms,
            operation: "native_runtime",
            code: FailureCode::Panic,
            os_code: None,
            recent_actions: actions,
            detail: Some(EntryDetail::Panic(details)),
        };
        let _ = self.append(&entry);
    }

    fn capture_panic(&self, info: &PanicHookInfo<'_>) {
        let timestamp_ms = timestamp();
        let source = info
            .location()
            .and_then(|location| panic_source(location.file(), location.line()));
        let actions = self
            .actions
            .try_lock()
            .map(|actions| actions.clone())
            .unwrap_or_default();
        let mut entry = Some((
            PanicDetails {
                build: crate::BUILD_VERSION,
                platform: std::env::consts::OS,
                architecture: std::env::consts::ARCH,
                source,
                subsystem: None,
                command: None,
                outcome: PanicOutcome::Unknown,
            },
            actions,
        ));
        let _ = WORKER_SCOPE.try_with(|scope| {
            let Ok(mut current) = scope.try_borrow_mut() else {
                return;
            };
            let Some(scope) = current.as_mut() else {
                return;
            };
            let Some((mut details, actions)) = entry.take() else {
                return;
            };
            details.subsystem = Some("desktop_worker");
            details.command = scope.command;
            scope.panics.push((timestamp_ms, details, actions));
        });
        if let Some((details, actions)) = entry {
            self.write_panic(timestamp_ms, &details, &actions);
        }
    }
}

fn run_worker<T>(
    log: Option<&Diagnostics>,
    command: Option<&'static str>,
    task: impl FnOnce() -> T,
) -> Result<T, &'static str> {
    let previous = WORKER_SCOPE.replace(Some(WorkerScope {
        command: command.and_then(operation_name),
        panics: Vec::new(),
    }));
    let result = panic::catch_unwind(AssertUnwindSafe(task));
    if let (Some(log), Some(scope)) = (log, WORKER_SCOPE.replace(previous)) {
        for (timestamp_ms, mut details, actions) in scope.panics {
            details.outcome = PanicOutcome::Recovered;
            log.write_panic(timestamp_ms, &details, &actions);
        }
    }
    result.map_err(|_| PANIC_REJECTION)
}

pub(crate) fn worker<T>(
    command: Option<&'static str>,
    task: impl FnOnce() -> T,
) -> Result<T, &'static str> {
    run_worker(LOG.get(), command, task)
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn operation_name(operation: &str) -> Option<&'static str> {
    ACTIONS
        .iter()
        .chain(OTHER_OPERATIONS)
        .copied()
        .find(|name| *name == operation)
}

pub fn setup(identifier: &str) {
    #[cfg(feature = "ui-automation")]
    let fixture = std::env::var_os("DIRLUME_TEST_DIAGNOSTICS_DIR").map(PathBuf::from);
    #[cfg(not(feature = "ui-automation"))]
    let fixture: Option<PathBuf> = None;
    let root =
        fixture.or_else(|| dirs::data_local_dir().map(|root| root.join(identifier).join("logs")));
    let Some(root) = root else { return };
    if LOG
        .set(Diagnostics::new(root.join("diagnostics.jsonl")))
        .is_err()
    {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(log) = LOG.get() {
            log.capture_panic(info);
        }
        previous(info);
    }));
}

pub fn remember_command(message: &tauri::ipc::InvokeMessage<tauri::Wry>) {
    let command = message.command();
    let operation = if command == "operate" {
        let detail = match message.payload() {
            tauri::ipc::InvokeBody::Json(value) => value["operation"]["kind"].as_str(),
            _ => None,
        };
        operation_detail(detail)
    } else {
        command
    };
    if let (Some(log), Some(operation)) = (
        LOG.get(),
        ACTIONS.iter().copied().find(|name| *name == operation),
    ) {
        log.remember(operation);
        #[cfg(windows)]
        trace_webview2_action(operation);
    }
}

#[cfg(windows)]
struct WebView2ActionTrace {
    file: fs::File,
    remaining: usize,
}

#[cfg(windows)]
impl WebView2ActionTrace {
    fn open(path: &Path, limit: usize) -> std::io::Result<Self> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
        writeln!(file, "TimestampMs,HostProcessId,Operation")?;
        Ok(Self {
            file,
            remaining: limit,
        })
    }

    fn record(&mut self, timestamp_ms: u64, process_id: u32, operation: &'static str) {
        if self.remaining > 0 {
            self.remaining -= 1;
            if writeln!(self.file, "{timestamp_ms},{process_id},{operation}").is_err() {
                self.remaining = 0;
            }
        }
    }
}

#[cfg(windows)]
fn trace_webview2_action(operation: &'static str) {
    static TRACE: OnceLock<Option<Mutex<WebView2ActionTrace>>> = OnceLock::new();
    let trace = TRACE.get_or_init(|| {
        let path = PathBuf::from(std::env::var_os("DIRLUME_WEBVIEW2_ACTION_TRACE")?);
        path.is_absolute()
            .then(|| WebView2ActionTrace::open(&path, 10_000).ok())
            .flatten()
            .map(Mutex::new)
    });
    if let Some(trace) = trace {
        if let Ok(mut trace) = trace.lock() {
            trace.record(timestamp(), std::process::id(), operation);
        }
    }
}

fn operation_detail(detail: Option<&str>) -> &'static str {
    match detail {
        Some("open") => "open_file",
        Some("rename") => "rename_item",
        Some("create_file") => "create_file",
        Some("create_folder") => "create_folder",
        Some("recycle") => "recycle_item",
        Some("delete") => "delete_item",
        _ => "operate",
    }
}

pub fn failure(operation: &str, code: FailureCode, os_code: Option<i32>) {
    record_failure(
        operation,
        code,
        os_code.filter(|code| matches!(code, 1..=65535)),
        None,
    );
}

fn record_failure(
    operation: &str,
    code: FailureCode,
    os_code: Option<i32>,
    detail: Option<EntryDetail<'_>>,
) {
    if let (Some(log), Some(operation)) = (LOG.get(), operation_name(operation)) {
        if let Ok(actions) = log.actions.lock() {
            log.write(operation, code, os_code, &actions, detail);
        }
    }
}

pub(crate) fn file_read(
    surface: Option<ReadSurface>,
    cause: ReadCause,
    fallback: Option<ReadCause>,
    recovered: bool,
) {
    let os_code = fallback.and_then(|error| error.os_code).or(cause.os_code);
    let code = if recovered {
        FailureCode::PreviewFallback
    } else if os_code.is_some() {
        FailureCode::OsError
    } else {
        FailureCode::NativeError
    };
    let details = FileReadDetails {
        surface,
        platform: std::env::consts::OS,
        outcome: if recovered {
            ReadOutcome::Recovered
        } else {
            ReadOutcome::Failed
        },
        cause,
        fallback,
    };
    record_failure(
        "read_text",
        code,
        os_code,
        Some(EntryDetail::FileRead(&details)),
    );
}

pub(crate) fn update_check(code: FailureCode, details: &crate::updates::UpdateCheckDetails) {
    record_failure(
        "check_for_update",
        code,
        None,
        Some(EntryDetail::UpdateCheck(details)),
    );
}

#[tauri::command]
pub(crate) async fn record_terminal_debug(terminal: TerminalDebug) {
    if let Some(log) = LOG.get() {
        let entry = TerminalDebugEntry {
            timestamp_ms: terminal.timestamp_ms,
            operation: "terminal",
            code: "debug",
            terminal,
        };
        let _ = tauri::async_runtime::spawn_blocking(move || log.append(&entry)).await;
    }
}

#[tauri::command]
pub(crate) async fn report_diagnostic(
    window: tauri::WebviewWindow,
    operation: String,
    code: FailureCode,
    os_code: Option<i32>,
    detail: Option<String>,
    frontend: Option<FrontendReport>,
    background: Option<BackgroundFailure>,
) {
    let operation = if operation == "operate" {
        operation_detail(detail.as_deref())
    } else {
        &operation
    };
    let os_code = os_code.filter(|code| matches!(code, 1..=65535));
    if let (Some(background), Some(log), Some(operation)) =
        (background, LOG.get(), operation_name(operation))
    {
        let key = BackgroundKey {
            scope: background.scope,
            fingerprint: background.fingerprint,
            operation,
            code,
            os_code,
        };
        let started =
            tauri::async_runtime::spawn_blocking(move || log.background_failure(key, timestamp()))
                .await
                .ok()
                .flatten();
        if let Some(started) = started {
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(BACKGROUND_WINDOW.saturating_sub(started.elapsed())).await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    log.finish_background(key, started)
                })
                .await;
            });
        }
        return;
    }
    let frontend = frontend.map(|report| FrontendDetails::from_report(report, &window));
    record_failure(
        operation,
        code,
        os_code,
        frontend.as_ref().map(EntryDetail::Frontend),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_debug_entries_accept_only_layout_metadata() {
        let mut payload = serde_json::json!({
            "timestampMs": 42, "session": 5, "event": "resize_requested",
            "mode": "expanded", "visible": true, "rows": 12, "columns": 80,
            "cursorRow": 4, "cursorColumn": 8, "viewportRow": 6, "bufferBaseRow": 10,
            "requested": { "rows": 20, "columns": 100 }
        });
        let terminal: TerminalDebug = serde_json::from_value(payload.clone()).unwrap();
        payload["command"] = serde_json::json!("private text");
        assert!(serde_json::from_value::<TerminalDebug>(payload).is_err());
        let directory = tempfile::tempdir().unwrap();
        let log = Diagnostics::new(directory.path().join("diagnostics.jsonl"));
        log.append(&TerminalDebugEntry {
            timestamp_ms: terminal.timestamp_ms,
            operation: "terminal",
            code: "debug",
            terminal,
        })
        .unwrap();
        let entry: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&log.path).unwrap()).unwrap();
        assert_eq!(entry["timestampMs"], 42);
        assert_eq!(entry["code"], "debug");
        assert_eq!(entry["terminal"]["event"], "resize_requested");
        assert_eq!(entry["terminal"]["requested"]["rows"], 20);
        assert!(entry["terminal"].get("command").is_none());
    }

    #[test]
    fn records_only_approved_frontend_details_and_bounded_asset_coordinates() {
        let directory = tempfile::tempdir().unwrap();
        let log = Diagnostics::new(directory.path().join("diagnostics.jsonl"));
        let asset = "index-Ab12cd34.js";
        let allowed = HashSet::from([asset.to_owned()]);
        let actions = VecDeque::from([Action {
            timestamp_ms: 42,
            operation: "open_file",
        }]);
        let invalid = serde_json::json!({"asset": "C:/Users/fixture/private-token.js", "line": 1, "column": 1});
        let mut frames = vec![
            invalid.clone(),
            serde_json::json!({"asset": asset, "line": 0, "column": 2}),
        ];
        frames.extend(
            (1..12).map(|line| serde_json::json!({"asset": asset, "line": line, "column": 2})),
        );
        let report: FrontendReport = serde_json::from_value(serde_json::json!({
            "origin": "window_error", "source": invalid, "frames": frames,
            "exceptionName": "TypeError", "exceptionSummary": "undefinedProperty",
        }))
        .unwrap();
        let details = FrontendDetails::checked(report, Some("main"), &allowed);
        log.write(
            "javascript",
            FailureCode::TypeError,
            None,
            &actions,
            Some(EntryDetail::Frontend(&details)),
        );
        let invalid_report: FrontendReport = serde_json::from_value(serde_json::json!({
            "origin": "unhandled_rejection", "exceptionName": "private-exception-name",
            "exceptionSummary": "private-secret-string https://private.example/x?token=secret#fragment",
        })).unwrap();
        let details = FrontendDetails::checked(invalid_report, None, &allowed);
        log.write(
            "javascript",
            FailureCode::UnhandledRejection,
            None,
            &actions,
            Some(EntryDetail::Frontend(&details)),
        );
        let old_report: FrontendReport = serde_json::from_value(serde_json::json!({
            "origin": "react", "source": null,
        }))
        .unwrap();
        let details = FrontendDetails::checked(old_report, None, &allowed);
        log.write(
            "react_render",
            FailureCode::JavascriptError,
            None,
            &actions,
            Some(EntryDetail::Frontend(&details)),
        );

        let raw = fs::read_to_string(&log.path).unwrap();
        let rows: Vec<serde_json::Value> = raw
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let first = &rows[0]["frontend"];
        assert_eq!(first["exception"]["name"], "TypeError");
        assert_eq!(
            first["exception"]["message"],
            "Cannot read a property of undefined."
        );
        assert_eq!(
            first["frames"].as_array().unwrap().len(),
            FRONTEND_FRAME_LIMIT
        );
        assert_eq!(first["source"], first["frames"][0]);
        assert_eq!(rows[0]["recentActions"][0]["operation"], "open_file");
        assert!(rows[1]["frontend"].get("exception").is_none());
        assert!(rows[2]["frontend"]["source"].is_null());
        assert!(!raw.contains("private-"));
        assert!(raw.lines().all(|line| line.len() < 2048));
    }

    #[test]
    fn records_first_background_failure_and_coalesces_each_signature() {
        let directory = tempfile::tempdir().unwrap();
        let log = Diagnostics::new(directory.path().join("diagnostics.jsonl"));
        let entries = || {
            fs::read_to_string(&log.path)
                .unwrap()
                .lines()
                .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
                .collect::<Vec<_>>()
        };
        let first = BackgroundKey {
            scope: 1,
            fingerprint: 12,
            operation: "list_server",
            code: FailureCode::NativeError,
            os_code: None,
        };
        log.remember("list_server");
        let first_window = log.background_failure(first, 10_000).unwrap();
        assert_eq!(entries()[0]["background"]["count"], 1);
        assert!(log.background_failure(first, 20_000).is_none());
        assert!(log.background_failure(first, 40_000).is_none());
        assert_eq!(entries().len(), 1);

        let other_location = BackgroundKey { scope: 2, ..first };
        let other_error = BackgroundKey {
            fingerprint: 13,
            ..first
        };
        let location_window = log.background_failure(other_location, 15_000).unwrap();
        let error_window = log.background_failure(other_error, 25_000).unwrap();
        assert!(log.background_failure(other_location, 25_000).is_none());
        log.finish_background(first, first_window);
        log.finish_background(other_location, location_window);
        log.finish_background(other_error, error_window);
        let entries = entries();
        assert_eq!(entries.len(), 5);
        assert_eq!(
            entries[3]["background"],
            serde_json::json!({
                "scope": 1, "fingerprint": 12, "count": 3, "summary": true,
                "firstTimestampMs": 10_000, "lastTimestampMs": 40_000,
            })
        );
        assert_eq!(entries[3]["recentActions"][0]["operation"], "list_server");
        assert_eq!(entries[4]["background"]["scope"], 2);
        assert_eq!(entries[4]["background"]["count"], 2);
    }

    #[test]
    fn rotates_complete_entries_and_keeps_three_readable_archives() {
        let directory = tempfile::tempdir().unwrap();
        let log = Diagnostics {
            rotate_at: 80,
            ..Diagnostics::new(directory.path().join("diagnostics.jsonl"))
        };
        fs::write(&log.path, b"{\"legacy\":true}\n").unwrap();
        log.write(
            "list_ftp",
            FailureCode::NativeError,
            Some(1),
            &VecDeque::new(),
            None,
        );
        let mut first_archive = fs::File::open(log.archive_path(1)).unwrap();
        let length = first_archive.metadata().unwrap().len();
        for code in 2..=6 {
            log.write(
                "list_ftp",
                FailureCode::NativeError,
                Some(code),
                &VecDeque::new(),
                None,
            );
        }
        assert_eq!(log.archives(), [1, 2, 3]);
        assert!(!log.archive_path(4).exists());
        for slot in 0..=ARCHIVE_COUNT {
            let path = if slot == 0 {
                log.path.clone()
            } else {
                log.archive_path(slot)
            };
            let raw = fs::read_to_string(path).unwrap();
            assert!(raw.ends_with('\n'));
            let entry = serde_json::from_str::<serde_json::Value>(&raw).unwrap();
            assert_eq!(entry["osCode"], 6 - slot);
        }
        let retained = read_entries(&mut first_archive, length, None).unwrap();
        assert_eq!(
            retained.entries[0].text.as_deref(),
            Some("{\"legacy\":true}")
        );
        log.clear().unwrap();
        assert_eq!(log.path.metadata().unwrap().len(), 0);
        assert_eq!(log.archives(), [1, 2, 3]);
    }

    #[test]
    fn reads_diagnostic_log_backwards_in_bounded_pages() {
        let mut file = tempfile::tempfile().unwrap();
        for index in 0..121 {
            writeln!(file, "record-{index}").unwrap();
        }
        write!(file, "partial-record").unwrap();
        let length = file.metadata().unwrap().len();
        let latest = read_entries(&mut file, length, None).unwrap();
        assert_eq!(latest.entries.len(), 100);
        assert_eq!(latest.entries[0].text.as_deref(), Some("partial-record"));
        assert_eq!(latest.entries[99].text.as_deref(), Some("record-22"));
        let older = read_entries(&mut file, length, latest.older).unwrap();
        assert_eq!(older.entries.len(), 22);
        assert_eq!(older.entries[0].text.as_deref(), Some("record-21"));
        assert_eq!(older.entries[21].text.as_deref(), Some("record-0"));
        assert!(older.older.is_none());
    }

    #[test]
    fn skips_the_rest_of_a_large_malformed_record() {
        use std::io::{Seek, SeekFrom};

        let mut file = tempfile::tempfile().unwrap();
        writeln!(file, "first-record").unwrap();
        file.seek(SeekFrom::Start(768 * 1024)).unwrap();
        writeln!(file, "\nlatest-record").unwrap();
        let length = file.metadata().unwrap().len();
        let latest = read_entries(&mut file, length, None).unwrap();
        assert_eq!(latest.entries[0].text.as_deref(), Some("latest-record"));
        let oversized = read_entries(&mut file, length, latest.older).unwrap();
        assert_eq!(oversized.entries.len(), 1);
        assert!(oversized.entries[0].text.is_none());
        let older = read_entries(&mut file, length, oversized.older).unwrap();
        assert_eq!(older.entries.len(), 1);
        assert_eq!(older.entries[0].text.as_deref(), Some("first-record"));
        assert!(older.older.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn webview2_action_trace_keeps_only_bounded_action_metadata() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("actions.csv");
        let mut trace = WebView2ActionTrace::open(&path, 2).unwrap();
        trace.record(1000, 123, "list_directory");
        trace.record(1100, 123, "read_text");
        trace.record(1200, 123, "file_icons");
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "TimestampMs,HostProcessId,Operation\n1000,123,list_directory\n1100,123,read_text\n"
        );
        assert!(WebView2ActionTrace::open(&path, 2).is_err());
    }

    #[test]
    fn panic_reports_are_bounded_and_distinguish_recovered_workers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("diagnostics.jsonl");
        let log = std::sync::Arc::new(Diagnostics::new(path.clone()));
        let thread = std::thread::current().id();
        let previous = std::sync::Arc::new(panic::take_hook());
        let other_hook = previous.clone();
        let hook_log = log.clone();
        panic::set_hook(Box::new(move |info| {
            if std::thread::current().id() == thread {
                hook_log.capture_panic(info);
            } else {
                other_hook(info);
            }
        }));

        let line = std::cell::Cell::new(0);
        let recovered = run_worker::<()>(Some(&log), Some("read_text"), || {
            line.set(line!() + 1);
            panic!("private fixture payload")
        });
        let other_log = log.clone();
        let other = std::thread::spawn(move || other_log.remember("list_ftp")).join();
        let unscoped_worker =
            run_worker::<()>(Some(&log), None, || panic!("unrelated fixture payload"));
        let history_guard = log.actions.lock().unwrap();
        let unknown = panic::catch_unwind(|| panic!("C:\\private\\fixture.txt"));
        drop(history_guard);
        panic::set_hook(Box::new(move |info| previous(info)));

        assert_eq!(recovered, Err(PANIC_REJECTION));
        assert!(other.is_ok());
        assert_eq!(unscoped_worker, Err(PANIC_REJECTION));
        assert!(unknown.is_err());
        let raw = fs::read_to_string(path).unwrap();
        assert!(!raw.contains("payload") && !raw.contains("private") && !raw.contains("backtrace"));
        let entries: Vec<serde_json::Value> = raw
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(entries.len(), 3);
        let first = &entries[0];
        assert_eq!(first["operation"], "native_runtime");
        assert_eq!(first["code"], "panic");
        assert_eq!(first["recentActions"], serde_json::json!([]));
        assert_eq!(first["panic"]["build"], crate::BUILD_VERSION);
        assert_eq!(first["panic"]["platform"], std::env::consts::OS);
        assert_eq!(first["panic"]["architecture"], std::env::consts::ARCH);
        assert_eq!(
            first["panic"]["source"]["path"],
            "src-tauri/src/diagnostics.rs"
        );
        assert_eq!(first["panic"]["source"]["line"], line.get());
        assert_eq!(first["panic"]["source"].as_object().unwrap().len(), 2);
        assert_eq!(first["panic"]["subsystem"], "desktop_worker");
        assert_eq!(first["panic"]["command"], "read_text");
        assert_eq!(first["panic"]["outcome"], "recovered");
        assert_eq!(entries[1]["recentActions"][0]["operation"], "list_ftp");
        assert!(entries[1]["panic"]["command"].is_null());
        assert_eq!(entries[2]["recentActions"], serde_json::json!([]));
        assert_eq!(entries[2]["panic"]["outcome"], "unknown");
        assert!(entries[2]["panic"]["subsystem"].is_null());
        assert!(entries[2]["panic"]["command"].is_null());
        assert!(panic_source("/home/build/other/src/diagnostics.rs", 1).is_none());
        assert!(panic_source("src/../src/diagnostics.rs", 1).is_none());
        assert!(panic_source(&"x".repeat(513), 1).is_none());
        assert!(panic_source("src/diagnostics.rs", 0).is_none());
    }

    #[test]
    fn retains_recent_actions_in_order_and_writes_only_for_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("diagnostics.jsonl");
        let log = Diagnostics::new(path.clone());
        log.remember("connect_ftp");
        for _ in 0..HISTORY_SIZE - 1 {
            log.remember("list_directory");
        }
        log.remember("save_text");
        assert!(!path.exists());
        log.write(
            "save_text",
            FailureCode::OsError,
            Some(5),
            &log.actions.lock().unwrap(),
            None,
        );
        let restarted = Diagnostics::new(path.clone());
        restarted.write(
            "javascript",
            FailureCode::TypeError,
            None,
            &VecDeque::new(),
            None,
        );
        let file = fs::read_to_string(path).unwrap();
        let entries: Vec<serde_json::Value> = file
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let actions = entries[0]["recentActions"].as_array().unwrap();
        assert_eq!(actions.len(), HISTORY_SIZE);
        assert_eq!(actions[0]["operation"], "list_directory");
        assert_eq!(actions[HISTORY_SIZE - 1]["operation"], "save_text");
        assert_eq!(entries[0]["osCode"], 5);
        assert_eq!(entries[1]["recentActions"], serde_json::json!([]));
        assert_eq!(operation_name("password123"), None);
    }
}
