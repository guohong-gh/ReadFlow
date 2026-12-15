use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::secrets;

const KEYRING_SERVICE: &str = "com.readflow";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const TEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
    pub retryable: bool,
}

impl AiError {
    fn new(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
            retryable,
        }
    }

    fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderConfig {
    pub provider_id: String,
    pub base_url: String,
    pub model: String,
    pub temperature: f64,
    pub max_output_tokens: u32,
    /// DeepSeek 思考模式；None 表示不发送 `thinking` 字段。
    #[serde(default)]
    pub thinking: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestInput {
    pub config: AiProviderConfig,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamInput {
    pub request_id: String,
    pub config: AiProviderConfig,
    pub messages: Vec<AiMessage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model_echo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiDeltaEvent {
    delta: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiDoneEvent {
    finish_reason: String,
    usage: Option<AiUsage>,
}

#[derive(Default)]
pub struct AiState {
    cancellations: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

#[derive(Deserialize)]
struct ChatResponse {
    model: Option<String>,
}

#[derive(Deserialize)]
struct StreamChunk {
    choices: Vec<StreamChoice>,
    usage: Option<UsagePayload>,
    error: Option<Value>,
}

#[derive(Deserialize)]
struct StreamChoice {
    delta: Option<DeltaPayload>,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct DeltaPayload {
    content: Option<String>,
}

#[derive(Deserialize)]
struct UsagePayload {
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    total_tokens: Option<u64>,
}

fn validate_provider_id(value: &str) -> Result<String, AiError> {
    let id = value.trim();
    if id.is_empty() || id.len() > 32 {
        return Err(AiError::new(
            "AI_INVALID_PROVIDER",
            "Provider 标识无效",
            false,
        ));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AiError::new(
            "AI_INVALID_PROVIDER",
            "Provider 标识只能包含字母、数字、- 和 _",
            false,
        ));
    }
    Ok(id.to_string())
}

fn key_account(provider_id: &str) -> String {
    format!("provider:{provider_id}")
}

fn is_local_or_private_host(host: &str) -> bool {
    let host = host.trim_matches(&['[', ']'][..]);
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

fn validate_base_url(value: &str) -> Result<String, AiError> {
    let url = value.trim().trim_end_matches('/');
    if url.is_empty() {
        return Err(AiError::new("AI_INVALID_URL", "请填写 Base URL", false));
    }
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| AiError::new("AI_INVALID_URL", "Base URL 格式无效，请填写完整地址", false))?;
    match parsed.scheme() {
        "https" => {}
        "http" if parsed.host_str().is_some_and(is_local_or_private_host) => {}
        "http" => {
            return Err(AiError::new(
                "AI_INVALID_URL",
                "远程 Base URL 必须使用 https://；仅本机或局域网地址可使用 http://",
                false,
            ));
        }
        _ => {
            return Err(AiError::new(
                "AI_INVALID_URL",
                "Base URL 必须以 http:// 或 https:// 开头",
                false,
            ));
        }
    }
    if parsed.host_str().is_none() {
        return Err(AiError::new("AI_INVALID_URL", "Base URL 缺少主机名", false));
    }
    Ok(url.to_string())
}

fn validate_config(config: &AiProviderConfig) -> Result<String, AiError> {
    validate_provider_id(&config.provider_id)?;
    if config.model.trim().is_empty() {
        return Err(AiError::new("AI_INVALID_MODEL", "请填写模型名", false));
    }
    if !(0.0..=2.0).contains(&config.temperature) || !config.temperature.is_finite() {
        return Err(AiError::new(
            "AI_INVALID_TEMPERATURE",
            "温度必须在 0.0–2.0 之间",
            false,
        ));
    }
    if !(1..=8192).contains(&config.max_output_tokens) {
        return Err(AiError::new(
            "AI_INVALID_MAX_TOKENS",
            "输出上限必须在 1–8192 之间",
            false,
        ));
    }
    match config.thinking.as_deref() {
        None | Some("enabled") | Some("disabled") => {}
        Some(_) => {
            return Err(AiError::new(
                "AI_INVALID_THINKING",
                "思考模式只支持 enabled 或 disabled",
                false,
            ));
        }
    }
    validate_base_url(&config.base_url)
}

fn chat_url(base_url: &str) -> String {
    if base_url.ends_with("/chat/completions") {
        base_url.to_string()
    } else {
        format!("{base_url}/chat/completions")
    }
}

fn key_for_provider(provider_id: &str) -> Result<Option<String>, AiError> {
    let account = key_account(&validate_provider_id(provider_id)?);
    secrets::get(KEYRING_SERVICE, &account).map_err(|detail| {
        AiError::new("AI_KEYRING_ERROR", "读取系统凭据失败", false).with_detail(detail)
    })
}

fn map_send_error(err: reqwest::Error) -> AiError {
    if err.is_timeout() {
        return AiError::new("AI_TIMEOUT", "AI 请求超时，请检查网络后重试", true)
            .with_detail(err.to_string());
    }
    if err.is_body() || err.is_decode() {
        return AiError::new("AI_NETWORK", "AI 连接中断，请重试", true)
            .with_detail(err.to_string());
    }
    if err.is_connect() || err.is_request() {
        return AiError::new(
            "AI_NETWORK",
            "无法连接 AI 服务，请检查 Base URL 或网络",
            true,
        )
        .with_detail(err.to_string());
    }
    AiError::new("AI_NETWORK", "AI 请求失败，请稍后重试", true).with_detail(err.to_string())
}

fn map_http_error(status: reqwest::StatusCode, body: &str) -> AiError {
    let detail = body.chars().take(500).collect::<String>();
    match status.as_u16() {
        401 | 403 => AiError::new("AI_AUTH", "API Key 无效或无权限", false).with_detail(detail),
        404 => AiError::new("AI_ENDPOINT", "接口地址不存在，请检查 Base URL", false)
            .with_detail(detail),
        429 => AiError::new("AI_RATE_LIMIT", "请求过于频繁，请稍后重试", true).with_detail(detail),
        400 => AiError::new("AI_BAD_REQUEST", "AI 服务拒绝了请求", false).with_detail(detail),
        code if code >= 500 => {
            AiError::new("AI_PROVIDER_ERROR", "AI 服务暂时不可用", true).with_detail(detail)
        }
        _ => AiError::new("AI_PROVIDER_ERROR", "AI 服务返回异常", true).with_detail(detail),
    }
}

fn usage_from_payload(value: Option<UsagePayload>) -> Option<AiUsage> {
    value.map(|usage| AiUsage {
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
    })
}

async fn send_test(
    config: &AiProviderConfig,
    url: &str,
    key: Option<&str>,
) -> Result<AiTestResult, AiError> {
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TEST_TIMEOUT)
        .build()
        .map_err(map_send_error)?;
    let started = Instant::now();
    let mut request = client.post(url).json(&json!({
        "model": config.model.trim(),
        "messages": [{ "role": "user", "content": "ping" }],
        "stream": false,
        "max_tokens": 1,
        "temperature": 0.0
    }));
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(map_send_error)?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(map_http_error(status, &body));
    }
    let payload: ChatResponse = response.json().await.map_err(|err| {
        AiError::new("AI_BAD_RESPONSE", "AI 返回内容不是合法 JSON", true)
            .with_detail(err.to_string())
    })?;
    Ok(AiTestResult {
        ok: true,
        latency_ms: started.elapsed().as_millis() as u64,
        model_echo: payload.model,
    })
}

fn emit_error(app: &AppHandle, request_id: &str, error: &AiError) {
    let _ = app.emit(&format!("ai://error/{request_id}"), error);
}

fn emit_delta(app: &AppHandle, request_id: &str, delta: &str) {
    let _ = app.emit(
        &format!("ai://delta/{request_id}"),
        AiDeltaEvent {
            delta: delta.to_string(),
        },
    );
}

fn emit_done(app: &AppHandle, request_id: &str, reason: &str, usage: Option<AiUsage>) {
    let _ = app.emit(
        &format!("ai://done/{request_id}"),
        AiDoneEvent {
            finish_reason: reason.to_string(),
            usage,
        },
    );
}

async fn run_stream(
    app: AppHandle,
    request_id: String,
    config: AiProviderConfig,
    messages: Vec<AiMessage>,
    token: CancellationToken,
) {
    let url = match validate_config(&config) {
        Ok(base) => chat_url(&base),
        Err(error) => {
            emit_error(&app, &request_id, &error);
            return;
        }
    };
    let key = match key_for_provider(&config.provider_id) {
        Ok(key) => key,
        Err(error) => {
            emit_error(&app, &request_id, &error);
            return;
        }
    };
    let client = match reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(err) => {
            emit_error(&app, &request_id, &map_send_error(err));
            return;
        }
    };
    let mut body = json!({
        "model": config.model.trim(),
        "messages": messages,
        "stream": true,
        "temperature": config.temperature,
        "max_tokens": config.max_output_tokens
    });
    if let Some(mode) = &config.thinking {
        body["thinking"] = json!({ "type": mode });
    }
    let mut request = client.post(url).json(&body);
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(err) => {
            emit_error(&app, &request_id, &map_send_error(err));
            return;
        }
    };
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        emit_error(&app, &request_id, &map_http_error(status, &body));
        return;
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut usage: Option<AiUsage> = None;
    let mut finish_reason: Option<String> = None;
    let mut saw_done = false;

    loop {
        tokio::select! {
            _ = token.cancelled() => {
                emit_done(&app, &request_id, "cancelled", usage);
                return;
            }
            chunk = stream.next() => {
                let Some(chunk) = chunk else { break; };
                let chunk = match chunk {
                    Ok(chunk) => chunk,
                    Err(err) => {
                        emit_error(&app, &request_id, &map_send_error(err));
                        return;
                    }
                };
                buffer.push_str(&String::from_utf8_lossy(&chunk));
                if buffer.len() > 1_048_576 {
                    emit_error(
                        &app,
                        &request_id,
                        &AiError::new("AI_BAD_RESPONSE", "AI 返回内容过长，已停止读取", false),
                    );
                    return;
                }
                while let Some(newline) = buffer.find('\n') {
                    let line = buffer[..newline].trim_end_matches('\r').to_string();
                    buffer.drain(..=newline);
                    if line.is_empty() || line.starts_with(':') {
                        continue;
                    }
                    let Some(data) = line.strip_prefix("data:") else { continue; };
                    let data = data.trim();
                    if data == "[DONE]" {
                        saw_done = true;
                        break;
                    }
                    let parsed: StreamChunk = match serde_json::from_str(data) {
                        Ok(parsed) => parsed,
                        Err(_) => continue,
                    };
                    if let Some(error) = parsed.error {
                        let message = error
                            .get("message")
                            .and_then(|value| value.as_str())
                            .unwrap_or("AI 服务返回错误");
                        emit_error(
                            &app,
                            &request_id,
                            &AiError::new("AI_PROVIDER_ERROR", message, true)
                                .with_detail(error.to_string()),
                        );
                        return;
                    }
                    if let Some(next_usage) = usage_from_payload(parsed.usage) {
                        usage = Some(next_usage);
                    }
                    for choice in parsed.choices {
                        if let Some(reason) = choice.finish_reason {
                            finish_reason = Some(reason);
                        }
                        if let Some(delta) = choice
                            .delta
                            .and_then(|delta| delta.content)
                            .filter(|delta| !delta.is_empty())
                        {
                            emit_delta(&app, &request_id, &delta);
                        }
                    }
                }
                if saw_done {
                    break;
                }
            }
        }
    }

    let reason = match finish_reason.as_deref() {
        Some("length") => "length",
        Some("stop") | None => "stop",
        Some(_) => "stop",
    };
    emit_done(&app, &request_id, reason, usage);
}

#[tauri::command]
pub fn secret_has(provider_id: String) -> Result<bool, AiError> {
    Ok(key_for_provider(&provider_id)?.is_some())
}

#[tauri::command]
pub fn secret_hint(provider_id: String) -> Result<Option<String>, AiError> {
    let provider_id = validate_provider_id(&provider_id)?;
    let Some(key) = key_for_provider(&provider_id)? else {
        return Ok(None);
    };
    let count = key.chars().count();
    if count <= 8 {
        return Ok(Some("已保存（较短）".to_string()));
    }
    let tail: String = key.chars().skip(count - 4).collect();
    Ok(Some(format!("••••{tail}")))
}

#[tauri::command]
pub fn secret_set(provider_id: String, value: String) -> Result<(), AiError> {
    let provider_id = validate_provider_id(&provider_id)?;
    let value = value.trim();
    if value.is_empty() {
        return Err(AiError::new("AI_INVALID_KEY", "API Key 不能为空", false));
    }
    if value.len() > 4096 {
        return Err(AiError::new("AI_INVALID_KEY", "API Key 过长", false));
    }
    let account = key_account(&provider_id);
    secrets::set(KEYRING_SERVICE, &account, value).map_err(|detail| {
        AiError::new("AI_KEYRING_ERROR", "保存 API Key 失败", false).with_detail(detail)
    })
}

#[tauri::command]
pub fn secret_delete(provider_id: String) -> Result<(), AiError> {
    let provider_id = validate_provider_id(&provider_id)?;
    let account = key_account(&provider_id);
    secrets::delete(KEYRING_SERVICE, &account).map_err(|detail| {
        AiError::new("AI_KEYRING_ERROR", "删除 API Key 失败", false).with_detail(detail)
    })
}

#[tauri::command]
pub async fn ai_test(input: AiTestInput) -> Result<AiTestResult, AiError> {
    let base = validate_config(&input.config)?;
    let key = key_for_provider(&input.config.provider_id)?;
    send_test(&input.config, &chat_url(&base), key.as_deref()).await
}

#[tauri::command]
pub async fn ai_stream(
    app: AppHandle,
    state: State<'_, AiState>,
    input: AiStreamInput,
) -> Result<String, AiError> {
    validate_config(&input.config)?;
    if input.request_id.trim().is_empty() {
        return Err(AiError::new(
            "AI_INVALID_REQUEST",
            "请求 id 不能为空",
            false,
        ));
    }
    let request_id = input.request_id;
    let token = CancellationToken::new();
    {
        let mut cancellations = state.cancellations.lock().await;
        cancellations.insert(request_id.clone(), token.clone());
    }
    let app_for_task = app.clone();
    let request_id_for_task = request_id.clone();
    let cancellations = state.cancellations.clone();
    tauri::async_runtime::spawn(async move {
        run_stream(
            app_for_task,
            request_id_for_task.clone(),
            input.config,
            input.messages,
            token,
        )
        .await;
        let mut cancellations = cancellations.lock().await;
        cancellations.remove(&request_id_for_task);
    });
    Ok(request_id)
}

#[tauri::command]
pub async fn ai_cancel(state: State<'_, AiState>, request_id: String) -> Result<(), AiError> {
    let token = {
        let cancellations = state.cancellations.lock().await;
        cancellations.get(&request_id).cloned()
    };
    if let Some(token) = token {
        token.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_accepts_https_and_local_http() {
        assert!(validate_base_url("https://api.example.com/v1").is_ok());
        assert!(validate_base_url("http://127.0.0.1:8798/v1").is_ok());
        assert!(validate_base_url("http://localhost:11434/v1").is_ok());
        assert!(validate_base_url("http://192.168.1.20:8000/v1").is_ok());
    }

    #[test]
    fn base_url_rejects_remote_http_and_bad_scheme() {
        assert_eq!(
            validate_base_url("http://api.example.com/v1")
                .unwrap_err()
                .code,
            "AI_INVALID_URL"
        );
        assert_eq!(
            validate_base_url("ftp://example.com/v1").unwrap_err().code,
            "AI_INVALID_URL"
        );
    }
}
