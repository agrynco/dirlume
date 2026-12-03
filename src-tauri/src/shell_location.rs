use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use std::{env, ffi::OsString, path::PathBuf, sync::Mutex};
use tauri::State;

#[derive(Deserialize, Serialize)]
pub(crate) struct ShellLocation {
    directory: String,
    selected: Option<String>,
}

fn requested(arguments: impl IntoIterator<Item = OsString>) -> Option<ShellLocation> {
    let mut arguments = arguments.into_iter().skip(1);
    arguments.find(|argument| argument == "--reveal-path")?;
    let path = PathBuf::from(arguments.next()?);
    if !path.is_absolute() {
        return None;
    }
    let metadata = path.metadata().ok()?;
    if metadata.is_dir() {
        Some(ShellLocation {
            directory: path.to_str()?.to_owned(),
            selected: None,
        })
    } else if metadata.is_file() {
        Some(ShellLocation {
            directory: path.parent()?.to_str()?.to_owned(),
            selected: Some(path.file_name()?.to_str()?.to_owned()),
        })
    } else {
        None
    }
}

pub(crate) fn legacy_folder(arguments: impl IntoIterator<Item = String>) -> Option<String> {
    let encoded = arguments
        .into_iter()
        .find_map(|argument| argument.strip_prefix("--open-folder=").map(str::to_owned))?;
    let path = String::from_utf8(URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()?;
    crate::local::absolute(&path).ok()?;
    Some(path)
}

pub(crate) struct PendingShellLocation(Mutex<Option<ShellLocation>>);

impl PendingShellLocation {
    pub(crate) fn from_launch() -> Self {
        Self(Mutex::new(requested(env::args_os())))
    }
}

#[tauri::command]
pub(crate) fn take_shell_location(
    pending: State<'_, PendingShellLocation>,
) -> Option<ShellLocation> {
    pending.0.lock().ok()?.take()
}

#[cfg(any(target_os = "linux", windows))]
fn is_installed() -> bool {
    if env::args_os().any(|arg| arg == "--updater-fixture") {
        return false;
    }
    #[cfg(windows)]
    {
        !crate::windows_elevation::is_elevated()
            && crate::portable::root().is_none()
            && env::current_exe().is_ok_and(|path| path.with_file_name("uninstall.exe").is_file())
    }
    #[cfg(target_os = "linux")]
    {
        env::var_os("APPIMAGE").is_none()
            && env::current_exe().is_ok_and(|path| path == std::path::Path::new("/usr/bin/dirlume"))
    }
}

#[cfg(any(target_os = "linux", windows))]
mod handoff {
    use super::*;
    use std::{
        fs::{self, File, OpenOptions, TryLockError},
        io::{self, Read},
        path::Path,
        time::{Duration, Instant},
    };
    use tauri::{Emitter, Manager};

    pub(crate) enum ShellLaunch {
        Continue(Option<ShellHandoff>),
        Delivered,
    }

    pub(crate) struct ShellHandoff {
        directory: PathBuf,
        lock: File,
        owner: bool,
    }

    impl ShellHandoff {
        pub(crate) fn prepare(identifier: &str, pending: &PendingShellLocation) -> ShellLaunch {
            if !is_installed() {
                return ShellLaunch::Continue(None);
            }
            match Self::connect(identifier, pending) {
                Ok(Some(handoff)) => ShellLaunch::Continue(Some(handoff)),
                Ok(None) => ShellLaunch::Delivered,
                Err(_) => ShellLaunch::Continue(None),
            }
        }

        fn connect(identifier: &str, pending: &PendingShellLocation) -> io::Result<Option<Self>> {
            let directory = dirs::runtime_dir()
                .or_else(dirs::data_local_dir)
                .ok_or_else(|| io::Error::other("No user data directory"))?
                .join(identifier)
                .join("shell-location");
            let mut handoff = Self::open(directory)?;
            if !handoff.claim()? {
                let target = pending.0.lock().ok();
                let legacy = legacy_folder(env::args()).map(|directory| ShellLocation {
                    directory,
                    selected: None,
                });
                let target = target
                    .as_ref()
                    .and_then(|guard| guard.as_ref())
                    .or(legacy.as_ref());
                if let Some(target) = target {
                    if handoff.deliver(target)? {
                        return Ok(None);
                    }
                }
            }
            Ok(Some(handoff))
        }

        fn open(directory: PathBuf) -> io::Result<Self> {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(target_os = "linux")]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(&directory)?;
            let lock = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(directory.join("owner.lock"))?;
            Ok(Self {
                directory,
                lock,
                owner: false,
            })
        }

        fn claim(&mut self) -> io::Result<bool> {
            if !self.owner {
                match self.lock.try_lock() {
                    Ok(()) => {
                        self.owner = true;
                        #[cfg(windows)]
                        let _ = fs::write(
                            self.directory.join("owner.pid"),
                            std::process::id().to_string(),
                        );
                    }
                    Err(TryLockError::WouldBlock) => {}
                    Err(TryLockError::Error(error)) => return Err(error),
                }
            }
            Ok(self.owner)
        }

        fn enqueue(&self, target: &ShellLocation) -> io::Result<PathBuf> {
            let mut staged = tempfile::Builder::new()
                .prefix("reveal-")
                .tempfile_in(&self.directory)?;
            serde_json::to_writer(&mut staged, target)?;
            let request = staged.path().with_extension("json");
            staged.persist_noclobber(&request)?;
            Ok(request)
        }

        fn deliver(&mut self, target: &ShellLocation) -> io::Result<bool> {
            #[cfg(windows)]
            if let Some(owner) = fs::read_to_string(self.directory.join("owner.pid"))
                .ok()
                .and_then(|pid| pid.parse::<u32>().ok())
            {
                // Explorer's new process hands its foreground activation to the open window.
                let _ = unsafe {
                    windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(owner)
                };
            }
            let request = self.enqueue(target)?;
            let end = Instant::now() + Duration::from_secs(2);
            while Instant::now() < end {
                std::thread::sleep(Duration::from_millis(40));
                if !request.exists() {
                    return Ok(true);
                }
                if self.claim()? {
                    break;
                }
            }
            // The owner exited or did not respond. Removing our request lets this launch open it itself.
            match fs::remove_file(request) {
                Ok(()) => Ok(false),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
                Err(error) => Err(error),
            }
        }

        fn receive(&self) -> Option<ShellLocation> {
            let mut requests = fs::read_dir(&self.directory)
                .ok()?
                .flatten()
                .filter_map(|entry| {
                    let path = entry.path();
                    (entry.file_name().to_string_lossy().starts_with("reveal-")
                        && path.extension().is_some_and(|ext| ext == "json"))
                    .then_some((
                        entry.metadata().and_then(|details| details.modified()).ok(),
                        path,
                    ))
                })
                .collect::<Vec<_>>();
            requests.sort_unstable();
            let mut target = None;
            for (_, request) in requests {
                let message = File::open(&request)
                    .ok()
                    .and_then(|file| {
                        serde_json::from_reader::<_, ShellLocation>(file.take(256 * 1024)).ok()
                    })
                    .filter(|location| {
                        Path::new(&location.directory).is_absolute()
                            && location
                                .selected
                                .as_deref()
                                .is_none_or(|name| crate::local::name_component(name).is_ok())
                    });
                if fs::remove_file(request).is_ok() && message.is_some() {
                    target = message;
                }
            }
            target
        }

        pub(crate) fn start(mut self, app: tauri::AppHandle) {
            tauri::async_runtime::spawn(async move {
                loop {
                    if self.claim().unwrap_or(false) {
                        if let Some(target) = self.receive() {
                            if let Ok(mut pending) = app.state::<PendingShellLocation>().0.lock() {
                                *pending = Some(target);
                            }
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.unminimize();
                                let _ = window.show();
                                let _ = window.set_focus();
                                let _ = window.emit("dirlume:shell-location", ());
                            }
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
            });
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_receiver_claims_requests_and_another_process_can_take_over() {
            let temporary = tempfile::tempdir().unwrap();
            let directory = temporary.path().join("private");
            let mut first = ShellHandoff::open(directory.clone()).unwrap();
            let mut second = ShellHandoff::open(directory).unwrap();
            assert!(first.claim().unwrap());
            assert!(!second.claim().unwrap());
            let file = ShellLocation {
                directory: temporary.path().to_str().unwrap().to_owned(),
                selected: Some("Текст.zip".into()),
            };
            let request = second.enqueue(&file).unwrap();
            assert!(request.is_file());
            let target = first.receive().unwrap();
            assert_eq!(target.directory, file.directory);
            assert_eq!(target.selected, file.selected);
            assert!(!request.exists());
            drop(first);
            assert!(second.claim().unwrap());
        }
    }
}

#[cfg(any(target_os = "linux", windows))]
pub(crate) use handoff::{ShellHandoff, ShellLaunch};

#[cfg(test)]
mod tests {
    use super::*;

    fn from_path(path: &std::path::Path) -> Option<ShellLocation> {
        requested([
            "dirlume".into(),
            "--reveal-path".into(),
            path.as_os_str().to_owned(),
        ])
    }

    #[test]
    fn opens_a_folder_and_selects_a_file_inside_it() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path().join("Дані with spaces");
        std::fs::create_dir(&folder).unwrap();
        let direct = from_path(&folder).unwrap();
        assert_eq!(direct.directory, folder.to_str().unwrap());
        assert_eq!(direct.selected, None);
        for name in ["Текст with spaces.txt", "Архів with spaces.zip"] {
            let file = folder.join(name);
            std::fs::write(&file, []).unwrap();
            let target = from_path(&file).unwrap();
            assert_eq!(target.directory, folder.to_str().unwrap());
            assert_eq!(target.selected.as_deref(), Some(name));
        }
    }

    #[test]
    fn ignores_missing_relative_and_non_path_arguments() {
        assert!(from_path(std::path::Path::new("somewhere.txt")).is_none());
        assert!(from_path(std::path::Path::new("--other-flag")).is_none());
        assert!(requested(["dirlume".into(), "--reveal-path".into()]).is_none());
        let temporary = tempfile::tempdir().unwrap();
        assert!(from_path(&temporary.path().join("missing.txt")).is_none());
    }
}
