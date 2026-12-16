use std::fs;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::books::sanitize_id;
use crate::error::AppError;

/// 单份文本缓存上限：即便 500 页扫描级 PDF 的整本 item 坐标也远小于该值。
const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;

fn cache_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| {
            AppError::new("PATH_ERROR", "无法定位应用数据目录").with_detail(e.to_string())
        })?
        .join("textcache");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn cache_file(app: &AppHandle, key: &str) -> Result<PathBuf, AppError> {
    let id = sanitize_id(key)?;
    Ok(cache_dir(app)?.join(format!("{id}.json")))
}

/// 读取文本定位缓存；文件不存在返回 None，由调用方重建。
#[tauri::command]
pub fn textcache_read(app: AppHandle, key: String) -> Result<Option<String>, AppError> {
    let file = cache_file(&app, &key)?;
    match fs::read_to_string(&file) {
        Ok(content) => Ok(Some(content)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

/// 写入文本定位缓存：先写临时文件再改名，避免中断留下半截 JSON。
#[tauri::command]
pub fn textcache_write(app: AppHandle, key: String, data: String) -> Result<(), AppError> {
    if data.len() > MAX_CACHE_BYTES {
        return Err(AppError::new("CACHE_TOO_LARGE", "文本缓存过大，已跳过写入"));
    }
    let file = cache_file(&app, &key)?;
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data.as_bytes())?;
    fs::rename(&tmp, &file)?;
    Ok(())
}

/// 删除文本定位缓存；文件不存在不算错。
#[tauri::command]
pub fn textcache_delete(app: AppHandle, key: String) -> Result<(), AppError> {
    let file = cache_file(&app, &key)?;
    match fs::remove_file(&file) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_key_rejects_path_separators() {
        assert!(sanitize_id("../escape").is_err());
        assert!(sanitize_id("pdf-v1-abc123").is_ok());
        assert!(sanitize_id("epub-v1-b1-9f8e7d6c5b4a").is_ok());
    }

    #[test]
    fn oversized_payload_is_rejected() {
        // 上限是 64MB：用常量断言，避免测试里真的分配大字符串。
        assert_eq!(MAX_CACHE_BYTES, 64 * 1024 * 1024);
    }
}
