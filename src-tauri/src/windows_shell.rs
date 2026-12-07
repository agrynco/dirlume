use std::{
    cell::RefCell,
    collections::BTreeMap,
    fs, io,
    os::windows::{
        ffi::OsStrExt,
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr,
};

use base64::Engine;
use tauri::{ipc::Channel, WebviewWindow};
use windows::{
    core::{Interface, PCSTR, PCWSTR, PWSTR},
    Win32::{
        Foundation::{
            GlobalFree, ERROR_ACCESS_DENIED, ERROR_MORE_DATA, ERROR_SUCCESS, FILETIME, HWND,
            LPARAM, LRESULT, POINT, WPARAM,
        },
        System::{
            Com::{
                CoTaskMemFree, IBindCtx, IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM,
                STGMEDIUM_0, TYMED_HGLOBAL,
            },
            DataExchange::RegisterClipboardFormatW,
            Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
            Ole::{
                IDropSource, OleInitialize, OleUninitialize, ReleaseStgMedium, CF_HDROP,
                DROPEFFECT_COPY, DROPEFFECT_MOVE,
            },
            RestartManager::{
                RmCritical, RmEndSession, RmGetList, RmRegisterResources, RmStartSession,
                RM_PROCESS_INFO,
            },
            Threading::{
                GetProcessTimes, IsProcessCritical, OpenProcess, QueryFullProcessImageNameW,
                TerminateProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_TERMINATE,
            },
        },
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            Shell::{
                CIDLData_CreateFromIDArray, Common::ITEMIDLIST, DefSubclassProc, IContextMenu,
                IContextMenu2, IContextMenu3, IShellFolder, RemoveWindowSubclass, SHBindToParent,
                SHDoDragDrop, SHGetDesktopFolder, SHParseDisplayName, SetWindowSubclass,
                CFSTR_LOGICALPERFORMEDDROPEFFECT, CMF_NORMAL, CMINVOKECOMMANDINFO, DROPFILES,
            },
            WindowsAndMessaging::{
                CreatePopupMenu, DestroyMenu, GetCursorPos, GetSystemMetrics, SetForegroundWindow,
                TrackPopupMenuEx, SM_SWAPBUTTON, SW_SHOWNORMAL, TPM_RETURNCMD, TPM_RIGHTBUTTON,
                WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
            },
        },
    },
};
use windows_sys::{
    Wdk::Storage::FileSystem::{FileProcessIdsUsingFileInformation, NtQueryInformationFile},
    Win32::{
        Foundation::{
            INVALID_HANDLE_VALUE, STATUS_BUFFER_OVERFLOW, STATUS_BUFFER_TOO_SMALL,
            STATUS_INFO_LENGTH_MISMATCH,
        },
        Storage::FileSystem::{
            CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        },
        System::IO::IO_STATUS_BLOCK,
    },
};

use crate::{
    desktop::{message, Result},
    file_clipboard::ClipboardPath,
    local,
    processes::{ProcessId, ProcessInfo},
};

struct MenuHandlers(Option<IContextMenu3>, Option<IContextMenu2>);

thread_local! {
    static MENU_HANDLERS: RefCell<Option<MenuHandlers>> = const { RefCell::new(None) };
}

unsafe extern "system" fn menu_messages(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
    ) {
        let result = MENU_HANDLERS.with(|handlers| {
            let handlers = handlers.borrow();
            let MenuHandlers(v3, v2) = handlers.as_ref()?;
            let mut result = LRESULT(0);
            if let Some(v3) = v3 {
                unsafe { v3.HandleMenuMsg2(msg, wparam, lparam, Some(&mut result)) }.ok()?;
            } else if let Some(v2) = v2 {
                unsafe { v2.HandleMenuMsg(msg, wparam, lparam) }.ok()?;
            } else {
                return None;
            }
            Some(result)
        });
        if let Some(result) = result {
            return result;
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

#[derive(PartialEq, Eq, Hash)]
enum IconKey {
    Type(String),
    File(PathBuf, u64, Option<std::time::SystemTime>),
}

#[derive(Default)]
pub struct ShellIcons(std::sync::Mutex<std::collections::HashMap<IconKey, Option<String>>>);

impl ShellIcons {
    pub fn icon(&self, path: &Path) -> Option<String> {
        let extension = path.extension()?.to_str()?.to_ascii_lowercase();
        let key = if matches!(
            extension.as_str(),
            "exe" | "dll" | "ico" | "lnk" | "com" | "msi" | "cpl" | "ani" | "cur" | "scr"
        ) {
            let metadata = fs::metadata(path).ok()?;
            IconKey::File(path.to_owned(), metadata.len(), metadata.modified().ok())
        } else {
            IconKey::Type(extension)
        };
        let mut cache = self.0.lock().ok()?;
        if cache.len() >= 1024 && !cache.contains_key(&key) {
            cache.clear();
        }
        cache.entry(key).or_insert_with(|| shell_icon(path)).clone()
    }
}

#[tauri::command]
pub async fn file_icons(
    items: Vec<crate::file_clipboard::ClipboardPath>,
    app: tauri::AppHandle,
) -> Result<Vec<Option<String>>> {
    use tauri::Manager;
    crate::desktop::blocking(move || {
        let icons = app.state::<ShellIcons>();
        Ok(items
            .iter()
            .map(|item| {
                let directory = local::absolute(&item.directory).ok()?;
                let name = local::name_component(&item.name).ok()?;
                icons.icon(&directory.join(name))
            })
            .collect())
    })
    .await
}

fn shell_icon(path: &Path) -> Option<String> {
    use base64::engine::general_purpose::STANDARD;
    use windows::Win32::{
        Foundation::SIZE,
        Graphics::Gdi::{
            CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
            BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        },
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY},
    };

    let path = wide(path);
    // This runs on a blocking worker. Release the shell object and GDI
    // handles before leaving this COM apartment.
    let (rgba, width, height) = unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let pixels = (|| {
            let item: IShellItemImageFactory =
                SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None::<&IBindCtx>).ok()?;
            let bitmap = item
                .GetImage(SIZE { cx: 24, cy: 24 }, SIIGBF_ICONONLY)
                .ok()?;
            let image = (|| {
                let mut object = BITMAP::default();
                if GetObjectW(
                    bitmap.into(),
                    size_of::<BITMAP>() as i32,
                    Some((&mut object as *mut BITMAP).cast()),
                ) == 0
                {
                    return None;
                }
                let (width, height) = (object.bmWidth, object.bmHeight.abs());
                if !(1..=256).contains(&width) || !(1..=256).contains(&height) {
                    return None;
                }
                let mut info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: width,
                        biHeight: -height,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut pixels = vec![0u8; width as usize * height as usize * 4];
                let dc = CreateCompatibleDC(None);
                if dc.is_invalid() {
                    return None;
                }
                let lines = GetDIBits(
                    dc,
                    bitmap,
                    0,
                    height as u32,
                    Some(pixels.as_mut_ptr().cast()),
                    &mut info,
                    DIB_RGB_COLORS,
                );
                let _ = DeleteDC(dc);
                (lines == height).then_some((pixels, width as u32, height as u32))
            })();
            let _ = DeleteObject(bitmap.into());
            image
        })();
        CoUninitialize();
        pixels?
    };

    let mut rgba = rgba;
    let (pixels, _) = rgba.as_chunks_mut::<4>();
    if !pixels.iter().any(|pixel| pixel[3] != 0) {
        return None;
    }
    for pixel in pixels {
        pixel.swap(0, 2);
        let alpha = u16::from(pixel[3]);
        if (1..255).contains(&alpha) {
            for channel in &mut pixel[..3] {
                *channel = (u16::from(*channel) * 255 / alpha).min(255) as u8;
            }
        }
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    }
    Some(STANDARD.encode(bytes))
}

fn show_item_menu(hwnd: HWND, path: &Path, background: bool) -> Result<bool> {
    if MENU_HANDLERS.with(|handlers| handlers.borrow().is_some()) {
        return Err("A Windows context menu is already open.".to_owned());
    }
    let path = wide(path);
    // The Tauri window owns the UI thread and its COM apartment. The PIDL is
    // kept alive through menu invocation; the subclass is confined to the menu.
    unsafe {
        let mut item = ptr::null_mut();
        SHParseDisplayName(PCWSTR(path.as_ptr()), None::<&IBindCtx>, &mut item, 0, None)
            .map_err(message)?;
        let result = (|| {
            let context: IContextMenu = if background {
                let desktop = SHGetDesktopFolder().map_err(message)?;
                let folder: IShellFolder = desktop
                    .BindToObject(item, None::<&IBindCtx>)
                    .map_err(message)?;
                folder.CreateViewObject(hwnd).map_err(message)?
            } else {
                let mut child = ptr::null_mut();
                let folder: IShellFolder =
                    SHBindToParent(item, Some(&mut child)).map_err(message)?;
                folder
                    .GetUIObjectOf(hwnd, &[child], None)
                    .map_err(message)?
            };
            let menu = CreatePopupMenu().map_err(message)?;
            let selected = (|| {
                context
                    .QueryContextMenu(menu, 0, 1, 0x7fff, CMF_NORMAL)
                    .ok()
                    .map_err(message)?;
                let mut cursor = POINT::default();
                GetCursorPos(&mut cursor).map_err(message)?;
                let _ = SetForegroundWindow(hwnd);
                MENU_HANDLERS.with(|handlers| {
                    *handlers.borrow_mut() =
                        Some(MenuHandlers(context.cast().ok(), context.cast().ok()))
                });
                let subclass_id = menu_messages as *const () as usize;
                let installed =
                    SetWindowSubclass(hwnd, Some(menu_messages), subclass_id, 0).as_bool();
                let selected = TrackPopupMenuEx(
                    menu,
                    (TPM_RETURNCMD | TPM_RIGHTBUTTON).0,
                    cursor.x,
                    cursor.y,
                    hwnd,
                    None,
                )
                .0;
                if installed {
                    let _ = RemoveWindowSubclass(hwnd, Some(menu_messages), subclass_id);
                }
                MENU_HANDLERS.with(|handlers| handlers.borrow_mut().take());
                Ok::<_, String>(selected)
            })();
            let _ = DestroyMenu(menu);
            let selected = selected?;
            if selected != 0 {
                let invoke = CMINVOKECOMMANDINFO {
                    cbSize: size_of::<CMINVOKECOMMANDINFO>() as u32,
                    hwnd,
                    lpVerb: PCSTR((selected as usize - 1) as *const u8),
                    nShow: SW_SHOWNORMAL.0,
                    ..Default::default()
                };
                context.InvokeCommand(&invoke).map_err(message)?;
            }
            Ok(selected != 0)
        })();
        CoTaskMemFree(Some(item.cast()));
        result
    }
}

#[tauri::command]
pub async fn windows_item_menu(
    window: WebviewWindow,
    directory: String,
    name: Option<String>,
) -> Result<bool> {
    let mut path = local::absolute(&directory).map_err(message)?.to_owned();
    let background = name.is_none();
    if let Some(name) = name {
        path.push(local::name_component(&name).map_err(message)?);
    }
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let selected_window = window.clone();
    window
        .run_on_main_thread(move || {
            let result = selected_window
                .hwnd()
                .map_err(message)
                .and_then(|hwnd| show_item_menu(hwnd, &path, background));
            let _ = sender.send(result);
        })
        .map_err(message)?;
    crate::desktop::blocking(move || receiver.recv().map_err(message)?).await
}

struct ShellItemId(*mut ITEMIDLIST);

impl ShellItemId {
    fn from_path(path: &Path) -> Result<Self> {
        let path = wide(path);
        let mut id = Self(ptr::null_mut());
        // The path is NUL terminated and the returned item ID is owned by id.
        unsafe { SHParseDisplayName(PCWSTR(path.as_ptr()), None::<&IBindCtx>, &mut id.0, 0, None) }
            .map_err(message)?;
        Ok(id)
    }
}

impl Drop for ShellItemId {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

struct OleApartment;

impl OleApartment {
    fn initialize() -> Result<Self> {
        unsafe { OleInitialize(None) }.map_err(message)?;
        Ok(Self)
    }
}

impl Drop for OleApartment {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

fn file_drag_data(paths: &[PathBuf]) -> Result<IDataObject> {
    let items = paths
        .iter()
        .map(|path| ShellItemId::from_path(path))
        .collect::<Result<Vec<_>>>()?;
    let ids = items
        .iter()
        .map(|item| item.0.cast_const())
        .collect::<Vec<_>>();
    // A null parent means that the item IDs are absolute. The shell copies them.
    let data = unsafe { CIDLData_CreateFromIDArray(ptr::null(), Some(&ids)) }.map_err(message)?;
    // Some targets only request CF_HDROP, which the shell object does not
    // synthesize for selections from multiple folders.
    add_file_drop_format(&data, paths)?;
    Ok(data)
}

fn global_format(format: u16) -> FORMATETC {
    FORMATETC {
        cfFormat: format,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    }
}

fn add_file_drop_format(data: &IDataObject, paths: &[PathBuf]) -> Result<()> {
    let names: Vec<_> = paths
        .iter()
        .flat_map(|path| path.as_os_str().encode_wide().chain([0]))
        .chain([0])
        .collect();
    let header = DROPFILES {
        pFiles: size_of::<DROPFILES>() as u32,
        fWide: true.into(),
        ..Default::default()
    };
    unsafe {
        let memory = GlobalAlloc(
            GMEM_MOVEABLE,
            size_of::<DROPFILES>() + size_of_val(names.as_slice()),
        )
        .map_err(message)?;
        let buffer = GlobalLock(memory);
        if buffer.is_null() {
            let error = windows::core::Error::from_thread();
            let _ = GlobalFree(Some(memory));
            return Err(message(error));
        }
        buffer.cast::<DROPFILES>().write(header);
        ptr::copy_nonoverlapping(
            names.as_ptr(),
            buffer.byte_add(size_of::<DROPFILES>()).cast(),
            names.len(),
        );
        let _ = GlobalUnlock(memory);
        let format = global_format(CF_HDROP.0);
        let medium = STGMEDIUM {
            tymed: format.tymed,
            u: STGMEDIUM_0 { hGlobal: memory },
            ..Default::default()
        };
        // A successful SetData takes ownership of the HGLOBAL.
        data.SetData(&format, &medium, true).map_err(|error| {
            let _ = GlobalFree(Some(memory));
            message(error)
        })
    }
}

fn shell_completed_move(data: &IDataObject) -> bool {
    unsafe {
        let format = RegisterClipboardFormatW(CFSTR_LOGICALPERFORMEDDROPEFFECT);
        if format == 0 {
            return false;
        }
        let Ok(mut medium) = data.GetData(&global_format(format as u16)) else {
            return false;
        };
        let mut moved = false;
        if medium.tymed == TYMED_HGLOBAL.0 as u32
            && GlobalSize(medium.u.hGlobal) >= size_of::<u32>()
        {
            let memory = medium.u.hGlobal;
            let effect = GlobalLock(memory).cast::<u32>();
            if !effect.is_null() {
                moved = effect.read() & DROPEFFECT_MOVE.0 != 0;
                let _ = GlobalUnlock(memory);
            }
        }
        ReleaseStgMedium(&mut medium);
        moved
    }
}

fn drag_files(hwnd: HWND, paths: &[PathBuf]) -> Result<bool> {
    let _ole = OleApartment::initialize()?;
    let data = file_drag_data(paths)?;
    // The pointer can be released while the frontend is handing off to the shell.
    let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } == 0 {
        VK_LBUTTON
    } else {
        VK_RBUTTON
    };
    if unsafe { GetAsyncKeyState(i32::from(button.0)) } >= 0 {
        return Ok(false);
    }
    let effect = unsafe {
        SHDoDragDrop(
            Some(hwnd),
            &data,
            None::<&IDropSource>,
            DROPEFFECT_COPY | DROPEFFECT_MOVE,
        )
    }
    .map_err(message)?;
    // Explorer may perform the entire move and report it only through IDataObject.
    Ok(effect.0 & DROPEFFECT_MOVE.0 != 0 || shell_completed_move(&data))
}

#[tauri::command]
pub async fn windows_drag_files(window: WebviewWindow, items: Vec<ClipboardPath>) -> Result<bool> {
    if items.is_empty() {
        return Ok(false);
    }
    let paths = crate::desktop::blocking(move || {
        items
            .into_iter()
            .map(|item| {
                let directory = local::absolute(&item.directory).map_err(message)?;
                if !local::is_local_location(directory) {
                    return Err("Only local files can be dragged to another app.".to_owned());
                }
                let path = directory.join(local::name_component(&item.name).map_err(message)?);
                fs::symlink_metadata(&path).map_err(message)?;
                Ok(PathBuf::from(local::display_path(&path).map_err(message)?))
            })
            .collect::<Result<Vec<_>>>()
    })
    .await?;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let source = window.clone();
    window
        .run_on_main_thread(move || {
            let result = source
                .hwnd()
                .map_err(message)
                .and_then(|hwnd| drag_files(hwnd, &paths));
            let _ = sender.send(result);
        })
        .map_err(message)?;
    crate::desktop::blocking(move || receiver.recv().map_err(message)?).await
}

#[cfg(test)]
#[test]
fn native_file_drag_exposes_paths_to_standard_drop_targets() {
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("Folder with spaces");
    fs::create_dir(&folder).unwrap();
    let paths = [
        root.path().join("Picture.png"),
        folder.join("приклад.txt"),
        folder,
    ];
    fs::write(&paths[0], b"fixture").unwrap();
    fs::write(&paths[1], b"fixture").unwrap();
    let _ole = OleApartment::initialize().unwrap();
    let data = file_drag_data(&paths).unwrap();
    let format = global_format(CF_HDROP.0);
    let actual = unsafe {
        data.QueryGetData(&format).ok().unwrap();
        let mut medium = data.GetData(&format).unwrap();
        let drop = HDROP(medium.u.hGlobal.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        let paths = (0..count)
            .map(|index| {
                let size = DragQueryFileW(drop, index, None) as usize;
                let mut path = vec![0; size + 1];
                DragQueryFileW(drop, index, Some(&mut path));
                String::from_utf16_lossy(&path[..size])
            })
            .collect::<Vec<_>>();
        ReleaseStgMedium(&mut medium);
        paths
    };
    assert_eq!(
        actual,
        paths.map(|path| local::display_path(&path).unwrap())
    );
}

#[cfg(test)]
#[test]
fn explorer_drop_target_copies_and_moves_local_items() {
    use windows::Win32::{
        Foundation::POINTL,
        System::{
            Ole::IDropTarget,
            SystemServices::{MK_CONTROL, MK_LBUTTON, MK_SHIFT},
        },
    };

    let fixture = tempfile::tempdir().unwrap();
    let target = fixture.path().join("destination");
    fs::create_dir(&target).unwrap();
    let folder = fixture.path().join("source folder");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("nested.txt"), "nested").unwrap();
    let copy = fixture.path().join("copy.txt");
    let moved = fixture.path().join("move.txt");
    fs::write(&copy, "copy").unwrap();
    fs::write(&moved, "move").unwrap();
    let _ole = OleApartment::initialize().unwrap();
    let id = ShellItemId::from_path(&target).unwrap();
    for (paths, modifier, expected) in [
        (
            vec![folder.clone(), copy.clone()],
            MK_CONTROL,
            DROPEFFECT_COPY,
        ),
        (vec![moved.clone()], MK_SHIFT, DROPEFFECT_MOVE),
    ] {
        let data = file_drag_data(&paths).unwrap();
        unsafe {
            let mut child = ptr::null_mut();
            let parent: IShellFolder = SHBindToParent(id.0, Some(&mut child)).unwrap();
            let target: IDropTarget = parent
                .GetUIObjectOf(HWND::default(), &[child], None)
                .unwrap();
            let point = POINTL::default();
            let mut effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
            target
                .DragEnter(&data, modifier | MK_LBUTTON, point, &mut effect)
                .unwrap();
            assert_eq!(effect, expected);
            effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
            target.Drop(&data, modifier, point, &mut effect).unwrap();
        }
    }
    assert_eq!(
        fs::read_to_string(target.join("source folder/nested.txt")).unwrap(),
        "nested"
    );
    assert_eq!(fs::read_to_string(target.join("copy.txt")).unwrap(), "copy");
    assert_eq!(fs::read_to_string(&copy).unwrap(), "copy");
    assert_eq!(fs::read_to_string(target.join("move.txt")).unwrap(), "move");
    assert!(!moved.exists());
}

struct RestartSession(u32);

fn process_started(time: FILETIME) -> u64 {
    let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    ticks.saturating_sub(116_444_736_000_000_000) / 10_000_000
}

pub fn end_process(id: ProcessId) -> Result<()> {
    // Keep the same handle from the identity and critical-process checks
    // through termination, so a recycled PID cannot target another process.
    unsafe {
        let process = OpenProcess(
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            id.pid,
        )
        .map_err(message)?;
        let _owned = OwnedHandle::from_raw_handle(process.0);
        let (mut created, mut exited, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user)
            .map_err(message)?;
        if id.started == 0 || process_started(created) != id.started {
            return Err("The process no longer matches the selected entry.".to_owned());
        }
        let mut critical = windows::core::BOOL(0);
        IsProcessCritical(process, &mut critical).map_err(message)?;
        if critical.as_bool() {
            return Err("Windows reports that this is a critical system process.".to_owned());
        }
        TerminateProcess(process, 1).map_err(message)
    }
}

impl Drop for RestartSession {
    fn drop(&mut self) {
        let _ = unsafe { RmEndSession(self.0) };
    }
}

fn lock_owners(paths: &[PathBuf]) -> Result<Vec<RM_PROCESS_INFO>> {
    let mut id = 0;
    let mut key = [0u16; 33];
    let status = unsafe { RmStartSession(&mut id, None, PWSTR(key.as_mut_ptr())) };
    if status != ERROR_SUCCESS {
        return Err(message(std::io::Error::from_raw_os_error(status.0 as i32)));
    }
    let session = RestartSession(id);
    let names = paths.iter().map(|path| wide(path)).collect::<Vec<_>>();
    let names = names
        .iter()
        .map(|name| PCWSTR(name.as_ptr()))
        .collect::<Vec<_>>();
    let status = unsafe { RmRegisterResources(session.0, Some(&names), None, None) };
    if status != ERROR_SUCCESS {
        return Err(message(std::io::Error::from_raw_os_error(status.0 as i32)));
    }
    let mut entries = Vec::<RM_PROCESS_INFO>::new();
    for _ in 0..4 {
        let mut needed = 0;
        let mut count = entries.len() as u32;
        let mut reboot = 0;
        let buffer = (!entries.is_empty()).then_some(entries.as_mut_ptr());
        let status = unsafe { RmGetList(session.0, &mut needed, &mut count, buffer, &mut reboot) };
        if status == ERROR_SUCCESS {
            entries.truncate(count as usize);
            return Ok(entries);
        }
        if status != ERROR_MORE_DATA {
            return Err(message(std::io::Error::from_raw_os_error(status.0 as i32)));
        }
        entries.resize(needed as usize, RM_PROCESS_INFO::default());
    }
    Err("The list of processes using the file changed. Try again.".to_owned())
}

#[derive(serde::Serialize)]
pub struct LockReport {
    processes: Vec<ProcessInfo>,
    incomplete: bool,
}

#[derive(serde::Serialize)]
pub struct LockProgress {
    checked: usize,
    processes: Vec<ProcessInfo>,
}

// Restart Manager accepts files only. Query the directory handle with all share
// modes enabled so the diagnostic itself does not block a later rename.
fn directory_owners(path: &Path) -> io::Result<Vec<u32>> {
    let wide_path = wide(path);
    let raw = unsafe {
        CreateFileW(
            wide_path.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            ptr::null_mut(),
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let _handle = unsafe { OwnedHandle::from_raw_handle(raw) };

    // The result starts with a ULONG count followed by pointer-sized PIDs.
    // A machine-word buffer supplies the array's alignment on either ABI.
    let mut buffer = vec![0usize; 32];
    while buffer.len() <= 16384 {
        let mut status_block = IO_STATUS_BLOCK::default();
        let status = unsafe {
            NtQueryInformationFile(
                raw,
                &mut status_block,
                buffer.as_mut_ptr().cast(),
                std::mem::size_of_val(buffer.as_slice()) as u32,
                FileProcessIdsUsingFileInformation,
            )
        };
        match status {
            0 => {
                let count = buffer[0] as u32 as usize;
                let ids = buffer[1..]
                    .get(..count)
                    .ok_or_else(|| io::Error::other("Invalid directory lock response"))?;
                return Ok(ids
                    .iter()
                    .map(|&pid| pid as u32)
                    .filter(|&pid| pid != 0 && pid != std::process::id())
                    .collect());
            }
            STATUS_BUFFER_OVERFLOW | STATUS_BUFFER_TOO_SMALL | STATUS_INFO_LENGTH_MISMATCH => {
                buffer.resize(buffer.len() * 2, 0)
            }
            _ => {
                return Err(io::Error::other(format!(
                    "Windows directory lock query failed (0x{:08X})",
                    status as u32
                )))
            }
        }
    }
    Err(io::Error::other(
        "The directory has too many lock owners to list.",
    ))
}

fn directory_process(pid: u32) -> ProcessInfo {
    let mut entry = ProcessInfo {
        id: ProcessId { pid, started: 0 },
        name: format!("PID {pid}"),
        cpu: 0.0,
        memory: 0,
        executable: None,
        can_terminate: pid > 4 && pid != std::process::id(),
        access_denied: false,
    };
    inspect_lock_owner(&mut entry);
    entry
}

fn inspect_lock_owner(entry: &mut ProcessInfo) {
    if !entry.can_terminate {
        return;
    }
    let pid = entry.id.pid;
    entry.can_terminate = false;
    let is_denied = |error: &windows::core::Error| {
        error.code() == windows::core::HRESULT::from_win32(ERROR_ACCESS_DENIED.0)
    };
    unsafe {
        let process = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(process) => process,
            Err(error) => {
                entry.access_denied = is_denied(&error);
                return;
            }
        };
        let _handle = OwnedHandle::from_raw_handle(process.0);
        let mut times = [FILETIME::default(); 4];
        let [created, exited, kernel, user] = &mut times;
        if GetProcessTimes(process, created, exited, kernel, user).is_err()
            || exited.dwLowDateTime != 0
            || exited.dwHighDateTime != 0
        {
            return;
        }
        let started = process_started(*created);
        if started == 0 || entry.id.started != 0 && entry.id.started != started {
            return;
        }
        entry.id.started = started;
        let mut critical = windows::core::BOOL(0);
        if IsProcessCritical(process, &mut critical).is_ok() && !critical.as_bool() {
            match OpenProcess(PROCESS_TERMINATE, false, pid) {
                Ok(handle) => {
                    let _terminate = OwnedHandle::from_raw_handle(handle.0);
                    entry.can_terminate = true;
                }
                Err(error) => {
                    entry.access_denied = is_denied(&error);
                }
            }
        }
        let mut name = vec![0u16; 32768];
        let mut len = name.len() as u32;
        if QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(name.as_mut_ptr()),
            &mut len,
        )
        .is_ok()
        {
            let path = PathBuf::from(String::from_utf16_lossy(&name[..len as usize]));
            if let Some(name) = path.file_name() {
                entry.name = name.to_string_lossy().into_owned();
            }
            entry.executable = Some(path.to_string_lossy().into_owned());
        }
    }
}

#[test]
fn reserved_or_missing_processes_do_not_report_access_denial() {
    for pid in [4, std::process::id(), u32::MAX] {
        let entry = directory_process(pid);
        assert!(!entry.can_terminate);
        assert!(!entry.access_denied);
    }
}

#[derive(Default)]
struct LockScan {
    owners: BTreeMap<u32, ProcessInfo>,
    checked: usize,
    failure: Option<String>,
}

impl LockScan {
    fn failed(&mut self, error: impl std::fmt::Display) {
        self.failure.get_or_insert_with(|| message(error));
    }

    fn files(&mut self, paths: &[PathBuf]) {
        if paths.is_empty() {
            return;
        }
        match lock_owners(paths) {
            Ok(entries) => {
                self.checked += paths.len();
                for entry in entries {
                    let pid = entry.Process.dwProcessId;
                    let end = entry
                        .strAppName
                        .iter()
                        .position(|&unit| unit == 0)
                        .unwrap_or(entry.strAppName.len());
                    let owner = self.owners.entry(pid).or_insert_with(|| {
                        let mut owner = ProcessInfo {
                            id: ProcessId {
                                pid,
                                started: process_started(entry.Process.ProcessStartTime),
                            },
                            name: String::from_utf16_lossy(&entry.strAppName[..end]),
                            cpu: 0.0,
                            memory: 0,
                            executable: None,
                            can_terminate: pid > 4
                                && pid != std::process::id()
                                && entry.ApplicationType != RmCritical,
                            access_denied: false,
                        };
                        inspect_lock_owner(&mut owner);
                        owner
                    });
                    if entry.ApplicationType == RmCritical {
                        owner.can_terminate = false;
                        owner.access_denied = false;
                    }
                }
            }
            // One unsupported or disappearing file can make a Restart Manager batch fail.
            Err(_) if paths.len() > 1 => paths
                .iter()
                .for_each(|path| self.files(std::slice::from_ref(path))),
            Err(error) => self.failed(error),
        }
    }
}

fn next_lock_path(
    roots: &mut impl Iterator<Item = PathBuf>,
    folders: &mut Vec<fs::ReadDir>,
) -> Option<io::Result<PathBuf>> {
    while let Some(entries) = folders.last_mut() {
        if let Some(entry) = entries.next() {
            return Some(entry.map(|item| item.path()));
        }
        folders.pop();
    }
    roots.next().map(Ok)
}

fn scan_locks(paths: Vec<PathBuf>, output: Option<&Channel<LockProgress>>) -> Result<LockScan> {
    const LIMIT: usize = 4096;
    const BATCH: usize = 32;
    let mut roots = paths.into_iter();
    let mut scan = LockScan::default();
    let mut folders = Vec::new();
    let mut files = Vec::with_capacity(BATCH);
    let mut visited = 0;
    while let Some(path) = next_lock_path(&mut roots, &mut folders) {
        if visited == LIMIT {
            scan.failed("The lock scan reached its item limit.");
            break;
        }
        visited += 1;
        let previous_owners = scan.owners.len();
        match path.and_then(|path| fs::symlink_metadata(&path).map(|metadata| (path, metadata))) {
            Ok((_, metadata)) if local::is_link(&metadata) => {
                scan.failed("Linked locations were skipped.")
            }
            Ok((path, metadata)) if metadata.is_dir() => {
                match directory_owners(&path) {
                    Ok(ids) => {
                        scan.checked += 1;
                        for pid in ids {
                            scan.owners
                                .entry(pid)
                                .or_insert_with(|| directory_process(pid));
                        }
                    }
                    Err(error) => scan.failed(error),
                }
                match fs::read_dir(&path) {
                    Ok(entries) => folders.push(entries),
                    Err(error) => scan.failed(error),
                }
            }
            Ok((path, metadata)) if metadata.is_file() => files.push(path),
            Ok(_) => scan.failed("Unsupported filesystem item."),
            Err(error) => scan.failed(error),
        }
        if visited.is_multiple_of(BATCH) {
            scan.files(&files);
            files.clear();
        }
        if let Some(output) =
            output.filter(|_| visited.is_multiple_of(BATCH) || scan.owners.len() != previous_owners)
        {
            let _ = output.send(LockProgress {
                checked: scan.checked,
                processes: scan.owners.values().cloned().collect(),
            });
        }
    }
    scan.files(&files);
    if scan.checked == 0 {
        return Err(scan
            .failure
            .unwrap_or_else(|| "No filesystem items to check.".to_owned()));
    }
    Ok(scan)
}

#[tauri::command]
pub async fn locking_processes(
    paths: Vec<String>,
    output: Channel<LockProgress>,
    app: tauri::AppHandle,
) -> Result<LockReport> {
    crate::desktop::blocking(move || {
        let paths = paths
            .iter()
            .map(|path| local::absolute(path).map(Path::to_owned).map_err(message))
            .collect::<Result<Vec<_>>>()?;
        let scan = scan_locks(paths, Some(&output))?;
        let owners = scan.owners.into_values().collect::<Vec<_>>();
        let processes = crate::processes::refresh_lock_owners(&app, owners.clone());
        Ok(LockReport {
            incomplete: scan.failure.is_some() || processes.is_err(),
            processes: processes.unwrap_or(owners),
        })
    })
    .await
}
