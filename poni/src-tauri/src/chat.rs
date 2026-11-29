use super::lyrics_translation::{Language, Translation};
use super::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

const OLLAMA_CHAT: &str = "http://127.0.0.1:11434/api/chat";
const MAX_PROMPT: usize = 4_000;
const MAX_ANSWER: usize = 10_000;
const MAX_RESPONSE: usize = 128 * 1024;
const MAX_CONVERSATIONS: usize = 12;
const MAX_MESSAGES: usize = 24;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct ChatData {
    revision: u64,
    model: String,
    active: Option<Uuid>,
    conversations: Vec<Conversation>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Conversation {
    id: Uuid,
    title: String,
    messages: Vec<Message>,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
struct Message {
    role: Role,
    content: String,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Deserialize)]
struct OllamaResponse {
    message: Message,
    done: bool,
}

fn model_name(model: &str) -> Result<&str, String> {
    let model = model.trim();
    if model.is_empty()
        || model.len() > 120
        || !model.as_bytes()[0].is_ascii_alphanumeric()
        || !model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-_/:@".contains(&byte))
    {
        return Err("Enter an installed Ollama model name, such as qwen3:4b".into());
    }
    Ok(model)
}

impl ChatData {
    fn messages(&self, conversation_id: Option<Uuid>) -> Result<&[Message], String> {
        if self.active != conversation_id {
            return Err("The active conversation changed".into());
        }
        match conversation_id {
            None => Ok(&[]),
            Some(id) => self
                .conversations
                .iter()
                .find(|conversation| conversation.id == id)
                .map(|conversation| conversation.messages.as_slice())
                .ok_or_else(|| "Conversation no longer exists".into()),
        }
    }

    fn record(
        &mut self,
        conversation_id: Option<Uuid>,
        original: &[Message],
        model: &str,
        messages: Vec<Message>,
    ) -> Result<(), String> {
        if self.model != model || self.messages(conversation_id)? != original {
            return Err("The chat changed before the answer arrived. Send again to retry.".into());
        }
        let title = messages[0]
            .content
            .lines()
            .next()
            .unwrap_or("Chat")
            .chars()
            .take(60)
            .collect();
        if let Some(id) = conversation_id {
            let position = self
                .conversations
                .iter()
                .position(|conversation| conversation.id == id)
                .ok_or("Conversation no longer exists")?;
            let mut conversation = self.conversations.remove(position);
            conversation.messages = messages;
            self.conversations.insert(0, conversation);
        } else {
            let id = Uuid::new_v4();
            self.conversations.insert(
                0,
                Conversation {
                    id,
                    title,
                    messages,
                },
            );
            self.active = Some(id);
        }
        self.conversations.truncate(MAX_CONVERSATIONS);
        Ok(())
    }
}

async fn request_ollama(payload: Value) -> Result<Message, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "Cannot initialize the Ollama connection")?;
    let mut response = client
        .post(OLLAMA_CHAT)
        .json(&payload)
        .send()
        .await
        .map_err(|error| {
            if error.is_connect() {
                "Ollama is unavailable. Start Ollama on this computer and try again."
            } else if error.is_timeout() {
                "Ollama took too long to respond"
            } else {
                "Cannot contact the local Ollama service"
            }
        })?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("This model is not installed in Ollama".into());
    }
    if !response.status().is_success() {
        return Err(format!(
            "Ollama returned HTTP {}",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE as u64)
    {
        return Err("The Ollama response exceeds the size limit".into());
    }

    let mut body = Vec::new();
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "Cannot read the Ollama response")?
    {
        if body.len().saturating_add(bytes.len()) > MAX_RESPONSE {
            return Err("The Ollama response exceeds the size limit".into());
        }
        body.extend_from_slice(&bytes);
    }
    let answer: OllamaResponse =
        serde_json::from_slice(&body).map_err(|_| "Ollama returned an invalid response")?;
    if !answer.done
        || answer.message.role != Role::Assistant
        || answer.message.content.trim().is_empty()
    {
        return Err("Ollama returned no text answer".into());
    }
    Ok(answer.message)
}

async fn request_answer(model: &str, messages: &[Message]) -> Result<Message, String> {
    let mut message = request_ollama(json!({
        "model": model,
        "messages": messages,
        "stream": false,
        "options": {"num_predict": 768, "num_ctx": 4096},
    }))
    .await?;
    let mut end = message.content.len().min(MAX_ANSWER);
    while !message.content.is_char_boundary(end) {
        end -= 1;
    }
    message.content.truncate(end);
    Ok(message)
}

#[tauri::command]
pub(super) async fn translate_lyrics(
    store: State<'_, Mutex<Store>>,
    model: String,
    language: Language,
    lines: Vec<String>,
) -> Result<Vec<Option<String>>, String> {
    let model = model_name(&model)?;
    {
        let store = store.lock().map_err(|_| "Storage unavailable")?;
        if store.data.chat.model != model {
            return Err("The Ollama model changed".into());
        }
    }
    let translation = Translation::prepare(&lines, language)?;
    if translation.prompt.is_empty() {
        return translation.decode("");
    }
    let answer = request_ollama(json!({
        "model": model,
        "messages": [{"role": "user", "content": translation.prompt}],
        "stream": false,
        "think": false,
        "format": translation.format(),
        "options": {"num_predict": 8192, "num_ctx": 16384, "temperature": 0}
    }))
    .await?;
    translation.decode(&answer.content)
}

#[tauri::command]
pub(super) fn chat_state(store: State<'_, Mutex<Store>>) -> Result<ChatData, String> {
    Ok(store
        .lock()
        .map_err(|_| "Storage unavailable")?
        .data
        .chat
        .clone())
}

fn save(
    app: &AppHandle,
    store: &Mutex<Store>,
    edit: impl FnOnce(&mut ChatData) -> Result<(), String>,
) -> Result<ChatData, String> {
    let saved = store
        .lock()
        .map_err(|_| "Storage unavailable")?
        .update(|data| {
            edit(&mut data.chat)?;
            data.chat.revision = data.chat.revision.saturating_add(1);
            Ok(())
        })?
        .chat;
    for window in ["main", crate::buddy::CHAT_WINDOW] {
        let _ = app.emit_to(window, "poni-chat-changed", &saved);
    }
    Ok(saved)
}

#[tauri::command]
pub(super) fn chat_model(
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
    model: String,
) -> Result<ChatData, String> {
    let model = model_name(&model)?;
    save(&app, &store, |chat| {
        chat.model = model.to_owned();
        Ok(())
    })
}

#[tauri::command]
pub(super) fn chat_select(
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
    conversation_id: Option<Uuid>,
) -> Result<ChatData, String> {
    save(&app, &store, |chat| {
        if conversation_id.is_some_and(|id| !chat.conversations.iter().any(|item| item.id == id)) {
            return Err("Conversation no longer exists".into());
        }
        chat.active = conversation_id;
        Ok(())
    })
}

#[tauri::command]
pub(super) fn chat_delete(
    app: AppHandle,
    store: State<'_, Mutex<Store>>,
    conversation_id: Uuid,
) -> Result<ChatData, String> {
    save(&app, &store, |chat| {
        chat.conversations.retain(|item| item.id != conversation_id);
        if chat.active == Some(conversation_id) {
            chat.active = None;
        }
        Ok(())
    })
}

#[tauri::command]
pub(super) async fn chat_send(
    app: AppHandle,
    window: tauri::WebviewWindow,
    store: State<'_, Mutex<Store>>,
    buddy: State<'_, Mutex<crate::buddy::Runtime>>,
    conversation_id: Option<Uuid>,
    prompt: String,
) -> Result<ChatData, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.len() > MAX_PROMPT {
        return Err("Enter 1 to 4,000 bytes of text".into());
    }
    let mut reaction = crate::buddy::ChatReaction::begin(&buddy)?;
    let (model, original) = {
        let store = store.lock().map_err(|_| "Storage unavailable")?;
        let settings = &store.data.settings;
        if window.label() == crate::buddy::CHAT_WINDOW
            && (!settings.buddy.chat_enabled() || !settings.panel.enabled)
        {
            return Err("Enable Poni and Chat with Buddy in Settings".into());
        }
        let chat = &store.data.chat;
        (
            model_name(&chat.model)?.to_owned(),
            chat.messages(conversation_id)?.to_vec(),
        )
    };
    let mut messages = original.clone();
    if messages.len() >= MAX_MESSAGES {
        let oldest = messages.len() - (MAX_MESSAGES - 2);
        messages.drain(..oldest);
    }
    messages.push(Message {
        role: Role::User,
        content: prompt.to_owned(),
    });
    messages.push(request_answer(&model, &messages).await?);
    let saved = save(&app, &store, |chat| {
        chat.record(conversation_id, &original, &model, messages)
    })?;
    reaction.answered();
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_exchanges_and_rejects_replies_to_removed_conversations() {
        let mut state = ChatData {
            model: "qwen3:4b".into(),
            ..ChatData::default()
        };
        let messages = vec![
            Message {
                role: Role::User,
                content: "Hello".into(),
            },
            Message {
                role: Role::Assistant,
                content: "Hi".into(),
            },
        ];
        assert!(state
            .record(None, &[], "qwen3:4b", messages.clone())
            .is_ok());
        let original_id = state.active;
        let saved = serde_json::to_string(&state).unwrap();
        let mut restored: ChatData = serde_json::from_str(&saved).unwrap();
        assert_eq!(restored.messages(original_id).unwrap()[1].content, "Hi");
        restored.conversations.clear();
        restored.active = None;
        assert!(restored
            .record(original_id, &messages, "qwen3:4b", messages.clone())
            .is_err());
        assert!(restored.conversations.is_empty());
        assert!(model_name("https://other host").is_err());
    }
}
