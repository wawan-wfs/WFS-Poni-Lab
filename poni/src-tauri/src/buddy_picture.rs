use crate::{settings, Store};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, State, WebviewWindow};
use uuid::Uuid;

const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Idle,
    Sleep,
    Talk,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Picture {
    id: Uuid,
    name: String,
    mime: PictureMime,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
enum PictureMime {
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/jpeg")]
    Jpeg,
    #[serde(rename = "image/webp")]
    Webp,
    #[serde(rename = "image/gif")]
    Gif,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Pictures {
    pub(super) idle: Option<Picture>,
    sleep: Option<Picture>,
    talk: Option<Picture>,
}

impl Pictures {
    fn get(&self, kind: Kind) -> &Option<Picture> {
        match kind {
            Kind::Idle => &self.idle,
            Kind::Sleep => &self.sleep,
            Kind::Talk => &self.talk,
        }
    }

    fn update(&mut self, kind: Kind, picture: Option<Picture>) {
        match kind {
            Kind::Idle => self.idle = picture,
            Kind::Sleep => self.sleep = picture,
            Kind::Talk => self.talk = picture,
        }
    }
}

fn picture_path(root: &Path, picture: &Picture) -> PathBuf {
    root.join(format!("buddy-picture-{}", picture.id))
}

fn profile_root(store: &Store) -> Result<PathBuf, String> {
    store
        .path
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Buddy picture folder unavailable".into())
}

fn validate_image(bytes: &[u8]) -> Result<PictureMime, String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Choose a picture up to 8 MB".into());
    }
    use image::ImageFormat;
    let format =
        image::guess_format(bytes).map_err(|_| "Choose a PNG, GIF, WebP or JPEG picture")?;
    let mime = match format {
        ImageFormat::Png => PictureMime::Png,
        ImageFormat::Jpeg => PictureMime::Jpeg,
        ImageFormat::WebP => PictureMime::Webp,
        ImageFormat::Gif => PictureMime::Gif,
        _ => return Err("Choose a PNG, GIF, WebP or JPEG picture".into()),
    };
    let (width, height) = image::ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "The selected picture could not be read")?;
    if width == 0 || height == 0 || width > 4096 || height > 4096 {
        return Err("Choose a picture no larger than 4096 × 4096 pixels".into());
    }
    Ok(mime)
}

fn file_bytes(file: fs::File) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Choose a picture up to 8 MB".into());
    }
    Ok(bytes)
}

fn replace_picture(
    store: &mut Store,
    kind: Kind,
    value: Option<Picture>,
) -> Result<settings::PoniSettings, String> {
    let root = profile_root(store)?;
    let old = store.data.settings.buddy.pictures.get(kind).clone();
    let updated = store.update(|data| {
        data.settings.buddy.pictures.update(kind, value);
        Ok(())
    })?;
    if let Some(old) = old {
        let _ = fs::remove_file(picture_path(&root, &old));
    }
    Ok(updated.settings)
}

#[tauri::command]
pub(super) async fn choose_buddy_picture(
    window: WebviewWindow,
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
    kind: Kind,
) -> Result<Option<settings::PoniSettings>, String> {
    if window.label() != "settings" {
        return Err("Choose a Buddy picture from Settings".into());
    }
    #[cfg(windows)]
    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Choose a Buddy picture")
        .add_filter("Buddy pictures", &["png", "gif", "webp", "jpg", "jpeg"])
        .pick_file()
        .await;
    #[cfg(not(windows))]
    let file: Option<PathBuf> = None;
    #[cfg(windows)]
    let file = file.map(|file| file.path().to_path_buf());
    let Some(file) = file else { return Ok(None) };
    let (bytes, picture) = tauri::async_runtime::spawn_blocking(move || {
        let bytes = file_bytes(fs::File::open(&file).map_err(|error| error.to_string())?)?;
        let mime = validate_image(&bytes)?;
        let name = file
            .file_name()
            .map(|name| name.to_string_lossy().chars().take(100).collect())
            .unwrap_or_else(|| "Picture".into());
        Ok::<_, String>((
            bytes,
            Picture {
                id: Uuid::new_v4(),
                name,
                mime,
            },
        ))
    })
    .await
    .map_err(|_| "Could not read the Buddy picture")??;
    let mut store = store.lock().map_err(|_| "Storage unavailable")?;
    let root = profile_root(&store)?;
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let path = picture_path(&root, &picture);
    let mut temporary =
        tempfile::NamedTempFile::new_in(&root).map_err(|error| error.to_string())?;
    temporary
        .write_all(&bytes)
        .map_err(|error| error.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temporary
        .persist_noclobber(&path)
        .map_err(|error| error.to_string())?;
    let saved = replace_picture(&mut store, kind, Some(picture));
    drop(store);
    match saved {
        Ok(saved) => {
            settings::publish(&app, &saved);
            Ok(Some(saved))
        }
        Err(error) => {
            let _ = fs::remove_file(path);
            Err(error)
        }
    }
}

#[tauri::command]
pub(super) fn clear_buddy_picture(
    window: WebviewWindow,
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
    kind: Kind,
) -> Result<settings::PoniSettings, String> {
    if window.label() != "settings" {
        return Err("Remove a Buddy picture from Settings".into());
    }
    let mut store = store.lock().map_err(|_| "Storage unavailable")?;
    let saved = replace_picture(&mut store, kind, None)?;
    drop(store);
    settings::publish(&app, &saved);
    Ok(saved)
}

#[tauri::command]
pub(super) fn buddy_picture(
    window: WebviewWindow,
    store: State<'_, Mutex<Store>>,
    kind: Kind,
    id: Uuid,
) -> Result<tauri::ipc::Response, String> {
    if window.label() != "buddy" {
        return Err("Only Buddy can read its picture".into());
    }
    let file = {
        let store = store.lock().map_err(|_| "Storage unavailable")?;
        let picture = store
            .data
            .settings
            .buddy
            .pictures
            .get(kind)
            .as_ref()
            .filter(|picture| picture.id == id)
            .ok_or("Buddy picture unavailable")?;
        fs::File::open(picture_path(&profile_root(&store)?, picture))
            .map_err(|error| error.to_string())?
    };
    Ok(tauri::ipc::Response::new(file_bytes(file)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_gif_and_rejects_bad_or_oversized_images() {
        let gif = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff\x21\xf9\x04\x01\x00\x00\x00\x00\x2c\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02\x44\x01\x00\x3b";
        assert!(matches!(validate_image(gif), Ok(PictureMime::Gif)));
        let mut oversized = gif.to_vec();
        oversized[6..8].copy_from_slice(&4097_u16.to_le_bytes());
        assert!(validate_image(&oversized).is_err());
        assert!(validate_image(b"GIF89a").is_err());
        assert!(validate_image(&vec![0; MAX_BYTES as usize + 1]).is_err());
    }
}
