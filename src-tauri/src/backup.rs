use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::error::AppError;

const DB_NAME: &str = "readflow.db";
const MANIFEST_NAME: &str = "manifest.json";
const SETTINGS_NAME: &str = "settings.json";
const STAGE_DB: &str = "readflow-backup-stage.db";
const RESTORE_DB: &str = "readflow.restore.db";
const RESTORE_COVERS: &str = "restore-covers";
const RESTORE_SETTINGS: &str = "restore-settings.json";
const RESTORE_MARKER: &str = "restore-pending.json";
const RESTORE_RESULT: &str = "restore-result.json";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub format_version: u32,
    pub app_version: Option<String>,
    pub created_at: Option<String>,
    pub book_count: u64,
    pub annotation_count: u64,
    pub size_bytes: u64,
    pub covers_included: bool,
    pub settings_included: bool,
}

fn app_data(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path().app_data_dir().map_err(|err| {
        AppError::new("APP_PATH", "无法获取应用数据目录").with_detail(err.to_string())
    })
}

fn io_error(message: &str, err: std::io::Error) -> AppError {
    AppError::new("IO_ERROR", message).with_detail(err.to_string())
}

fn sqlite_header(path: &Path) -> Result<(), AppError> {
    let mut file = fs::File::open(path).map_err(|err| io_error("无法读取备份数据库", err))?;
    let mut head = [0u8; 16];
    file.read_exact(&mut head)
        .map_err(|err| io_error("备份数据库不完整", err))?;
    if &head != b"SQLite format 3\0" {
        return Err(AppError::new(
            "BACKUP_INVALID",
            "备份数据库不是有效的 SQLite 文件",
        ));
    }
    Ok(())
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or_default()
}

fn copy_dir(source: &Path, target: &Path) -> Result<(), AppError> {
    fs::create_dir_all(target).map_err(|err| io_error("无法创建备份目录", err))?;
    for entry in fs::read_dir(source).map_err(|err| io_error("无法读取封面目录", err))? {
        let entry = entry.map_err(|err| io_error("无法读取封面目录", err))?;
        let from = entry.path();
        if !from.is_file() {
            continue;
        }
        let name = entry.file_name();
        let to = target.join(name);
        fs::copy(&from, &to).map_err(|err| io_error("复制封面失败", err))?;
    }
    Ok(())
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(app_data(app)?.join(SETTINGS_NAME))
}

fn read_manifest(root: &Path) -> Result<Value, AppError> {
    let path = root.join(MANIFEST_NAME);
    let text = fs::read_to_string(&path).map_err(|_| {
        AppError::new(
            "BACKUP_INVALID",
            "备份缺少 manifest.json，可能不是 ReadFlow 备份",
        )
    })?;
    let value: Value = serde_json::from_str(&text).map_err(|err| {
        AppError::new("BACKUP_INVALID", "备份清单格式无效").with_detail(err.to_string())
    })?;
    let version = value
        .get("formatVersion")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if version != 1 {
        return Err(AppError::new("BACKUP_VERSION", "不支持的备份版本"));
    }
    Ok(value)
}

fn manifest_flag(manifest: &Value, key: &str) -> bool {
    manifest.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn manifest_count(manifest: &Value, key: &str) -> u64 {
    manifest.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn inspect_backup(root: &Path) -> Result<BackupInfo, AppError> {
    if !root.is_dir() {
        return Err(AppError::new("BACKUP_MISSING", "备份目录不存在"));
    }
    let manifest = read_manifest(root)?;
    let database = root.join(DB_NAME);
    if !database.is_file() {
        return Err(AppError::new("BACKUP_INVALID", "备份缺少 readflow.db"));
    }
    sqlite_header(&database)?;
    let size_bytes = fs::metadata(&database)
        .map_err(|err| io_error("无法读取备份大小", err))?
        .len();
    Ok(BackupInfo {
        path: root.to_string_lossy().into_owned(),
        format_version: 1,
        app_version: manifest
            .get("appVersion")
            .and_then(Value::as_str)
            .map(str::to_owned),
        created_at: manifest
            .get("createdAt")
            .and_then(Value::as_str)
            .map(str::to_owned),
        book_count: manifest_count(&manifest, "bookCount"),
        annotation_count: manifest_count(&manifest, "annotationCount"),
        size_bytes,
        covers_included: manifest_flag(&manifest, "coversIncluded"),
        settings_included: manifest_flag(&manifest, "settingsIncluded"),
    })
}

#[tauri::command]
pub fn backup_stage_path(app: AppHandle) -> Result<String, AppError> {
    let dir = app_data(&app)?;
    fs::create_dir_all(&dir).map_err(|err| io_error("无法创建数据目录", err))?;
    let stage = dir.join(STAGE_DB);
    for suffix in ["", "-wal", "-shm"] {
        let path = dir.join(format!("{STAGE_DB}{suffix}"));
        if path.exists() {
            fs::remove_file(&path).map_err(|err| io_error("无法清理旧的备份缓存", err))?;
        }
    }
    Ok(stage.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn backup_finalize(
    app: AppHandle,
    dest_dir: String,
    manifest: Value,
) -> Result<String, AppError> {
    let data_dir = app_data(&app)?;
    let stage = data_dir.join(STAGE_DB);
    if !stage.is_file() {
        return Err(AppError::new("BACKUP_STAGE_MISSING", "备份缓存尚未生成"));
    }
    sqlite_header(&stage)?;
    if !manifest.is_object() {
        return Err(AppError::new("BACKUP_MANIFEST", "备份清单格式无效"));
    }

    let destination = PathBuf::from(&dest_dir);
    if !destination.is_absolute() {
        return Err(AppError::new("BACKUP_PATH", "备份目录必须是绝对路径"));
    }
    if destination.exists() {
        return Err(AppError::new("BACKUP_EXISTS", "备份目录已存在，请重试"));
    }

    let result = (|| -> Result<(), AppError> {
        fs::create_dir_all(&destination).map_err(|err| io_error("无法创建备份目录", err))?;
        fs::copy(&stage, destination.join(DB_NAME))
            .map_err(|err| io_error("写入备份数据库失败", err))?;

        let settings = settings_path(&app)?;
        let settings_included = settings.is_file();
        if settings_included {
            fs::copy(&settings, destination.join(SETTINGS_NAME))
                .map_err(|err| io_error("写入备份设置失败", err))?;
        }

        let covers_source = data_dir.join("covers");
        let covers_included = covers_source.is_dir();
        if covers_included {
            copy_dir(&covers_source, &destination.join("covers"))?;
        }

        let size_bytes = fs::metadata(destination.join(DB_NAME))
            .map_err(|err| io_error("读取备份大小失败", err))?
            .len();
        let mut output = manifest;
        output["formatVersion"] = json!(1);
        output["database"] = json!(DB_NAME);
        output["sizeBytes"] = json!(size_bytes);
        output["settingsIncluded"] = json!(settings_included);
        output["coversIncluded"] = json!(covers_included);
        output["booksIncluded"] = json!(false);
        let text = serde_json::to_string_pretty(&output).map_err(|err| {
            AppError::new("BACKUP_MANIFEST", "无法生成备份清单").with_detail(err.to_string())
        })?;
        fs::write(destination.join(MANIFEST_NAME), text)
            .map_err(|err| io_error("写入备份清单失败", err))?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(&destination);
        result?;
    }
    let _ = fs::remove_file(&stage);
    inspect_backup(&destination)?;
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn backup_validate(dir: String) -> Result<BackupInfo, AppError> {
    inspect_backup(&PathBuf::from(dir))
}

fn write_result(app: &AppHandle, value: Value) {
    if let Ok(dir) = app_data(app) {
        let _ = fs::write(dir.join(RESTORE_RESULT), value.to_string());
    }
}

#[tauri::command]
pub fn backup_restore_prepare(app: AppHandle, dir: String) -> Result<BackupInfo, AppError> {
    let source = PathBuf::from(&dir);
    let info = inspect_backup(&source)?;
    let data_dir = app_data(&app)?;
    fs::create_dir_all(&data_dir).map_err(|err| io_error("无法创建数据目录", err))?;

    let stage_db = data_dir.join(RESTORE_DB);
    let covers_stage = data_dir.join(RESTORE_COVERS);
    let settings_stage = data_dir.join(RESTORE_SETTINGS);
    if stage_db.exists() {
        fs::remove_file(&stage_db).map_err(|err| io_error("无法清理旧的恢复缓存", err))?;
    }
    if covers_stage.exists() {
        fs::remove_dir_all(&covers_stage).map_err(|err| io_error("无法清理旧的恢复缓存", err))?;
    }
    if settings_stage.exists() {
        fs::remove_file(&settings_stage).map_err(|err| io_error("无法清理旧的恢复缓存", err))?;
    }
    fs::copy(source.join(DB_NAME), &stage_db).map_err(|err| io_error("复制恢复数据库失败", err))?;
    let covers_source = source.join("covers");
    if covers_source.is_dir() {
        copy_dir(&covers_source, &covers_stage)?;
    }
    let settings_source = source.join(SETTINGS_NAME);
    let has_settings = settings_source.is_file();
    if has_settings {
        fs::copy(&settings_source, &settings_stage)
            .map_err(|err| io_error("复制恢复设置失败", err))?;
    }

    let marker = json!({
        "sourceDir": info.path,
        "preparedAt": info.created_at,
        "appVersion": info.app_version,
        "bookCount": info.book_count,
        "annotationCount": info.annotation_count,
        "hasCovers": covers_stage.is_dir(),
        "hasSettings": has_settings,
        "requestedAt": timestamp(),
    });
    fs::write(data_dir.join(RESTORE_MARKER), marker.to_string())
        .map_err(|err| io_error("写入恢复标记失败", err))?;
    Ok(info)
}

fn remove_db_files(data_dir: &Path) -> Result<(), AppError> {
    for suffix in ["", "-wal", "-shm"] {
        let path = data_dir.join(format!("{DB_NAME}{suffix}"));
        if path.exists() {
            fs::remove_file(&path).map_err(|err| io_error("无法替换当前数据库", err))?;
        }
    }
    Ok(())
}

fn safety_backup(data_dir: &Path, stamp: u64) -> Result<PathBuf, AppError> {
    let safety_dir = data_dir.join("safety");
    fs::create_dir_all(&safety_dir).map_err(|err| io_error("无法创建安全备份目录", err))?;
    let target = safety_dir.join(format!("readflow-before-restore-{stamp}.db"));
    let current = data_dir.join(DB_NAME);
    if current.is_file() {
        fs::copy(&current, &target).map_err(|err| io_error("恢复前安全备份失败", err))?;
        for suffix in ["-wal", "-shm"] {
            let extra = data_dir.join(format!("{DB_NAME}{suffix}"));
            if extra.is_file() {
                fs::copy(
                    &extra,
                    safety_dir.join(format!("readflow-before-restore-{stamp}.db{suffix}")),
                )
                .map_err(|err| io_error("恢复前安全备份失败", err))?;
            }
        }
        let settings = data_dir.join(SETTINGS_NAME);
        if settings.is_file() {
            let _ = fs::copy(
                &settings,
                safety_dir.join(format!("settings-before-restore-{stamp}.json")),
            );
        }
    }
    Ok(target)
}

fn apply_restore(app: &AppHandle, data_dir: &Path) -> Result<Value, AppError> {
    let stage_db = data_dir.join(RESTORE_DB);
    let marker_path = data_dir.join(RESTORE_MARKER);
    if !stage_db.is_file() || !marker_path.is_file() {
        return Err(AppError::new("RESTORE_STAGE_MISSING", "恢复缓存不完整"));
    }
    sqlite_header(&stage_db)?;
    let marker_text = fs::read_to_string(&marker_path).unwrap_or_default();
    let marker: Value = serde_json::from_str(&marker_text).unwrap_or(Value::Null);
    let stamp = timestamp();
    let safety = safety_backup(data_dir, stamp)?;

    remove_db_files(data_dir)?;
    fs::rename(&stage_db, data_dir.join(DB_NAME)).map_err(|err| {
        let _ = fs::copy(&safety, data_dir.join(DB_NAME));
        io_error("恢复数据库失败，已尝试回滚", err)
    })?;

    let covers_stage = data_dir.join(RESTORE_COVERS);
    if covers_stage.is_dir() {
        let covers = data_dir.join("covers");
        fs::create_dir_all(&covers).map_err(|err| io_error("无法创建封面目录", err))?;
        copy_dir(&covers_stage, &covers)?;
        let _ = fs::remove_dir_all(&covers_stage);
    }

    let settings_stage = data_dir.join(RESTORE_SETTINGS);
    if settings_stage.is_file() {
        fs::copy(&settings_stage, data_dir.join(SETTINGS_NAME))
            .map_err(|err| io_error("恢复设置失败", err))?;
        let _ = fs::remove_file(&settings_stage);
    }

    let _ = fs::remove_file(&marker_path);
    let result = json!({
        "ok": true,
        "message": "备份已恢复，阅读进度、书签、高亮与批注已回到备份时状态",
        "restoredAt": stamp,
        "sourceDir": marker.get("sourceDir").cloned().unwrap_or(Value::Null),
        "safetyBackup": safety.to_string_lossy(),
    });
    write_result(app, result.clone());
    Ok(result)
}

/// 在插件打开数据库之前应用待恢复备份。失败时保留当前数据库并写结果。
pub fn apply_pending_restore(app: &AppHandle) {
    let Ok(data_dir) = app_data(app) else {
        return;
    };
    if !data_dir.join(RESTORE_MARKER).is_file() {
        return;
    }
    if let Err(err) = apply_restore(app, &data_dir) {
        write_result(
            app,
            json!({
                "ok": false,
                "message": err.message,
                "detail": err.detail,
                "restoredAt": timestamp(),
            }),
        );
    }
}

#[tauri::command]
pub fn backup_take_restore_result(app: AppHandle) -> Result<Option<Value>, AppError> {
    let data_dir = app_data(&app)?;
    let path = data_dir.join(RESTORE_RESULT);
    if !path.is_file() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|err| io_error("读取恢复结果失败", err))?;
    let _ = fs::remove_file(&path);
    let value = serde_json::from_str(&text).ok();
    Ok(value)
}

#[tauri::command]
pub fn backup_has_pending_restore(app: AppHandle) -> Result<bool, AppError> {
    let data_dir = app_data(&app)?;
    Ok(data_dir.join(RESTORE_MARKER).is_file())
}
