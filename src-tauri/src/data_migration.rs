use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 安装目录下的数据根名称：`<安装目录>\data`。
pub const DATA_SUBDIR: &str = "data";
/// 新数据根中记录“已从旧 C 盘数据目录迁移完成”的标记文件。
pub const MIGRATION_MARKER: &str = ".data-root-migrated.json";
/// 旧默认文档书库迁移到新书库后，待数据库更新的路径映射文件。
pub const LIBRARY_REMAP_FILE: &str = ".library-remap.json";
const STAGING_SUBDIR: &str = ".readflow-data-migrating";
const LEGACY_UPDATES_SUBDIR: &str = "updates";
const LEGACY_IGNORED_FILES: [&str; 3] = ["config.lock", "migration.lock", "library.lock"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MigrationMarker {
    version: u32,
    migrated_from: String,
    migrated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryRemap {
    old_root: String,
    new_root: String,
}

pub fn legacy_roaming_root() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join("com.readflow.app"))
}

pub fn legacy_local_root() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("com.readflow.app"))
}

fn legacy_documents_library_root() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|home| {
        PathBuf::from(home)
            .join("Documents")
            .join("ReadFlow")
            .join("书库")
    })
}

fn now_iso() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default()
}

fn path_eq_ignore_ascii_case(a: &Path, b: &Path) -> bool {
    let normalize = |p: &Path| {
        p.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    normalize(a) == normalize(b)
}

fn copy_file_verified(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录失败 {}: {e}", parent.display()))?;
    }
    let mut source =
        File::open(from).map_err(|e| format!("读取源文件失败 {}: {e}", from.display()))?;
    let mut part = to.as_os_str().to_os_string();
    part.push(".part");
    let part = PathBuf::from(part);
    let mut target =
        File::create(&part).map_err(|e| format!("创建目标文件失败 {}: {e}", part.display()))?;
    let mut src_hash = <sha2::Sha256 as sha2::Digest>::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let read = source
            .read(&mut buf)
            .map_err(|e| format!("读取源文件失败 {}: {e}", from.display()))?;
        if read == 0 {
            break;
        }
        target
            .write_all(&buf[..read])
            .map_err(|e| format!("写入目标文件失败 {}: {e}", part.display()))?;
        use sha2::Digest;
        src_hash.update(&buf[..read]);
        total += read as u64;
    }
    target
        .sync_all()
        .map_err(|e| format!("同步目标文件失败 {}: {e}", part.display()))?;
    drop(target);
    let part_len = fs::metadata(&part)
        .map_err(|e| format!("检查目标文件失败 {}: {e}", part.display()))?
        .len();
    if part_len != total {
        let _ = fs::remove_file(&part);
        return Err(format!("文件复制长度不一致：{}", from.display()));
    }
    let mut copied =
        File::open(&part).map_err(|e| format!("校验目标文件失败 {}: {e}", part.display()))?;
    let mut dst_hash = <sha2::Sha256 as sha2::Digest>::new();
    let mut cbuf = [0u8; 64 * 1024];
    loop {
        let read = copied
            .read(&mut cbuf)
            .map_err(|e| format!("校验目标文件失败 {}: {e}", part.display()))?;
        if read == 0 {
            break;
        }
        use sha2::Digest;
        dst_hash.update(&cbuf[..read]);
    }
    use sha2::Digest;
    if src_hash.finalize() != dst_hash.finalize() {
        let _ = fs::remove_file(&part);
        return Err(format!("文件复制校验不一致：{}", from.display()));
    }
    if to.exists() {
        let _ = fs::remove_file(to);
    }
    fs::rename(&part, to).map_err(|e| format!("提交目标文件失败 {}: {e}", to.display()))?;
    Ok(())
}

fn copy_tree(from: &Path, to: &Path, skip_updates: bool) -> Result<(), String> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to).map_err(|e| format!("创建目录失败 {}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("读取目录失败 {}: {e}", from.display()))?
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let src = entry.path();
        let dst = to.join(&name);
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if file_type.is_dir() {
            if skip_updates && name_str == LEGACY_UPDATES_SUBDIR {
                continue;
            }
            copy_tree(&src, &dst, skip_updates)?;
        } else if file_type.is_file() {
            if LEGACY_IGNORED_FILES.contains(&name_str.as_ref())
                || name_str.ends_with(".lock")
                || name_str.ends_with(".part")
            {
                continue;
            }
            copy_file_verified(&src, &dst)?;
        }
    }
    Ok(())
}

fn legacy_has_data(legacy: &Path) -> bool {
    legacy.join("readflow.db").is_file()
        || legacy.join("settings.json").is_file()
        || legacy.join("library.json").is_file()
        || legacy.join("covers").is_dir()
}

fn read_json(path: &Path) -> Option<Value> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let mut part = path.as_os_str().to_os_string();
    part.push(".part");
    let part = PathBuf::from(part);
    let mut file = File::create(&part).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&part, path).map_err(|e| e.to_string())
}

fn copy_library_files(from: &Path, to: &Path) -> Result<(), String> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to).map_err(|e| format!("创建书库目录失败 {}: {e}", to.display()))?;
    for entry in
        fs::read_dir(from).map_err(|e| format!("读取旧书库失败 {}: {e}", from.display()))?
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let src = entry.path();
        let dst = to.join(&name);
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if file_type.is_dir() {
            if name_str == ".readflow" {
                continue;
            }
            copy_library_files(&src, &dst)?;
        } else if file_type.is_file() {
            if name_str.ends_with(".part") || name_str.ends_with(".lock") {
                continue;
            }
            copy_file_verified(&src, &dst)?;
        }
    }
    Ok(())
}

/// 旧版默认书库在“文档”目录；若旧配置仍指向该默认路径，则改指向新数据根下的书库并复制现有文件。
fn migrate_legacy_library(
    staging: &Path,
    final_root: &Path,
    legacy_default: Option<&Path>,
) -> Result<(), String> {
    let config_path = staging.join("library.json");
    let Some(mut config) = read_json(&config_path) else {
        return Ok(());
    };
    let Some(old_root_text) = config
        .get("root")
        .and_then(|value| value.as_str())
        .map(str::to_string)
    else {
        return Ok(());
    };
    let old_root = PathBuf::from(&old_root_text);
    let Some(legacy_default) = legacy_default else {
        return Ok(());
    };
    if !path_eq_ignore_ascii_case(&old_root, legacy_default) {
        return Ok(());
    }
    let new_root = final_root.join("书库");
    copy_library_files(&old_root, &staging.join("书库"))?;
    config["root"] = Value::String(new_root.to_string_lossy().into_owned());
    write_json(&config_path, &config)?;
    let remap = LibraryRemap {
        old_root: old_root_text,
        new_root: new_root.to_string_lossy().into_owned(),
    };
    write_json(
        &staging.join(LIBRARY_REMAP_FILE),
        &serde_json::to_value(&remap).map_err(|e| e.to_string())?,
    )?;
    Ok(())
}

/// 首次从旧 C 盘 `%APPDATA%\com.readflow.app` 迁移到安装目录 `data`。
/// - 使用同级隐藏 staging 目录完整复制/校验后再整体改名，失败不产生半迁移数据根；
/// - 旧数据保持原样用于回滚；仅尝试清理旧 LocalAppData 的 WebView2 缓存；
/// - 新数据根已有数据库/设置/标记时直接跳过。
pub fn prepare_data_root(target: &Path) -> Result<(), String> {
    prepare_data_root_from(
        target,
        legacy_roaming_root().as_deref(),
        legacy_local_root().as_deref(),
        legacy_documents_library_root().as_deref(),
    )
}

fn prepare_data_root_from(
    target: &Path,
    legacy_roaming: Option<&Path>,
    legacy_local: Option<&Path>,
    legacy_documents: Option<&Path>,
) -> Result<(), String> {
    if target.join("readflow.db").is_file() || target.join(MIGRATION_MARKER).is_file() {
        return Ok(());
    }
    let Some(legacy_roaming) = legacy_roaming else {
        return Ok(());
    };
    if !legacy_has_data(legacy_roaming) {
        return Ok(());
    }
    let install_dir = target
        .parent()
        .ok_or_else(|| "安装目录数据根缺少父目录".to_string())?;
    let staging = install_dir.join(STAGING_SUBDIR);
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging).map_err(|e| format!("创建迁移暂存目录失败：{e}"))?;
    let result = (|| -> Result<(), String> {
        copy_tree(legacy_roaming, &staging, true)?;
        migrate_legacy_library(&staging, target, legacy_documents)?;
        let marker = MigrationMarker {
            version: 1,
            migrated_from: legacy_roaming.to_string_lossy().into_owned(),
            migrated_at: now_iso(),
        };
        write_json(
            &staging.join(MIGRATION_MARKER),
            &serde_json::to_value(&marker).map_err(|e| e.to_string())?,
        )?;
        if target.exists() {
            let mut entries = fs::read_dir(target).map_err(|e| e.to_string())?;
            if entries.next().is_some() {
                return Err(format!(
                    "目标数据目录已有内容，已取消自动迁移：{}",
                    target.display()
                ));
            }
            fs::remove_dir(target).map_err(|e| format!("清理空数据目录失败：{e}"))?;
        }
        fs::rename(&staging, target).map_err(|e| format!("提交新数据目录失败：{e}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
        return result;
    }
    // 旧 WebView2 缓存不需要迁移，且不包含业务数据；尽力清理以释放 C 盘空间。
    if let Some(legacy_local) = legacy_local {
        let _ = fs::remove_dir_all(legacy_local);
    }
    Ok(())
}

fn remap_rows_sql(old_root: &str, new_root: &str, storage: &str) -> Option<(String, String)> {
    let normalized_old = old_root
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_string();
    let normalized_storage = storage.replace('/', "\\");
    if normalized_storage.len() <= normalized_old.len() {
        return None;
    }
    let prefix = normalized_storage.get(..normalized_old.len())?;
    if !prefix.eq_ignore_ascii_case(&normalized_old) {
        return None;
    }
    let rest = normalized_storage.get(normalized_old.len()..)?;
    if !rest.starts_with('\\') {
        return None;
    }
    let rel = rest.trim_start_matches('\\');
    if rel.is_empty() {
        return None;
    }
    let new_path = Path::new(new_root).join(rel).to_string_lossy().into_owned();
    Some((new_path, rel.to_string()))
}

async fn update_db_library_paths(
    db_path: &Path,
    old_root: &str,
    new_root: &str,
) -> Result<usize, String> {
    use sqlx::{Connection, SqliteConnection};
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(false);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, storage_path FROM books WHERE storage_path IS NOT NULL")
            .fetch_all(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
    let mut changed = 0usize;
    for (id, storage) in rows {
        let Some(storage) = storage else {
            continue;
        };
        let Some((new_path, rel)) = remap_rows_sql(old_root, new_root, &storage) else {
            continue;
        };
        sqlx::query("UPDATE books SET storage_path = ?, storage_relpath = ? WHERE id = ?")
            .bind(&new_path)
            .bind(&rel)
            .bind(&id)
            .execute(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        changed += 1;
    }
    Ok(changed)
}

fn resolve_existing_in_root(
    library_root: &Path,
    storage_path: Option<&str>,
    storage_relpath: Option<&str>,
) -> Option<PathBuf> {
    let root_norm = crate::library::lexical_normalize(library_root);
    let root_canon = library_root.canonicalize().ok()?;
    let inside_real = |path: &Path| {
        path.canonicalize()
            .is_ok_and(|real| real.starts_with(&root_canon))
    };
    if let Some(rel) = storage_relpath.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = crate::library::lexical_normalize(&library_root.join(rel));
        if candidate.starts_with(&root_norm) && candidate.is_file() && inside_real(&candidate) {
            return Some(candidate);
        }
    }
    let raw = storage_path.map(str::trim).filter(|s| !s.is_empty())?;
    let candidate = crate::library::lexical_normalize(&PathBuf::from(raw));
    if candidate.starts_with(&root_norm) && candidate.is_file() && inside_real(&candidate) {
        return Some(candidate);
    }
    None
}

async fn repair_cover_paths_async(db_path: &Path, covers_dir: &Path) -> Result<usize, String> {
    use sqlx::{Connection, SqliteConnection};
    if !db_path.is_file() || !covers_dir.is_dir() {
        return Ok(0);
    }
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(false);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, cover_path FROM books WHERE cover_path IS NOT NULL AND TRIM(cover_path) <> ''",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|e| e.to_string())?;
    let mut changed = 0usize;
    for (id, cover_path) in rows {
        let source = PathBuf::from(&cover_path);
        let Some(file_name) = source.file_name() else {
            continue;
        };
        let candidate = covers_dir.join(file_name);
        if !candidate.is_file() {
            continue;
        }
        let candidate_text = candidate.to_string_lossy().into_owned();
        if candidate_text == cover_path {
            continue;
        }
        sqlx::query("UPDATE books SET cover_path = ? WHERE id = ?")
            .bind(&candidate_text)
            .bind(&id)
            .execute(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        changed += 1;
    }
    Ok(changed)
}

/// 数据根迁移后把数据库里遗留的旧封面绝对路径（如 `%APPDATA%\\com.readflow.app\\covers`）
/// 按文件名重新定位到当前数据根 `covers/` 下，不访问当前数据目录之外的路径。
pub fn repair_cover_paths(root: &Path) {
    let db_path = root.join("readflow.db");
    if !db_path.is_file() {
        return;
    }
    let covers_dir = root.join("covers");
    if !covers_dir.is_dir() {
        return;
    }
    if let Err(err) =
        tauri::async_runtime::block_on(repair_cover_paths_async(&db_path, &covers_dir))
    {
        eprintln!("封面路径修复失败（将在下次启动重试）: {err}");
    }
}

async fn reconcile_library_root_async(
    db_path: &Path,
    library_root: &Path,
) -> Result<usize, String> {
    use sqlx::{Connection, SqliteConnection};
    if !db_path.is_file() || !library_root.is_dir() {
        return Ok(0);
    }
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(false);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, Option<String>, Option<String>, i64)> =
        sqlx::query_as("SELECT id, storage_path, storage_relpath, COALESCE(missing, 0) FROM books")
            .fetch_all(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
    let root_norm = crate::library::lexical_normalize(library_root);
    let mut changed = 0usize;
    for (id, storage_path, storage_relpath, missing) in rows {
        match resolve_existing_in_root(
            library_root,
            storage_path.as_deref(),
            storage_relpath.as_deref(),
        ) {
            Some(actual) => {
                let Ok(rel) = actual.strip_prefix(&root_norm) else {
                    continue;
                };
                let rel_text = rel.to_string_lossy().replace('\\', "/");
                let path_text = actual.to_string_lossy().into_owned();
                if storage_path.as_deref() == Some(path_text.as_str())
                    && storage_relpath.as_deref() == Some(rel_text.as_str())
                    && missing == 0
                {
                    continue;
                }
                sqlx::query(
                    "UPDATE books SET storage_path = ?, storage_relpath = ?, missing = 0 WHERE id = ?",
                )
                .bind(&path_text)
                .bind(&rel_text)
                .bind(&id)
                .execute(&mut conn)
                .await
                .map_err(|e| e.to_string())?;
                changed += 1;
            }
            None => {
                if storage_path.is_none() && storage_relpath.is_none() && missing == 1 {
                    continue;
                }
                // 只认当前书库根目录里的实际文件；外部旧路径不读取、不复制，直接标记缺失。
                sqlx::query(
                    "UPDATE books SET storage_path = NULL, storage_relpath = NULL, missing = 1 WHERE id = ?",
                )
                .bind(&id)
                .execute(&mut conn)
                .await
                .map_err(|e| e.to_string())?;
                changed += 1;
            }
        }
    }
    Ok(changed)
}

/// 启动时按“当前书库目录里的实际文件”校准书目状态：
/// 副本在书库内且存在 → 正常；不在书库内或文件不存在 → 清空副本路径并标记缺失。
/// 不会扫描、读取或复制任何书库目录之外的路径。
pub fn reconcile_library_root(root: &Path) {
    let db_path = root.join("readflow.db");
    if !db_path.is_file() {
        return;
    }
    let Some(config) = read_json(&root.join("library.json")) else {
        return;
    };
    let Some(library_root) = config
        .get("root")
        .and_then(Value::as_str)
        .map(PathBuf::from)
    else {
        return;
    };
    if !library_root.is_absolute() {
        return;
    }
    if let Some(log) = read_json(&root.join("library-migration.json"))
        && matches!(
            log.get("state").and_then(Value::as_str),
            Some("running") | Some("rollback_required")
        )
    {
        return;
    }
    if let Err(err) =
        tauri::async_runtime::block_on(reconcile_library_root_async(&db_path, &library_root))
    {
        eprintln!("书库状态校准失败（将在下次启动重试）: {err}");
    }
}

/// 在窗口加载前执行：把旧默认文档书库的数据库路径更新为新数据根下的书库。
pub fn finalize_library_remap(root: &Path) {
    let remap_path = root.join(LIBRARY_REMAP_FILE);
    if !remap_path.is_file() {
        return;
    }
    let db_path = root.join("readflow.db");
    if !db_path.is_file() {
        let _ = fs::rename(&remap_path, root.join(".library-remap.pending.json"));
        return;
    }
    let Some(remap) = read_json(&remap_path) else {
        let _ = fs::rename(&remap_path, root.join(".library-remap.invalid.json"));
        return;
    };
    let old_root = remap.get("oldRoot").and_then(Value::as_str).unwrap_or("");
    let new_root = remap.get("newRoot").and_then(Value::as_str).unwrap_or("");
    if old_root.is_empty() || new_root.is_empty() {
        let _ = fs::rename(&remap_path, root.join(".library-remap.invalid.json"));
        return;
    }
    let outcome =
        tauri::async_runtime::block_on(update_db_library_paths(&db_path, old_root, new_root));
    match outcome {
        Ok(_) => {
            let _ = fs::rename(&remap_path, root.join(".library-remap.done.json"));
        }
        Err(err) => {
            eprintln!("书库路径映射更新失败（将在下次启动重试）: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "readflow-data-migration-test-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn remaps_only_paths_under_old_library_root() {
        let (new_path, rel) = remap_rows_sql(
            r"C:\Users\u\Documents\ReadFlow\书库",
            r"F:\ReadFlow\data\书库",
            r"C:\Users\u\Documents\ReadFlow\书库\示例 [aaaaaaaa].epub",
        )
        .unwrap();
        assert_eq!(new_path, r"F:\ReadFlow\data\书库\示例 [aaaaaaaa].epub");
        assert_eq!(rel, r"示例 [aaaaaaaa].epub");
        assert!(
            remap_rows_sql(
                r"C:\Users\u\Documents\ReadFlow\书库",
                r"F:\ReadFlow\data\书库",
                r"D:\Other\book.epub"
            )
            .is_none()
        );
        // 不同前缀且长度落在中文字符字节中间时不能 panic
        assert!(
            remap_rows_sql(
                r"C:\Users\u\Documents\ReadFlow\书库",
                r"F:\ReadFlow\data\书库",
                r"C:\Users\u\Downloads\FanqieNovels\道学通论（2018年修订版） - 胡孚琛.epub"
            )
            .is_none()
        );
    }

    #[test]
    fn copies_legacy_tree_and_marker_into_target() {
        let dir = temp_dir("copy");
        let legacy = dir.join("legacy");
        let target = dir.join("install").join("data");
        fs::create_dir_all(legacy.join("covers")).unwrap();
        fs::create_dir_all(legacy.join("updates")).unwrap();
        fs::write(legacy.join("readflow.db"), b"sqlite-demo").unwrap();
        fs::write(legacy.join("settings.json"), b"{}").unwrap();
        fs::write(legacy.join("covers").join("c.png"), b"png").unwrap();
        fs::write(legacy.join("updates").join("setup.exe"), b"old").unwrap();
        fs::write(legacy.join("config.lock"), b"").unwrap();

        let staging = dir.join("install").join(STAGING_SUBDIR);
        fs::create_dir_all(&staging).unwrap();
        copy_tree(&legacy, &staging, true).unwrap();
        assert!(staging.join("readflow.db").is_file());
        assert!(staging.join("covers").join("c.png").is_file());
        assert!(!staging.join("updates").exists());
        assert!(!staging.join("config.lock").exists());
        assert!(!target.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn prepare_migrates_legacy_data_and_document_library_together() {
        let dir = temp_dir("prepare");
        let legacy_roaming = dir.join("roaming").join("com.readflow.app");
        let legacy_local = dir.join("local").join("com.readflow.app");
        let legacy_docs = dir
            .join("home")
            .join("Documents")
            .join("ReadFlow")
            .join("书库");
        let install_dir = dir.join("install");
        let target = install_dir.join("data");
        fs::create_dir_all(legacy_roaming.join("covers")).unwrap();
        fs::create_dir_all(legacy_roaming.join("updates")).unwrap();
        fs::create_dir_all(legacy_local.join("EBWebView")).unwrap();
        fs::create_dir_all(&legacy_docs).unwrap();
        fs::write(legacy_roaming.join("readflow.db"), b"db-bytes").unwrap();
        fs::write(
            legacy_roaming.join("settings.json"),
            b"{\"theme\":\"light\"}",
        )
        .unwrap();
        fs::write(legacy_roaming.join("covers").join("c.png"), b"cover").unwrap();
        fs::write(legacy_roaming.join("updates").join("old.exe"), b"old").unwrap();
        fs::write(legacy_local.join("EBWebView").join("cache"), b"cache").unwrap();
        fs::write(
            legacy_roaming.join("library.json"),
            serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "root": legacy_docs.to_string_lossy(),
                "updatedAt": "1"
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(legacy_docs.join("示例 [aaaaaaaa].txt"), b"book").unwrap();
        fs::create_dir_all(legacy_docs.join(".readflow")).unwrap();
        fs::write(legacy_docs.join(".readflow").join("library.lock"), b"").unwrap();
        fs::create_dir_all(&install_dir).unwrap();
        fs::create_dir_all(&target).unwrap();

        prepare_data_root_from(
            &target,
            Some(&legacy_roaming),
            Some(&legacy_local),
            Some(&legacy_docs),
        )
        .unwrap();

        assert!(target.join("readflow.db").is_file());
        assert!(target.join("settings.json").is_file());
        assert!(target.join("covers").join("c.png").is_file());
        assert!(target.join(MIGRATION_MARKER).is_file());
        assert!(!target.join("updates").exists());
        assert!(target.join("书库").join("示例 [aaaaaaaa].txt").is_file());
        assert!(!target.join("书库").join(".readflow").exists());
        let config = read_json(&target.join("library.json")).unwrap();
        assert_eq!(
            config.get("root").and_then(Value::as_str),
            Some(target.join("书库").to_string_lossy().as_ref())
        );
        assert!(target.join(LIBRARY_REMAP_FILE).is_file());
        assert!(!legacy_local.exists());
        // 旧 Roaming 数据保持原样用于回滚
        assert!(legacy_roaming.join("readflow.db").is_file());
        // 再次调用幂等
        prepare_data_root_from(
            &target,
            Some(&legacy_roaming),
            Some(&legacy_local),
            Some(&legacy_docs),
        )
        .unwrap();
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn prepare_refuses_non_empty_target_and_keeps_legacy() {
        let dir = temp_dir("nonempty");
        let legacy = dir.join("roaming");
        let target = dir.join("install").join("data");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::write(legacy.join("readflow.db"), b"db").unwrap();
        fs::write(target.join("unrelated.txt"), b"x").unwrap();
        let err = prepare_data_root_from(&target, Some(&legacy), None, None).unwrap_err();
        assert!(err.contains("已有内容"));
        assert!(legacy.join("readflow.db").is_file());
        assert!(!dir.join("install").join(STAGING_SUBDIR).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn repairs_cover_paths_into_current_covers_dir() {
        let dir = temp_dir("covers");
        let covers_dir = dir.join("data").join("covers");
        fs::create_dir_all(&covers_dir).unwrap();
        fs::write(covers_dir.join("book-a.png"), b"cover").unwrap();
        let db_path = dir.join("readflow.db");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE books (id TEXT, cover_path TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO books (id, cover_path) VALUES (?, ?)")
            .bind("a")
            .bind(r"C:\Users\u\AppData\Roaming\com.readflow.app\covers\book-a.png")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO books (id, cover_path) VALUES (?, ?)")
            .bind("b")
            .bind(r"C:\Users\u\AppData\Roaming\com.readflow.app\covers\missing.png")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let changed = repair_cover_paths_async(&db_path, &covers_dir)
            .await
            .unwrap();
        assert_eq!(changed, 1);
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&db_path);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let fixed: String = sqlx::query_scalar("SELECT cover_path FROM books WHERE id = 'a'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(fixed, covers_dir.join("book-a.png").to_string_lossy());
        let untouched: String = sqlx::query_scalar("SELECT cover_path FROM books WHERE id = 'b'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(untouched.ends_with("missing.png"));
        pool.close().await;
        let again = repair_cover_paths_async(&db_path, &covers_dir)
            .await
            .unwrap();
        assert_eq!(again, 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn reconcile_trusts_only_library_root_files() {
        let dir = temp_dir("reconcile");
        let library_root = dir.join("library");
        let outside_dir = dir.join("old_portable").join("books");
        fs::create_dir_all(&library_root).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        let inside_book = library_root.join("示例 [aaaaaaaa].txt");
        fs::write(&inside_book, b"inside").unwrap();
        let outside_book = outside_dir.join("外部 [cccccccc].txt");
        fs::write(&outside_book, b"outside").unwrap();
        let db_path = dir.join("readflow.db");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE books (id TEXT, storage_path TEXT, storage_relpath TEXT, missing INTEGER DEFAULT 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (id, storage, rel) in [
            (
                "aaaaaaaa-1",
                Some(inside_book.to_string_lossy().into_owned()),
                None::<String>,
            ),
            (
                "bbbbbbbb-1",
                Some(outside_book.to_string_lossy().into_owned()),
                Some("外部 [cccccccc].txt".to_string()),
            ),
            ("cccccccc-1", None::<String>, Some("不存在.txt".to_string())),
        ] {
            sqlx::query("INSERT INTO books (id, storage_path, storage_relpath) VALUES (?, ?, ?)")
                .bind(id)
                .bind(storage)
                .bind(rel)
                .execute(&pool)
                .await
                .unwrap();
        }
        pool.close().await;

        let changed = reconcile_library_root_async(&db_path, &library_root)
            .await
            .unwrap();
        assert_eq!(changed, 3);

        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&db_path);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let inside: (String, Option<String>, i64) = sqlx::query_as(
            "SELECT storage_path, storage_relpath, missing FROM books WHERE id = 'aaaaaaaa-1'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(inside.0, inside_book.to_string_lossy());
        assert_eq!(inside.1.as_deref(), Some("示例 [aaaaaaaa].txt"));
        assert_eq!(inside.2, 0);
        for id in ["bbbbbbbb-1", "cccccccc-1"] {
            let missing: (Option<String>, Option<String>, i64) = sqlx::query_as(
                "SELECT storage_path, storage_relpath, missing FROM books WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(missing.0, None);
            assert_eq!(missing.1, None);
            assert_eq!(missing.2, 1);
        }
        pool.close().await;
        let again = reconcile_library_root_async(&db_path, &library_root)
            .await
            .unwrap();
        assert_eq!(again, 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn updates_db_paths_after_library_remap() {
        let dir = temp_dir("db");
        let db_path = dir.join("readflow.db");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE books (id TEXT, storage_path TEXT, storage_relpath TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO books (id, storage_path, storage_relpath) VALUES (?, ?, ?)")
            .bind("a")
            .bind(r"C:\Users\u\Documents\ReadFlow\书库\示例 [aaaaaaaa].epub")
            .bind(Option::<String>::None)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO books (id, storage_path, storage_relpath) VALUES (?, ?, ?)")
            .bind("b")
            .bind(r"D:\Other\book.epub")
            .bind(Option::<String>::None)
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let changed = update_db_library_paths(
            &db_path,
            r"C:\Users\u\Documents\ReadFlow\书库",
            r"F:\ReadFlow\data\书库",
        )
        .await
        .unwrap();
        assert_eq!(changed, 1);

        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&db_path);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let row: (String, Option<String>) =
            sqlx::query_as("SELECT storage_path, storage_relpath FROM books WHERE id = 'a'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row.0, r"F:\ReadFlow\data\书库\示例 [aaaaaaaa].epub");
        assert_eq!(row.1.as_deref(), Some("示例 [aaaaaaaa].epub"));
        let untouched: String = sqlx::query_scalar("SELECT storage_path FROM books WHERE id = 'b'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(untouched, r"D:\Other\book.epub");
        pool.close().await;
        let _ = fs::remove_dir_all(dir);
    }
}
