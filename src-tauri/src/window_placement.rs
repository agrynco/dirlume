use std::{fs, io, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

#[derive(Clone, Copy)]
pub(super) enum WindowKind {
    Main,
    FileComparison,
    GitDiff,
    GitInspection,
}

impl WindowKind {
    fn file_name(self) -> &'static str {
        match self {
            Self::Main => "main-window-placement.json",
            Self::FileComparison => "compare-files-placement.json",
            Self::GitDiff => "git-diff-placement.json",
            Self::GitInspection => "git-inspection-placement.json",
        }
    }

    fn minimum(self) -> LogicalSize<f64> {
        match self {
            Self::Main => LogicalSize::new(760.0, 460.0),
            Self::FileComparison | Self::GitDiff | Self::GitInspection => {
                LogicalSize::new(600.0, 380.0)
            }
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
struct NormalBounds {
    origin: Option<[i32; 2]>,
    width: f64,
    height: f64,
}

#[derive(Default, Deserialize, Serialize)]
struct Placement {
    normal: Option<NormalBounds>,
    maximized: bool,
}

fn path(window: &WebviewWindow, file_name: &str) -> Option<PathBuf> {
    #[cfg(all(windows, feature = "ui-automation"))]
    if std::env::var_os("DIRLUME_CDP_PORT").is_some() {
        if let Some(profile) = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER") {
            return Some(PathBuf::from(profile).join(file_name));
        }
    }
    #[cfg(windows)]
    if let Some(folder) = crate::portable::root() {
        return Some(folder.join(file_name));
    }
    Some(
        window
            .app_handle()
            .path()
            .app_config_dir()
            .ok()?
            .join(file_name),
    )
}

fn window_bounds(window: &WebviewWindow) -> Option<NormalBounds> {
    let size = window.inner_size().ok()?;
    if size.width == 0 || size.height == 0 {
        return None;
    }
    let size = size.to_logical::<f64>(window.scale_factor().ok()?);
    let origin = window.outer_position().ok().map(|point| [point.x, point.y]);
    Some(NormalBounds {
        origin,
        width: size.width,
        height: size.height,
    })
}

#[cfg(windows)]
fn window_state(window: &WebviewWindow) -> Option<(bool, bool)> {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsZoomed};

    let handle = window.hwnd().ok()?;
    // Native state is already updated when Windows sends move and resize events.
    Some(unsafe { (IsIconic(handle).as_bool(), IsZoomed(handle).as_bool()) })
}

#[cfg(not(windows))]
fn window_state(window: &WebviewWindow) -> Option<(bool, bool)> {
    Some((
        window.is_minimized().unwrap_or(false),
        window.is_maximized().ok()?,
    ))
}

fn fit_axis(origin: i32, extent: u32, length: u32, requested: Option<i32>) -> i32 {
    let available = i64::from(extent.saturating_sub(length));
    let first = i64::from(origin);
    let start = requested.map_or(first + available / 2, i64::from);
    start.clamp(first, (first + available).min(i64::from(i32::MAX))) as i32
}

fn restore(
    anchor: &WebviewWindow,
    window: &WebviewWindow,
    bounds: NormalBounds,
    minimum: LogicalSize<f64>,
) {
    if !(bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0)
    {
        return;
    }
    let at_saved_position = bounds.origin.and_then(|[x, y]| {
        let monitor = anchor
            .monitor_from_point(f64::from(x), f64::from(y))
            .ok()??;
        let area = monitor.work_area();
        let inside = i64::from(x) >= i64::from(area.position.x)
            && i64::from(x) < i64::from(area.position.x) + i64::from(area.size.width)
            && i64::from(y) >= i64::from(area.position.y)
            && i64::from(y) < i64::from(area.position.y) + i64::from(area.size.height);
        inside.then_some(monitor)
    });
    let point = at_saved_position.as_ref().and(bounds.origin);
    let monitor = at_saved_position
        .or_else(|| anchor.current_monitor().ok().flatten())
        .or_else(|| anchor.primary_monitor().ok().flatten());
    let requested = LogicalSize::new(bounds.width, bounds.height);
    let Some(monitor) = monitor else {
        let _ = window.set_size(requested);
        return;
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let frame = match (
        window.outer_size(),
        window.inner_size(),
        window.scale_factor(),
    ) {
        (Ok(outer), Ok(inner), Ok(actual_scale)) => PhysicalSize::new(
            outer.width.saturating_sub(inner.width),
            outer.height.saturating_sub(inner.height),
        )
        .to_logical::<f64>(actual_scale)
        .to_physical::<u32>(scale),
        _ => PhysicalSize::new(0, 0),
    };
    let requested = requested.to_physical::<u32>(scale);
    let size = PhysicalSize::new(
        requested
            .width
            .min(area.size.width.saturating_sub(frame.width))
            .max(1),
        requested
            .height
            .min(area.size.height.saturating_sub(frame.height))
            .max(1),
    );
    let position = PhysicalPosition::new(
        fit_axis(
            area.position.x,
            area.size.width,
            size.width.saturating_add(frame.width),
            point.map(|p| p[0]),
        ),
        fit_axis(
            area.position.y,
            area.size.height,
            size.height.saturating_add(frame.height),
            point.map(|p| p[1]),
        ),
    );
    let minimum = minimum.to_physical::<u32>(scale);
    if size.width < minimum.width || size.height < minimum.height {
        let _ = window.set_min_size(Some(PhysicalSize::new(
            minimum.width.min(size.width),
            minimum.height.min(size.height),
        )));
    }
    let _ = window.set_position(position);
    let _ = window.set_size(size);
}

fn save(path: &std::path::Path, placement: &Placement) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing placement directory"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(file.as_file_mut(), placement)?;
    file.persist(path)?;
    Ok(())
}

pub(super) fn keep_document_reachable<R: tauri::Runtime>(
    anchor: &WebviewWindow<R>,
    window: &WebviewWindow<R>,
) {
    use tauri::Position;

    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let (Ok(origin), Ok(size), Ok(monitors)) = (
        window.outer_position(),
        window.outer_size(),
        anchor.available_monitors(),
    ) else {
        return;
    };
    let title_x = i64::from(origin.x) + i64::from(size.width) / 2;
    let title_y = i64::from(origin.y) + 12;
    let on_screen = monitors.iter().any(|monitor| {
        let area = monitor.work_area();
        let left = i64::from(area.position.x);
        let top = i64::from(area.position.y);
        title_x >= left
            && title_x < left + i64::from(area.size.width)
            && title_y >= top
            && title_y < top + i64::from(area.size.height)
    });
    if on_screen {
        return;
    }
    if let Some(monitor) = anchor
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| anchor.primary_monitor().ok().flatten())
    {
        let area = monitor.work_area();
        let position = PhysicalPosition::new(
            fit_axis(area.position.x, area.size.width, size.width, None),
            fit_axis(area.position.y, area.size.height, size.height, None),
        );
        let _ = window.set_position(Position::Physical(position));
    }
}

pub(super) fn restore_and_track(anchor: &WebviewWindow, window: &WebviewWindow, kind: WindowKind) {
    let Some(path) = path(window, kind.file_name()) else {
        return;
    };
    let mut placement: Placement = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if let Some(bounds) = placement.normal {
        restore(anchor, window, bounds, kind.minimum());
    }
    placement.normal = window_bounds(window).or(placement.normal);
    if placement.maximized {
        let _ = window.maximize();
    }
    let state = Mutex::new(placement);
    let tracked = window.clone();
    window.on_window_event(move |event| {
        if matches!(kind, WindowKind::Main | WindowKind::FileComparison)
            && matches!(event, WindowEvent::Destroyed)
        {
            if let Ok(placement) = state.lock() {
                let _ = save(&path, &placement);
            }
            return;
        }
        if !matches!(
            event,
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
        ) {
            return;
        }
        let Ok(mut placement) = state.lock() else {
            return;
        };
        if let Some((false, maximized)) = window_state(&tracked) {
            placement.maximized = maximized;
            if !maximized {
                placement.normal = window_bounds(&tracked).or(placement.normal);
            }
        }
        if matches!(kind, WindowKind::GitDiff)
            && matches!(event, WindowEvent::CloseRequested { .. })
        {
            let _ = save(&path, &placement);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::fit_axis;

    #[test]
    fn fits_saved_position_inside_current_work_area() {
        assert_eq!(fit_axis(-1600, 1600, 760, Some(-1500)), -1500);
        assert_eq!(fit_axis(-1600, 1600, 760, Some(-310)), -760);
        assert_eq!(fit_axis(50, 1200, 800, None), 250);
        assert_eq!(fit_axis(50, 600, 800, Some(106)), 50);
    }
}
