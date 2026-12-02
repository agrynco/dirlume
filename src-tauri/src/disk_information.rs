use crate::{desktop, local};
use serde::Serialize;
use std::{fs, io, io::Read, path::Path};

const README_LIMIT: usize = 16 * 1024;
const README_NAMES: [&str; 4] = ["README.md", "readme.md", "README.txt", "readme.txt"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SystemInformation {
    computer: Option<String>,
    user: Option<String>,
    elevated: bool,
    memory_total: Option<u64>,
    memory_available: Option<u64>,
    memory_installed: Option<u64>,
    commit_used: Option<u64>,
    commit_limit: Option<u64>,
}

#[tauri::command]
pub(crate) async fn disk_system_information() -> Result<SystemInformation, String> {
    desktop::blocking(|| {
        let physical = sysinfo::System::new().ok().and_then(|mut system| {
            system.refresh_memory();
            let total = system.total_memory();
            (total != 0).then(|| (total, system.available_memory()))
        });
        let additional = platform::memory();
        Ok(SystemInformation {
            computer: crate::protocol::computer_name(),
            user: platform::username(),
            elevated: platform::elevated(),
            memory_total: physical.map(|(total, _)| total),
            memory_available: physical.map(|(_, available)| available),
            memory_installed: additional.installed,
            commit_used: additional.commit_used,
            commit_limit: additional.commit_limit,
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum FolderReadme {
    Missing,
    Unreadable {
        name: String,
    },
    Preview {
        name: String,
        text: String,
        truncated: bool,
    },
}

#[tauri::command]
pub(crate) async fn disk_folder_readme(path: String) -> Result<FolderReadme, String> {
    desktop::blocking(move || {
        let directory = local::absolute(&path).map_err(|error| error.to_string())?;
        Ok(folder_readme(directory))
    })
    .await
}

fn read_preview(path: &Path) -> Result<(String, bool), String> {
    let mut bytes = Vec::with_capacity(README_LIMIT + 1);
    desktop::open_regular_file(path)?
        .take((README_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    let truncated = bytes.len() > README_LIMIT;
    if truncated {
        bytes.truncate(README_LIMIT);
        if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
            let end = bytes.len();
            let tail = [bytes[end - 2], bytes[end - 1]];
            let last = if bytes[0] == 0xff {
                u16::from_le_bytes(tail)
            } else {
                u16::from_be_bytes(tail)
            };
            if (0xd800..=0xdbff).contains(&last) {
                bytes.truncate(end - 2);
            }
        } else if let Err(error) = std::str::from_utf8(&bytes) {
            if error.error_len().is_none() {
                bytes.truncate(error.valid_up_to());
            }
        }
    }
    desktop::decode_text(io::Cursor::new(bytes)).map(|document| (document.text, truncated))
}

fn folder_readme(directory: &Path) -> FolderReadme {
    let mut unreadable = None;
    for name in README_NAMES {
        let path = directory.join(name);
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => {}
            Ok(_) => {
                if let Ok((text, truncated)) = read_preview(&path) {
                    return FolderReadme::Preview {
                        name: name.to_owned(),
                        text,
                        truncated,
                    };
                }
            }
        }
        unreadable.get_or_insert(name);
    }
    if let Some(name) = unreadable {
        FolderReadme::Unreadable {
            name: name.to_owned(),
        }
    } else {
        FolderReadme::Missing
    }
}

#[derive(Default)]
struct AdditionalMemory {
    installed: Option<u64>,
    commit_used: Option<u64>,
    commit_limit: Option<u64>,
}

#[cfg(windows)]
mod platform {
    use super::AdditionalMemory;
    use windows_sys::Win32::System::{
        ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION},
        SystemInformation::GetPhysicallyInstalledSystemMemory,
        WindowsProgramming::GetUserNameW,
    };

    pub(super) fn username() -> Option<String> {
        let mut name = [0u16; 257];
        let mut size = name.len() as u32;
        // SAFETY: the output buffer can hold the number of UTF-16 characters provided.
        let found = unsafe { GetUserNameW(name.as_mut_ptr(), &mut size) };
        (found != 0 && size > 1 && size as usize <= name.len())
            .then(|| String::from_utf16_lossy(&name[..size as usize - 1]))
    }

    pub(super) fn elevated() -> bool {
        crate::windows_elevation::is_elevated()
    }

    pub(super) fn memory() -> AdditionalMemory {
        let mut kib = 0;
        let mut info = PERFORMANCE_INFORMATION::default();
        let size = std::mem::size_of_val(&info) as u32;
        // SAFETY: both calls write to live values of the specified sizes.
        let installed = unsafe { GetPhysicallyInstalledSystemMemory(&mut kib) } != 0;
        let commits = unsafe { GetPerformanceInfo(&mut info, size) } != 0;
        let bytes = |pages: usize| (pages as u64).checked_mul(info.PageSize as u64);
        AdditionalMemory {
            installed: kib.checked_mul(1024).filter(|_| installed),
            commit_used: commits.then(|| bytes(info.CommitTotal)).flatten(),
            commit_limit: commits.then(|| bytes(info.CommitLimit)).flatten(),
        }
    }
}

#[cfg(unix)]
mod platform {
    use super::AdditionalMemory;
    use std::{ffi::CStr, mem::MaybeUninit, ptr};

    pub(super) fn username() -> Option<String> {
        let mut record = MaybeUninit::<libc::passwd>::uninit();
        let mut buffer = vec![0u8; 16 * 1024];
        let mut result = ptr::null_mut();
        // SAFETY: getpwuid_r initializes the record when it returns a non-null result;
        // the name points into the caller-owned buffer.
        let status = unsafe {
            libc::getpwuid_r(
                libc::geteuid(),
                record.as_mut_ptr(),
                buffer.as_mut_ptr().cast(),
                buffer.len(),
                &mut result,
            )
        };
        if status != 0 || result.is_null() {
            return None;
        }
        let name = unsafe { CStr::from_ptr((*result).pw_name) };
        (!name.is_empty()).then(|| name.to_string_lossy().into_owned())
    }

    pub(super) fn elevated() -> bool {
        // SAFETY: geteuid has no input and returns the effective Unix identity.
        unsafe { libc::geteuid() == 0 }
    }

    #[cfg(target_os = "linux")]
    pub(super) fn memory() -> AdditionalMemory {
        let usage = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let bytes = |field: &str| {
            let value = usage.lines().find_map(|line| line.strip_prefix(field))?;
            let mut items = value.split_ascii_whitespace();
            let number = items.next()?.parse::<u64>().ok()?;
            (items.next()? == "kB")
                .then(|| number.checked_mul(1024))
                .flatten()
        };
        AdditionalMemory {
            installed: None,
            commit_used: bytes("Committed_AS:"),
            commit_limit: bytes("CommitLimit:"),
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub(super) fn memory() -> AdditionalMemory {
        AdditionalMemory::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_readme_is_optional_and_bounded_without_splitting_utf8() {
        let directory = tempfile::tempdir().unwrap();
        assert!(matches!(
            folder_readme(directory.path()),
            FolderReadme::Missing
        ));
        let text = "a".repeat(README_LIMIT - 1) + "é remaining text";
        fs::write(directory.path().join("README.md"), text).unwrap();
        match folder_readme(directory.path()) {
            FolderReadme::Preview {
                name,
                text,
                truncated,
            } => {
                assert_eq!(name, "README.md");
                assert_eq!(text.len(), README_LIMIT - 1);
                assert!(truncated);
            }
            _ => panic!("expected a bounded README preview"),
        }
    }
}
