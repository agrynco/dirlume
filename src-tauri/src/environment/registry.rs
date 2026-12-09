use std::{ffi::OsStr, io, os::windows::ffi::OsStrExt, path::Path, ptr};

use windows::Win32::{
    Foundation::{LPARAM, WPARAM},
    UI::{
        Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
        WindowsAndMessaging::{
            SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, SW_HIDE, WM_SETTINGCHANGE,
        },
    },
};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS,
        HANDLE, INVALID_HANDLE_VALUE,
    },
    Globalization::{CompareStringOrdinal, CSTR_EQUAL},
    Storage::FileSystem::{CommitTransaction, CreateTransaction},
    System::{
        Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegEnumValueW, RegOpenKeyExW,
            RegOpenKeyTransactedW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
            HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ,
        },
        Threading::{WaitForSingleObject, INFINITE},
    },
};

use super::{Definition, Edit, Information, Scope, ValueKind, HELPER};

const USER_PATH: &str = "Environment";
const MACHINE_PATH: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

fn key_location(scope: Scope) -> (HKEY, &'static str, String) {
    if scope == Scope::User {
        (HKEY_CURRENT_USER, USER_PATH, r"HKCU\Environment".into())
    } else {
        (
            HKEY_LOCAL_MACHINE,
            MACHINE_PATH,
            format!(r"HKLM\{MACHINE_PATH}"),
        )
    }
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

fn key(scope: Scope, access: u32, create: bool) -> io::Result<Key> {
    let (root, location, _) = key_location(scope);
    open_key(root, location, access, create)
}

fn open_key(root: HKEY, location: &str, access: u32, create: bool) -> io::Result<Key> {
    let location = wide(location);
    let mut handle = ptr::null_mut();
    let status = unsafe {
        if create {
            RegCreateKeyExW(
                root,
                location.as_ptr(),
                0,
                ptr::null(),
                0,
                access,
                ptr::null(),
                &mut handle,
                ptr::null_mut(),
            )
        } else {
            RegOpenKeyExW(root, location.as_ptr(), 0, access, &mut handle)
        }
    };
    check(status)?;
    Ok(Key(handle))
}

fn check(status: u32) -> io::Result<()> {
    if status == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(status as i32))
    }
}

pub(super) fn same_name(left: &str, right: &str) -> bool {
    let left = wide(left);
    let right = wide(right);
    unsafe {
        CompareStringOrdinal(
            left.as_ptr(),
            (left.len() - 1) as i32,
            right.as_ptr(),
            (right.len() - 1) as i32,
            1,
        ) == CSTR_EQUAL
    }
}

pub(super) fn valid_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['=', '\0']) && name.encode_utf16().count() <= 16_383
}

pub(super) fn valid_value(value: &str, _: ValueKind) -> bool {
    !value.contains('\0') && value.encode_utf16().count() <= 32_767
}

pub(super) fn definitions(scope: Scope) -> io::Result<Vec<Definition>> {
    let key = match key(scope, KEY_QUERY_VALUE, false) {
        Ok(key) => key,
        Err(error) if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) => {
            return Ok(Vec::new())
        }
        Err(error) => return Err(error),
    };
    let (_, _, source) = key_location(scope);
    read_definitions(&key, &source)
}

fn read_definitions(key: &Key, source: &str) -> io::Result<Vec<Definition>> {
    let mut name = vec![0u16; 16_384];
    let mut value = vec![0u16; 32_768];
    let mut rows = Vec::new();
    for index in 0.. {
        let mut name_length = name.len() as u32;
        let mut byte_length = (value.len() * 2) as u32;
        let mut value_type = 0;
        let status = unsafe {
            RegEnumValueW(
                key.0,
                index,
                name.as_mut_ptr(),
                &mut name_length,
                ptr::null(),
                &mut value_type,
                value.as_mut_ptr().cast(),
                &mut byte_length,
            )
        };
        match status {
            ERROR_NO_MORE_ITEMS => break,
            ERROR_MORE_DATA => continue,
            _ => check(status)?,
        }
        let kind = match value_type {
            REG_SZ => ValueKind::Literal,
            REG_EXPAND_SZ => ValueKind::Expandable,
            _ => continue,
        };
        let content = &value[..(byte_length as usize / 2)];
        let content = content.strip_suffix(&[0]).unwrap_or(content);
        let Ok(name) = String::from_utf16(&name[..name_length as usize]) else {
            continue;
        };
        let Ok(value) = String::from_utf16(content) else {
            continue;
        };
        if valid_name(&name) && valid_value(&value, kind) {
            rows.push(Definition {
                name,
                value,
                kind,
                source: source.to_owned(),
                overridden_by: None,
            });
        }
    }
    Ok(rows)
}

pub(super) fn write(scope: Scope, edit: &Edit) -> io::Result<()> {
    let key = key(scope, KEY_SET_VALUE, scope == Scope::User)?;
    set_value(&key, &edit.name, &edit.value, edit.kind)?;
    notify_environment();
    Ok(())
}

fn set_value(key: &Key, name: &str, value: &str, kind: ValueKind) -> io::Result<()> {
    let name = wide(name);
    let value = wide(value);
    let kind = if kind == ValueKind::Expandable {
        REG_EXPAND_SZ
    } else {
        REG_SZ
    };
    check(unsafe {
        RegSetValueExW(
            key.0,
            name.as_ptr(),
            0,
            kind,
            value.as_ptr().cast(),
            (value.len() * 2) as u32,
        )
    })
}

pub(super) fn remove(scope: Scope, expected: &Definition) -> io::Result<()> {
    let key = key(scope, KEY_SET_VALUE, false)?;
    remove_value(&key, &expected.name)?;
    notify_environment();
    Ok(())
}

fn remove_value(key: &Key, name: &str) -> io::Result<()> {
    let name = wide(name);
    check(unsafe { RegDeleteValueW(key.0, name.as_ptr()) })
}

struct Transaction(HANDLE);

impl Drop for Transaction {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn rename_value(root: HKEY, location: &str, expected: &Definition, name: &str) -> io::Result<()> {
    let transaction =
        unsafe { CreateTransaction(ptr::null_mut(), ptr::null_mut(), 0, 0, 0, 0, ptr::null()) };
    if transaction == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // Closing the transaction handle rolls back uncommitted registry changes.
    let transaction = Transaction(transaction);
    let location = wide(location);
    let mut handle = ptr::null_mut();
    check(unsafe {
        RegOpenKeyTransactedW(
            root,
            location.as_ptr(),
            0,
            KEY_QUERY_VALUE | KEY_SET_VALUE,
            &mut handle,
            transaction.0,
            ptr::null(),
        )
    })?;
    let key = Key(handle);
    if !read_definitions(&key, &expected.source)?
        .iter()
        .any(|current| current == expected)
    {
        return Err(io::Error::from(io::ErrorKind::AlreadyExists));
    }
    let destination = wide(name);
    let mut byte_count = 0;
    let status = unsafe {
        RegQueryValueExW(
            key.0,
            destination.as_ptr(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null_mut(),
            &mut byte_count,
        )
    };
    match status {
        ERROR_FILE_NOT_FOUND => {}
        ERROR_SUCCESS => return Err(io::Error::from(io::ErrorKind::AlreadyExists)),
        _ => check(status)?,
    }
    set_value(&key, name, &expected.value, expected.kind)?;
    remove_value(&key, &expected.name)?;
    if unsafe { CommitTransaction(transaction.0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn rename(scope: Scope, expected: &Definition, name: &str) -> io::Result<()> {
    let (root, location, _) = key_location(scope);
    rename_value(root, location, expected, name)?;
    notify_environment();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::RegDeleteKeyW;

    struct TemporaryKey(String);

    impl Drop for TemporaryKey {
        fn drop(&mut self) {
            let path = wide(&self.0);
            unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, path.as_ptr()) };
        }
    }

    #[test]
    fn registry_rename_preserves_expandable_value_and_refuses_existing_destination() {
        let path = TemporaryKey(format!(
            r"Software\DirlumeRenameTest-{}",
            uuid::Uuid::new_v4()
        ));
        let root = HKEY_CURRENT_USER;
        let load = || {
            read_definitions(
                &open_key(root, &path.0, KEY_QUERY_VALUE, false).unwrap(),
                &path.0,
            )
            .unwrap()
        };
        {
            let key = open_key(root, &path.0, KEY_SET_VALUE, true).unwrap();
            set_value(
                &key,
                "Source",
                r"%USERPROFILE%\folder",
                ValueKind::Expandable,
            )
            .unwrap();
            set_value(&key, "Taken", "leave intact", ValueKind::Literal).unwrap();
        }
        let mut rows = load();
        let source = rows.swap_remove(rows.iter().position(|row| row.name == "Source").unwrap());
        let conflict = rename_value(root, &path.0, &source, "tAkEn").unwrap_err();
        assert_eq!(conflict.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(load().len(), 2);
        let mut stale = source.clone();
        stale.value = "stale source".to_owned();
        let conflict = rename_value(root, &path.0, &stale, "New").unwrap_err();
        assert_eq!(conflict.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(load().len(), 2);
        rename_value(root, &path.0, &source, "New").unwrap();
        let rows = load();
        assert_eq!(rows.len(), 2);
        assert!(!rows.iter().any(|row| row.name == "Source"));
        assert!(rows
            .iter()
            .any(|row| row.name == "Taken" && row.value == "leave intact"));
        let renamed = rows.iter().find(|row| row.name == "New").unwrap();
        assert_eq!(renamed.value, source.value);
        assert!(renamed.kind == ValueKind::Expandable);
    }
}

fn notify_environment() {
    let environment = wide("Environment");
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(environment.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            250,
            None,
        );
    }
}

pub(super) fn info(scope: Scope) -> io::Result<Information> {
    Ok(Information {
        target: key_location(scope).2,
        activation: "Open a new PowerShell session with Refresh environment enabled to load the saved definitions.",
        startup_file: None,
        integration_enabled: false,
        expandable: true,
    })
}

pub(super) fn integrate(_: Scope) -> io::Result<()> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

pub(super) fn needs_admin() -> bool {
    key(Scope::System, KEY_SET_VALUE, false).is_err()
}

pub(super) fn elevate(request: &Path) -> io::Result<bool> {
    use windows::core::PCWSTR;

    let executable = wide(std::env::current_exe()?);
    let request = request.as_os_str().encode_wide();
    let args: Vec<_> = format!("{HELPER} \"")
        .encode_utf16()
        .chain(request)
        .chain([u16::from(b'"'), 0])
        .collect();
    let mut start = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: windows::core::w!("runas"),
        lpFile: PCWSTR(executable.as_ptr()),
        lpParameters: PCWSTR(args.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    if let Err(error) = unsafe { ShellExecuteExW(&mut start) } {
        if error.code().0 as u16 == 1223 {
            return Ok(false);
        }
        return Err(io::Error::other("Environment authorization failed."));
    }
    let handle = start.hProcess.0;
    unsafe {
        WaitForSingleObject(handle, INFINITE);
        CloseHandle(handle);
    }
    Ok(true)
}
