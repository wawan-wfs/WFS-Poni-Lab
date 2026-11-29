use super::{AppData, Store};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Source {
    Todo,
    Timer,
    Pomodoro,
    Calendar,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Notification {
    id: Uuid,
    source: Source,
    title: String,
    body: String,
    created_at_ms: u64,
    read: bool,
}

pub(super) fn record(data: &mut AppData, source: Source, title: &str, body: &str, now: u64) {
    if !data.settings.notification_history {
        return;
    }
    let days = data.settings.notification_days.clamp(1, 90);
    let maximum = data.settings.notification_max.clamp(20, 1000);
    prune(&mut data.notifications, now, days, maximum);
    data.notifications.insert(
        0,
        Notification {
            id: Uuid::new_v4(),
            source,
            title: title.chars().take(160).collect(),
            body: body.chars().take(500).collect(),
            created_at_ms: now,
            read: false,
        },
    );
    data.notifications.truncate(usize::from(maximum));
}

fn prune(items: &mut Vec<Notification>, now: u64, days: u16, maximum: u16) {
    let cutoff = now.saturating_sub(DAY_MS * u64::from(days));
    items.retain(|item| item.created_at_ms >= cutoff);
    items.truncate(usize::from(maximum));
}

fn remove_snapshot(items: &mut Vec<Notification>, ids: &[Uuid]) {
    let selected: std::collections::HashSet<Uuid> = ids.iter().copied().collect();
    items.retain(|item| !selected.contains(&item.id));
}

fn now_ms() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .map_err(|error| error.to_string())
}

pub(super) fn record_for_app(
    app: &AppHandle,
    source: Source,
    title: &str,
    body: &str,
) -> Result<(), String> {
    let now = now_ms()?;
    let state = app.state::<Mutex<Store>>();
    let mut store = state.lock().map_err(|_| "Storage unavailable")?;
    store.update(|data| {
        record(data, source, title, body, now);
        Ok(())
    })?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Action {
    Read,
    ReadAll,
    Remove,
    Clear,
}

#[tauri::command]
pub(super) fn notification_history(
    state: State<'_, Mutex<Store>>,
) -> Result<Vec<Notification>, String> {
    let now = now_ms()?;
    let mut store = state.lock().map_err(|_| "Storage unavailable")?;
    if !store.data.settings.notification_history {
        return Ok(Vec::new());
    }
    let days = store.data.settings.notification_days.clamp(1, 90);
    let maximum = store.data.settings.notification_max.clamp(20, 1000);
    let cutoff = now.saturating_sub(DAY_MS * u64::from(days));
    let items = &store.data.notifications;
    if items.len() <= usize::from(maximum) && items.iter().all(|item| item.created_at_ms >= cutoff)
    {
        return Ok(items.clone());
    }
    let data = store.update(|data| {
        prune(&mut data.notifications, now, days, maximum);
        Ok(())
    })?;
    Ok(data.notifications)
}

#[tauri::command]
pub(super) fn update_notification_history(
    state: State<'_, Mutex<Store>>,
    action: Action,
    id: Option<Uuid>,
) -> Result<Vec<Notification>, String> {
    let now = now_ms()?;
    let mut store = state.lock().map_err(|_| "Storage unavailable")?;
    let days = store.data.settings.notification_days.clamp(1, 90);
    let maximum = store.data.settings.notification_max.clamp(20, 1000);
    let data = store.update(|data| {
        let items = &mut data.notifications;
        prune(items, now, days, maximum);
        match action {
            Action::Read => {
                let id = id.ok_or("Choose a notification")?;
                if let Some(item) = items.iter_mut().find(|item| item.id == id) {
                    item.read = true;
                }
            }
            Action::ReadAll => items.iter_mut().for_each(|item| item.read = true),
            Action::Remove => {
                let id = id.ok_or("Choose a notification")?;
                items.retain(|item| item.id != id);
            }
            Action::Clear => items.clear(),
        }
        Ok(())
    })?;
    Ok(data.notifications)
}

#[tauri::command]
pub(super) fn clear_notification_snapshot(
    state: State<'_, Mutex<Store>>,
    ids: Vec<Uuid>,
) -> Result<Vec<Notification>, String> {
    if ids.len() > 1000 {
        return Err("Too many notifications selected".into());
    }
    let now = now_ms()?;
    let mut store = state.lock().map_err(|_| "Storage unavailable")?;
    let days = store.data.settings.notification_days.clamp(1, 90);
    let maximum = store.data.settings.notification_max.clamp(20, 1000);
    let saved = store.update(|data| {
        prune(&mut data.notifications, now, days, maximum);
        remove_snapshot(&mut data.notifications, &ids);
        Ok(())
    })?;
    Ok(saved.notifications)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_keeps_latest_entries_and_prunes_expired_items() {
        let mut data = AppData::default();
        record(&mut data, Source::Todo, "Old", "Finished", 1000);
        let recent = 3 * DAY_MS + 1001;
        for i in 0..=200 {
            record(
                &mut data,
                Source::Timer,
                &i.to_string(),
                "Time is up",
                recent,
            );
        }
        assert_eq!(data.notifications.len(), 200);
        assert_eq!(data.notifications[0].title, "200");
        assert_eq!(data.notifications.last().unwrap().title, "1");
        assert!(data.notifications.iter().all(|item| !item.read));
        let saved = serde_json::to_string(&data).unwrap();
        let restored: AppData = serde_json::from_str(&saved).unwrap();
        assert_eq!(restored.notifications[0].id, data.notifications[0].id);
    }

    #[test]
    fn configured_limits_apply_to_new_and_existing_entries() {
        let mut data = AppData::default();
        data.settings.notification_days = 1;
        data.settings.notification_max = 20;
        record(&mut data, Source::Todo, "Old", "", 1);
        for index in 0..25 {
            record(&mut data, Source::Timer, &index.to_string(), "", DAY_MS + 2);
        }
        assert_eq!(data.notifications.len(), 20);
        assert_eq!(data.notifications.last().unwrap().title, "5");
        let mut saved = data.notifications.clone();
        prune(&mut saved, 2 * DAY_MS + 3, 1, 20);
        assert!(saved.is_empty());
    }

    #[test]
    fn disabled_history_does_not_record_notifications() {
        let mut data = AppData::default();
        data.settings.notification_history = false;
        record(&mut data, Source::Timer, "Timer", "Finished", 1);
        assert!(data.notifications.is_empty());
        data.settings.notification_history = true;
        record(&mut data, Source::Timer, "Timer", "Finished", 2);
        assert_eq!(data.notifications.len(), 1);
    }

    #[test]
    fn snapshot_preserves_notifications_arriving_after_confirmation() {
        let mut data = AppData::default();
        record(&mut data, Source::Todo, "Old", "", 1);
        let snapshot = data
            .notifications
            .iter()
            .map(|item| item.id)
            .collect::<Vec<_>>();
        record(&mut data, Source::Timer, "New", "", 2);
        remove_snapshot(&mut data.notifications, &snapshot);
        assert_eq!(data.notifications.len(), 1);
        assert_eq!(data.notifications[0].title, "New");
    }
}
