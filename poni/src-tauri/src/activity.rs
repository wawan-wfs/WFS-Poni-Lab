#[cfg(windows)]
pub(super) fn desktop_available() -> bool {
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME,
    };
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return false;
        }
        let mut name = [0u16; 64];
        let mut written = 0;
        let ok = GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            (name.len() * 2) as u32,
            &mut written,
        );
        CloseDesktop(desktop);
        let length = name
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(name.len());
        ok != 0 && String::from_utf16_lossy(&name[..length]).eq_ignore_ascii_case("Default")
    }
}

#[cfg(not(windows))]
pub(super) fn desktop_available() -> bool {
    true
}

#[cfg(windows)]
pub(super) fn idle_millis() -> Option<u32> {
    use windows_sys::Win32::{
        System::SystemInformation::GetTickCount,
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };
    let mut input = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        (GetLastInputInfo(&mut input) != 0).then(|| GetTickCount().wrapping_sub(input.dwTime))
    }
}

#[cfg(not(windows))]
pub(super) fn idle_millis() -> Option<u32> {
    None
}

#[cfg(windows)]
pub(super) fn executable_name(pid: u32) -> Option<String> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut name = [0_u16; 1024];
    let mut size = name.len() as u32;
    let result = unsafe {
        let result = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size);
        CloseHandle(process);
        result
    };
    if result == 0 {
        return None;
    }
    let path = String::from_utf16_lossy(&name[..size as usize]);
    Some(
        std::path::Path::new(&path)
            .file_name()?
            .to_str()?
            .to_lowercase(),
    )
}
