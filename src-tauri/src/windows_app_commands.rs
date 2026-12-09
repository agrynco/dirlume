use tauri::{Emitter, WebviewWindow};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::SystemServices::{APPCOMMAND_BROWSER_BACKWARD, APPCOMMAND_BROWSER_FORWARD},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{FAPPCOMMAND_MASK, WM_APPCOMMAND, WM_NCDESTROY},
    },
};

use crate::diagnostics::{failure, FailureCode};

pub fn attach(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    let data = Box::into_raw(Box::new(window.clone()));
    let installed = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(app_command), 1, data as usize) };
    if !installed.as_bool() {
        unsafe { drop(Box::from_raw(data)) };
        failure("attach_window_app_commands", FailureCode::Io, None);
    }
}

unsafe extern "system" fn app_command(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    // A command posted to the main window names that window as its source.
    // Commands forwarded from WebView2's child windows can come from direct mouse presses.
    if message == WM_APPCOMMAND && wparam.0 == hwnd.0 as usize {
        let command = ((lparam.0 as u32) >> 16) & !FAPPCOMMAND_MASK;
        let offset = match command {
            value if value == APPCOMMAND_BROWSER_BACKWARD.0 => -1,
            value if value == APPCOMMAND_BROWSER_FORWARD.0 => 1,
            _ => return DefSubclassProc(hwnd, message, wparam, lparam),
        };
        let window = &*(data as *const WebviewWindow);
        let _ = window.emit_to(window.label(), "dirlume:pane-history", offset);
        return LRESULT(1);
    }
    if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(app_command), id);
        drop(Box::from_raw(data as *mut WebviewWindow));
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}
