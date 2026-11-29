use serde::{Deserialize, Serialize};
use std::time::Duration;

const API: &str = "https://lrclib.net/api";
const MAX_BODY: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Track {
    title: String,
    artist: String,
    album: Option<String>,
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    track_name: String,
    artist_name: String,
    album_name: Option<String>,
    duration: f64,
    instrumental: bool,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

#[derive(Serialize)]
pub(super) struct Lyrics {
    lines: Vec<(u64, String)>,
    plain: Option<String>,
    instrumental: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    romanized: Vec<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plain_romanized: Option<String>,
}

fn timestamp(tag: &str) -> Option<u64> {
    let (minutes, seconds) = tag.split_once(':')?;
    let minutes = minutes.parse::<u64>().ok()?;
    let (seconds, fraction) = seconds.split_once('.').unwrap_or((seconds, ""));
    let seconds = seconds.parse::<u64>().ok()?;
    if seconds >= 60 || minutes >= 1440 || fraction.len() > 3 {
        return None;
    }
    let millis = if fraction.is_empty() {
        0
    } else {
        if !fraction.bytes().all(|digit| digit.is_ascii_digit()) {
            return None;
        }
        fraction.parse::<u64>().ok()? * 10_u64.pow(3 - fraction.len() as u32)
    };
    Some(minutes * 60_000 + seconds * 1000 + millis)
}

fn synced(text: &str) -> Vec<(u64, String)> {
    let offset = text
        .lines()
        .find_map(|line| {
            line.trim()
                .strip_prefix("[offset:")?
                .strip_suffix(']')?
                .trim()
                .parse::<i64>()
                .ok()
        })
        .unwrap_or_default();
    let mut lines = Vec::new();
    for line in text.lines() {
        let mut rest = line.trim();
        let mut times = Vec::new();
        while let Some((tag, next)) = rest
            .strip_prefix('[')
            .and_then(|value| value.split_once(']'))
        {
            let Some(at) = timestamp(tag) else { break };
            times.push(at.saturating_add_signed(offset));
            rest = next;
        }
        lines.extend(times.into_iter().map(|at| (at, rest.trim().to_owned())));
    }
    lines.sort_by_key(|(at, _)| *at);
    lines.dedup();
    lines
}

async fn read<T: serde::de::DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T, String> {
    response = response
        .error_for_status()
        .map_err(|_| "LRCLIB is unavailable")?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BODY as u64)
    {
        return Err("Lyrics response is too large".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read lyrics")?
    {
        if body.len() + chunk.len() > MAX_BODY {
            return Err("Lyrics response is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "Invalid lyrics response".into())
}

fn same_text(left: &str, right: &str) -> bool {
    left.trim().to_lowercase() == right.trim().to_lowercase()
}

fn select(entries: Vec<Entry>, track: &Track) -> Option<Entry> {
    let expected = track.duration_ms.map(|value| value as f64 / 1000.0);
    entries
        .into_iter()
        .filter(|entry| {
            same_text(&entry.track_name, &track.title)
                && same_text(&entry.artist_name, &track.artist)
                && expected.is_none_or(|seconds| (entry.duration - seconds).abs() <= 5.0)
        })
        .min_by_key(|entry| {
            let album_match = track
                .album
                .as_deref()
                .zip(entry.album_name.as_deref())
                .is_some_and(|(expected, actual)| same_text(expected, actual));
            let distance = expected.map_or(0, |seconds| {
                ((entry.duration - seconds).abs() * 1000.0) as u64
            });
            (!album_match, distance, entry.synced_lyrics.is_none())
        })
}

#[tauri::command]
pub(super) async fn lookup_lyrics(track: Track) -> Result<Option<Lyrics>, String> {
    if track.title.trim().is_empty() || track.artist.trim().is_empty() {
        return Ok(None);
    }
    if track.title.len() > 512
        || track.artist.len() > 512
        || track.album.as_ref().is_some_and(|value| value.len() > 512)
    {
        return Err("Track information is too long".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("PoniRebuild/0.1 (https://github.com/wawan-wfs/WFS-Poni-Lab)")
        .build()
        .map_err(|_| "Could not prepare lyrics lookup")?;
    let query = [
        ("track_name", track.title.trim()),
        ("artist_name", track.artist.trim()),
    ];
    let mut result = None;
    if let Some(duration) = track.duration_ms.filter(|duration| *duration > 0) {
        let duration = (duration / 1000).to_string();
        let response = client
            .get(format!("{API}/get"))
            .query(&query)
            .query(&[
                ("album_name", track.album.as_deref().unwrap_or_default()),
                ("duration", &duration),
            ])
            .send()
            .await
            .map_err(|_| "LRCLIB is unavailable")?;
        if response.status() != reqwest::StatusCode::NOT_FOUND {
            result = Some(read::<Entry>(response).await?);
        }
    }
    if result.is_none() {
        let response = client
            .get(format!("{API}/search"))
            .query(&query)
            .send()
            .await
            .map_err(|_| "LRCLIB is unavailable")?;
        result = select(read::<Vec<Entry>>(response).await?, &track);
    }
    Ok(result.map(|entry| {
        use super::lyrics_romanization::{contains_kana, romanize};
        let japanese = contains_kana(&track.title)
            || contains_kana(&track.artist)
            || entry.synced_lyrics.as_deref().is_some_and(contains_kana)
            || entry.plain_lyrics.as_deref().is_some_and(contains_kana);
        let lines = entry
            .synced_lyrics
            .as_deref()
            .map(synced)
            .unwrap_or_default();
        let mut romanized: Vec<Option<String>> = lines
            .iter()
            .map(|(_, line)| romanize(line, japanese))
            .collect();
        if romanized.iter().all(Option::is_none) {
            romanized.clear();
        }
        let plain_romanized = if lines.is_empty() {
            entry
                .plain_lyrics
                .as_deref()
                .and_then(|plain| romanize(plain, japanese))
        } else {
            None
        };
        Lyrics {
            lines,
            plain: entry.plain_lyrics,
            instrumental: entry.instrumental,
            romanized,
            plain_romanized,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_repeated_timestamps_offsets_empty_lines_and_metadata() {
        assert_eq!(
            synced("[ar:Band]\n[offset:-50]\n[00:04.5][00:02.15] Hi\n[00:05.001]\n[00:60.000]Bad"),
            vec![
                (2100, "Hi".into()),
                (4450, "Hi".into()),
                (4951, String::new())
            ]
        );
    }
}
