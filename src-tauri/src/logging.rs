use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::Manager;

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const KEEP_FILES: usize = 3;
const LOG_NAME: &str = "readflow";

struct Logger {
    dir: PathBuf,
    file: Mutex<Option<File>>,
}

static LOGGER: OnceLock<Logger> = OnceLock::new();

#[derive(Serialize)]
struct Entry<'a> {
    ts: u128,
    level: &'a str,
    target: &'a str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<Value>,
}

fn log_path(dir: &Path) -> PathBuf {
    dir.join(format!("{LOG_NAME}.log"))
}

fn open_file(dir: &Path) -> Result<File, String> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path(dir))
        .map_err(|err| err.to_string())
}

pub fn init(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|err| err.to_string())?;
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let file = open_file(&dir)?;
    let _ = LOGGER.set(Logger {
        dir,
        file: Mutex::new(Some(file)),
    });
    log(
        "info",
        "app",
        "启动",
        Some(json!({ "version": env!("CARGO_PKG_VERSION") })),
    );
    Ok(())
}

fn rotate(dir: &Path) {
    for index in (1..KEEP_FILES).rev() {
        let from = dir.join(format!("{LOG_NAME}.{index}.log"));
        let to = dir.join(format!("{LOG_NAME}.{}.log", index + 1));
        if from.exists() {
            let _ = fs::rename(from, to);
        }
    }
    let base = log_path(dir);
    if base.exists() {
        let _ = fs::rename(base, dir.join(format!("{LOG_NAME}.1.log")));
    }
}

fn write_line(logger: &Logger, line: &str) {
    let mut slot = logger
        .file
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let too_large = slot
        .as_ref()
        .and_then(|file| file.metadata().ok())
        .is_some_and(|meta| meta.len() >= MAX_BYTES);
    if too_large {
        slot.take();
        rotate(&logger.dir);
        *slot = open_file(&logger.dir).ok();
    }
    if let Some(file) = slot.as_mut()
        && writeln!(file, "{line}").is_ok()
    {
        let _ = file.flush();
    }
}

pub fn log(level: &str, target: &str, message: &str, context: Option<Value>) {
    let Some(logger) = LOGGER.get() else {
        return;
    };
    let entry = Entry {
        ts: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or_default(),
        level,
        target,
        message: redact_text(message),
        context: context.map(redact_value),
    };
    if let Ok(line) = serde_json::to_string(&entry) {
        write_line(logger, &line);
    }
}

#[tauri::command]
pub fn log_event(level: String, target: String, message: String, context: Option<Value>) {
    let level = match level.as_str() {
        "error" | "warn" | "info" | "debug" => level,
        _ => "info".to_string(),
    };
    let target = target.chars().take(64).collect::<String>();
    let message = message.chars().take(2000).collect::<String>();
    log(&level, &target, &message, context);
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    ["key", "token", "secret", "password", "authorization"]
        .iter()
        .any(|needle| lower.contains(needle))
}

fn redact_value(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut output = Map::new();
            for (key, value) in map {
                let next = if is_sensitive_key(&key) {
                    Value::String("***".into())
                } else {
                    redact_value(value)
                };
                output.insert(key, next);
            }
            Value::Object(output)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(redact_value).collect()),
        Value::String(text) => Value::String(redact_text(&text)),
        other => other,
    }
}

fn is_token_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'+' | b'/' | b'=')
}

/// 去掉常见凭据形态（OpenAI Key、Bearer Token），避免写入日志文件。
pub fn redact_text(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut output = String::with_capacity(input.len());
    let mut index = 0;
    while index < bytes.len() {
        let rest = &input[index..];
        if rest.starts_with("sk-") {
            let mut end = index + 3;
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            if end > index + 3 {
                output.push_str("sk-***");
                index = end;
                continue;
            }
        }
        if rest.len() >= 7 && rest.is_char_boundary(7) && rest[..7].eq_ignore_ascii_case("bearer ")
        {
            output.push_str(&rest[..7]);
            index += 7;
            while index < bytes.len() && bytes[index] == b' ' {
                output.push(' ');
                index += 1;
            }
            while index < bytes.len() && is_token_char(bytes[index]) {
                index += 1;
            }
            output.push_str("***");
            continue;
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        output.push(ch);
        index += ch.len_utf8();
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_openai_key_and_bearer_token() {
        let output = redact_text("key=sk-proj-abc123 Bearer eyJhbGciOi.test");
        assert!(!output.contains("sk-proj-abc123"));
        assert!(!output.contains("eyJhbGciOi.test"));
        assert!(output.contains("sk-***"));
        assert!(output.contains("Bearer ***"));
    }

    #[test]
    fn redacts_sensitive_context_fields_recursively() {
        let value = json!({
            "apiKey": "secret-value",
            "nested": { "token": "abc", "safe": "ok" },
            "items": [{ "password": "pw" }]
        });
        let output = redact_value(value).to_string();
        assert!(!output.contains("secret-value"));
        assert!(!output.contains("\"abc\""));
        assert!(!output.contains("\"pw\""));
        assert!(output.contains("\"safe\":\"ok\""));
    }
}
