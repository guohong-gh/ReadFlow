//! 电子书下载：可扩展书源（内置公开书源 + 用户自填 JSON 书源规则）。
//!
//! 书源分两种模式：
//! - `file`：搜索得到书籍后直接下载单个文件（EPUB / PDF / TXT / Markdown）；
//! - `chapters`：搜索 → 目录 → 逐章抓取正文，拼装为 TXT 后交给导入管线。
//!
//! 内置源（古腾堡计划）走原生实现；自定义源全部由 JSON 规则驱动，
//! 网络请求都在 Rust 侧完成，前端不直接访问外网。
//! 下载文件先写到 `<应用数据目录>/downloads/`，由前端调用现有导入管线入库。

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use futures_util::stream::{self, StreamExt};
use reqwest::Url;
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;
use crate::storage::sanitize_stem;

const USER_AGENT: &str = concat!(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 ReadFlow/",
    env!("CARGO_PKG_VERSION")
);
const GUTENBERG_BASE: &str = "https://www.gutenberg.org";
const GUTENBERG_BUILTIN_KEY: &str = "gutenberg";
const GUTENBERG_PAGE_SIZE: u32 = 25;
const DOWNLOADS_SUBDIR: &str = "downloads";

/// 单个下载文件上限（与电子书读取上限保持一致）。
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
/// 章节型书源拼装后的 TXT 上限（TXT 阅读器上限 32MB）。
const MAX_TEXT_BYTES: usize = 28 * 1024 * 1024;
/// 单章正文上限，避免异常书源拖垮内存。
const MAX_CHAPTER_CHARS: usize = 2 * 1024 * 1024;
const MAX_COVER_BYTES: u64 = 2 * 1024 * 1024;
const MAX_JSON_BYTES: usize = 8 * 1024 * 1024;
const MAX_HTML_BYTES: usize = 4 * 1024 * 1024;
const MAX_SEARCH_ITEMS: usize = 50;
const MAX_CHAPTERS: usize = 3000;
const CHAPTER_CONCURRENCY: usize = 4;
const SEARCH_TIMEOUT: Duration = Duration::from_secs(20);
const CHAPTER_TIMEOUT: Duration = Duration::from_secs(25);
const FILE_TIMEOUT: Duration = Duration::from_secs(600);
const PROGRESS_STEP: u64 = 128 * 1024;

/// 正在进行的下载任务，用于取消。
#[derive(Default)]
pub struct DownloadState {
    tasks: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchFields {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub ext: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRule {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub items: Option<String>,
    #[serde(default)]
    pub fields: Option<SearchFields>,
    #[serde(default)]
    pub has_more: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRule {
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub ext: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterFields {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChaptersRule {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub items: Option<String>,
    #[serde(default)]
    pub fields: Option<ChapterFields>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentRule {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub html: bool,
}

/// 书源定义。内置源只需传 `builtin: "gutenberg"`；自定义源传完整规则。
/// `id` / `name` 等展示字段由前端保存，后端只消费规则本身。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRule {
    #[serde(default)]
    pub builtin: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub search: Option<SearchRule>,
    #[serde(default)]
    pub download: Option<DownloadRule>,
    #[serde(default)]
    pub chapters: Option<ChaptersRule>,
    #[serde(default)]
    pub content: Option<ContentRule>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub ext: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default)]
    pub downloadable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub page: u32,
    pub has_more: bool,
    pub items: Vec<SearchItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub task_id: String,
    /// downloading（文件字节进度）/ chapters（章节进度）/ done
    pub stage: String,
    pub done: u64,
    pub total: u64,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOutcome {
    pub path: String,
    pub title: String,
    pub ext: String,
    pub bytes: u64,
}

#[derive(Debug, Clone)]
struct ChapterItem {
    id: String,
    title: String,
}

#[derive(Debug, Clone)]
struct Candidate {
    url: String,
    ext: Option<String>,
}

/// 一次下载任务的共享上下文，避免核心函数参数过多。
struct JobCtx<'a> {
    client: &'a reqwest::Client,
    source: &'a SourceRule,
    dir: &'a Path,
    task_id: &'a str,
    title: &'a str,
    token: &'a CancellationToken,
    emit: &'a (dyn Fn(DownloadProgress) + Send + Sync),
}

fn cancelled_error() -> AppError {
    AppError::new("DOWNLOAD_CANCELLED", "已取消下载")
}

fn invalid_source(msg: &str) -> AppError {
    AppError::new("DOWNLOAD_SOURCE_INVALID", msg)
}

fn is_gutenberg(source: &SourceRule) -> bool {
    source.builtin.as_deref().map(str::trim) == Some(GUTENBERG_BUILTIN_KEY)
}

fn source_mode(source: &SourceRule) -> Result<&'static str, AppError> {
    match source.mode.as_deref().map(str::trim) {
        Some("file") | None if is_gutenberg(source) => Ok("file"),
        Some("file") => Ok("file"),
        Some("chapters") => Ok("chapters"),
        _ => Err(invalid_source("书源模式只能是 file 或 chapters")),
    }
}

fn progress(ctx: &JobCtx<'_>, stage: &str, done: u64, total: u64, message: Option<String>) {
    (ctx.emit)(DownloadProgress {
        task_id: ctx.task_id.to_string(),
        stage: stage.to_string(),
        done,
        total,
        message,
    });
}

fn build_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|err| {
            AppError::new("DOWNLOAD_CLIENT_FAILED", "无法初始化下载客户端")
                .with_detail(err.to_string())
        })
}

fn request_headers(source: &SourceRule, accept: &str) -> Result<HeaderMap, AppError> {
    let mut headers = HeaderMap::new();
    headers.insert(
        reqwest::header::USER_AGENT,
        HeaderValue::from_static(USER_AGENT),
    );
    if let Ok(value) = HeaderValue::from_str(accept) {
        headers.insert(ACCEPT, value);
    }
    for (name, value) in &source.headers {
        let header_name = HeaderName::from_bytes(name.trim().as_bytes()).map_err(|_| {
            AppError::new("DOWNLOAD_HEADER_INVALID", format!("请求头名称无效：{name}"))
        })?;
        let header_value = HeaderValue::from_str(value.trim()).map_err(|_| {
            AppError::new("DOWNLOAD_HEADER_INVALID", format!("请求头内容无效：{name}"))
        })?;
        headers.insert(header_name, header_value);
    }
    Ok(headers)
}

fn validate_http_url(raw: &str) -> Result<Url, AppError> {
    let url = Url::parse(raw.trim())
        .map_err(|_| AppError::new("DOWNLOAD_URL_INVALID", "下载地址不是有效的 URL"))?;
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::new(
                "DOWNLOAD_URL_INVALID",
                "只支持 http:// 或 https:// 地址",
            ));
        }
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(AppError::new("DOWNLOAD_URL_INVALID", "下载地址缺少主机名"));
    }
    Ok(url)
}

/// 把字符串按 URL 查询参数规则做百分号编码。
fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

/// 字段路径中的一段：对象键或数组下标。
enum PathSegment {
    Key(String),
    Index(usize),
}

fn parse_path(path: &str) -> Vec<PathSegment> {
    let mut segments = Vec::new();
    let mut rest = path.trim();
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix('.') {
            rest = after;
            continue;
        }
        if let Some(after) = rest.strip_prefix('[') {
            let Some(end) = after.find(']') else {
                break;
            };
            let inner = after[..end].trim();
            let quoted = inner.len() >= 2
                && ((inner.starts_with('"') && inner.ends_with('"'))
                    || (inner.starts_with('\'') && inner.ends_with('\'')));
            let key = if quoted {
                &inner[1..inner.len() - 1]
            } else {
                inner
            };
            match key.parse::<usize>() {
                Ok(index) if !quoted => segments.push(PathSegment::Index(index)),
                _ => segments.push(PathSegment::Key(key.to_string())),
            }
            rest = after[end + 1..].trim_start();
            continue;
        }
        let end = rest.find(['.', '[']).unwrap_or(rest.len());
        let key = &rest[..end];
        if !key.is_empty() {
            segments.push(PathSegment::Key(key.to_string()));
        }
        rest = rest[end..].trim_start();
    }
    segments
}

fn resolve_segments<'a>(value: &'a Value, segments: &[PathSegment]) -> Option<&'a Value> {
    let Some((first, rest)) = segments.split_first() else {
        return Some(value);
    };
    match (first, value) {
        (PathSegment::Key(key), Value::Object(map)) => resolve_segments(map.get(key)?, rest),
        // 路径直接落到数组上时，按元素顺序依次尝试，取第一个命中的值。
        (PathSegment::Key(_), Value::Array(items)) => items
            .iter()
            .find_map(|item| resolve_segments(item, segments)),
        (PathSegment::Index(index), Value::Array(items)) => {
            resolve_segments(items.get(*index)?, rest)
        }
        _ => None,
    }
}

/// 解析书源里的字段路径：`results`、`authors[0].name`、`formats["text/plain; charset=utf-8"]`。
fn resolve_path<'a>(current: &'a Value, path: &str) -> Option<&'a Value> {
    let segments = parse_path(path);
    resolve_segments(current, &segments)
}

fn value_to_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        Value::Array(items) => items.iter().find_map(value_to_text),
        _ => None,
    }
}

fn extract_field(item: &Value, path: Option<&str>) -> Option<String> {
    let path = path.map(str::trim).filter(|p| !p.is_empty())?;
    resolve_path(item, path).and_then(value_to_text)
}

fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64().is_some_and(|v| v != 0.0),
        Value::String(text) => {
            let trimmed = text.trim();
            !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("false") && trimmed != "0"
        }
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
        Value::Null => false,
    }
}

/// 取数组或对象值列表；`path` 为空时直接使用根节点。
fn collect_items<'a>(value: &'a Value, path: Option<&str>) -> Vec<&'a Value> {
    let target = match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(path) => resolve_path(value, path),
        None => Some(value),
    };
    match target {
        Some(Value::Array(items)) => items.iter().filter(|item| item.is_object()).collect(),
        Some(Value::Object(map)) => map.values().filter(|item| item.is_object()).collect(),
        _ => Vec::new(),
    }
}

/// 展开 URL 模板：`{query}`（已编码）、`{page}`、`{id}`、`{chapterId}` 等。
fn render_template(template: &str, values: &HashMap<String, String>) -> Result<String, AppError> {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('}') else {
            out.push('{');
            rest = after;
            continue;
        };
        let key = after[..end].trim();
        let Some(value) = values.get(key) else {
            return Err(AppError::new(
                "DOWNLOAD_RULE_INVALID",
                format!("URL 模板变量 {{{key}}} 没有对应字段"),
            ));
        };
        out.push_str(value);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

fn unescape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(semi) = after.find(';') else {
            out.push_str(after);
            return out;
        };
        if semi > 10 {
            out.push('&');
            rest = &after[1..];
            continue;
        }
        let entity = &after[1..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
            }
            _ if entity.starts_with('#') => {
                entity[1..].parse::<u32>().ok().and_then(char::from_u32)
            }
            _ => None,
        };
        match decoded {
            Some(ch) => {
                out.push(ch);
                rest = &after[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &after[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn extract_between<'a>(text: &'a str, start_marker: &str, end_marker: &str) -> Option<&'a str> {
    let start = text.find(start_marker)? + start_marker.len();
    let rest = &text[start..];
    let end = rest.find(end_marker)?;
    Some(&rest[..end])
}

/// 去掉 HTML 标签并解码实体，按非空行拼接为纯文本。
fn strip_html(input: &str) -> String {
    const BREAK_TAGS: [&str; 13] = [
        "br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
    ];
    let mut out = String::with_capacity(input.len());
    let mut tag = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let name = tag
                    .trim_start_matches('/')
                    .trim_end_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if BREAK_TAGS.contains(&name.as_str()) && !out.ends_with('\n') {
                    out.push('\n');
                }
                tag.clear();
            } else if tag.len() < 64 {
                tag.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
        } else {
            out.push(ch);
        }
    }
    let decoded = unescape_html(&out);
    decoded
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn looks_like_chapter_heading(text: &str) -> bool {
    let value = text.trim();
    if value.is_empty() || value.chars().count() > 80 {
        return false;
    }
    for prefix in [
        "序章", "序言", "前言", "后记", "尾声", "终章", "楔子", "引子",
    ] {
        if value.starts_with(prefix) {
            return true;
        }
    }
    let mut chars = value.chars().peekable();
    if chars.next() != Some('第') {
        return false;
    }
    let mut digits = 0usize;
    while let Some(&ch) = chars.peek() {
        if "一二三四五六七八九十百千万零〇两0123456789".contains(ch) {
            chars.next();
            digits += 1;
        } else {
            break;
        }
    }
    digits > 0 && matches!(chars.next(), Some('章' | '节' | '卷' | '部' | '篇' | '回'))
}

/// 确保章节标题能被 TXT 阅读器识别为目录标题（`第N章 …`）。
fn normalize_chapter_heading(index: usize, title: &str) -> String {
    let title = title.trim();
    if looks_like_chapter_heading(title) {
        return title.to_string();
    }
    if title.is_empty() {
        format!("第{}章", index + 1)
    } else {
        format!("第{}章 {}", index + 1, title)
    }
}

fn assemble_book_text(
    title: &str,
    author: Option<&str>,
    chapters: &[(String, String)],
) -> Result<String, AppError> {
    let mut out = String::new();
    let title = title.trim();
    if !title.is_empty() {
        out.push_str(title);
        out.push_str("\n\n");
    }
    if let Some(author) = author.map(str::trim).filter(|value| !value.is_empty()) {
        out.push_str("作者：");
        out.push_str(author);
        out.push_str("\n\n");
    }
    for (index, (chapter_title, content)) in chapters.iter().enumerate() {
        out.push_str(&normalize_chapter_heading(index, chapter_title));
        out.push_str("\n\n");
        out.push_str(content.trim());
        out.push_str("\n\n");
        if out.len() > MAX_TEXT_BYTES {
            return Err(AppError::new(
                "DOWNLOAD_TOO_LARGE",
                "下载的书籍内容超过 28MB 上限，已取消",
            ));
        }
    }
    Ok(out)
}

fn canonical_ext(raw: &str) -> Option<&'static str> {
    match raw
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "epub" => Some("epub"),
        "pdf" => Some("pdf"),
        "txt" => Some("txt"),
        "md" | "markdown" => Some("md"),
        _ => None,
    }
}

fn ext_from_url(url: &Url) -> Option<&'static str> {
    let path = url.path().to_ascii_lowercase();
    if path.contains(".epub") {
        return Some("epub");
    }
    if path.ends_with(".pdf") {
        return Some("pdf");
    }
    if path.contains(".txt") {
        return Some("txt");
    }
    if path.ends_with(".md") || path.ends_with(".markdown") {
        return Some("md");
    }
    None
}

fn ext_from_content_type(value: &str) -> Option<&'static str> {
    let mime = value
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "application/epub+zip" => Some("epub"),
        "application/pdf" => Some("pdf"),
        "text/plain" => Some("txt"),
        "text/markdown" | "text/x-markdown" => Some("md"),
        _ => None,
    }
}

fn resolve_download_ext(
    explicit: Option<&str>,
    url: &Url,
    content_type: Option<&str>,
) -> Result<&'static str, AppError> {
    if let Some(raw) = explicit.map(str::trim).filter(|value| !value.is_empty()) {
        return canonical_ext(raw).ok_or_else(|| {
            AppError::new(
                "DOWNLOAD_FORMAT_UNSUPPORTED",
                "书源指定的文件格式不受支持（仅支持 epub / pdf / txt / md）",
            )
        });
    }
    ext_from_url(url)
        .or_else(|| content_type.and_then(ext_from_content_type))
        .ok_or_else(|| {
            AppError::new(
                "DOWNLOAD_FORMAT_UNSUPPORTED",
                "无法识别下载文件的格式，请在该书源的 download.ext 中注明 epub / pdf / txt / md",
            )
        })
}

fn file_stem(title: &str, task_id: &str) -> String {
    let stem = sanitize_stem(title);
    if stem.is_empty() {
        let short = &task_id[..task_id.len().min(8)];
        format!("book-{short}")
    } else {
        stem
    }
}

fn validate_task_id(task_id: &str) -> Result<(), AppError> {
    let valid = !task_id.is_empty()
        && task_id.len() <= 64
        && task_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
    if !valid {
        return Err(AppError::new("DOWNLOAD_TASK_INVALID", "下载任务标识无效"));
    }
    Ok(())
}

fn validate_template(label: &str, template: &str) -> Result<(), AppError> {
    let trimmed = template.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(AppError::new(
            "DOWNLOAD_SOURCE_INVALID",
            format!("{label} 必须以 http:// 或 https:// 开头"),
        ));
    }
    Ok(())
}

/// 校验自定义书源规则的完整性。
pub fn validate_source(source: &SourceRule) -> Result<(), AppError> {
    if is_gutenberg(source) {
        return Ok(());
    }
    let search = source
        .search
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少 search 规则"))?;
    validate_template("search.url", &search.url)?;
    let fields = search
        .fields
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少 search.fields"))?;
    if fields.title.trim().is_empty() {
        return Err(invalid_source("书源缺少 search.fields.title"));
    }
    match source_mode(source)? {
        "file" => {
            let template = source
                .download
                .as_ref()
                .and_then(|rule| rule.url.as_deref())
                .map(str::trim)
                .filter(|value| !value.is_empty());
            if let Some(template) = template {
                // 文件地址模板允许 `{downloadUrl}` 这类整体引用搜索字段的写法。
                if !template.starts_with('{') {
                    validate_template("download.url", template)?;
                }
            } else if fields
                .download_url
                .as_deref()
                .is_none_or(|field| field.trim().is_empty())
            {
                return Err(invalid_source(
                    "文件型书源需要 download.url 或 search.fields.downloadUrl 之一",
                ));
            }
        }
        _ => {
            let chapters = source
                .chapters
                .as_ref()
                .ok_or_else(|| invalid_source("章节型书源缺少 chapters 规则"))?;
            validate_template("chapters.url", &chapters.url)?;
            let chapter_fields = chapters
                .fields
                .as_ref()
                .ok_or_else(|| invalid_source("章节型书源缺少 chapters.fields"))?;
            if chapter_fields.id.trim().is_empty() || chapter_fields.title.trim().is_empty() {
                return Err(invalid_source(
                    "章节型书源需要 chapters.fields.id 与 chapters.fields.title",
                ));
            }
            let content = source
                .content
                .as_ref()
                .ok_or_else(|| invalid_source("章节型书源缺少 content 规则"))?;
            validate_template("content.url", &content.url)?;
            if content.text.trim().is_empty() {
                return Err(invalid_source("章节型书源缺少 content.text"));
            }
        }
    }
    Ok(())
}

fn map_net_error(err: reqwest::Error, message: &str) -> AppError {
    if err.is_timeout() {
        return AppError::new("DOWNLOAD_TIMEOUT", "请求超时，请检查网络后重试")
            .with_detail(err.to_string());
    }
    AppError::new("DOWNLOAD_NETWORK", message).with_detail(err.to_string())
}

async fn fetch_json(
    client: &reqwest::Client,
    source: &SourceRule,
    url: Url,
    timeout: Duration,
) -> Result<Value, AppError> {
    let headers = request_headers(source, "application/json, text/plain, */*")?;
    let display_url = url.to_string();
    let response = client
        .get(url)
        .headers(headers)
        .timeout(timeout)
        .send()
        .await
        .map_err(|err| map_net_error(err, "书源请求失败，请检查网络后重试"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::new(
            "DOWNLOAD_HTTP",
            format!("书源返回 HTTP {}", status.as_u16()),
        )
        .with_detail(display_url));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|err| map_net_error(err, "书源响应读取失败"))?;
    if bytes.len() > MAX_JSON_BYTES {
        return Err(AppError::new(
            "DOWNLOAD_RESPONSE_TOO_LARGE",
            "书源响应超过 8MB 上限",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|err| {
        AppError::new("DOWNLOAD_BAD_JSON", "书源返回的不是有效 JSON").with_detail(err.to_string())
    })
}

fn book_ctx(book: &SearchItem) -> HashMap<String, String> {
    let mut ctx = HashMap::new();
    ctx.insert("id".to_string(), book.id.clone());
    ctx.insert("title".to_string(), book.title.clone());
    ctx.insert(
        "author".to_string(),
        book.author.clone().unwrap_or_default(),
    );
    ctx.insert("ext".to_string(), book.ext.clone().unwrap_or_default());
    ctx.insert(
        "downloadUrl".to_string(),
        book.download_url.clone().unwrap_or_default(),
    );
    ctx
}

fn chapter_ctx(book: &SearchItem, chapter: &ChapterItem, index: usize) -> HashMap<String, String> {
    let mut ctx = book_ctx(book);
    ctx.insert("chapterId".to_string(), chapter.id.clone());
    ctx.insert("chapterTitle".to_string(), chapter.title.clone());
    ctx.insert("index".to_string(), (index + 1).to_string());
    ctx
}

/// 解析古腾堡搜索结果页（`li.booklink` 列表）。
fn parse_gutenberg_search(html: &str, page: u32) -> SearchResult {
    let mut items = Vec::new();
    for chunk in html.split("class=\"booklink\"").skip(1) {
        let Some(end) = chunk.find("</li>") else {
            continue;
        };
        let block = &chunk[..end];
        let Some(id) = extract_between(block, "href=\"/ebooks/", "\"") else {
            continue;
        };
        let id = id.trim();
        if id.is_empty() || id.len() > 12 || !id.chars().all(|ch| ch.is_ascii_digit()) {
            continue;
        }
        let title = extract_between(block, "class=\"title\">", "</span>")
            .map(unescape_html)
            .unwrap_or_default();
        if title.trim().is_empty() {
            continue;
        }
        let author = extract_between(block, "class=\"subtitle\">", "</span>")
            .map(unescape_html)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let cover = extract_between(block, "class=\"cover-thumb\" src=\"", "\"").map(|src| {
            if src.starts_with("http://") || src.starts_with("https://") {
                src.to_string()
            } else {
                format!("{GUTENBERG_BASE}{src}")
            }
        });
        items.push(SearchItem {
            id: id.to_string(),
            title: title.trim().to_string(),
            author,
            cover,
            ext: Some("epub".to_string()),
            download_url: Some(format!("{GUTENBERG_BASE}/ebooks/{id}.epub3.images")),
            downloadable: true,
        });
        if items.len() >= MAX_SEARCH_ITEMS {
            break;
        }
    }
    let has_more = html.contains(&format!("start_index={}", page * GUTENBERG_PAGE_SIZE + 1));
    SearchResult {
        page,
        has_more,
        items,
    }
}

async fn search_gutenberg(
    client: &reqwest::Client,
    query: &str,
    page: u32,
) -> Result<SearchResult, AppError> {
    let mut url = format!(
        "{GUTENBERG_BASE}/ebooks/search/?query={}",
        percent_encode(query)
    );
    if page > 1 {
        url.push_str(&format!(
            "&start_index={}",
            (page - 1) * GUTENBERG_PAGE_SIZE + 1
        ));
    }
    let response = client
        .get(&url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(ACCEPT, "text/html")
        .timeout(SEARCH_TIMEOUT)
        .send()
        .await
        .map_err(|err| map_net_error(err, "无法连接古腾堡计划，请检查网络后重试"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::new(
            "DOWNLOAD_HTTP",
            format!("古腾堡计划返回 HTTP {}", status.as_u16()),
        ));
    }
    if response
        .content_length()
        .is_some_and(|len| len > MAX_HTML_BYTES as u64)
    {
        return Err(AppError::new(
            "DOWNLOAD_RESPONSE_TOO_LARGE",
            "古腾堡计划搜索页过大",
        ));
    }
    let html = response
        .text()
        .await
        .map_err(|err| map_net_error(err, "古腾堡计划响应读取失败"))?;
    if html.len() > MAX_HTML_BYTES {
        return Err(AppError::new(
            "DOWNLOAD_RESPONSE_TOO_LARGE",
            "古腾堡计划搜索页过大",
        ));
    }
    Ok(parse_gutenberg_search(&html, page))
}

async fn search_custom(
    client: &reqwest::Client,
    source: &SourceRule,
    query: &str,
    page: u32,
) -> Result<SearchResult, AppError> {
    let mode = source_mode(source)?;
    let rule = source
        .search
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少 search 规则"))?;
    let fields = rule
        .fields
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少 search.fields"))?;
    let mut ctx = HashMap::new();
    ctx.insert("query".to_string(), percent_encode(query));
    ctx.insert("page".to_string(), page.to_string());
    let url = validate_http_url(&render_template(&rule.url, &ctx)?)?;
    let value = fetch_json(client, source, url, SEARCH_TIMEOUT).await?;
    let raw_items = collect_items(&value, rule.items.as_deref());
    let mut items = Vec::new();
    for raw in raw_items.into_iter().take(MAX_SEARCH_ITEMS) {
        let Some(title) = extract_field(raw, Some(fields.title.as_str())) else {
            continue;
        };
        let author = extract_field(raw, fields.author.as_deref());
        let cover = extract_field(raw, fields.cover.as_deref());
        let id = extract_field(raw, fields.id.as_deref()).unwrap_or_default();
        let ext = extract_field(raw, fields.ext.as_deref());
        let field_download_url = extract_field(raw, fields.download_url.as_deref());
        let mut item_ctx = HashMap::new();
        item_ctx.insert("id".to_string(), id.clone());
        item_ctx.insert("title".to_string(), title.clone());
        item_ctx.insert("author".to_string(), author.clone().unwrap_or_default());
        item_ctx.insert("ext".to_string(), ext.clone().unwrap_or_default());
        item_ctx.insert(
            "downloadUrl".to_string(),
            field_download_url.clone().unwrap_or_default(),
        );
        let (download_url, downloadable) = if mode == "file" {
            let template = source
                .download
                .as_ref()
                .and_then(|rule| rule.url.as_deref())
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let rendered = match template {
                Some(template) => render_template(template, &item_ctx).ok(),
                None => field_download_url.clone(),
            };
            let usable = rendered
                .as_deref()
                .is_some_and(|url| url.starts_with("https://") || url.starts_with("http://"));
            (if usable { rendered } else { None }, usable)
        } else {
            (None, !id.is_empty())
        };
        items.push(SearchItem {
            id,
            title,
            author,
            cover,
            ext,
            download_url,
            downloadable,
        });
    }
    let has_more = rule
        .has_more
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .and_then(|path| resolve_path(&value, path))
        .is_some_and(is_truthy);
    Ok(SearchResult {
        page,
        has_more,
        items,
    })
}

/// 搜索书源中的书籍。
#[tauri::command]
pub async fn download_search(
    source: SourceRule,
    query: String,
    page: Option<u32>,
) -> Result<SearchResult, AppError> {
    let query = query.trim();
    if query.is_empty() {
        return Err(AppError::new("DOWNLOAD_QUERY_EMPTY", "请输入书名或作者"));
    }
    if query.chars().count() > 100 {
        return Err(AppError::new("DOWNLOAD_QUERY_TOO_LONG", "搜索关键词过长"));
    }
    validate_source(&source)?;
    let page = page.unwrap_or(1).clamp(1, 100);
    let client = build_client()?;
    if is_gutenberg(&source) {
        return search_gutenberg(&client, query, page).await;
    }
    search_custom(&client, &source, query, page).await
}

async fn stream_candidate(
    ctx: &JobCtx<'_>,
    candidate: &Candidate,
) -> Result<DownloadOutcome, AppError> {
    if ctx.token.is_cancelled() {
        return Err(cancelled_error());
    }
    let url = validate_http_url(&candidate.url)?;
    let headers = request_headers(ctx.source, "*/*")?;
    let response = ctx
        .client
        .get(url.clone())
        .headers(headers)
        .timeout(FILE_TIMEOUT)
        .send()
        .await
        .map_err(|err| map_net_error(err, "下载失败，请检查网络后重试"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::new(
            "DOWNLOAD_HTTP",
            format!("下载失败（HTTP {}）", status.as_u16()),
        )
        .with_detail(url.to_string()));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let ext = resolve_download_ext(candidate.ext.as_deref(), &url, content_type.as_deref())?;
    let total = response.content_length().unwrap_or(0);
    let part = ctx.dir.join(format!(".{}.part", ctx.task_id));
    let final_path = ctx
        .dir
        .join(format!("{}.{ext}", file_stem(ctx.title, ctx.task_id)));
    let _ = fs::remove_file(&part);
    let mut file = File::create(&part)?;
    let mut body = response.bytes_stream();
    let mut done: u64 = 0;
    let mut last_emit: u64 = 0;
    while let Some(chunk) = body.next().await {
        if ctx.token.is_cancelled() {
            drop(file);
            let _ = fs::remove_file(&part);
            return Err(cancelled_error());
        }
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(err) => {
                drop(file);
                let _ = fs::remove_file(&part);
                return Err(
                    AppError::new("DOWNLOAD_NETWORK", "下载中断，请检查网络后重试")
                        .with_detail(err.to_string()),
                );
            }
        };
        if done.saturating_add(chunk.len() as u64) > MAX_FILE_BYTES {
            drop(file);
            let _ = fs::remove_file(&part);
            return Err(AppError::new(
                "DOWNLOAD_TOO_LARGE",
                "下载文件超过 256MB 上限，已取消下载",
            ));
        }
        file.write_all(&chunk)?;
        done += chunk.len() as u64;
        if done - last_emit >= PROGRESS_STEP || (total > 0 && done >= total) {
            last_emit = done;
            progress(ctx, "downloading", done, total, None);
        }
    }
    file.flush()?;
    drop(file);
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part, &final_path)?;
    progress(
        ctx,
        "done",
        done,
        if total == 0 { done } else { total },
        None,
    );
    Ok(DownloadOutcome {
        path: final_path.to_string_lossy().to_string(),
        title: ctx.title.to_string(),
        ext: ext.to_string(),
        bytes: done,
    })
}

async fn download_candidates(
    ctx: &JobCtx<'_>,
    candidates: Vec<Candidate>,
) -> Result<DownloadOutcome, AppError> {
    let total = candidates.len();
    let mut last_error: Option<AppError> = None;
    for (index, candidate) in candidates.into_iter().enumerate() {
        match stream_candidate(ctx, &candidate).await {
            Ok(outcome) => return Ok(outcome),
            Err(err) if err.code == "DOWNLOAD_CANCELLED" => return Err(err),
            Err(err) if err.code == "DOWNLOAD_HTTP" && index + 1 < total => {
                last_error = Some(err);
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_error.unwrap_or_else(|| AppError::new("DOWNLOAD_FAILED", "下载失败")))
}

fn gutenberg_candidates(book: &SearchItem) -> Result<Vec<Candidate>, AppError> {
    let id = book.id.trim();
    if id.is_empty() || id.len() > 12 || !id.chars().all(|ch| ch.is_ascii_digit()) {
        return Err(AppError::new(
            "DOWNLOAD_BOOK_ID_INVALID",
            "古腾堡书籍编号无效",
        ));
    }
    Ok(vec![
        Candidate {
            url: format!("{GUTENBERG_BASE}/ebooks/{id}.epub3.images"),
            ext: Some("epub".to_string()),
        },
        Candidate {
            url: format!("{GUTENBERG_BASE}/ebooks/{id}.epub.images"),
            ext: Some("epub".to_string()),
        },
        Candidate {
            url: format!("{GUTENBERG_BASE}/ebooks/{id}.txt.utf-8"),
            ext: Some("txt".to_string()),
        },
    ])
}

async fn fetch_chapter_list(
    ctx: &JobCtx<'_>,
    book: &SearchItem,
) -> Result<Vec<ChapterItem>, AppError> {
    let rule = ctx
        .source
        .chapters
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少目录规则 chapters"))?;
    let fields = rule
        .fields
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少目录字段 chapters.fields"))?;
    let url = validate_http_url(&render_template(&rule.url, &book_ctx(book))?)?;
    let value = fetch_json(ctx.client, ctx.source, url, SEARCH_TIMEOUT).await?;
    let raw_items = collect_items(&value, rule.items.as_deref());
    if raw_items.is_empty() {
        return Err(AppError::new(
            "DOWNLOAD_CHAPTERS_EMPTY",
            "书源没有返回任何章节",
        ));
    }
    if raw_items.len() > MAX_CHAPTERS {
        return Err(AppError::new(
            "DOWNLOAD_TOO_MANY_CHAPTERS",
            format!("章节数超过 {MAX_CHAPTERS} 上限"),
        ));
    }
    let mut chapters = Vec::with_capacity(raw_items.len());
    for (index, raw) in raw_items.iter().enumerate() {
        let id = extract_field(raw, Some(fields.id.as_str())).ok_or_else(|| {
            AppError::new(
                "DOWNLOAD_CHAPTERS_INVALID",
                format!("第 {} 个目录项缺少章节 id", index + 1),
            )
        })?;
        let title = extract_field(raw, Some(fields.title.as_str()))
            .unwrap_or_else(|| format!("第{}章", index + 1));
        chapters.push(ChapterItem { id, title });
    }
    Ok(chapters)
}

async fn fetch_chapter_once(
    ctx: &JobCtx<'_>,
    book: &SearchItem,
    chapter: &ChapterItem,
    index: usize,
) -> Result<String, AppError> {
    let rule = ctx
        .source
        .content
        .as_ref()
        .ok_or_else(|| invalid_source("书源缺少正文规则 content"))?;
    let url = validate_http_url(&render_template(
        &rule.url,
        &chapter_ctx(book, chapter, index),
    )?)?;
    let value = fetch_json(ctx.client, ctx.source, url, CHAPTER_TIMEOUT).await?;
    let raw = extract_field(&value, Some(rule.text.as_str())).ok_or_else(|| {
        AppError::new(
            "DOWNLOAD_CONTENT_MISSING",
            format!("第 {} 章没有取到正文", index + 1),
        )
    })?;
    let text = if rule.html {
        strip_html(&raw)
    } else {
        raw.trim().to_string()
    };
    if text.is_empty() {
        return Err(AppError::new(
            "DOWNLOAD_CONTENT_MISSING",
            format!("第 {} 章正文为空", index + 1),
        ));
    }
    if text.len() > MAX_CHAPTER_CHARS {
        return Err(AppError::new(
            "DOWNLOAD_CONTENT_TOO_LARGE",
            format!("第 {} 章正文超过单章上限", index + 1),
        ));
    }
    Ok(text)
}

async fn fetch_chapter_text(
    ctx: &JobCtx<'_>,
    book: &SearchItem,
    chapter: &ChapterItem,
    index: usize,
) -> Result<String, AppError> {
    let mut attempt = 0;
    loop {
        if ctx.token.is_cancelled() {
            return Err(cancelled_error());
        }
        match fetch_chapter_once(ctx, book, chapter, index).await {
            Ok(text) => return Ok(text),
            Err(err) if err.code == "DOWNLOAD_CANCELLED" => return Err(err),
            Err(err) => {
                if attempt >= 1 {
                    return Err(err);
                }
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(350)).await;
            }
        }
    }
}

async fn download_chapters_book(
    ctx: &JobCtx<'_>,
    book: &SearchItem,
) -> Result<DownloadOutcome, AppError> {
    progress(ctx, "chapters", 0, 0, Some("正在获取目录…".to_string()));
    let chapters = fetch_chapter_list(ctx, book).await?;
    let total = chapters.len() as u64;
    progress(
        ctx,
        "chapters",
        0,
        total,
        Some(format!("共 {total} 章，开始下载正文")),
    );
    let finished = AtomicU64::new(0);
    let chapter_count = chapters.len();
    let chapters_ref = &chapters;
    let finished_ref = &finished;
    let results: Vec<(usize, Result<String, AppError>)> = stream::iter(0..chapter_count)
        .map(|index| async move {
            // 轻微限速，避免高频请求给书源造成压力。
            tokio::time::sleep(Duration::from_millis(60)).await;
            let result = fetch_chapter_text(ctx, book, &chapters_ref[index], index).await;
            let done = finished_ref.fetch_add(1, Ordering::SeqCst) + 1;
            progress(ctx, "chapters", done, total, None);
            (index, result)
        })
        .buffer_unordered(CHAPTER_CONCURRENCY)
        .collect()
        .await;

    let mut texts: Vec<Option<String>> = vec![None; chapter_count];
    for (index, result) in results {
        match result {
            Ok(text) => texts[index] = Some(text),
            Err(err) if err.code == "DOWNLOAD_CANCELLED" => return Err(err),
            Err(err) => {
                let detail = err.detail.clone().unwrap_or_default();
                return Err(AppError::new(
                    "DOWNLOAD_CHAPTER_FAILED",
                    format!(
                        "第 {} 章「{}」下载失败：{}",
                        index + 1,
                        chapters[index].title,
                        err.message
                    ),
                )
                .with_detail(detail));
            }
        }
    }

    progress(
        ctx,
        "chapters",
        total,
        total,
        Some("正在整理成书…".to_string()),
    );
    let ordered: Vec<(String, String)> = chapters
        .iter()
        .zip(texts)
        .map(|(chapter, text)| (chapter.title.clone(), text.unwrap_or_default()))
        .collect();
    let content = assemble_book_text(&book.title, book.author.as_deref(), &ordered)?;
    let part = ctx.dir.join(format!(".{}.part", ctx.task_id));
    let final_path = ctx
        .dir
        .join(format!("{}.txt", file_stem(ctx.title, ctx.task_id)));
    let _ = fs::remove_file(&part);
    fs::write(&part, content.as_bytes())?;
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part, &final_path)?;
    let bytes = content.len() as u64;
    progress(ctx, "done", total, total, None);
    Ok(DownloadOutcome {
        path: final_path.to_string_lossy().to_string(),
        title: ctx.title.to_string(),
        ext: "txt".to_string(),
        bytes,
    })
}

fn downloads_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| {
            AppError::new("DOWNLOAD_DIR_FAILED", "无法定位下载目录").with_detail(err.to_string())
        })?
        .join(DOWNLOADS_SUBDIR);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

async fn run_download(ctx: &JobCtx<'_>, book: &SearchItem) -> Result<DownloadOutcome, AppError> {
    if is_gutenberg(ctx.source) {
        return download_candidates(ctx, gutenberg_candidates(book)?).await;
    }
    match source_mode(ctx.source)? {
        "file" => {
            let url = book
                .download_url
                .clone()
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| AppError::new("DOWNLOAD_URL_MISSING", "该书没有可用的下载地址"))?;
            let explicit_ext = ctx
                .source
                .download
                .as_ref()
                .and_then(|rule| rule.ext.as_deref())
                .or(book.ext.as_deref());
            let candidates = vec![Candidate {
                url,
                ext: explicit_ext.map(str::to_string),
            }];
            download_candidates(ctx, candidates).await
        }
        _ => download_chapters_book(ctx, book).await,
    }
}

/// 启动一次下载任务，完成后返回保存到 `downloads/` 的文件路径。
/// 进度通过 `download://progress` 事件推送。
#[tauri::command]
pub async fn download_start(
    app: AppHandle,
    state: State<'_, DownloadState>,
    task_id: String,
    source: SourceRule,
    book: SearchItem,
) -> Result<DownloadOutcome, AppError> {
    validate_task_id(&task_id)?;
    validate_source(&source)?;
    let mut book = book;
    if book.title.trim().is_empty() {
        book.title = "未命名".to_string();
    }
    let client = build_client()?;
    let dir = downloads_dir(&app)?;
    let token = CancellationToken::new();
    {
        let mut tasks = state.tasks.lock().await;
        tasks.insert(task_id.clone(), token.clone());
    }
    let emit = |progress: DownloadProgress| {
        let _ = app.emit("download://progress", progress);
    };
    let ctx = JobCtx {
        client: &client,
        source: &source,
        dir: &dir,
        task_id: &task_id,
        title: book.title.as_str(),
        token: &token,
        emit: &emit,
    };
    let outcome = run_download(&ctx, &book).await;
    state.tasks.lock().await.remove(&task_id);
    outcome
}

/// 取消正在进行的下载任务。
#[tauri::command]
pub async fn download_cancel(
    state: State<'_, DownloadState>,
    task_id: String,
) -> Result<(), AppError> {
    let tasks = state.tasks.lock().await;
    if let Some(token) = tasks.get(&task_id) {
        token.cancel();
    }
    Ok(())
}

fn is_inside_dir(file: &Path, dir: &Path) -> bool {
    match (fs::canonicalize(file), fs::canonicalize(dir)) {
        (Ok(file), Ok(dir)) => file.starts_with(dir) && file.is_file(),
        _ => false,
    }
}

/// 导入完成后清理 `downloads/` 中的临时文件；只允许删除下载目录内的文件。
#[tauri::command]
pub fn download_cleanup(app: AppHandle, path: String) -> Result<(), AppError> {
    let dir = downloads_dir(&app)?;
    let file = PathBuf::from(&path);
    if is_inside_dir(&file, &dir) {
        fs::remove_file(&file)?;
    }
    Ok(())
}

/// 代理拉取远程封面并转成 data URL（前端 CSP 不允许直接加载外网图片）。
#[tauri::command]
pub async fn download_fetch_cover(url: String) -> Result<Option<String>, AppError> {
    let Ok(url) = validate_http_url(&url) else {
        return Ok(None);
    };
    let client = build_client()?;
    let Ok(response) = client
        .get(url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(ACCEPT, "image/*")
        .timeout(Duration::from_secs(12))
        .send()
        .await
    else {
        return Ok(None);
    };
    if !response.status().is_success() {
        return Ok(None);
    }
    if response
        .content_length()
        .is_some_and(|len| len > MAX_COVER_BYTES)
    {
        return Ok(None);
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        })
        .unwrap_or_default();
    if !mime.starts_with("image/") {
        return Ok(None);
    }
    let Ok(bytes) = response.bytes().await else {
        return Ok(None);
    };
    if bytes.len() as u64 > MAX_COVER_BYTES {
        return Ok(None);
    }
    Ok(Some(format!(
        "data:{mime};base64,{}",
        BASE64.encode(&bytes)
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_html() -> &'static str {
        r#"
        <ol id="results">
        <li class="booklink">
        <a class="link" href="/ebooks/11" accesskey="3">
        <span class="cell leftcell with-cover">
        <img class="cover-thumb" src="/cache/epub/11/pg11.cover.small.jpg" alt="">
        </span>
        <span class="cell content">
        <span class="title">Alice&#39;s Adventures in Wonderland</span>
        <span class="subtitle">Lewis Carroll</span>
        <span class="extra">53730 downloads</span>
        </span>
        </a>
        </li>
        <li class="booklink">
        <a class="link" href="/ebooks/16389" accesskey="4">
        <span class="cell content">
        <span class="title">The Enchanted April &amp; More</span>
        <span class="subtitle">Elizabeth Von Arnim</span>
        </span>
        </a>
        </li>
        </ol>
        <a href="/ebooks/search/?query=alice&amp;start_index=26">Next</a>
        "#
        .trim()
    }

    #[test]
    fn resolve_path_supports_nested_arrays_and_quoted_keys() {
        let value = json!({
            "results": [{ "title": "A", "authors": [{ "name": "X" }] }],
            "formats": { "text/plain; charset=utf-8": "https://example.com/a.txt", "application/epub+zip": "https://example.com/a.epub" }
        });
        assert_eq!(
            extract_field(&value, Some("results.title")),
            Some("A".to_string())
        );
        assert_eq!(
            extract_field(&value, Some("results.authors[0].name")),
            Some("X".to_string())
        );
        assert_eq!(
            extract_field(&value, Some("results[0].authors.name")),
            Some("X".to_string())
        );
        assert_eq!(
            extract_field(&value, Some(r#"formats["text/plain; charset=utf-8"]"#)),
            Some("https://example.com/a.txt".to_string())
        );
        assert_eq!(
            extract_field(&value, Some("formats['application/epub+zip']")),
            Some("https://example.com/a.epub".to_string())
        );
        assert_eq!(extract_field(&value, Some("missing.path")), None);
        assert_eq!(extract_field(&value, None), None);
        assert_eq!(extract_field(&value, Some("  ")), None);
    }

    #[test]
    fn value_to_text_handles_numbers_bools_and_arrays() {
        assert_eq!(value_to_text(&json!(42)), Some("42".to_string()));
        assert_eq!(value_to_text(&json!(true)), Some("true".to_string()));
        assert_eq!(
            value_to_text(&json!(["张三", "李四"])),
            Some("张三".to_string())
        );
        assert_eq!(value_to_text(&json!(["  "])), None);
        assert_eq!(value_to_text(&json!({ "a": 1 })), None);
    }

    #[test]
    fn collect_items_accepts_arrays_and_object_maps() {
        let array = json!({ "data": { "list": [{ "id": 1 }, { "id": 2 }] } });
        assert_eq!(collect_items(&array, Some("data.list")).len(), 2);
        let map = json!({ "data": { "a": { "id": 1 }, "b": { "id": 2 } } });
        assert_eq!(collect_items(&map, Some("data")).len(), 2);
        let root = json!([{ "id": 1 }]);
        assert_eq!(collect_items(&root, None).len(), 1);
        assert_eq!(collect_items(&json!({ "data": [] }), Some("data")).len(), 0);
        assert_eq!(collect_items(&json!({}), Some("missing")).len(), 0);
    }

    #[test]
    fn render_template_substitutes_values_and_reports_missing() {
        let mut values = HashMap::new();
        values.insert("query".to_string(), percent_encode("红楼梦"));
        values.insert("page".to_string(), "2".to_string());
        assert_eq!(
            render_template("https://example.com/s?q={query}&p={page}", &values).unwrap(),
            "https://example.com/s?q=%E7%BA%A2%E6%A5%BC%E6%A2%A6&p=2"
        );
        let err = render_template("https://example.com/{missing}", &values).unwrap_err();
        assert_eq!(err.code, "DOWNLOAD_RULE_INVALID");
        assert_eq!(percent_encode("a b&c"), "a%20b%26c");
    }

    #[test]
    fn html_helpers_strip_tags_and_decode_entities() {
        assert_eq!(
            unescape_html("A &amp; B &#39;x&#39; &#x4e2d;"),
            "A & B 'x' 中"
        );
        assert_eq!(unescape_html("1 &lt; 2 &unknown; 3"), "1 < 2 &unknown; 3");
        assert_eq!(
            strip_html("<p>第一段</p><p>第二段<br/>换行</p><div>&nbsp;&amp;尾</div>"),
            "第一段\n第二段\n换行\n&尾"
        );
    }

    #[test]
    fn chapter_heading_normalization_matches_txt_reader() {
        assert_eq!(normalize_chapter_heading(0, "第一章 开端"), "第一章 开端");
        assert_eq!(normalize_chapter_heading(0, "第12章 回响"), "第12章 回响");
        assert_eq!(normalize_chapter_heading(0, "楔子"), "楔子");
        assert_eq!(normalize_chapter_heading(4, "雨夜"), "第5章 雨夜");
        assert_eq!(normalize_chapter_heading(2, "  "), "第3章");
        assert!(!looks_like_chapter_heading("这并不是一个章节标题"));
        assert!(looks_like_chapter_heading("序章"));
        assert!(looks_like_chapter_heading("第两百章"));
    }

    #[test]
    fn assemble_book_text_writes_title_author_and_chapters() {
        let chapters = vec![
            ("第一章 起".to_string(), "正文一".to_string()),
            ("雨夜".to_string(), "正文二".to_string()),
        ];
        let text = assemble_book_text("测试书", Some("作者甲"), &chapters).unwrap();
        assert_eq!(
            text,
            "测试书\n\n作者：作者甲\n\n第一章 起\n\n正文一\n\n第2章 雨夜\n\n正文二\n\n"
        );
        let no_author = assemble_book_text("测试书", None, &chapters).unwrap();
        assert!(!no_author.contains("作者："));
    }

    #[test]
    fn download_ext_resolution_prefers_explicit_then_url_then_content_type() {
        let epub = Url::parse("https://example.com/a.epub3.images").unwrap();
        let txt = Url::parse("https://example.com/a.txt.utf-8").unwrap();
        let plain = Url::parse("https://example.com/download?id=1").unwrap();
        assert_eq!(
            resolve_download_ext(Some("PDF"), &txt, None).unwrap(),
            "pdf"
        );
        assert_eq!(resolve_download_ext(None, &epub, None).unwrap(), "epub");
        assert_eq!(resolve_download_ext(None, &txt, None).unwrap(), "txt");
        assert_eq!(
            resolve_download_ext(None, &plain, Some("text/plain; charset=utf-8")).unwrap(),
            "txt"
        );
        assert_eq!(
            resolve_download_ext(None, &plain, Some("application/epub+zip")).unwrap(),
            "epub"
        );
        assert_eq!(
            resolve_download_ext(Some("docx"), &plain, None)
                .unwrap_err()
                .code,
            "DOWNLOAD_FORMAT_UNSUPPORTED"
        );
        assert_eq!(
            resolve_download_ext(None, &plain, Some("application/octet-stream"))
                .unwrap_err()
                .code,
            "DOWNLOAD_FORMAT_UNSUPPORTED"
        );
    }

    #[test]
    fn parse_gutenberg_search_reads_items_and_paging() {
        let result = parse_gutenberg_search(sample_html(), 1);
        assert_eq!(result.items.len(), 2);
        assert!(result.has_more);
        let first = &result.items[0];
        assert_eq!(first.id, "11");
        assert_eq!(first.title, "Alice's Adventures in Wonderland");
        assert_eq!(first.author.as_deref(), Some("Lewis Carroll"));
        assert_eq!(
            first.cover.as_deref(),
            Some("https://www.gutenberg.org/cache/epub/11/pg11.cover.small.jpg")
        );
        assert_eq!(first.ext.as_deref(), Some("epub"));
        assert_eq!(
            first.download_url.as_deref(),
            Some("https://www.gutenberg.org/ebooks/11.epub3.images")
        );
        assert!(first.downloadable);
        let second = &result.items[1];
        assert_eq!(second.title, "The Enchanted April & More");
        assert!(second.cover.is_none());
        assert!(!parse_gutenberg_search(sample_html(), 2).has_more);
    }

    #[test]
    fn validate_source_rejects_broken_rules_and_accepts_valid_ones() {
        let mut source = SourceRule {
            mode: Some("file".to_string()),
            ..Default::default()
        };
        assert_eq!(
            validate_source(&source).unwrap_err().code,
            "DOWNLOAD_SOURCE_INVALID"
        );

        source.search = Some(SearchRule {
            url: "https://example.com/search?q={query}".to_string(),
            items: Some("items".to_string()),
            fields: Some(SearchFields {
                title: "title".to_string(),
                download_url: Some("url".to_string()),
                ..Default::default()
            }),
            has_more: None,
        });
        assert!(validate_source(&source).is_ok());

        source.search.as_mut().unwrap().url = "ftp://example.com/search".to_string();
        assert_eq!(
            validate_source(&source).unwrap_err().code,
            "DOWNLOAD_SOURCE_INVALID"
        );

        let chapters = SourceRule {
            mode: Some("chapters".to_string()),
            search: Some(SearchRule {
                url: "https://example.com/search?q={query}".to_string(),
                items: Some("items".to_string()),
                fields: Some(SearchFields {
                    title: "title".to_string(),
                    id: Some("id".to_string()),
                    ..Default::default()
                }),
                has_more: None,
            }),
            chapters: Some(ChaptersRule {
                url: "https://example.com/catalog/{id}".to_string(),
                items: Some("chapters".to_string()),
                fields: Some(ChapterFields {
                    id: "cid".to_string(),
                    title: "name".to_string(),
                }),
            }),
            content: Some(ContentRule {
                url: "https://example.com/content/{chapterId}".to_string(),
                text: "content".to_string(),
                html: true,
            }),
            ..Default::default()
        };
        assert!(validate_source(&chapters).is_ok());
        let mut missing_content = chapters.clone();
        missing_content.content = None;
        assert_eq!(
            validate_source(&missing_content).unwrap_err().code,
            "DOWNLOAD_SOURCE_INVALID"
        );

        let builtin = SourceRule {
            builtin: Some(GUTENBERG_BUILTIN_KEY.to_string()),
            mode: None,
            ..Default::default()
        };
        assert!(validate_source(&builtin).is_ok());
        assert_eq!(source_mode(&builtin).unwrap(), "file");
    }

    /// 真实网络校验（手动运行）：`cargo test download -- --ignored live_ --nocapture`
    #[tokio::test]
    #[ignore = "live network: 访问 gutenberg.org"]
    async fn live_gutenberg_search_and_download() {
        let client = build_client().unwrap();
        let result = search_gutenberg(&client, "alice", 1).await.unwrap();
        assert!(!result.items.is_empty(), "古腾堡搜索应返回结果");
        let book = result
            .items
            .iter()
            .find(|item| item.id == "11")
            .cloned()
            .unwrap_or_else(|| result.items[0].clone());
        let dir = std::env::temp_dir().join(format!("readflow-dl-live-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let source = SourceRule {
            builtin: Some(GUTENBERG_BUILTIN_KEY.to_string()),
            ..Default::default()
        };
        let token = CancellationToken::new();
        let emit = |_progress: DownloadProgress| {};
        let ctx = JobCtx {
            client: &client,
            source: &source,
            dir: &dir,
            task_id: "live-test",
            title: book.title.as_str(),
            token: &token,
            emit: &emit,
        };
        let outcome = run_download(&ctx, &book).await.unwrap();
        let meta = fs::metadata(&outcome.path).unwrap();
        assert!(meta.len() > 10_000, "下载文件不应为空");
        assert!(["epub", "txt"].contains(&outcome.ext.as_str()));
        let _ = fs::remove_dir_all(&dir);
    }
}
