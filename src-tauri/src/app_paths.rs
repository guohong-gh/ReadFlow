use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::AppError;

pub const DATA_DIR_ENV: &str = "READFLOW_DATA_DIR";
pub const DB_NAME: &str = "readflow.db";
pub const SETTINGS_NAME: &str = "settings.json";

/// 程序所在目录（仅用于诊断展示）。运行时可执行文件位于安装目录或 target 构建目录。
pub fn install_dir() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    let profile = dir.file_name().and_then(|name| name.to_str());
    let in_target = matches!(profile, Some("debug") | Some("release"))
        && dir
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            == Some("target");
    if in_target {
        let crate_dir = dir.parent()?.parent()?;
        return Some(crate_dir.parent().unwrap_or(crate_dir).to_path_buf());
    }
    Some(dir)
}

pub fn env_data_dir() -> Option<String> {
    env::var(DATA_DIR_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// 应用唯一数据根：仅安装版 `%APPDATA%\com.readflow.app`；
/// `READFLOW_DATA_DIR` 仅作测试/隔离运行覆盖。
pub fn app_data_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    if let Some(custom) = env_data_dir() {
        return Ok(PathBuf::from(custom));
    }
    app.path().app_data_dir().map_err(|err| {
        AppError::new("PATH_ERROR", "无法定位应用数据目录").with_detail(err.to_string())
    })
}

pub fn ensure_dir(dir: &Path) -> Result<(), AppError> {
    fs::create_dir_all(dir).map_err(|err| {
        AppError::new("DIR_CREATE_FAILED", "无法创建数据目录").with_detail(err.to_string())
    })
}

/// 安装版默认继续使用 `sqlite:readflow.db`（插件按 app_config_dir 解析，兼容历史数据）；
/// 仅在测试/隔离运行设置 `READFLOW_DATA_DIR` 时使用绝对数据库 URL。
pub fn custom_db_url() -> Option<String> {
    env_data_dir().map(|raw| sqlite_url(&Path::new(&raw).join(DB_NAME)))
}

pub fn sqlite_url(path: &Path) -> String {
    format!("sqlite:{}", path.to_string_lossy())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPathsInfo {
    pub data_root: String,
    pub db_path: String,
    pub db_url: String,
    pub settings_path: String,
    pub install_dir: String,
}

pub fn app_paths_info(app: &AppHandle) -> Result<AppPathsInfo, AppError> {
    let data_root = app_data_root(app)?;
    let db_path = data_root.join(DB_NAME);
    let db_url = if env_data_dir().is_some() {
        sqlite_url(&db_path)
    } else {
        "sqlite:readflow.db".to_string()
    };
    Ok(AppPathsInfo {
        data_root: data_root.to_string_lossy().into_owned(),
        db_path: db_path.to_string_lossy().into_owned(),
        db_url,
        settings_path: data_root.join(SETTINGS_NAME).to_string_lossy().into_owned(),
        install_dir: install_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

#[tauri::command]
pub fn app_paths_info_cmd(app: AppHandle) -> Result<AppPathsInfo, AppError> {
    app_paths_info(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_url_formats_absolute_path() {
        let url = sqlite_url(Path::new(
            "C:/Users/u/AppData/Roaming/com.readflow.app/readflow.db",
        ));
        assert!(url.starts_with("sqlite:C:/Users/u/"));
    }
}
