use std::{
    ffi::{CStr, OsStr},
    io, mem,
    os::unix::ffi::OsStrExt,
    path::PathBuf,
    ptr,
    time::Duration,
};

use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::TCFType,
    dictionary::{CFMutableDictionary, CFMutableDictionaryRef},
    string::{CFString, CFStringRef},
    url::{CFURLCreateWithString, CFURLRef, CFURL},
};
use percent_encoding::percent_decode_str;
use url::Url;

use super::Credentials;

// NetFS can return either a positive errno or a negative OSStatus.
const ACCOUNT_RESTRICTED: i32 = -5999;
const GUEST_NOT_SUPPORTED: i32 = -6004;
const USER_CANCELLED: i32 = -128;

#[link(name = "NetFS", kind = "framework")]
unsafe extern "C" {
    fn NetFSMountURLSync(
        url: CFURLRef,
        mount_path: CFURLRef,
        user: CFStringRef,
        password: CFStringRef,
        open_options: CFMutableDictionaryRef,
        mount_options: CFMutableDictionaryRef,
        mount_points: *mut CFArrayRef,
    ) -> i32;
}

pub(super) fn list_shares(url: &Url, credentials: Option<&Credentials>) -> io::Result<Vec<String>> {
    let host = url
        .host_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing SMB server"))?;
    let username = credentials.map_or("", |value| value.username.trim());
    let (domain, username) = username.split_once('\\').unwrap_or(("", username));
    let config = smb2::ClientConfig {
        addr: format!("{host}:{}", url.port().unwrap_or(445)),
        username: username.to_owned(),
        domain: domain.to_owned(),
        password: credentials.map_or_else(String::new, |value| value.password.clone()),
        auto_reconnect: false,
        dfs_enabled: false,
        ..Default::default()
    };
    let response = tokio::runtime::Handle::current()
        .block_on(async {
            tokio::time::timeout(Duration::from_secs(15), async {
                let mut client = smb2::SmbClient::connect(config).await?;
                client.list_shares().await
            })
            .await
        })
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "The SMB server did not respond."))?;
    response
        .map(|shares| shares.into_iter().map(|share| share.name).collect())
        .map_err(|error| {
            let kind = match error.kind() {
                smb2::ErrorKind::AuthRequired
                | smb2::ErrorKind::AccessDenied
                | smb2::ErrorKind::SigningRequired => io::ErrorKind::PermissionDenied,
                _ => io::ErrorKind::Other,
            };
            io::Error::new(kind, error.to_string())
        })
}

pub(super) fn mount_share(url: &Url, credentials: Option<&Credentials>) -> io::Result<PathBuf> {
    let address = CFString::new(url.as_str());
    // Core Foundation returns an owned URL on success and null for an invalid address.
    let native_url =
        unsafe { CFURLCreateWithString(ptr::null(), address.as_concrete_TypeRef(), ptr::null()) };
    if native_url.is_null() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid SMB share address",
        ));
    }
    let native_url = unsafe { CFURL::wrap_under_create_rule(native_url) };
    let username = credentials.map(|value| CFString::new(value.username.trim()));
    let password = credentials.map(|value| CFString::new(&value.password));
    let mut options = CFMutableDictionary::new();
    options.set(CFString::new("UIOption"), CFString::new("NoUI"));
    let mut mount_points = ptr::null();
    // NetFS borrows the arguments and returns a retained array of POSIX mount paths.
    let status = unsafe {
        NetFSMountURLSync(
            native_url.as_concrete_TypeRef(),
            ptr::null(),
            username
                .as_ref()
                .map_or(ptr::null(), TCFType::as_concrete_TypeRef),
            password
                .as_ref()
                .map_or(ptr::null(), TCFType::as_concrete_TypeRef),
            options.as_concrete_TypeRef(),
            ptr::null_mut(),
            &mut mount_points,
        )
    };
    let mount_points = (!mount_points.is_null())
        .then(|| unsafe { CFArray::<CFString>::wrap_under_create_rule(mount_points) });
    match status {
        0 => {
            return supplied_mount(mount_points.as_ref()).ok_or_else(|| {
                io::Error::other("The SMB share did not provide a mounted folder.")
            });
        }
        // Some macOS versions omit the paths for a share that is already mounted.
        libc::EEXIST => {
            return supplied_mount(mount_points.as_ref())
                .or_else(|| existing_mount(url))
                .ok_or_else(|| io::Error::from_raw_os_error(status));
        }
        _ => {}
    }
    if matches!(
        status,
        libc::EAUTH | libc::EACCES | libc::EPERM | ACCOUNT_RESTRICTED | GUEST_NOT_SUPPORTED
    ) || (credentials.is_none() && status == USER_CANCELLED)
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "SMB sign-in was denied.",
        ));
    }
    if status < 0 {
        return Err(io::Error::other(format!(
            "macOS SMB mount failed ({status})."
        )));
    }
    Err(io::Error::from_raw_os_error(status))
}

fn supplied_mount(paths: Option<&CFArray<CFString>>) -> Option<PathBuf> {
    paths?
        .iter()
        .map(|path| PathBuf::from(path.to_string()))
        .find(|path| path.is_absolute() && path.is_dir())
}

/// Finds the folder where macOS already mounted the share at `url`.
fn existing_mount(url: &Url) -> Option<PathBuf> {
    // geteuid has no memory or other caller-side preconditions.
    let owner = unsafe { libc::geteuid() };
    find_existing_mount(url, owner, &mounted_file_systems()?)
}

fn find_existing_mount(url: &Url, owner: libc::uid_t, mounts: &[libc::statfs]) -> Option<PathBuf> {
    let share = url.path_segments()?.find(|segment| !segment.is_empty())?;
    let share = percent_decode_str(share).decode_utf8().ok()?;
    let excluded = (libc::MNT_AUTOMOUNTED | libc::MNT_DONTBROWSE) as u32;
    let mut matches = mounts.iter().filter_map(|mount| {
        if mount.f_owner != owner || mount.f_flags & excluded != 0 {
            return None;
        }
        // The kernel terminates these statfs names with NUL.
        let kind = unsafe { CStr::from_ptr(mount.f_fstypename.as_ptr()) };
        if kind.to_bytes() != b"smbfs" {
            return None;
        }
        let source = unsafe { CStr::from_ptr(mount.f_mntfromname.as_ptr()) }
            .to_str()
            .ok()?;
        if !mounted_share_matches(source, url, &share) {
            return None;
        }
        let path = unsafe { CStr::from_ptr(mount.f_mntonname.as_ptr()) };
        Some(PathBuf::from(OsStr::from_bytes(path.to_bytes())))
    });
    let path = matches.next()?;
    // Two matching mounts can be different macOS login sessions to the same share.
    (matches.next().is_none() && path.is_absolute() && path.is_dir()).then_some(path)
}

/// Lists mounted file systems into a buffer owned by the caller.
///
/// Uses getfsstat instead of getmntinfo, whose shared libc buffer is not thread-safe.
fn mounted_file_systems() -> Option<Vec<libc::statfs>> {
    let entry_size = mem::size_of::<libc::statfs>();
    for _ in 0..4 {
        // A null buffer asks getfsstat for the current number of mounts.
        let count = unsafe { libc::getfsstat(ptr::null_mut(), 0, libc::MNT_NOWAIT) };
        if count < 0 {
            return None;
        }
        // Leave room for mounts that appear between the two calls.
        let capacity = count as usize + 8;
        let mut mounts: Vec<libc::statfs> = Vec::with_capacity(capacity);
        let size = libc::c_int::try_from(capacity * entry_size).ok()?;
        // getfsstat writes at most `size` bytes and returns how many entries it filled.
        let filled = unsafe { libc::getfsstat(mounts.as_mut_ptr(), size, libc::MNT_NOWAIT) };
        if filled < 0 {
            return None;
        }
        let filled = filled as usize;
        if filled < capacity {
            // getfsstat initialized exactly the entries included in the returned count.
            unsafe { mounts.set_len(filled) };
            return Some(mounts);
        }
        // The buffer filled up, so more mounts may exist; retry with a fresh count.
    }
    None
}

/// Compares an smbfs mount source such as `//user@server/share` with a host and share name.
fn mounted_share_matches(source: &str, target: &Url, share: &str) -> bool {
    let Some((authority, path)) = source
        .strip_prefix("//")
        .and_then(|source| source.split_once('/'))
    else {
        return false;
    };
    let authority = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let Ok(mounted) = Url::parse(&format!("smb://{authority}/")) else {
        return false;
    };
    let Ok(mounted_share) = percent_decode_str(path.trim_end_matches('/')).decode_utf8() else {
        return false;
    };
    mounted.port().unwrap_or(445) == target.port().unwrap_or(445)
        && mounted
            .host_str()
            .zip(target.host_str())
            .is_some_and(|(host, target)| {
                host.trim_end_matches('.')
                    .eq_ignore_ascii_case(target.trim_end_matches('.'))
            })
        && mounted_share.eq_ignore_ascii_case(share)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mount_record(path: &std::path::Path, source: &str, owner: libc::uid_t) -> libc::statfs {
        fn write_name(field: &mut [libc::c_char], value: &[u8]) {
            assert!(value.len() < field.len());
            for (dest, byte) in field.iter_mut().zip(value) {
                *dest = *byte as libc::c_char;
            }
        }

        // statfs consists of integers and arrays that accept all-zero initialization.
        let mut mount: libc::statfs = unsafe { mem::zeroed() };
        mount.f_owner = owner;
        write_name(&mut mount.f_fstypename, b"smbfs");
        write_name(&mut mount.f_mntfromname, source.as_bytes());
        write_name(&mut mount.f_mntonname, path.as_os_str().as_bytes());
        mount
    }

    #[test]
    fn matches_mount_sources_for_the_requested_share() {
        let target = Url::parse("smb://nas.local/Team%20Files").unwrap();
        assert!(mounted_share_matches(
            "//;WORK;anna@NAS.local./Team%20Files",
            &target,
            "team files"
        ));
        let target = Url::parse("smb://nas/media").unwrap();
        assert!(mounted_share_matches(
            "//GUEST:@nas/media",
            &target,
            "media"
        ));
        for source in [
            "//nas/music",
            "//other/media",
            "//nas:1445/media",
            "//nas/media/subfolder",
            "/dev/disk3s1",
        ] {
            assert!(!mounted_share_matches(source, &target, "media"), "{source}");
        }
        let target = Url::parse("smb://[2001:db8::1]:1445/media").unwrap();
        assert!(mounted_share_matches(
            "//[2001:0db8::1]:1445/media",
            &target,
            "media"
        ));
    }

    #[test]
    fn reuses_only_an_unambiguous_visible_mount_owned_by_this_user() {
        let target = Url::parse("smb://nas/media").unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let owner = 501;
        let matching = mount_record(first.path(), "//alice@nas/media", owner);
        let other_user = mount_record(second.path(), "//bob@nas/media", owner + 1);
        let other_share = mount_record(second.path(), "//nas/music", owner);
        let mut auto_mount = mount_record(second.path(), "//nas/media", owner);
        auto_mount.f_flags = libc::MNT_AUTOMOUNTED as u32;
        let mut hidden = mount_record(second.path(), "//nas/media", owner);
        hidden.f_flags = libc::MNT_DONTBROWSE as u32;
        assert_eq!(
            find_existing_mount(
                &target,
                owner,
                &[matching, other_user, other_share, auto_mount, hidden]
            )
            .as_deref(),
            Some(first.path())
        );
        let duplicate = mount_record(second.path(), "//bob@nas/media", owner);
        assert!(find_existing_mount(&target, owner, &[matching, duplicate]).is_none());
        assert!(find_existing_mount(&target, owner, &[other_user]).is_none());
    }

    #[test]
    fn mount_snapshot_contains_the_root_file_system() {
        let mounts = mounted_file_systems().expect("macOS provides mounted file systems");
        assert!(mounts.iter().any(|mount| {
            // getfsstat returns a NUL-terminated mount path.
            let path = unsafe { CStr::from_ptr(mount.f_mntonname.as_ptr()) };
            path.to_bytes() == b"/"
        }));
    }
}
