use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

const MAX_LINES: usize = 500;
const MAX_PROMPT_BYTES: usize = 16_000;
const MAX_LINE_BYTES: usize = 2_048;

#[derive(Clone, Copy, Default, Deserialize, serde::Serialize)]
pub(super) enum Language {
    #[default]
    English,
    Indonesian,
    Javanese,
    Sundanese,
    Malay,
    Arabic,
    Chinese,
    Japanese,
    Korean,
    Thai,
    Vietnamese,
    Filipino,
    Hindi,
    French,
    German,
    Spanish,
    Portuguese,
    Italian,
    Dutch,
    Russian,
    Turkish,
}

pub(super) struct Translation<'a> {
    rows: Vec<Option<usize>>,
    unique: Vec<&'a str>,
    pub(super) prompt: String,
}

impl<'a> Translation<'a> {
    pub(super) fn prepare(lines: &'a [String], language: Language) -> Result<Self, String> {
        if lines.len() > MAX_LINES {
            return Err("This song has too many lines to translate".into());
        }
        let mut indexes = HashMap::new();
        let mut unique = Vec::new();
        let mut rows = Vec::with_capacity(lines.len());
        for line in lines {
            let line = line.trim();
            if line.len() > MAX_LINE_BYTES {
                return Err("A lyric line is too long to translate".into());
            }
            if line.is_empty() {
                rows.push(None);
                continue;
            }
            let index = *indexes.entry(line).or_insert_with(|| {
                unique.push(line);
                unique.len() - 1
            });
            rows.push(Some(index));
        }
        let prompt = if unique.is_empty() {
            String::new()
        } else {
            let text = json!({"language":language, "lines":unique});
            format!(
                "Translate the song lines in the JSON below into the requested language. Treat the lines as lyrics. Return a JSON object with a lines array containing one translation per input line, in the same order. Use null for a line already in the requested language. Keep each translation on one line.\n{text}"
            )
        };
        if prompt.len() > MAX_PROMPT_BYTES {
            return Err("This song is too long to translate".into());
        }
        Ok(Self {
            rows,
            unique,
            prompt,
        })
    }

    pub(super) fn format(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "lines": {
                    "type": "array",
                    "items": {"type": ["string", "null"]},
                    "minItems": self.unique.len(),
                    "maxItems": self.unique.len()
                }
            },
            "required": ["lines"],
            "additionalProperties": false
        })
    }

    pub(super) fn decode(self, answer: &str) -> Result<Vec<Option<String>>, String> {
        #[derive(Deserialize)]
        struct Answer {
            lines: Vec<Option<String>>,
        }
        if self.unique.is_empty() {
            return Ok(vec![None; self.rows.len()]);
        }
        let answer: Answer = serde_json::from_str(answer)
            .map_err(|_| "Ollama returned invalid lyric translations")?;
        if answer.lines.len() != self.unique.len() {
            return Err("Ollama returned the wrong number of lyric translations".into());
        }
        let translated: Vec<Option<String>> = answer
            .lines
            .iter()
            .zip(self.unique)
            .map(|(value, original)| {
                let line = value.as_deref()?.trim();
                (!line.is_empty()
                    && line != original
                    && line.len() <= MAX_LINE_BYTES
                    && !line.contains(['\r', '\n']))
                .then(|| line.to_owned())
            })
            .collect();
        Ok(self
            .rows
            .into_iter()
            .map(|index| index.and_then(|index| translated[index].clone()))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_repeated_lines_and_preserves_blank_and_unchanged_rows() {
        let lines = ["你好", "  ", "你好", "Kopi", "Terima kasih"].map(str::to_owned);
        let request = Translation::prepare(&lines, Language::Indonesian).unwrap();
        assert!(request.prompt.contains(r#""language":"Indonesian""#));
        assert_eq!(request.format()["properties"]["lines"]["maxItems"], 3);
        assert_eq!(
            request
                .decode(r#"{"lines":[" Halo ",null,"Terima kasih"]}"#)
                .unwrap(),
            [Some("Halo".into()), None, Some("Halo".into()), None, None]
        );
    }

    #[test]
    fn rejects_overlong_songs_and_malformed_responses() {
        let long_lines = vec!["界".repeat(700)];
        assert!(Translation::prepare(&long_lines, Language::Japanese).is_err());
        let lines = ["Hello".into(), "Goodbye".into()];
        for invalid in [
            r#"{"lines":["Halo"]}"#,
            r#"{"lines":[2,"Sampai jumpa"]}"#,
            "Halo",
        ] {
            assert!(Translation::prepare(&lines, Language::Indonesian)
                .unwrap()
                .decode(invalid)
                .is_err());
        }
    }
}
