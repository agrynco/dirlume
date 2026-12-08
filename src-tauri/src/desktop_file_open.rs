use std::{io, path::Path};

pub(super) fn open(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    if path.extension().is_some_and(|extension| {
        ["exe", "com", "bat", "cmd"]
            .iter()
            .any(|kind| extension.eq_ignore_ascii_case(kind))
    }) {
        return launch_windows(path, containing_folder(path)?);
    }

    #[cfg(target_os = "linux")]
    if crate::local::can_execute_file(path) && has_executable_header(path) {
        let mut child = std::process::Command::new(path)
            .current_dir(containing_folder(path)?)
            .spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }

    open::that(path)
}

#[cfg(any(windows, target_os = "linux"))]
fn containing_folder(path: &Path) -> io::Result<&Path> {
    path.parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing containing folder."))
}

#[cfg(windows)]
fn launch_windows(path: &Path, directory: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::UI::{
            Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW},
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    };

    let file: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let folder: Vec<u16> = directory.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut launch = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        lpFile: PCWSTR(file.as_ptr()),
        lpDirectory: PCWSTR(folder.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // Both UTF-16 paths remain alive for the synchronous shell call.
    unsafe { ShellExecuteExW(&mut launch) }.map_err(io::Error::other)
}

#[cfg(target_os = "linux")]
fn has_executable_header(path: &Path) -> bool {
    use std::{fs::File, io::Read};

    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut header = [0; 4];
    file.read_exact(&mut header).is_ok() && (header == *b"\x7fELF" || header.starts_with(b"#!"))
}
