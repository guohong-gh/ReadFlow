use std::fs;
use std::path::Path;

use crate::error::AppError;

/// 单份定位结果导出上限：候选最多 5+3 条，正常远小于该值。
const MAX_EXPORT_BYTES: usize = 2 * 1024 * 1024;
const ALLOWED_EXTS: [&str; 3] = ["md", "markdown", "txt"];

/// 校验导出路径：必须是用户选定的 .md / .markdown / .txt 文件。
fn validate_export_path(raw: &str) -> Result<&Path, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::new("EXPORT_PATH_INVALID", "导出路径不能为空"));
    }
    let path = Path::new(trimmed);
    if path.is_dir() {
        return Err(AppError::new(
            "EXPORT_PATH_INVALID",
            "导出路径是一个文件夹，请选择具体的文件名",
        ));
    }
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !ALLOWED_EXTS.contains(&ext.as_str()) {
        return Err(AppError::new(
            "UNSUPPORTED_EXPORT_FORMAT",
            "定位结果只支持导出为 Markdown 或 TXT 文件",
        ));
    }
    Ok(path)
}

fn write_export_file(raw: &str, content: &str) -> Result<(), AppError> {
    let path = validate_export_path(raw)?;
    if content.len() > MAX_EXPORT_BYTES {
        return Err(AppError::new(
            "EXPORT_TOO_LARGE",
            "定位结果内容过大，已取消导出",
        ));
    }
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty() && !parent.exists())
    {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content.as_bytes())?;
    Ok(())
}

/// 把文本定位结果写到用户通过保存对话框选定的路径（UTF-8）。
/// 只写用户显式选择的导出文件，不触碰书库与数据库。
#[tauri::command]
pub fn text_export_write(path: String, content: String) -> Result<(), AppError> {
    write_export_file(&path, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_file(tag: &str, ext: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("readflow-export-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join(format!("result.{ext}"))
    }

    #[test]
    fn writes_markdown_file_utf8() {
        let file = temp_file("md", "md");
        write_export_file(&file.to_string_lossy(), "# 定位结果\n正文：京察大计").unwrap();
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "# 定位结果\n正文：京察大计"
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn rejects_unsupported_extension_and_empty_path() {
        let file = temp_file("bad", "exe");
        let err = write_export_file(&file.to_string_lossy(), "x").unwrap_err();
        assert_eq!(err.code, "UNSUPPORTED_EXPORT_FORMAT");
        let err = write_export_file("   ", "x").unwrap_err();
        assert_eq!(err.code, "EXPORT_PATH_INVALID");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn rejects_oversized_content() {
        let file = temp_file("big", "txt");
        let huge = "x".repeat(MAX_EXPORT_BYTES + 1);
        let err = write_export_file(&file.to_string_lossy(), &huge).unwrap_err();
        assert_eq!(err.code, "EXPORT_TOO_LARGE");
        assert!(!file.exists());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
