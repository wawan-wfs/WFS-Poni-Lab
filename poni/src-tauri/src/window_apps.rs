#[tauri::command]
pub(super) fn panel_open_apps() -> Vec<String> {
    #[cfg(windows)]
    return native::open_apps();
    #[cfg(not(windows))]
    Vec::new()
}

pub(super) fn foreground_executable(monitor: &tauri::Monitor) -> Option<String> {
    #[cfg(windows)]
    return native::foreground_executable(monitor.position().x, monitor.position().y);
    #[cfg(not(windows))]
    {
        let _ = monitor;
        None
    }
}

#[cfg(windows)]
mod native {
    use std::collections::BTreeSet;
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL},
        UI::WindowsAndMessaging::{
            EnumWindows, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindow,
            GetWindowTextLengthW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GW_CHILD,
            GW_HWNDNEXT,
        },
    };

    fn process_id(window: HWND) -> u32 {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
        pid
    }

    fn application(window: HWND) -> Option<String> {
        if window.is_null() || unsafe { window == GetDesktopWindow() || window == GetShellWindow() }
        {
            return None;
        }
        let pid = process_id(window);
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let name = crate::activity::executable_name(pid)?;
        if name != "applicationframehost.exe" {
            return Some(name);
        }
        // A classic UWP frame can be owned by a shell process. The child identifies the app.
        let mut child = unsafe { GetWindow(window, GW_CHILD) };
        for _ in 0..32 {
            if child.is_null() {
                break;
            }
            let app_pid = process_id(child);
            if app_pid != pid && app_pid != 0 && unsafe { IsWindowVisible(child) } != 0 {
                if let Some(name) = crate::activity::executable_name(app_pid) {
                    return Some(name);
                }
            }
            child = unsafe { GetWindow(child, GW_HWNDNEXT) };
        }
        None
    }

    pub(super) fn foreground_executable(x: i32, y: i32) -> Option<String> {
        let window = unsafe { GetForegroundWindow() };
        if window.is_null() || unsafe { IsIconic(window) != 0 || IsWindowVisible(window) == 0 } {
            return None;
        }
        let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONULL) };
        if monitor.is_null() {
            return None;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(monitor, &mut info) } == 0
            || (info.rcMonitor.left, info.rcMonitor.top) != (x, y)
        {
            return None;
        }
        application(window)
    }

    pub(super) fn open_apps() -> Vec<String> {
        unsafe extern "system" fn collect(window: HWND, output: LPARAM) -> i32 {
            if unsafe { IsWindowVisible(window) != 0 && GetWindowTextLengthW(window) > 0 } {
                if let Some(app) = application(window) {
                    unsafe { &mut *(output as *mut BTreeSet<String>) }.insert(app);
                }
            }
            1
        }
        let mut found = BTreeSet::<String>::new();
        unsafe {
            EnumWindows(
                Some(collect),
                (&mut found as *mut BTreeSet<String>) as LPARAM,
            )
        };
        found
            .into_iter()
            .filter(|name| name.ends_with(".exe") && name.len() <= 200)
            .collect()
    }
}
