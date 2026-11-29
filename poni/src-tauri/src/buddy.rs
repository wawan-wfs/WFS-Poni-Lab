use crate::{buddy_picture, panel, Store};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewWindow,
};

const WINDOW: &str = "buddy";

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Character {
    #[default]
    Cat,
    Dog,
    Owl,
    Image,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Palette {
    #[default]
    Ginger,
    Black,
    White,
    Gray,
    Calico,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    Left,
    Center,
    #[default]
    Right,
    Free,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Position {
    x: i32,
    y: i32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Preferences {
    enabled: bool,
    character: Character,
    palette: Palette,
    side: Side,
    size: u16,
    opacity: u8,
    sleep: bool,
    hide_open: bool,
    auto_hide: bool,
    chat: bool,
    position: Option<Position>,
    pub(super) pictures: buddy_picture::Pictures,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: false,
            character: Character::Cat,
            palette: Palette::Ginger,
            side: Side::Right,
            size: 76,
            opacity: 100,
            sleep: true,
            hide_open: false,
            auto_hide: true,
            chat: true,
            position: None,
            pictures: buddy_picture::Pictures::default(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Patch {
    enabled: Option<bool>,
    character: Option<Character>,
    palette: Option<Palette>,
    side: Option<Side>,
    size: Option<u16>,
    opacity: Option<u8>,
    sleep: Option<bool>,
    hide_open: Option<bool>,
    auto_hide: Option<bool>,
    chat: Option<bool>,
}

impl Preferences {
    pub(super) fn apply(&mut self, patch: Patch) -> Result<(), String> {
        if patch
            .size
            .is_some_and(|value| !(50..=120).contains(&value) || value % 2 != 0)
        {
            return Err("Choose a Buddy size between 50 and 120 pixels".into());
        }
        if patch
            .opacity
            .is_some_and(|value| !(20..=100).contains(&value) || value % 5 != 0)
        {
            return Err("Choose a Buddy opacity from 20 to 100 percent".into());
        }
        self.enabled = patch.enabled.unwrap_or(self.enabled);
        self.character = patch.character.unwrap_or(self.character);
        self.palette = patch.palette.unwrap_or(self.palette);
        self.side = patch.side.unwrap_or(self.side);
        self.size = patch.size.unwrap_or(self.size);
        self.opacity = patch.opacity.unwrap_or(self.opacity);
        self.sleep = patch.sleep.unwrap_or(self.sleep);
        self.hide_open = patch.hide_open.unwrap_or(self.hide_open);
        self.auto_hide = patch.auto_hide.unwrap_or(self.auto_hide);
        self.chat = patch.chat.unwrap_or(self.chat);
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Geometry {
    origin: PhysicalPosition<i32>,
    size: u32,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
pub(super) struct Frame {
    visible: bool,
    x: i32,
    y: i32,
    sleeping: bool,
    music: bool,
    thinking: bool,
    talking: bool,
}

#[derive(Default)]
pub(super) struct Runtime {
    creating: bool,
    retry: Option<Instant>,
    frame: Frame,
    geometry: Option<Geometry>,
    drag_offset: Option<PhysicalPosition<f64>>,
    click_through: Option<bool>,
    capture_protected: bool,
    music: bool,
    chat_requests: usize,
    last_answer: Option<Instant>,
}

pub(super) struct ChatReaction<'a> {
    runtime: &'a Mutex<Runtime>,
    answered: bool,
}

impl<'a> ChatReaction<'a> {
    pub(super) fn begin(runtime: &'a Mutex<Runtime>) -> Self {
        if let Ok(mut state) = runtime.lock() {
            state.chat_requests += 1;
        }
        Self {
            runtime,
            answered: false,
        }
    }

    pub(super) fn answered(&mut self) {
        self.answered = true;
    }
}

impl Drop for ChatReaction<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.runtime.lock() {
            state.chat_requests -= 1;
            if self.answered {
                state.last_answer = Some(Instant::now());
            }
        }
    }
}

fn create(app: &AppHandle, state: &mut Runtime, enabled: bool) {
    if !enabled || state.creating || state.retry.is_some_and(|time| time > Instant::now()) {
        return;
    }
    state.creating = true;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let created = tauri::WebviewWindowBuilder::new(
            &app,
            WINDOW,
            tauri::WebviewUrl::App("buddy.html".into()),
        )
        .title("Poni Buddy")
        .inner_size(76.0, 76.0)
        .min_inner_size(1.0, 1.0)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build();
        let runtime = app.state::<Mutex<Runtime>>();
        if let Ok(mut state) = runtime.lock() {
            state.creating = false;
            state.retry = created
                .is_err()
                .then(|| Instant::now() + Duration::from_secs(3));
            state.geometry = None;
            state.frame = Frame::default();
            state.click_through = None;
            state.capture_protected = false;
        };
    });
}

fn rounded(px: f64) -> i32 {
    px.round() as i32
}

fn clamp_to_monitor(
    point: PhysicalPosition<i32>,
    size: u32,
    monitor: &Monitor,
) -> PhysicalPosition<i32> {
    let area = monitor.work_area();
    let max_x = area
        .position
        .x
        .saturating_add(area.size.width.saturating_sub(size) as i32);
    let max_y = area
        .position
        .y
        .saturating_add(area.size.height.saturating_sub(size) as i32);
    PhysicalPosition::new(
        point.x.clamp(area.position.x, max_x),
        point.y.clamp(area.position.y, max_y),
    )
}

fn free_geometry(
    window: &WebviewWindow,
    prefs: &Preferences,
    point: Option<PhysicalPosition<i32>>,
) -> Option<Geometry> {
    let monitor = point
        .and_then(|p| {
            window
                .monitor_from_point(f64::from(p.x), f64::from(p.y))
                .ok()
                .flatten()
        })
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let size = rounded(f64::from(prefs.size) * monitor.scale_factor()).max(1) as u32;
    let point = point.unwrap_or_else(|| {
        let area = monitor.work_area();
        PhysicalPosition::new(
            area.position
                .x
                .saturating_add(area.size.width.saturating_sub(size + 40) as i32),
            area.position.y.saturating_add(90),
        )
    });
    Some(Geometry {
        origin: clamp_to_monitor(point, size, &monitor),
        size,
    })
}

fn attached_geometry(prefs: &Preferences, anchor: panel::BuddyAnchor) -> Option<Geometry> {
    if anchor.auto_hidden && prefs.auto_hide {
        return None;
    }
    let size = rounded(f64::from(prefs.size) * anchor.scale).max(1) as u32;
    let w = f64::from(anchor.size.width);
    let scale = f64::from(size);
    let offset = if w < scale * 1.4 || prefs.side == Side::Center {
        (w - scale) / 2.0
    } else if prefs.side == Side::Left {
        scale * 0.15
    } else {
        w - scale * 1.15
    };
    let y = if anchor.auto_hidden {
        anchor.origin.y
    } else if prefs.character == Character::Image && prefs.pictures.idle.is_some() {
        anchor
            .origin
            .y
            .saturating_add(anchor.size.height as i32)
            .saturating_sub(rounded(anchor.scale * 3.0))
    } else {
        anchor
            .origin
            .y
            .saturating_add(anchor.size.height as i32)
            .saturating_sub(rounded(scale * 0.22))
    };
    Some(Geometry {
        origin: PhysicalPosition::new(anchor.origin.x.saturating_add(rounded(offset)), y),
        size,
    })
}

pub(super) fn synchronize(
    app: &AppHandle,
    main: &WebviewWindow,
    panel: &panel::Presentation,
    prefs: Preferences,
    show_in_screenshots: bool,
) {
    let state = app.state::<Mutex<Runtime>>();
    let Ok(mut state) = state.lock() else { return };
    let Some(window) = app.get_webview_window(WINDOW) else {
        create(app, &mut state, prefs.enabled);
        return;
    };
    let protect = !show_in_screenshots;
    if state.capture_protected != protect && window.set_content_protected(protect).is_ok() {
        state.capture_protected = protect;
    }
    let cursor = window.cursor_position().ok();
    let hide = !prefs.enabled || (prefs.hide_open && panel.open) || panel.snoozed();
    if prefs.side != Side::Free || hide {
        state.drag_offset = None;
    }
    let geometry = if hide {
        None
    } else if prefs.side == Side::Free {
        let pos = match (state.drag_offset, cursor) {
            (Some(offset), Some(cursor)) => Some(PhysicalPosition::new(
                rounded(cursor.x - offset.x),
                rounded(cursor.y - offset.y),
            )),
            _ => prefs
                .position
                .map(|point| PhysicalPosition::new(point.x, point.y)),
        };
        free_geometry(main, &prefs, pos)
    } else {
        panel
            .buddy_anchor()
            .and_then(|anchor| attached_geometry(&prefs, anchor))
    };
    let Some(g) = geometry else {
        if state.frame.visible {
            let _ = window.hide();
            state.frame = Frame::default();
            let _ = window.emit("poni-buddy-frame", state.frame);
        }
        return;
    };
    if state.geometry != Some(g) {
        if window.set_size(PhysicalSize::new(g.size, g.size)).is_err()
            || panel::position_client(&window, g.origin).is_err()
        {
            return;
        }
        state.geometry = Some(g);
    }
    let (rel_x, rel_y) = cursor.map_or((0.0, 0.0), |p| {
        (p.x - f64::from(g.origin.x), p.y - f64::from(g.origin.y))
    });
    let size = f64::from(g.size);
    let hit = rel_x >= size * 0.15
        && rel_x <= size * 0.85
        && rel_y >= size * 0.14
        && rel_y <= size * 0.94;
    let passthrough =
        state.drag_offset.is_none() && (!(prefs.chat || prefs.side == Side::Free) || !hit);
    if state.click_through != Some(passthrough)
        && window.set_ignore_cursor_events(passthrough).is_ok()
    {
        state.click_through = Some(passthrough);
    }
    if !state.frame.visible && window.show().is_err() {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let thinking = state.chat_requests > 0;
    let frame = Frame {
        visible: true,
        x: rounded((rel_x - size / 2.0) / scale),
        y: rounded((rel_y - size / 2.0) / scale),
        sleeping: prefs.sleep && crate::activity::idle_millis().is_some_and(|ms| ms >= 45_000),
        music: state.music,
        thinking,
        talking: thinking
            || state
                .last_answer
                .is_some_and(|time| time.elapsed() < Duration::from_millis(2500)),
    };
    if state.frame != frame {
        state.frame = frame;
        let _ = window.emit("poni-buddy-frame", frame);
    }
}

#[tauri::command]
pub(super) fn buddy_frame(
    window: WebviewWindow,
    runtime: State<'_, Mutex<Runtime>>,
) -> Result<Frame, String> {
    if window.label() != WINDOW {
        return Err("Only Buddy can read its position".into());
    }
    Ok(runtime.lock().map_err(|_| "Buddy is unavailable")?.frame)
}

#[tauri::command]
pub(super) fn buddy_music(
    window: WebviewWindow,
    runtime: State<'_, Mutex<Runtime>>,
    playing: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the notch can update music".into());
    }
    runtime.lock().map_err(|_| "Buddy is unavailable")?.music = playing;
    Ok(())
}

#[tauri::command]
pub(super) fn drag_buddy(
    window: WebviewWindow,
    runtime: State<'_, Mutex<Runtime>>,
    store: State<'_, Mutex<Store>>,
    phase: String,
) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("Only Buddy can be moved".into());
    }
    let prefs = store
        .lock()
        .map_err(|_| "Storage unavailable")?
        .data
        .settings
        .buddy
        .clone();
    if !prefs.enabled || prefs.side != Side::Free {
        return Err("Set Buddy free before moving it".into());
    }
    let mut state = runtime.lock().map_err(|_| "Buddy is unavailable")?;
    match phase.as_str() {
        "start" => {
            let cursor = window
                .cursor_position()
                .map_err(|error| error.to_string())?;
            let geometry = state.geometry.ok_or("Buddy position unavailable")?;
            state.drag_offset = Some(PhysicalPosition::new(
                cursor.x - f64::from(geometry.origin.x),
                cursor.y - f64::from(geometry.origin.y),
            ));
        }
        "finish" => {
            if let Some(offset) = state.drag_offset.take() {
                let cursor = window
                    .cursor_position()
                    .map_err(|error| error.to_string())?;
                let point = PhysicalPosition::new(
                    rounded(cursor.x - offset.x),
                    rounded(cursor.y - offset.y),
                );
                let g = free_geometry(&window, &prefs, Some(point))
                    .ok_or("Buddy display unavailable")?;
                drop(state);
                store
                    .lock()
                    .map_err(|_| "Storage unavailable")?
                    .update(|data| {
                        data.settings.buddy.position = Some(Position {
                            x: g.origin.x,
                            y: g.origin.y,
                        });
                        Ok(())
                    })?;
            }
        }
        "cancel" => state.drag_offset = None,
        _ => return Err("Unknown Buddy move action".into()),
    }
    Ok(())
}

#[tauri::command]
pub(super) fn buddy_open_chat(
    window: WebviewWindow,
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("Only Buddy can open its Chat".into());
    }
    let prefs = store
        .lock()
        .map_err(|_| "Storage unavailable")?
        .data
        .settings
        .buddy
        .clone();
    if !prefs.enabled || !prefs.chat {
        return Err("Enable Chat with Buddy in Settings".into());
    }
    crate::show_poni_module(app, store, "chat".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buddy_uses_notch_geometry_and_respects_auto_hide() {
        let mut prefs = Preferences::default();
        let mut anchor = panel::BuddyAnchor {
            origin: PhysicalPosition::new(100, 100),
            size: PhysicalSize::new(200, 32),
            scale: 1.0,
            auto_hidden: false,
        };
        let right = attached_geometry(&prefs, anchor).unwrap();
        assert_eq!(right.origin, PhysicalPosition::new(213, 115));
        prefs.side = Side::Center;
        let anchor_at = |auto_hidden| panel::BuddyAnchor {
            origin: PhysicalPosition::new(100, 100),
            size: PhysicalSize::new(200, 32),
            scale: 1.0,
            auto_hidden,
        };
        let middle = attached_geometry(&prefs, anchor_at(false)).unwrap();
        assert_eq!(middle.origin, PhysicalPosition::new(162, 115));
        anchor = anchor_at(true);
        assert!(attached_geometry(&prefs, anchor).is_none());
        prefs.auto_hide = false;
        assert_eq!(
            attached_geometry(&prefs, anchor_at(true)).unwrap().origin.y,
            100
        );
    }

    #[test]
    fn buddy_chat_reaction_counts_pending_requests_and_records_success() {
        let runtime = Mutex::new(Runtime::default());
        let mut successful = ChatReaction::begin(&runtime);
        let unsuccessful = ChatReaction::begin(&runtime);
        assert_eq!(runtime.lock().unwrap().chat_requests, 2);
        drop(unsuccessful);
        assert_eq!(runtime.lock().unwrap().chat_requests, 1);
        assert!(runtime.lock().unwrap().last_answer.is_none());
        successful.answered();
        drop(successful);
        assert_eq!(runtime.lock().unwrap().chat_requests, 0);
        assert!(runtime.lock().unwrap().last_answer.is_some());
    }
}
