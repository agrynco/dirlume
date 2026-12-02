use std::{io, path::Path};

use serde::Serialize;

/// Space on the volume that contains a folder, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DiskSpace {
    /// Bytes the current user can still write, which respects quotas.
    pub available: u64,
    pub total: u64,
}

#[derive(Serialize)]
pub struct VolumeSpace {
    #[serde(flatten)]
    space: DiskSpace,
    used: Option<u64>,
}

#[cfg(windows)]
pub fn volume(path: &Path, root: &Path) -> io::Result<VolumeSpace> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Storage::FileSystem::DISK_SPACE_INFORMATION,
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    };

    // Resolve this API at runtime so older Windows builds can still use the basic query.
    type QueryVolume = unsafe extern "system" fn(*const u16, *mut DISK_SPACE_INFORMATION) -> i32;
    // SAFETY: kernel32 is loaded in this process and the symbol name is NUL-terminated.
    let address = unsafe {
        let kernel = GetModuleHandleW(windows_sys::w!("kernel32.dll"));
        (!kernel.is_null())
            .then(|| GetProcAddress(kernel, c"GetDiskSpaceInformationW".as_ptr().cast()))
            .flatten()
    };
    if let Some(address) = address {
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut details = DISK_SPACE_INFORMATION::default();
        // SAFETY: The exported function has the QueryVolume signature and both arguments are valid.
        let result = unsafe {
            std::mem::transmute::<unsafe extern "system" fn() -> isize, QueryVolume>(address)(
                wide.as_ptr(),
                &mut details,
            )
        };
        if result == 0 && details.BytesPerSector > 0 && details.SectorsPerAllocationUnit > 0 {
            let unit =
                u64::from(details.BytesPerSector) * u64::from(details.SectorsPerAllocationUnit);
            return Ok(VolumeSpace {
                space: DiskSpace {
                    available: details.CallerAvailableAllocationUnits.saturating_mul(unit),
                    total: details.ActualTotalAllocationUnits.saturating_mul(unit),
                },
                used: Some(details.UsedAllocationUnits.saturating_mul(unit)),
            });
        }
    }
    query(path).map(|space| VolumeSpace { space, used: None })
}

#[cfg(windows)]
pub fn query(path: &Path) -> io::Result<DiskSpace> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    if wide[..wide.len() - 1].contains(&0) {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    let mut available = 0u64;
    let mut total = 0u64;
    // SAFETY: `wide` is NUL-terminated and both output pointers refer to live u64 values.
    let succeeded = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            &mut total,
            std::ptr::null_mut(),
        )
    };
    if succeeded == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(DiskSpace { available, total })
}

#[cfg(unix)]
pub fn query(path: &Path) -> io::Result<DiskSpace> {
    volume(path, path).map(|capacity| capacity.space)
}

#[cfg(unix)]
pub fn volume(path: &Path, _root: &Path) -> io::Result<VolumeSpace> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    let path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: statvfs is plain old data, so an all-zero value is valid before the call fills it.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is NUL-terminated and `stat` is a valid output location.
    if unsafe { libc::statvfs(path.as_ptr(), &mut stat) } != 0 {
        return Err(io::Error::last_os_error());
    }
    fn bytes(blocks: impl Into<u64>, fragment: impl Into<u64>) -> u64 {
        blocks.into().saturating_mul(fragment.into())
    }

    Ok(VolumeSpace {
        space: DiskSpace {
            available: bytes(stat.f_bavail, stat.f_frsize),
            total: bytes(stat.f_blocks, stat.f_frsize),
        },
        used: Some(bytes(
            stat.f_blocks.saturating_sub(stat.f_bfree),
            stat.f_frsize,
        )),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_the_volume_of_an_existing_folder() {
        let folder = tempfile::tempdir().unwrap();
        let space = query(folder.path()).unwrap();
        assert!(space.total > 0);
        assert!(space.available <= space.total);
    }

    #[test]
    fn rejects_a_missing_folder() {
        let folder = tempfile::tempdir().unwrap();
        assert!(query(&folder.path().join("missing")).is_err());
    }

    #[test]
    fn volume_capacity_reports_independent_usage_when_supported() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().ancestors().last().unwrap();
        let capacity = volume(folder.path(), root).unwrap();
        assert!(capacity.space.total > 0);
        assert!(capacity.space.available <= capacity.space.total);
        #[cfg(unix)]
        assert!(capacity.used.is_some());
        if let Some(used) = capacity.used {
            assert!(used <= capacity.space.total);
        }
    }
}
