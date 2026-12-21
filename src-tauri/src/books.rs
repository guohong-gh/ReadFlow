use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::error::AppError;

const MAX_STREAM_BYTES: u64 = 512 * 1024 * 1024;
const MAX_READ_BYTES: u64 = 256 * 1024 * 1024;
const MAX_TEXT_BYTES: u64 = 32 * 1024 * 1024;
/// 单次 PDF 范围读取上限。pdf.js 会按页/对象请求区间，限制上限避免一次分配过大。
const MAX_RANGE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    pub format: String,
    pub size: u64,
    pub mtime: i64,
    pub hash: String,
    pub text_prefix: Option<String>,
    pub encoding: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextContent {
    pub text: String,
    pub encoding: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub exists: bool,
    pub size: u64,
    pub mtime: i64,
}

fn detect_format(path: &Path) -> Result<&'static str, AppError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match ext.as_str() {
        "epub" => return Ok("epub"),
        "pdf" => return Ok("pdf"),
        "txt" => return Ok("txt"),
        "md" | "markdown" => return Ok("markdown"),
        _ => {}
    }

    let mut file = File::open(path)?;
    let mut head = [0u8; 4096];
    let n = file.read(&mut head)?;
    let bytes = &head[..n];
    if bytes.starts_with(b"%PDF-") {
        return Ok("pdf");
    }
    if bytes.starts_with(b"PK\x03\x04") && bytes.windows(20).any(|w| w == b"application/epub+zip") {
        return Ok("epub");
    }

    Err(AppError::new("UNSUPPORTED_FORMAT", "暂不支持该文件格式"))
}

fn hash_file(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn read_text_prefix(path: &Path) -> Result<(String, String), AppError> {
    let mut file = File::open(path)?;
    let mut buf = vec![0u8; 16 * 1024];
    let n = file.read(&mut buf)?;
    buf.truncate(n);

    let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
    detector.feed(&buf, n < 16 * 1024);
    let encoding = detector.guess(None, Utf8Detection::Allow);
    let (decoded, _, _) = encoding.decode(&buf);

    let prefix: String = decoded.chars().take(4096).collect();
    Ok((prefix, encoding.name().to_string()))
}

fn read_text_file(path: &Path) -> Result<TextContent, AppError> {
    let meta = fs::metadata(path).map_err(|_| AppError::new("FILE_MISSING", "文件不存在"))?;
    if meta.len() > MAX_TEXT_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "文本文件超过 32MB，暂不支持直接打开",
        ));
    }

    let bytes = fs::read(path)?;
    let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
    detector.feed(&bytes, true);
    let encoding = detector.guess(None, Utf8Detection::Allow);
    let (decoded, _, had_errors) = encoding.decode(&bytes);
    if had_errors && decoded.contains('\u{FFFD}') {
        return Err(AppError::new(
            "DECODE_ERROR",
            "文本编码无法完整解码，可能包含损坏字节",
        ));
    }

    Ok(TextContent {
        text: decoded.into_owned(),
        encoding: encoding.name().to_string(),
    })
}

fn modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn inspect_blocking(path: PathBuf) -> Result<InspectResult, AppError> {
    if !path.is_file() {
        return Err(AppError::new("FILE_MISSING", "文件不存在或不是文件"));
    }

    let meta = fs::metadata(&path)?;
    let format = detect_format(&path)?;
    if (format == "txt" || format == "markdown") && meta.len() > MAX_TEXT_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "文本文件超过 32MB，暂不支持直接打开",
        ));
    }
    if format == "epub" && meta.len() > MAX_READ_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "EPUB 超过 256MB，暂不支持直接打开",
        ));
    }
    if format == "pdf" && meta.len() > MAX_STREAM_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "PDF 超过 512MB，暂不支持直接打开",
        ));
    }
    let hash = hash_file(&path)?;
    let (text_prefix, encoding) = if format == "txt" || format == "markdown" {
        let (text, enc) = read_text_prefix(&path)?;
        (Some(text), Some(enc))
    } else {
        (None, None)
    };

    Ok(InspectResult {
        format: format.to_string(),
        size: meta.len(),
        mtime: modified_ms(&meta),
        hash,
        text_prefix,
        encoding,
    })
}

#[tauri::command]
pub async fn book_inspect(path: String) -> Result<InspectResult, AppError> {
    // 全文件 SHA-256 可能很慢，放到阻塞线程池，避免卡住界面。
    tauri::async_runtime::spawn_blocking(move || inspect_blocking(PathBuf::from(path)))
        .await
        .map_err(|err| AppError::new("BOOK_INSPECT", format!("文件检查任务失败：{err}")))?
}

fn read_file_blocking(path: PathBuf) -> Result<tauri::ipc::Response, AppError> {
    let meta = fs::metadata(&path).map_err(|_| AppError::new("FILE_MISSING", "文件不存在"))?;
    if meta.len() > MAX_READ_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "文件超过 256MB，暂不支持直接打开",
        ));
    }
    let bytes = fs::read(&path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 计算一次范围读取实际应返回的字节数，并拒绝超过上限的请求。
fn range_take(file_len: u64, offset: u64, requested: u64) -> Result<u64, AppError> {
    if requested > MAX_RANGE_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "单次 PDF 范围读取超过 64MB",
        ));
    }
    if offset >= file_len {
        return Ok(0);
    }
    Ok(requested.min(file_len - offset))
}

fn read_range_blocking(
    path: PathBuf,
    offset: u64,
    length: u64,
) -> Result<tauri::ipc::Response, AppError> {
    let meta = fs::metadata(&path).map_err(|_| AppError::new("FILE_MISSING", "文件不存在"))?;
    if !meta.is_file() {
        return Err(AppError::new("FILE_MISSING", "文件不存在或不是文件"));
    }
    let take = range_take(meta.len(), offset, length)?;
    if take == 0 {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    }

    let mut file = File::open(&path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0u8; take as usize];
    file.read_exact(&mut bytes)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn book_read_range(
    path: String,
    offset: u64,
    length: u64,
) -> Result<tauri::ipc::Response, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        read_range_blocking(PathBuf::from(path), offset, length)
    })
    .await
    .map_err(|err| AppError::new("BOOK_READ_RANGE", format!("文件范围读取任务失败：{err}")))?
}

#[tauri::command]
pub async fn book_read_file(path: String) -> Result<tauri::ipc::Response, AppError> {
    tauri::async_runtime::spawn_blocking(move || read_file_blocking(PathBuf::from(path)))
        .await
        .map_err(|err| AppError::new("BOOK_READ", format!("文件读取任务失败：{err}")))?
}

#[tauri::command]
pub async fn book_read_text(path: String) -> Result<TextContent, AppError> {
    tauri::async_runtime::spawn_blocking(move || read_text_file(&PathBuf::from(path)))
        .await
        .map_err(|err| AppError::new("BOOK_READ_TEXT", format!("文本读取任务失败：{err}")))?
}

#[tauri::command]
pub fn file_stat(path: String) -> FileStat {
    match fs::metadata(&path) {
        Ok(meta) => FileStat {
            exists: meta.is_file(),
            size: meta.len(),
            mtime: modified_ms(&meta),
        },
        Err(_) => FileStat {
            exists: false,
            size: 0,
            mtime: 0,
        },
    }
}

fn covers_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = crate::app_paths::app_data_root(app)
        .map_err(|e| {
            AppError::new("PATH_ERROR", "无法定位应用数据目录")
                .with_detail(e.detail.unwrap_or(e.message))
        })?
        .join("covers");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub(crate) fn sanitize_id(book_id: &str) -> Result<&str, AppError> {
    if book_id.is_empty()
        || book_id.len() > 64
        || !book_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::new("INVALID_ID", "书籍标识不合法"));
    }
    Ok(book_id)
}

#[tauri::command]
pub fn cover_save(app: AppHandle, book_id: String, data_url: String) -> Result<String, AppError> {
    let id = sanitize_id(&book_id)?;
    let (mime, payload) = data_url
        .split_once(',')
        .ok_or_else(|| AppError::new("INVALID_DATA", "封面数据格式错误"))?;
    if !mime.starts_with("data:image/") {
        return Err(AppError::new("INVALID_DATA", "封面必须是图片"));
    }
    let ext = if mime.contains("jpeg") || mime.contains("jpg") {
        "jpg"
    } else {
        "png"
    };
    let bytes = BASE64
        .decode(payload)
        .map_err(|e| AppError::new("INVALID_DATA", "封面解码失败").with_detail(e.to_string()))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(AppError::new("INVALID_DATA", "封面文件过大"));
    }

    let dir = covers_dir(&app)?;
    let file = dir.join(format!("{id}.{ext}"));
    fs::write(&file, bytes)?;
    Ok(file.to_string_lossy().to_string())
}

fn ensure_in_covers(app: &AppHandle, path: &str) -> Result<PathBuf, AppError> {
    let covers = covers_dir(app)?
        .canonicalize()
        .map_err(|e| AppError::new("PATH_ERROR", "封面目录不可用").with_detail(e.to_string()))?;
    let target = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| AppError::new("FILE_MISSING", "封面文件不存在"))?;
    if !target.starts_with(&covers) {
        return Err(AppError::new("FORBIDDEN", "非法的封面路径"));
    }
    Ok(target)
}

#[tauri::command]
pub fn cover_read(app: AppHandle, path: String) -> Result<String, AppError> {
    let target = ensure_in_covers(&app, &path)?;
    let bytes = fs::read(&target)?;
    let mime = match target.extension().and_then(|e| e.to_str()) {
        Some("jpg") | Some("jpeg") => "image/jpeg",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

#[tauri::command]
pub fn cover_delete(app: AppHandle, path: String) -> Result<(), AppError> {
    match ensure_in_covers(&app, &path) {
        Ok(target) => {
            if target.is_file() {
                fs::remove_file(target)?;
            }
            Ok(())
        }
        Err(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_take_clamps_to_file_end() {
        assert_eq!(range_take(100, 40, 20).unwrap(), 20);
        assert_eq!(range_take(100, 90, 20).unwrap(), 10);
        assert_eq!(range_take(100, 100, 20).unwrap(), 0);
        assert_eq!(range_take(100, 200, 20).unwrap(), 0);
    }

    #[test]
    fn range_take_rejects_oversized_request() {
        let err = range_take(1024, 0, MAX_RANGE_BYTES + 1).unwrap_err();
        assert_eq!(err.code, "FILE_TOO_LARGE");
    }
}
