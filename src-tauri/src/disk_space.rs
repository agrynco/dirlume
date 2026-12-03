use std::io;
#[cfg(any(windows, feature = "desktop", test))]
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Space on the volume that contains a folder, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub struct DiskSpace {
    /// Bytes the current user can still write, which respects quotas.
    pub available: u64,
    pub total: u64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct VolumeSpace {
    #[serde(flatten)]
    space: DiskSpace,
    used: Option<u64>,
}

impl VolumeSpace {
    pub(crate) fn from_bytes(total: u64, available: u64, used: Option<u64>) -> Self {
        Self {
            space: DiskSpace { total, available },
            used,
        }
    }

    #[cfg(any(unix, feature = "desktop"))]
    pub(crate) fn from_blocks(
        total: impl Into<u64>,
        free: impl Into<u64>,
        available: impl Into<u64>,
        unit: impl Into<u64>,
    ) -> Self {
        let (total, free, available, unit) =
            (total.into(), free.into(), available.into(), unit.into());
        Self::from_bytes(
            total.saturating_mul(unit),
            available.saturating_mul(unit),
            Some(total.saturating_sub(free).saturating_mul(unit)),
        )
    }
}

#[cfg(windows)]
pub(crate) fn opened_volume(directory: &std::fs::File) -> io::Result<VolumeSpace> {
    use std::{
        ffi::OsString,
        os::windows::{ffi::OsStringExt, io::AsRawHandle},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, GetVolumePathNameW, VOLUME_NAME_DOS,
    };

    let mut path = vec![0u16; 32_768];
    // SAFETY: the directory handle and path buffer are live, and the returned length is checked.
    let length = unsafe {
        GetFinalPathNameByHandleW(
            directory.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            VOLUME_NAME_DOS,
        )
    } as usize;
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length >= path.len() {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    let mut root = vec![0u16; path.len()];
    // SAFETY: GetFinalPathNameByHandleW NUL-terminated the path and root is a live output buffer.
    let found =
        unsafe { GetVolumePathNameW(path.as_ptr(), root.as_mut_ptr(), root.len() as u32) } != 0;
    let path = OsString::from_wide(&path[..length]);
    let path = Path::new(&path);
    if found {
        let end = root
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(root.len());
        volume(path, Path::new(&OsString::from_wide(&root[..end])))
    } else {
        volume(path, path)
    }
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
            return Ok(VolumeSpace::from_bytes(
                details.ActualTotalAllocationUnits.saturating_mul(unit),
                details.CallerAvailableAllocationUnits.saturating_mul(unit),
                Some(details.UsedAllocationUnits.saturating_mul(unit)),
            ));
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

#[cfg(all(unix, any(feature = "desktop", test)))]
pub fn query(path: &Path) -> io::Result<DiskSpace> {
    volume(path, path).map(|capacity| capacity.space)
}

#[cfg(all(unix, any(feature = "desktop", test)))]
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
    Ok(unix_volume(stat))
}

#[cfg(unix)]
pub(crate) fn opened_volume(directory: &std::fs::File) -> io::Result<VolumeSpace> {
    use std::os::fd::AsRawFd;
    // SAFETY: the directory descriptor and statvfs output buffer are valid for the call.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatvfs(directory.as_raw_fd(), &mut stat) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unix_volume(stat))
}

#[cfg(unix)]
fn unix_volume(stat: libc::statvfs) -> VolumeSpace {
    VolumeSpace::from_blocks(stat.f_blocks, stat.f_bfree, stat.f_bavail, stat.f_frsize)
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
