use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Preferences {
    enabled: bool,
    lock_keys: bool,
    input_language: bool,
    caps_mark: bool,
    language_mark: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            lock_keys: true,
            input_language: true,
            caps_mark: false,
            language_mark: false,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Patch {
    enabled: Option<bool>,
    lock_keys: Option<bool>,
    input_language: Option<bool>,
    caps_mark: Option<bool>,
    language_mark: Option<bool>,
}

impl Preferences {
    pub(super) fn apply(&mut self, patch: Patch) {
        self.enabled = patch.enabled.unwrap_or(self.enabled);
        self.lock_keys = patch.lock_keys.unwrap_or(self.lock_keys);
        self.input_language = patch.input_language.unwrap_or(self.input_language);
        self.caps_mark = patch.caps_mark.unwrap_or(self.caps_mark);
        self.language_mark = patch.language_mark.unwrap_or(self.language_mark);
    }
}

#[derive(Default, Serialize)]
pub(super) struct KeyboardState {
    caps: bool,
    num: bool,
    scroll: bool,
    language_code: Option<String>,
    language_name: Option<String>,
    layout: Option<String>,
    layout_count: u32,
}

#[tauri::command]
pub(super) fn keyboard_indicators(window: tauri::WebviewWindow) -> Result<KeyboardState, String> {
    if window.label() != "main" {
        return Err("Keyboard state is available to the notch".into());
    }
    Ok(read_state())
}

#[cfg(not(windows))]
fn read_state() -> KeyboardState {
    KeyboardState::default()
}

#[cfg(windows)]
fn read_state() -> KeyboardState {
    use windows_sys::Win32::{
        Globalization::{GetLocaleInfoW, LOCALE_SISO639LANGNAME2, LOCALE_SLANGUAGE},
        UI::{
            Input::KeyboardAndMouse::{
                GetKeyState, GetKeyboardLayout, GetKeyboardLayoutList, VK_CAPITAL, VK_NUMLOCK,
                VK_SCROLL,
            },
            WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
        },
    };

    let layout = unsafe {
        let front = GetForegroundWindow();
        let thread = if front.is_null() {
            0
        } else {
            GetWindowThreadProcessId(front, std::ptr::null_mut())
        };
        GetKeyboardLayout(thread)
    };
    let language_id = (layout as usize & 0xffff) as u32;
    let read_language = |kind| {
        let mut buffer = [0; 96];
        let size =
            unsafe { GetLocaleInfoW(language_id, kind, buffer.as_mut_ptr(), buffer.len() as i32) };
        (size > 1).then(|| String::from_utf16_lossy(&buffer[..size as usize - 1]))
    };
    let locked = |key| unsafe { GetKeyState(i32::from(key)) & 1 != 0 };
    KeyboardState {
        caps: locked(VK_CAPITAL),
        num: locked(VK_NUMLOCK),
        scroll: locked(VK_SCROLL),
        language_code: read_language(LOCALE_SISO639LANGNAME2).map(|code| code.to_uppercase()),
        language_name: read_language(LOCALE_SLANGUAGE),
        layout: (!layout.is_null()).then(|| format!("{:08x}", layout as usize & 0xffff_ffff)),
        layout_count: unsafe { GetKeyboardLayoutList(0, std::ptr::null_mut()) }.max(0) as u32,
    }
}
