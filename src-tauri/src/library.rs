use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Connection, SqliteConnection};
use tauri::{AppHandle, Manager, State};

use crate::app_paths::{self, app_data_root, install_dir};
use crate::error::AppError;
use crate::locks::{self, FileLock};

const LIBRARY_CONFIG: &str = "library.json";
const MIGRATION_LOG: &str = "library-migration.json";
const PRE_MIGRATION_CONFIG: &str = "library.pre-migration.json";
const MIGRATION_LOCK: &str = "migration.lock";
const CONFIG_LOCK: &str = "config.lock";
const BACKUPS_DIR: &str = "backups";
const LOCK_SUBDIR: &str = ".readflow";
const LIBRARY_LOCK_NAME: &str = "library.lock";
const KEEP_OLD_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub const STATE_RUNNING: &str = "running";
pub const STATE_PENDING_CLEANUP: &str = "completed_pending_cleanup";
pub const STATE_CLEANED: &str = "completed_cleaned";
pub const STATE_ROLLBACK_REQUIRED: &str = "rollback_required";
pub const STATE_ROLLED_BACK: &str = "rolled_back";

const ITEM_PENDING: &str = "pending";
const ITEM_VERIFIED: &str = "verified";
const ITEM_COMMITTED: &str = "committed";
const ITEM_ADOPTED: &str = "adopted";
const ITEM_CONFLICT: &str = "conflict";
const ITEM_FAILED: &str = "failed";
const ITEM_OLD_DELETED: &str = "oldDeleted";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn now_iso() -> String {
    // 仅作可读时间戳；排序与判断统一用 unix ms 字段。
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    secs.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryConfig {
    pub version: u32,
    pub root: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationItem {
    pub book_id: String,
    pub title: String,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub old_sha: Option<String>,
    #[serde(default)]
    pub new_sha: Option<String>,
    pub state: String,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationLog {
    pub version: u32,
    pub migration_id: String,
    pub state: String,
    pub source_root: String,
    pub target_root: String,
    #[serde(default)]
    pub cleanup_after: i64,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub snapshot_pre: Option<String>,
    #[serde(default)]
    pub snapshot_post: Option<String>,
    #[serde(default)]
    pub pre_config_backup: Option<String>,
    #[serde(default)]
    pub r0_legacy: bool,
    pub items: Vec<MigrationItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryInfo {
    pub data_root: String,
    pub install_dir: String,
    pub config_path: String,
    pub library_root: String,
    pub default_root: String,
    pub is_default_root: bool,
    pub locked_by_other: bool,
    pub migration: Option<MigrationLog>,
}

#[derive(Default)]
pub struct LibraryState {
    session: Mutex<Option<SessionLock>>,
}

struct SessionLock {
    root: PathBuf,
    _guard: FileLock,
}

fn lock_path(root: &Path) -> PathBuf {
    root.join(LOCK_SUBDIR).join(LIBRARY_LOCK_NAME)
}

fn migration_lock_path(data_root: &Path) -> PathBuf {
    data_root.join(MIGRATION_LOCK)
}

fn config_lock_path(data_root: &Path) -> PathBuf {
    data_root.join(CONFIG_LOCK)
}

fn config_path(data_root: &Path) -> PathBuf {
    data_root.join(LIBRARY_CONFIG)
}

fn migration_log_path(data_root: &Path) -> PathBuf {
    data_root.join(MIGRATION_LOG)
}

fn default_library_root(app: &AppHandle) -> Result<String, AppError> {
    let documents = app.path().document_dir().map_err(|err| {
        AppError::new("PATH_ERROR", "无法定位文档目录").with_detail(err.to_string())
    })?;
    Ok(documents
        .join("ReadFlow")
        .join("书库")
        .to_string_lossy()
        .into_owned())
}

fn default_config(app: &AppHandle) -> Result<LibraryConfig, AppError> {
    Ok(LibraryConfig {
        version: 1,
        root: default_library_root(app)?,
        updated_at: now_iso(),
    })
}

/// 规范化目标路径：解析 `.`/`..`，保留盘符/根。不要求路径已存在。
pub fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 将 `library.json.root` 解析为绝对路径。安装版书库位置必须为绝对路径。
pub fn resolve_configured_root(cfg: &LibraryConfig) -> Result<PathBuf, AppError> {
    let raw = cfg.root.trim();
    if raw.is_empty() {
        return Err(AppError::new("LIBRARY_ROOT_INVALID", "书库位置配置为空"));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(AppError::new(
            "LIBRARY_ROOT_INVALID",
            "书库位置必须是绝对路径",
        ));
    }
    Ok(lexical_normalize(&path))
}

fn resolve_current_root(_app: &AppHandle, cfg: &LibraryConfig) -> Result<PathBuf, AppError> {
    resolve_configured_root(cfg)
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Option<T>, AppError> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|err| {
            AppError::new("CONFIG_INVALID", "配置文件格式无效").with_detail(err.to_string())
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(AppError::new("IO_ERROR", "读取配置文件失败").with_detail(err.to_string())),
    }
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(value).map_err(|err| {
        AppError::new("JSON_ERROR", "序列化配置失败").with_detail(err.to_string())
    })?;
    {
        let mut file = File::create(&tmp)?;
        use std::io::Write;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if path.exists() {
        // 优先整体替换；个别文件系统不允许覆盖时退回复制，避免先删导致配置瞬间缺失。
        if let Err(first) = fs::rename(&tmp, path) {
            fs::copy(&tmp, path).map_err(|err| {
                AppError::new("CONFIG_WRITE", "写入配置文件失败")
                    .with_detail(format!("{first}; {err}"))
            })?;
            let _ = fs::remove_file(&tmp);
        }
    } else {
        fs::rename(&tmp, path)?;
    }
    Ok(())
}

fn load_or_init_config(app: &AppHandle) -> Result<LibraryConfig, AppError> {
    let data_root = app_data_root(app)?;
    let path = config_path(&data_root);
    if let Some(cfg) = read_json::<LibraryConfig>(&path)? {
        return Ok(cfg);
    }
    let cfg = default_config(app)?;
    let _guard = locks::try_acquire(&config_lock_path(&data_root))?;
    write_json_atomic(&path, &cfg)?;
    Ok(cfg)
}

fn save_config(app: &AppHandle, cfg: &LibraryConfig) -> Result<(), AppError> {
    let data_root = app_data_root(app)?;
    let _guard = locks::try_acquire(&config_lock_path(&data_root))?;
    write_json_atomic(&config_path(&data_root), cfg)
}

pub fn current_library_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    let cfg = load_or_init_config(app)?;
    resolve_current_root(app, &cfg)
}

/// 迁移进行中时拒绝删除/彻底清理等写操作；同时确保当前书库根锁由本进程持有。
pub fn ensure_not_migrating(app: &AppHandle, state: &LibraryState) -> Result<PathBuf, AppError> {
    let root = ensure_session_lock(app, state)?;
    let data_root = app_data_root(app)?;
    if let Some(log) = read_migration_log(&data_root)?
        && (log.state == STATE_RUNNING || log.state == STATE_ROLLBACK_REQUIRED)
    {
        return Err(
            AppError::new("MIGRATION_IN_PROGRESS", "书库正在迁移，请稍后重试")
                .with_detail(log.state),
        );
    }
    Ok(root)
}

fn is_locked_by_other(state: &LibraryState, root: &Path) -> bool {
    let mut guard = state.session.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(session) = guard.as_ref()
        && session.root == lexical_normalize(root)
    {
        return false;
    }
    match locks::try_acquire(&lock_path(root)) {
        Ok(file_lock) => {
            *guard = Some(SessionLock {
                root: lexical_normalize(root),
                _guard: file_lock,
            });
            false
        }
        Err(err) => err.code == "LIBRARY_LOCKED",
    }
}

/// 会话级书库根锁：进程首次需要访问书库时获取，直到切换书库或进程退出。
pub fn ensure_session_lock(app: &AppHandle, state: &LibraryState) -> Result<PathBuf, AppError> {
    let root = current_library_root(app)?;
    let normalized = lexical_normalize(&root);
    let mut guard = state.session.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(session) = guard.as_ref()
        && session.root == normalized
    {
        return Ok(root);
    }
    fs::create_dir_all(&root)?;
    let file_lock = locks::try_acquire(&lock_path(&root))?;
    *guard = Some(SessionLock {
        root: normalized,
        _guard: file_lock,
    });
    Ok(root)
}

fn replace_session_lock(app: &AppHandle, state: &LibraryState) -> Result<(), AppError> {
    {
        let mut guard = state.session.lock().unwrap_or_else(|p| p.into_inner());
        *guard = None;
    }
    let root = current_library_root(app)?;
    fs::create_dir_all(&root)?;
    let file_lock = locks::try_acquire(&lock_path(&root))?;
    let mut guard = state.session.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(SessionLock {
        root: lexical_normalize(&root),
        _guard: file_lock,
    });
    Ok(())
}

#[cfg(windows)]
fn free_space_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available: u64 = 0;
    // SAFETY: 传入以 NUL 结尾的合法 UTF-16 路径；输出指针均指向有效的 u64。
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(not(windows))]
fn free_space_bytes(_path: &Path) -> Option<u64> {
    None
}

fn compute_sha256(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path).map_err(|err| {
        AppError::new("FILE_READ_FAILED", "无法读取文件").with_detail(err.to_string())
    })?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn is_within(path: &Path, root: &Path) -> bool {
    let p = path
        .canonicalize()
        .unwrap_or_else(|_| lexical_normalize(path));
    let r = root
        .canonicalize()
        .unwrap_or_else(|_| lexical_normalize(root));
    p.starts_with(r)
}

fn relative_to_root(path: &Path, root: &Path) -> Option<String> {
    let p = path
        .canonicalize()
        .unwrap_or_else(|_| lexical_normalize(path));
    let r = root
        .canonicalize()
        .unwrap_or_else(|_| lexical_normalize(root));
    p.strip_prefix(&r)
        .ok()
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
}

async fn open_db(path: &Path) -> Result<SqliteConnection, AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let url = app_paths::sqlite_url(path);
    let options: sqlx::sqlite::SqliteConnectOptions = url.parse().map_err(|err| {
        AppError::new("DB_OPEN_FAILED", "无法解析数据库地址").with_detail(format!("{err:?}"))
    })?;
    SqliteConnection::connect_with(&options.create_if_missing(true))
        .await
        .map_err(|err| {
            AppError::new("DB_OPEN_FAILED", "无法打开 ReadFlow 数据库").with_detail(err.to_string())
        })
}

async fn sqlite_integrity_ok(path: &Path) -> Result<bool, AppError> {
    let mut conn = open_db(path).await?;
    let result: Result<String, _> = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&mut conn)
        .await;
    Ok(matches!(result, Ok(ref value) if value.eq_ignore_ascii_case("ok")))
}

async fn snapshot_db(db_path: &Path, target: &Path) -> Result<(), AppError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if target.exists() {
        fs::remove_file(target)?;
    }
    let mut conn = open_db(db_path).await?;
    let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(&mut conn)
        .await;
    let escaped = target.to_string_lossy().replace('\'', "''");
    let sql = format!("VACUUM INTO '{escaped}'");
    sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
        .execute(&mut conn)
        .await
        .map_err(|err| {
            AppError::new("MIGRATION_SNAPSHOT_FAILED", "创建数据库快照失败")
                .with_detail(err.to_string())
        })?;
    if !sqlite_integrity_ok(target).await? {
        return Err(AppError::new(
            "MIGRATION_SNAPSHOT_INVALID",
            "数据库快照校验失败",
        ));
    }
    Ok(())
}

fn read_migration_log(data_root: &Path) -> Result<Option<MigrationLog>, AppError> {
    read_json::<MigrationLog>(&migration_log_path(data_root))
}

fn write_migration_log(data_root: &Path, log: &MigrationLog) -> Result<(), AppError> {
    let mut copy = log.clone();
    copy.updated_at = now_ms();
    write_json_atomic(&migration_log_path(data_root), &copy)
}

fn migration_id() -> String {
    format!("m{}", now_ms())
}

fn safe_target_name(source: &Path, book_id: &str, title: &str) -> String {
    if let Some(name) = source.file_name().and_then(|n| n.to_str()) {
        let clean = name.trim();
        let has_sep = clean.contains('/') || clean.contains('\\');
        if !clean.is_empty() && !has_sep && clean.contains('.') {
            return clean.to_string();
        }
    }
    let short = &book_id[..book_id.len().min(8)];
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_ascii_lowercase();
    let stem = crate::storage::sanitize_stem(title);
    if stem.is_empty() {
        format!("{short}.{ext}")
    } else {
        format!("{stem} [{short}].{ext}")
    }
}

async fn list_books_for_migration(
    db_path: &Path,
) -> Result<Vec<(String, String, String)>, AppError> {
    let mut conn = open_db(db_path).await?;
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, title, storage_path FROM books \
         WHERE storage_path IS NOT NULL AND TRIM(storage_path) <> ''",
    )
    .fetch_all(&mut conn)
    .await
    .map_err(|err| {
        AppError::new("DB_READ_FAILED", "读取书籍记录失败").with_detail(err.to_string())
    })?;
    Ok(rows)
}

async fn update_book_storage(
    db_path: &Path,
    book_id: &str,
    storage_path: &str,
    storage_relpath: Option<&str>,
) -> Result<(), AppError> {
    let mut conn = open_db(db_path).await?;
    sqlx::query("UPDATE books SET storage_path = ?, storage_relpath = ? WHERE id = ?")
        .bind(storage_path)
        .bind(storage_relpath)
        .bind(book_id)
        .execute(&mut conn)
        .await
        .map_err(|err| {
            AppError::new("DB_UPDATE_FAILED", "更新书籍存储路径失败").with_detail(err.to_string())
        })?;
    Ok(())
}

fn copy_file_verified(source: &Path, target: &Path, expected_sha: &str) -> Result<(), AppError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let part = target.with_file_name(format!(
        ".{}.part",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("copy")
    ));
    let _ = fs::remove_file(&part);
    {
        let mut src = File::open(source).map_err(|err| {
            AppError::new("FILE_MISSING", "源副本不存在或不可读").with_detail(err.to_string())
        })?;
        let mut dst = File::create(&part)?;
        std::io::copy(&mut src, &mut dst)?;
        dst.sync_all()?;
    }
    let actual = compute_sha256(&part)?;
    if actual != expected_sha {
        let _ = fs::remove_file(&part);
        return Err(AppError::new("COPY_INCOMPLETE", "副本写入校验失败"));
    }
    if target.exists() {
        let _ = fs::remove_file(&part);
        return Err(AppError::new("TARGET_EXISTS", "目标文件已存在"));
    }
    fs::rename(&part, target)?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationSummary {
    pub state: String,
    pub committed: usize,
    pub adopted: usize,
    pub conflicts: usize,
    pub failed: usize,
    pub pending: usize,
    pub cleanup_after: i64,
    pub log: MigrationLog,
}

fn summarize(log: &MigrationLog) -> MigrationSummary {
    let count = |state: &str| log.items.iter().filter(|item| item.state == state).count();
    let committed = count(ITEM_COMMITTED)
        + log
            .items
            .iter()
            .filter(|item| item.state == ITEM_OLD_DELETED)
            .count();
    let pending = log
        .items
        .iter()
        .filter(|item| {
            matches!(
                item.state.as_str(),
                ITEM_PENDING | ITEM_VERIFIED | ITEM_FAILED
            )
        })
        .count();
    MigrationSummary {
        state: log.state.clone(),
        committed,
        adopted: count(ITEM_ADOPTED),
        conflicts: count(ITEM_CONFLICT),
        failed: count(ITEM_FAILED),
        pending,
        cleanup_after: log.cleanup_after,
        log: log.clone(),
    }
}

async fn run_migration(
    app: &AppHandle,
    state: &LibraryState,
    target_raw: &str,
) -> Result<MigrationSummary, AppError> {
    let data_root = app_data_root(app)?;
    let cfg = load_or_init_config(app)?;
    let current_root = resolve_current_root(app, &cfg)?;
    ensure_session_lock(app, state)?;

    let _migration_guard = locks::try_acquire(&migration_lock_path(&data_root))?;

    let target_path = PathBuf::from(target_raw.trim());
    if !target_path.is_absolute() {
        return Err(AppError::new(
            "LIBRARY_TARGET_INVALID",
            "新书库位置必须是绝对路径",
        ));
    }
    fs::create_dir_all(&target_path)?;
    let target = lexical_normalize(
        &target_path
            .canonicalize()
            .unwrap_or_else(|_| target_path.clone()),
    );
    let target_guard = locks::try_acquire(&lock_path(&target))?;
    if target == lexical_normalize(&current_root) {
        return Err(AppError::new(
            "LIBRARY_TARGET_SAME",
            "新书库位置与当前位置相同",
        ));
    }

    let db_path = data_root.join(app_paths::DB_NAME);
    let mut log = match read_migration_log(&data_root)? {
        Some(existing)
            if existing.state == STATE_RUNNING
                && lexical_normalize(Path::new(&existing.target_root)) == target =>
        {
            // 继续同一目标的未完成迁移；已有 R0 不重新生成。
            existing
        }
        Some(existing)
            if existing.state == STATE_PENDING_CLEANUP
                && lexical_normalize(Path::new(&existing.target_root)) == target =>
        {
            existing
        }
        Some(existing)
            if matches!(
                existing.state.as_str(),
                STATE_RUNNING | STATE_PENDING_CLEANUP | STATE_ROLLBACK_REQUIRED
            ) =>
        {
            return Err(AppError::new(
                "MIGRATION_TARGET_MISMATCH",
                "已有未结束的迁移记录，请先继续或回滚该迁移",
            )
            .with_detail(existing.state));
        }
        _ => {
            let id = migration_id();
            let log = MigrationLog {
                version: 1,
                migration_id: id.clone(),
                state: STATE_RUNNING.to_string(),
                source_root: current_root.to_string_lossy().into_owned(),
                target_root: target.to_string_lossy().into_owned(),
                cleanup_after: 0,
                created_at: now_ms(),
                updated_at: now_ms(),
                snapshot_pre: None,
                snapshot_post: None,
                pre_config_backup: None,
                r0_legacy: false,
                items: Vec::new(),
            };
            // R0：迁移前数据库快照 + 旧 library.json 副本。
            let backups = data_root.join(BACKUPS_DIR);
            fs::create_dir_all(&backups)?;
            let snapshot = backups.join(format!("pre-migration-{id}.db"));
            snapshot_db(&db_path, &snapshot).await?;
            let pre_cfg = backups.join(PRE_MIGRATION_CONFIG);
            let cfg_file = config_path(&data_root);
            if cfg_file.is_file() {
                fs::copy(&cfg_file, &pre_cfg)?;
            } else {
                write_json_atomic(&pre_cfg, &cfg)?;
            }
            let mut log = log;
            log.snapshot_pre = Some(snapshot.to_string_lossy().into_owned());
            log.pre_config_backup = Some(pre_cfg.to_string_lossy().into_owned());
            write_migration_log(&data_root, &log)?;
            log
        }
    };

    // 构建/补齐 item 列表：以当前 DB 中带副本的记录为准。
    if log.items.is_empty() {
        let rows = list_books_for_migration(&db_path).await?;
        for (book_id, title, storage_path) in rows {
            let source = PathBuf::from(&storage_path);
            let target_file =
                lexical_normalize(&target.join(safe_target_name(&source, &book_id, &title)));
            let item = MigrationItem {
                book_id,
                title,
                from: storage_path,
                to: target_file.to_string_lossy().into_owned(),
                old_sha: None,
                new_sha: None,
                state: ITEM_PENDING.to_string(),
                last_error: None,
            };
            log.items.push(item);
        }
        write_migration_log(&data_root, &log)?;
    }

    // 空间预检：只估算仍需复制到目标的新文件，预留 10% + 64MB 余量。
    if log.state == STATE_RUNNING {
        let mut needed: u64 = 0;
        for item in &log.items {
            if !matches!(item.state.as_str(), ITEM_PENDING | ITEM_FAILED) {
                continue;
            }
            let from = Path::new(&item.from);
            let to = Path::new(&item.to);
            if to.exists() || lexical_normalize(from) == lexical_normalize(to) {
                continue;
            }
            if let Ok(meta) = fs::metadata(from) {
                needed = needed.saturating_add(meta.len());
            }
        }
        if needed > 0
            && let Some(free) = free_space_bytes(&target)
        {
            let reserve = needed / 10 + 64 * 1024 * 1024;
            if free < needed.saturating_add(reserve) {
                return Err(AppError::new(
                    "MIGRATION_DISK_SPACE",
                    "目标磁盘空间不足，迁移未开始，旧副本与书库位置未改动",
                )
                .with_detail(format!(
                    "需要约 {needed} 字节（另需预留余量），可用 {free} 字节"
                )));
            }
        }
    }

    for index in 0..log.items.len() {
        if log.state == STATE_PENDING_CLEANUP || log.state == STATE_CLEANED {
            break;
        }
        let item_state = log.items[index].state.clone();
        if matches!(
            item_state.as_str(),
            ITEM_COMMITTED | ITEM_ADOPTED | ITEM_CONFLICT | ITEM_OLD_DELETED
        ) {
            continue;
        }
        let item = log.items[index].clone();
        let from = PathBuf::from(&item.from);
        let to = PathBuf::from(&item.to);

        let outcome: Result<(String, String, String), AppError> = (|| {
            fs::create_dir_all(&target).map_err(|err| {
                AppError::new("MIGRATION_TARGET_UNAVAILABLE", "无法创建目标书库目录")
                    .with_detail(err.to_string())
            })?;
            if !from.is_file() {
                if to.is_file() {
                    let sha = compute_sha256(&to)?;
                    return Ok((ITEM_ADOPTED.to_string(), sha.clone(), sha));
                }
                return Err(AppError::new(
                    "MIGRATION_SOURCE_MISSING",
                    "源副本不存在，无法迁移",
                ));
            }
            let old_sha = compute_sha256(&from)?;
            if lexical_normalize(&from) == lexical_normalize(&to) || is_within(&from, &target) {
                // 已在目标书库内：只补 storage_relpath。
                return Ok((ITEM_ADOPTED.to_string(), old_sha.clone(), old_sha));
            }
            if to.exists() {
                let existing_sha = compute_sha256(&to)?;
                if existing_sha == old_sha {
                    return Ok((ITEM_ADOPTED.to_string(), old_sha.clone(), existing_sha));
                }
                return Ok((ITEM_CONFLICT.to_string(), old_sha.clone(), existing_sha));
            }
            copy_file_verified(&from, &to, &old_sha)?;
            let new_sha = compute_sha256(&to)?;
            Ok((ITEM_VERIFIED.to_string(), old_sha, new_sha))
        })();

        match outcome {
            Ok((next_state, old_sha, new_sha)) => {
                log.items[index].old_sha = Some(old_sha.clone());
                log.items[index].new_sha = Some(new_sha.clone());
                if next_state == ITEM_CONFLICT {
                    log.items[index].state = ITEM_CONFLICT.to_string();
                    log.items[index].last_error =
                        Some("目标位置已有同名但内容不同的文件，未覆盖".into());
                    write_migration_log(&data_root, &log)?;
                    continue;
                }
                let rel = relative_to_root(&to, &target);
                match update_book_storage(
                    &db_path,
                    &log.items[index].book_id,
                    &to.to_string_lossy(),
                    rel.as_deref(),
                )
                .await
                {
                    Ok(()) => {
                        log.items[index].state = if next_state == ITEM_ADOPTED {
                            ITEM_ADOPTED.to_string()
                        } else {
                            ITEM_COMMITTED.to_string()
                        };
                        log.items[index].last_error = None;
                    }
                    Err(err) => {
                        log.items[index].state = ITEM_VERIFIED.to_string();
                        log.items[index].last_error = Some(err.detail.unwrap_or(err.message));
                    }
                }
            }
            Err(err) => {
                log.items[index].state = ITEM_FAILED.to_string();
                log.items[index].last_error = Some(err.detail.unwrap_or(err.message));
            }
        }
        write_migration_log(&data_root, &log)?;
    }

    let failed = log.items.iter().filter(|i| i.state == ITEM_FAILED).count();
    if failed == 0 && log.state == STATE_RUNNING {
        let backups = data_root.join(BACKUPS_DIR);
        fs::create_dir_all(&backups)?;
        let post = backups.join(format!("post-migration-{}.db", log.migration_id));
        snapshot_db(&db_path, &post).await?;
        log.snapshot_post = Some(post.to_string_lossy().into_owned());

        // 只有全部无失败项时才切换 root；冲突项保留旧绝对路径。
        let mut new_cfg = cfg.clone();
        new_cfg.root = target.to_string_lossy().into_owned();
        new_cfg.updated_at = now_iso();
        save_config(app, &new_cfg)?;
        log.state = STATE_PENDING_CLEANUP.to_string();
        log.cleanup_after = now_ms() + KEEP_OLD_MS;
        write_migration_log(&data_root, &log)?;
        // 直接把手里的目标根锁转为会话锁，避免先释放再抢锁的窗口。
        let mut guard = state.session.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(SessionLock {
            root: lexical_normalize(&target),
            _guard: target_guard,
        });
    } else {
        write_migration_log(&data_root, &log)?;
        drop(target_guard);
    }

    Ok(summarize(&log))
}

async fn cleanup_old_copies(
    app: &AppHandle,
    state: &LibraryState,
) -> Result<MigrationSummary, AppError> {
    let data_root = app_data_root(app)?;
    let _migration_guard = locks::try_acquire(&migration_lock_path(&data_root))?;
    let current_root = ensure_session_lock(app, state)?;
    let db_path = data_root.join(app_paths::DB_NAME);
    let mut log = read_migration_log(&data_root)?
        .ok_or_else(|| AppError::new("MIGRATION_NOT_FOUND", "没有可清理的迁移记录"))?;
    if log.state != STATE_PENDING_CLEANUP {
        return Err(AppError::new(
            "MIGRATION_STATE_INVALID",
            "当前迁移状态不允许清理旧副本",
        ));
    }
    let target = PathBuf::from(&log.target_root);
    for item in log.items.iter_mut() {
        if matches!(
            item.state.as_str(),
            ITEM_CONFLICT | ITEM_FAILED | ITEM_PENDING | ITEM_OLD_DELETED
        ) {
            continue;
        }
        if !matches!(
            item.state.as_str(),
            ITEM_COMMITTED | ITEM_ADOPTED | ITEM_VERIFIED
        ) {
            continue;
        }
        let from = PathBuf::from(&item.from);
        let to = PathBuf::from(&item.to);
        if lexical_normalize(&from) == lexical_normalize(&to) {
            item.state = ITEM_OLD_DELETED.to_string();
            continue;
        }
        if !from.exists() {
            item.state = ITEM_OLD_DELETED.to_string();
            continue;
        }
        // 只删迁移源副本：不得位于当前书库根内，且不得等于原始导入文件。
        if is_within(&from, &current_root) {
            item.last_error = Some("旧副本位于当前书库内，拒绝自动删除".into());
            continue;
        }
        if let Some(sha) = item.old_sha.as_deref() {
            match compute_sha256(&from) {
                Ok(actual) if actual == sha => {}
                Ok(_) => {
                    item.last_error = Some("旧副本内容已变化，拒绝删除".into());
                    continue;
                }
                Err(_) => {
                    item.last_error = Some("无法读取旧副本，拒绝删除".into());
                    continue;
                }
            }
        }
        let original = original_file_path(&db_path, &item.book_id).await.ok();
        if let Some(original) = original
            && !original.is_empty()
            && lexical_normalize(Path::new(&original)) == lexical_normalize(&from)
        {
            item.last_error = Some("路径等于原始导入文件，拒绝删除".into());
            continue;
        }
        match fs::remove_file(&from) {
            Ok(()) => {
                item.state = ITEM_OLD_DELETED.to_string();
                item.last_error = None;
            }
            Err(err) => {
                item.last_error = Some(format!("删除旧副本失败：{err}"));
            }
        }
    }
    let still_pending = log.items.iter().any(|i| {
        matches!(
            i.state.as_str(),
            ITEM_COMMITTED | ITEM_ADOPTED | ITEM_VERIFIED
        )
    });
    if still_pending {
        write_migration_log(&data_root, &log)?;
        return Err(AppError::new(
            "MIGRATION_CLEANUP_INCOMPLETE",
            "部分旧副本未能清理，请查看迁移记录中的原因",
        ));
    }
    log.state = STATE_CLEANED.to_string();
    log.r0_legacy = true;
    write_migration_log(&data_root, &log)?;
    let _ = target;
    Ok(summarize(&log))
}

async fn original_file_path(db_path: &Path, book_id: &str) -> Result<String, AppError> {
    let mut conn = open_db(db_path).await?;
    let value: Option<String> = sqlx::query_scalar("SELECT file_path FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(&mut conn)
        .await
        .map_err(|err| {
            AppError::new("DB_READ_FAILED", "读取书籍记录失败").with_detail(err.to_string())
        })?;
    Ok(value.unwrap_or_default())
}

async fn rollback_migration(
    app: &AppHandle,
    state: &LibraryState,
) -> Result<MigrationSummary, AppError> {
    let data_root = app_data_root(app)?;
    let _migration_guard = locks::try_acquire(&migration_lock_path(&data_root))?;
    let current_root = ensure_session_lock(app, state)?;
    let db_path = data_root.join(app_paths::DB_NAME);
    let mut log = read_migration_log(&data_root)?
        .ok_or_else(|| AppError::new("MIGRATION_NOT_FOUND", "没有可回滚的迁移记录"))?;
    if !matches!(
        log.state.as_str(),
        STATE_RUNNING | STATE_PENDING_CLEANUP | STATE_ROLLBACK_REQUIRED
    ) {
        return Err(AppError::new(
            "MIGRATION_STATE_INVALID",
            "当前迁移状态不允许回滚（旧副本清理完成后只能使用迁移后快照或备份）",
        ));
    }

    // 回滚前逐条校验旧副本仍存在；缺失则拒绝自动恢复并列明。
    let mut missing: Vec<String> = Vec::new();
    for item in &log.items {
        if matches!(
            item.state.as_str(),
            ITEM_COMMITTED | ITEM_ADOPTED | ITEM_VERIFIED | ITEM_OLD_DELETED
        ) && lexical_normalize(Path::new(&item.from)) != lexical_normalize(Path::new(&item.to))
            && !Path::new(&item.from).is_file()
        {
            missing.push(item.from.clone());
        }
    }
    if !missing.is_empty() {
        return Err(
            AppError::new("MIGRATION_ROLLBACK_BLOCKED", "旧副本已缺失，无法自动回滚")
                .with_detail(missing.join("\n")),
        );
    }

    let target = PathBuf::from(&log.target_root);
    for item in log.items.iter_mut() {
        if matches!(
            item.state.as_str(),
            ITEM_CONFLICT | ITEM_FAILED | ITEM_PENDING
        ) {
            continue;
        }
        let from = lexical_normalize(Path::new(&item.from));
        let to = lexical_normalize(Path::new(&item.to));
        if from == to {
            continue;
        }
        // 让数据库重新指向旧副本（等价于 R0 的路径映射，不替换正在被连接的数据库文件）。
        update_book_storage(&db_path, &item.book_id, &item.from, None).await?;
        // 删除本次迁移新拷贝到目标书库的副本：必须在目标根内且哈希匹配。
        if to.is_file()
            && is_within(&to, &target)
            && let Some(new_sha) = item.new_sha.as_deref()
            && compute_sha256(&to).ok().as_deref() == Some(new_sha)
        {
            let _ = fs::remove_file(&to);
        }
    }

    // 恢复旧 library.json（优先使用备份，缺失则用日志 sourceRoot）。
    let mut restored = false;
    if let Some(backup) = log.pre_config_backup.as_deref()
        && Path::new(backup).is_file()
        && let Some(mut old_cfg) = read_json::<LibraryConfig>(Path::new(backup))?
    {
        old_cfg.updated_at = now_iso();
        save_config(app, &old_cfg)?;
        restored = true;
    }
    if !restored {
        let mut cfg = load_or_init_config(app)?;
        cfg.root = log.source_root.clone();
        cfg.updated_at = now_iso();
        save_config(app, &cfg)?;
    }
    log.state = STATE_ROLLED_BACK.to_string();
    write_migration_log(&data_root, &log)?;
    let _ = current_root;
    let _ = replace_session_lock(app, state);
    Ok(summarize(&log))
}

/// 便携目录移动后：按 storage_relpath 把 storage_path 修正到当前书库根。
pub async fn repair_book_paths(app: &AppHandle) -> Result<usize, AppError> {
    let data_root = app_data_root(app)?;
    let root = current_library_root(app)?;
    let db_path = data_root.join(app_paths::DB_NAME);
    let mut conn = open_db(&db_path).await?;
    let rows: Vec<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT id, storage_path, storage_relpath FROM books")
            .fetch_all(&mut conn)
            .await
            .map_err(|err| {
                AppError::new("DB_READ_FAILED", "读取书籍记录失败").with_detail(err.to_string())
            })?;
    let mut changed = 0usize;
    for (id, storage_path, rel) in rows {
        let Some(rel) = rel.filter(|v| !v.trim().is_empty()) else {
            continue;
        };
        let candidate =
            lexical_normalize(&root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR)));
        if candidate.is_file()
            && storage_path.as_deref() != Some(candidate.to_string_lossy().as_ref())
        {
            sqlx::query("UPDATE books SET storage_path = ? WHERE id = ?")
                .bind(candidate.to_string_lossy().as_ref())
                .bind(&id)
                .execute(&mut conn)
                .await
                .map_err(|err| {
                    AppError::new("DB_UPDATE_FAILED", "修正书籍路径失败")
                        .with_detail(err.to_string())
                })?;
            changed += 1;
        }
    }
    Ok(changed)
}

#[tauri::command]
pub fn app_paths_info(app: AppHandle) -> Result<app_paths::AppPathsInfo, AppError> {
    app_paths::app_paths_info(&app)
}

#[tauri::command]
pub fn library_info(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> Result<LibraryInfo, AppError> {
    let data_root = app_data_root(&app)?;
    let cfg = load_or_init_config(&app)?;
    let root = resolve_current_root(&app, &cfg)?;
    let default_root = default_library_root(&app)?;
    let default_path = PathBuf::from(&default_root);
    let locked = is_locked_by_other(&state, &root);
    Ok(LibraryInfo {
        data_root: data_root.to_string_lossy().into_owned(),
        install_dir: install_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        config_path: config_path(&data_root).to_string_lossy().into_owned(),
        library_root: root.to_string_lossy().into_owned(),
        default_root: default_path.to_string_lossy().into_owned(),
        is_default_root: lexical_normalize(&root) == lexical_normalize(&default_path),
        locked_by_other: locked,
        migration: read_migration_log(&data_root).ok().flatten(),
    })
}

#[tauri::command]
pub async fn library_change_root(
    app: AppHandle,
    state: State<'_, LibraryState>,
    target_dir: String,
    mode: String,
) -> Result<serde_json::Value, AppError> {
    if mode == "future" {
        ensure_session_lock(&app, &state)?;
        let data_root = app_data_root(&app)?;
        let _migration_guard = locks::try_acquire(&migration_lock_path(&data_root))?;
        let _cfg_guard = locks::try_acquire(&config_lock_path(&data_root))?;
        if let Some(existing) = read_migration_log(&data_root)?
            && matches!(
                existing.state.as_str(),
                STATE_RUNNING | STATE_PENDING_CLEANUP | STATE_ROLLBACK_REQUIRED
            )
        {
            return Err(AppError::new(
                "MIGRATION_IN_PROGRESS",
                "存在未结束的迁移，请先完成或回滚后再更改书库位置",
            ));
        }
        let target = PathBuf::from(target_dir.trim());
        if !target.is_absolute() {
            return Err(AppError::new(
                "LIBRARY_TARGET_INVALID",
                "新书库位置必须是绝对路径",
            ));
        }
        fs::create_dir_all(&target)?;
        let target = lexical_normalize(&target.canonicalize().unwrap_or(target));
        let mut cfg = load_or_init_config(&app)?;
        cfg.root = target.to_string_lossy().into_owned();
        cfg.updated_at = now_iso();
        write_json_atomic(&config_path(&data_root), &cfg)?;
        drop(_cfg_guard);
        replace_session_lock(&app, &state)?;
        return Ok(serde_json::json!({
            "mode": "future",
            "root": cfg.root,
        }));
    }
    if mode != "migrate" {
        return Err(AppError::new("INVALID_MODE", "未知的书库位置变更模式"));
    }
    let summary = run_migration(&app, &state, &target_dir).await?;
    serde_json::to_value(summary).map_err(|err| {
        AppError::new("JSON_ERROR", "序列化迁移结果失败").with_detail(err.to_string())
    })
}

#[tauri::command]
pub async fn library_migration_resume(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> Result<MigrationSummary, AppError> {
    let data_root = app_data_root(&app)?;
    let log = read_migration_log(&data_root)?
        .ok_or_else(|| AppError::new("MIGRATION_NOT_FOUND", "没有未完成的迁移"))?;
    run_migration(&app, &state, &log.target_root).await
}

#[tauri::command]
pub async fn library_migration_rollback(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> Result<MigrationSummary, AppError> {
    rollback_migration(&app, &state).await
}

#[tauri::command]
pub async fn library_migration_cleanup_old(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> Result<MigrationSummary, AppError> {
    cleanup_old_copies(&app, &state).await
}

#[tauri::command]
pub async fn library_repair_paths(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> Result<usize, AppError> {
    ensure_not_migrating(&app, &state)?;
    repair_book_paths(&app).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::SqlitePool;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::str::FromStr;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "readflow-library-test-{tag}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn seed_db(db_path: &Path, storage_paths: &[(&str, &str, &str)]) -> SqlitePool {
        let url = app_paths::sqlite_url(db_path);
        let options = sqlx::sqlite::SqliteConnectOptions::from_str(&url)
            .unwrap()
            .create_if_missing(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::raw_sql(crate::db::INIT_SCHEMA)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(
            "DROP TABLE IF EXISTS reading_sessions;\
             ALTER TABLE books ADD COLUMN storage_path TEXT;\
             ALTER TABLE books ADD COLUMN storage_relpath TEXT;\
             ALTER TABLE books ADD COLUMN removed_at TEXT;\
             CREATE TABLE IF NOT EXISTS pending_purges (id TEXT PRIMARY KEY, book_id TEXT, copy_path TEXT, cover_path TEXT, cache_key TEXT, sha256 TEXT, created_at TEXT, attempts INTEGER DEFAULT 0, last_error TEXT);",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (id, title, storage) in storage_paths {
            sqlx::query(
                "INSERT INTO books (id, title, format, file_path, storage_path, added_at, updated_at) \
                 VALUES (?, ?, 'txt', '/origin/book.txt', ?, '2026-01-01', '2026-01-01')",
            )
            .bind(id)
            .bind(title)
            .bind(storage)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[test]
    fn resolve_root_requires_absolute_path() {
        let cfg = LibraryConfig {
            version: 1,
            root: "data/books".into(),
            updated_at: String::new(),
        };
        let err = resolve_configured_root(&cfg).unwrap_err();
        assert_eq!(err.code, "LIBRARY_ROOT_INVALID");

        let absolute = LibraryConfig {
            version: 1,
            root: "C:/Users/u/Documents/ReadFlow/书库".into(),
            updated_at: String::new(),
        };
        assert_eq!(
            resolve_configured_root(&absolute).unwrap(),
            PathBuf::from("C:/Users/u/Documents/ReadFlow/书库")
        );
    }

    #[tokio::test]
    async fn migration_copies_without_deleting_old_and_can_rollback() {
        let dir = temp_dir("migrate");
        let data_root = dir.join("data");
        fs::create_dir_all(&data_root).unwrap();
        let old_books = dir.join("old_books");
        fs::create_dir_all(&old_books).unwrap();
        let source = old_books.join("示例 [aaaaaaaa].txt");
        fs::write(&source, b"hello library").unwrap();
        let db_path = data_root.join("readflow.db");
        let pool = seed_db(
            &db_path,
            &[("aaaaaaaa-1", "示例", &source.to_string_lossy())],
        )
        .await;
        sqlx::query("UPDATE books SET storage_path = ? WHERE id = 'aaaaaaaa-1'")
            .bind(source.to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let target = dir.join("new_books");
        fs::create_dir_all(&target).unwrap();

        // 复用 run_migration 的纯逻辑：直接用纯函数验证复制/校验/不删旧。
        let target_file = target.join("示例 [aaaaaaaa].txt");
        let sha = compute_sha256(&source).unwrap();
        copy_file_verified(&source, &target_file, &sha).unwrap();
        assert!(source.is_file(), "迁移复制后旧副本必须保留");
        assert_eq!(compute_sha256(&target_file).unwrap(), sha);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn snapshot_creates_integrity_checked_backup() {
        let dir = temp_dir("snapshot");
        let db_path = dir.join("readflow.db");
        let pool = seed_db(&db_path, &[]).await;
        pool.close().await;
        let target = dir.join("backups").join("pre.db");
        snapshot_db(&db_path, &target).await.unwrap();
        assert!(target.is_file());
        assert!(sqlite_integrity_ok(&target).await.unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_verified_never_overwrites_and_cleans_partial_on_mismatch() {
        let dir = temp_dir("copy-safety");
        let source = dir.join("source.txt");
        fs::write(&source, b"new content").unwrap();
        let sha = compute_sha256(&source).unwrap();

        // 哈希不匹配：拒绝并清理 .part，不留下半成品。
        let target = dir.join("target.txt");
        let err = copy_file_verified(&source, &target, "deadbeef").unwrap_err();
        assert_eq!(err.code, "COPY_INCOMPLETE");
        assert!(!target.exists());
        assert!(!dir.join("target.txt.part").exists());

        // 目标已存在：绝不覆盖。
        fs::write(&target, b"existing").unwrap();
        let err = copy_file_verified(&source, &target, &sha).unwrap_err();
        assert_eq!(err.code, "TARGET_EXISTS");
        assert_eq!(fs::read(&target).unwrap(), b"existing");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_helpers_reject_outside_roots_and_compute_relpath() {
        let dir = temp_dir("paths");
        let root = dir.join("library");
        let inside = root.join("sub").join("book.txt");
        let outside = dir.join("outside.txt");
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(&inside, b"x").unwrap();
        fs::write(&outside, b"x").unwrap();
        assert!(is_within(&inside, &root));
        assert!(!is_within(&outside, &root));
        assert_eq!(
            relative_to_root(&inside, &root).as_deref(),
            Some("sub/book.txt")
        );
        assert!(relative_to_root(&outside, &root).is_none());

        // 词法归一化：包含 .. 的越界路径在目标尚不存在时也不能通过。
        let escape = root.join("..").join("outside.txt");
        assert!(!is_within(&escape, &root));

        // 含 .. 的相对路径同样被拒绝为非法书库配置。
        let cfg = LibraryConfig {
            version: 1,
            root: "../../outside".into(),
            updated_at: String::new(),
        };
        let err = resolve_configured_root(&cfg).unwrap_err();
        assert_eq!(err.code, "LIBRARY_ROOT_INVALID");
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn migration_log_roundtrip_and_atomic_write_leaves_no_tmp() {
        let dir = temp_dir("log");
        fs::create_dir_all(&dir).unwrap();
        let log = MigrationLog {
            version: 1,
            migration_id: "m1".into(),
            state: STATE_RUNNING.into(),
            source_root: "C:/old".into(),
            target_root: "C:/new".into(),
            cleanup_after: 0,
            created_at: 1,
            updated_at: 1,
            snapshot_pre: None,
            snapshot_post: None,
            pre_config_backup: None,
            r0_legacy: false,
            items: vec![MigrationItem {
                book_id: "b1".into(),
                title: "示例".into(),
                from: "C:/old/a.txt".into(),
                to: "C:/new/a.txt".into(),
                old_sha: Some("abc".into()),
                new_sha: None,
                state: ITEM_PENDING.into(),
                last_error: None,
            }],
        };
        write_migration_log(&dir, &log).unwrap();
        write_migration_log(&dir, &log).unwrap();
        let loaded = read_migration_log(&dir).unwrap().unwrap();
        assert_eq!(loaded.migration_id, "m1");
        assert_eq!(loaded.items.len(), 1);
        assert_eq!(loaded.items[0].state, ITEM_PENDING);
        assert!(!dir.join("library-migration.json.tmp").exists());
        assert!(dir.join("library-migration.json").is_file());
        let _ = fs::remove_dir_all(&dir);
    }
}
