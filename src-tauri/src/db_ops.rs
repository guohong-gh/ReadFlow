use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::{Sqlite, SqlitePool, Transaction};
use tauri::{AppHandle, State};
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::error::AppError;
use crate::library::{self, LibraryState};

const DB_URL: &str = "sqlite:readflow.db";

fn db_error(err: sqlx::Error) -> AppError {
    AppError::new("DB_DELETE_BOOK", "删除书籍记录失败").with_detail(err.to_string())
}

/// Delete a book record and every child row that belongs to the book in one
/// transaction. Notes are deliberately detached, not deleted; their book title
/// is snapshotted when it is still empty.
pub(crate) async fn delete_book_record_tx(
    tx: &mut Transaction<'_, Sqlite>,
    book_id: &str,
    book_title: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE notes SET book_id = NULL, book_title = COALESCE(book_title, ?) WHERE book_id = ?",
    )
    .bind(book_title)
    .bind(book_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        "DELETE FROM ai_messages WHERE conversation_id IN \
         (SELECT id FROM ai_conversations WHERE book_id = ?)",
    )
    .bind(book_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query("DELETE FROM ai_conversations WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("DELETE FROM annotations WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("DELETE FROM reading_progress WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("DELETE FROM locate_history WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("DELETE FROM books WHERE id = ?")
        .bind(book_id)
        .execute(&mut **tx)
        .await?;

    Ok(())
}

#[tauri::command]
pub async fn delete_book_record(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    book_title: String,
) -> Result<(), AppError> {
    let pool = {
        let instances = db_instances.0.read().await;
        instances
            .get(DB_URL)
            .map(|pool| match pool {
                DbPool::Sqlite(pool) => pool.clone(),
            })
            .or_else(|| {
                instances
                    .values()
                    .map(|pool| match pool {
                        DbPool::Sqlite(pool) => pool.clone(),
                    })
                    .next()
            })
    };
    let Some(pool) = pool else {
        return Err(AppError::new("DB_NOT_READY", "数据库尚未加载"));
    };

    let mut tx = pool.begin().await.map_err(db_error)?;
    delete_book_record_tx(&mut tx, &book_id, &book_title)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(())
}

async fn sqlite_pool(db_instances: &State<'_, DbInstances>) -> Result<SqlitePool, AppError> {
    let instances = db_instances.0.read().await;
    instances
        .get(DB_URL)
        .map(|pool| match pool {
            DbPool::Sqlite(pool) => pool.clone(),
        })
        .or_else(|| {
            instances
                .values()
                .map(|pool| match pool {
                    DbPool::Sqlite(pool) => pool.clone(),
                })
                .next()
        })
        .ok_or_else(|| AppError::new("DB_NOT_READY", "数据库尚未加载"))
}

fn normalized(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| {
        let mut out = PathBuf::new();
        for part in path.components() {
            match part {
                std::path::Component::ParentDir => {
                    out.pop();
                }
                std::path::Component::CurDir => {}
                other => out.push(other.as_os_str()),
            }
        }
        out
    })
}

fn path_inside(path: &Path, root: &Path) -> bool {
    normalized(path).starts_with(normalized(root))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPurge {
    pub id: String,
    pub book_id: String,
    pub copy_path: Option<String>,
    pub cover_path: Option<String>,
    pub cache_key: Option<String>,
    pub created_at: String,
    pub attempts: i64,
    pub last_error: Option<String>,
}

fn row_to_pending(row: &sqlx::sqlite::SqliteRow) -> PendingPurge {
    use sqlx::Row;
    PendingPurge {
        id: row.get("id"),
        book_id: row.get("book_id"),
        copy_path: row.get("copy_path"),
        cover_path: row.get("cover_path"),
        cache_key: row.get("cache_key"),
        created_at: row.get("created_at"),
        attempts: row.get("attempts"),
        last_error: row.get("last_error"),
    }
}

/// 删除一条 pending_purges 对应的文件。返回 Ok(true) 表示可以移除该待清理记录。
/// 越界路径、等于原始文件或删除失败都会保留记录并写入 last_error。
fn process_pending_files(
    data_root: &Path,
    library_root: &Path,
    copy_path: Option<&str>,
    original_file_path: Option<&str>,
    cover_path: Option<&str>,
) -> Result<(), String> {
    let mut errors: Vec<String> = Vec::new();
    if let Some(copy) = copy_path.filter(|p| !p.trim().is_empty()) {
        let copy_path = PathBuf::from(copy);
        let is_original = original_file_path
            .map(|orig| normalized(&copy_path) == normalized(Path::new(orig)))
            .unwrap_or(false);
        if is_original {
            errors.push("副本路径等于原始导入文件，拒绝删除".to_string());
        } else if !path_inside(&copy_path, library_root) {
            errors.push("副本路径不在当前书库根内，拒绝自动删除".to_string());
        } else if copy_path.exists()
            && let Err(err) = fs::remove_file(&copy_path)
        {
            errors.push(format!("删除书籍副本失败：{err}"));
        }
    }
    if let Some(cover) = cover_path.filter(|p| !p.trim().is_empty()) {
        let cover_path = PathBuf::from(cover);
        let covers_root = data_root.join("covers");
        if !path_inside(&cover_path, &covers_root) {
            errors.push("封面路径不在封面目录内，拒绝自动删除".to_string());
        } else if cover_path.exists()
            && let Err(err) = fs::remove_file(&cover_path)
        {
            errors.push(format!("删除封面失败：{err}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}

async fn retry_pending_with(
    pool: &SqlitePool,
    data_root: &Path,
    library_root: &Path,
) -> Result<usize, AppError> {
    let rows = sqlx::query(
        "SELECT id, book_id, copy_path, cover_path, cache_key, created_at, attempts, last_error \
         FROM pending_purges ORDER BY created_at",
    )
    .fetch_all(pool)
    .await
    .map_err(|err| {
        AppError::new("PURGE_LIST_FAILED", "读取待清理列表失败").with_detail(err.to_string())
    })?;
    let mut cleared = 0usize;
    for row in rows {
        let item = row_to_pending(&row);
        // book 行可能仍在（模拟事务失败时不会写 pending），此时保守跳过。
        match process_pending_files(
            data_root,
            library_root,
            item.copy_path.as_deref(),
            None,
            item.cover_path.as_deref(),
        ) {
            Ok(()) => {
                sqlx::query("DELETE FROM pending_purges WHERE id = ?")
                    .bind(&item.id)
                    .execute(pool)
                    .await
                    .map_err(|err| {
                        AppError::new("PURGE_UPDATE_FAILED", "清理待清理记录失败")
                            .with_detail(err.to_string())
                    })?;
                cleared += 1;
            }
            Err(message) => {
                sqlx::query(
                    "UPDATE pending_purges SET attempts = COALESCE(attempts, 0) + 1, last_error = ? WHERE id = ?",
                )
                .bind(&message)
                .bind(&item.id)
                .execute(pool)
                .await
                .map_err(|err| {
                    AppError::new("PURGE_UPDATE_FAILED", "记录清理失败原因失败")
                        .with_detail(err.to_string())
                })?;
            }
        }
    }
    Ok(cleared)
}

/// 彻底删除：同一事务写入 pending_purges 并删除书籍记录，提交成功后才删除副本与封面。
#[tauri::command]
pub async fn purge_book_record(
    app: AppHandle,
    library_state: State<'_, LibraryState>,
    db_instances: State<'_, DbInstances>,
    book_id: String,
) -> Result<PendingPurge, AppError> {
    let library_root = library::ensure_not_migrating(&app, &library_state)?;
    let data_root = crate::app_paths::app_data_root(&app).map_err(|err| {
        AppError::new(err.code.clone(), err.message.clone())
            .with_detail(err.detail.unwrap_or_default())
    })?;
    let pool = sqlite_pool(&db_instances).await?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT title, file_path, storage_path, cover_path, content_hash FROM books WHERE id = ?",
    )
    .bind(&book_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or_else(|| AppError::new("BOOK_NOT_FOUND", "书籍记录不存在"))?;
    let title: String = row.get("title");
    let original_path: Option<String> = row.get("file_path");
    let raw_copy_path: Option<String> = row.get("storage_path");
    let raw_cover_path: Option<String> = row.get("cover_path");
    let content_hash: Option<String> = row.get("content_hash");
    // 写入 pending_purges 前先过滤危险路径：越界路径或等于原始导入文件的路径永不进入自动删除队列。
    let mut guard_error: Option<String> = None;
    let copy_path = match raw_copy_path.filter(|p| !p.trim().is_empty()) {
        Some(raw) => {
            let path = PathBuf::from(&raw);
            let is_original = original_path
                .as_deref()
                .map(|orig| normalized(&path) == normalized(Path::new(orig)))
                .unwrap_or(false);
            if is_original {
                guard_error = Some("副本路径等于原始导入文件，已拒绝自动删除".to_string());
                None
            } else if !path_inside(&path, &library_root) {
                guard_error = Some("副本路径不在当前书库根内，已拒绝自动删除".to_string());
                None
            } else {
                Some(raw)
            }
        }
        None => None,
    };
    let cover_path = match raw_cover_path.filter(|p| !p.trim().is_empty()) {
        Some(raw) if path_inside(Path::new(&raw), &data_root.join("covers")) => Some(raw),
        Some(_) => {
            guard_error.get_or_insert_with(|| "封面路径不在封面目录内，已拒绝自动删除".to_string());
            None
        }
        None => None,
    };
    let pending_id = format!("p{}", uuid::Uuid::new_v4());
    let created_at = chrono_like_now();
    sqlx::query(
        "INSERT INTO pending_purges (id, book_id, copy_path, cover_path, cache_key, sha256, created_at, attempts, last_error) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
    )
    .bind(&pending_id)
    .bind(&book_id)
    .bind(&copy_path)
    .bind(&cover_path)
    .bind::<Option<String>>(None)
    .bind(&content_hash)
    .bind(&created_at)
    .bind(&guard_error)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;
    delete_book_record_tx(&mut tx, &book_id, &title)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;

    if guard_error.is_some() {
        return Ok(PendingPurge {
            id: pending_id,
            book_id,
            copy_path,
            cover_path,
            cache_key: None,
            created_at,
            attempts: 0,
            last_error: guard_error,
        });
    }

    let cleanup = process_pending_files(
        &data_root,
        &library_root,
        copy_path.as_deref(),
        None,
        cover_path.as_deref(),
    );
    let mut attempts = 0i64;
    let mut last_error: Option<String> = None;
    match cleanup {
        Ok(()) => {
            sqlx::query("DELETE FROM pending_purges WHERE id = ?")
                .bind(&pending_id)
                .execute(&pool)
                .await
                .map_err(|err| {
                    AppError::new("PURGE_UPDATE_FAILED", "清理待清理记录失败")
                        .with_detail(err.to_string())
                })?;
        }
        Err(message) => {
            attempts = 1;
            last_error = Some(message.clone());
            sqlx::query("UPDATE pending_purges SET attempts = 1, last_error = ? WHERE id = ?")
                .bind(&message)
                .bind(&pending_id)
                .execute(&pool)
                .await
                .map_err(|err| {
                    AppError::new("PURGE_UPDATE_FAILED", "记录清理失败原因失败")
                        .with_detail(err.to_string())
                })?;
        }
    }
    Ok(PendingPurge {
        id: pending_id,
        book_id,
        copy_path,
        cover_path,
        cache_key: None,
        created_at,
        attempts,
        last_error,
    })
}

fn chrono_like_now() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{now}")
}

#[tauri::command]
pub async fn list_pending_purges(
    db_instances: State<'_, DbInstances>,
) -> Result<Vec<PendingPurge>, AppError> {
    let pool = sqlite_pool(&db_instances).await?;
    let rows = sqlx::query(
        "SELECT id, book_id, copy_path, cover_path, cache_key, created_at, attempts, last_error \
         FROM pending_purges ORDER BY created_at",
    )
    .fetch_all(&pool)
    .await
    .map_err(|err| {
        AppError::new("PURGE_LIST_FAILED", "读取待清理列表失败").with_detail(err.to_string())
    })?;
    Ok(rows.iter().map(row_to_pending).collect())
}

#[tauri::command]
pub async fn retry_pending_purges(
    app: AppHandle,
    library_state: State<'_, LibraryState>,
    db_instances: State<'_, DbInstances>,
) -> Result<usize, AppError> {
    let library_root = library::ensure_not_migrating(&app, &library_state)?;
    let data_root = crate::app_paths::app_data_root(&app).map_err(|err| {
        AppError::new(err.code.clone(), err.message.clone())
            .with_detail(err.detail.unwrap_or_default())
    })?;
    let pool = sqlite_pool(&db_instances).await?;
    retry_pending_with(&pool, &data_root, &library_root).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::{AssertSqlSafe, SqlitePool};

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(crate::db::INIT_SCHEMA)
            .execute(&pool)
            .await
            .unwrap();
        // 与迁移 v2 后的 schema 保持一致。
        sqlx::raw_sql("DROP TABLE IF EXISTS reading_sessions;")
            .execute(&pool)
            .await
            .unwrap();
        // 与迁移 v4 后的 schema 保持一致。
        sqlx::raw_sql(crate::db::LOCATE_HISTORY_SCHEMA)
            .execute(&pool)
            .await
            .unwrap();
        // 与迁移 v5 后的 schema 保持一致。
        sqlx::raw_sql(crate::db::MIGRATION_V5)
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn seed(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO books (id, title, format, file_path, added_at, updated_at) \
             VALUES ('b1', 'Book', 'txt', '/tmp/book.txt', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO notes (id, book_id, title, content_md, created_at, updated_at) \
             VALUES ('n1', 'b1', 'Note', 'body', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO annotations (id, book_id, type, locator_json, created_at, updated_at) \
             VALUES ('a1', 'b1', 'highlight', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO reading_progress (book_id, locator_json, percent, updated_at) \
             VALUES ('b1', '{}', 0.5, '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ai_conversations (id, book_id, title, created_at, updated_at) \
             VALUES ('c1', 'b1', 'Chat', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ai_messages (id, conversation_id, seq, role, content, created_at) \
             VALUES ('m1', 'c1', 1, 'user', 'hello', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO locate_history (book_id, query, kind, target, created_at) \
             VALUES ('b1', '第一章', 'chapter', 'href-1', '2026-01-01T00:00:00Z')",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    async fn count(pool: &SqlitePool, table: &str) -> i64 {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        sqlx::query_scalar::<_, i64>(AssertSqlSafe(sql))
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn migrated_schema_has_no_unused_reading_sessions_table() {
        let pool = test_pool().await;
        let tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'reading_sessions'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tables, 0);
    }

    #[tokio::test]
    async fn delete_book_record_removes_children_and_preserves_notes() {
        let pool = test_pool().await;
        seed(&pool).await;

        let mut tx = pool.begin().await.unwrap();
        delete_book_record_tx(&mut tx, "b1", "Book").await.unwrap();
        tx.commit().await.unwrap();

        assert_eq!(count(&pool, "books").await, 0);
        assert_eq!(count(&pool, "annotations").await, 0);
        assert_eq!(count(&pool, "reading_progress").await, 0);
        assert_eq!(count(&pool, "ai_conversations").await, 0);
        assert_eq!(count(&pool, "ai_messages").await, 0);
        assert_eq!(count(&pool, "locate_history").await, 0);
        assert_eq!(count(&pool, "notes").await, 1);

        let note: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT book_id, book_title FROM notes WHERE id = 'n1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(note.0, None);
        assert_eq!(note.1.as_deref(), Some("Book"));
    }

    #[tokio::test]
    async fn delete_book_record_rolls_back_when_a_child_delete_fails() {
        let pool = test_pool().await;
        seed(&pool).await;
        sqlx::raw_sql(
            "CREATE TRIGGER fail_annotation_delete BEFORE DELETE ON annotations \
             BEGIN SELECT RAISE(ABORT, 'blocked by test'); END;",
        )
        .execute(&pool)
        .await
        .unwrap();

        let mut tx = pool.begin().await.unwrap();
        let err = delete_book_record_tx(&mut tx, "b1", "Book")
            .await
            .unwrap_err();
        assert!(err.to_string().contains("blocked by test"));
        drop(tx);

        assert_eq!(count(&pool, "books").await, 1);
        assert_eq!(count(&pool, "annotations").await, 1);
        assert_eq!(count(&pool, "ai_conversations").await, 1);
        assert_eq!(count(&pool, "ai_messages").await, 1);
        let note_book_id: Option<String> =
            sqlx::query_scalar("SELECT book_id FROM notes WHERE id = 'n1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(note_book_id.as_deref(), Some("b1"));
    }

    #[tokio::test]
    async fn purge_transaction_writes_pending_and_detaches_notes() {
        let pool = test_pool().await;
        seed(&pool).await;
        // 模拟事务中途失败：pending 与删除必须一起回滚。
        sqlx::raw_sql(
            "CREATE TRIGGER fail_annotation_delete BEFORE DELETE ON annotations \
             BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "INSERT INTO pending_purges (id, book_id, copy_path, cover_path, created_at) \
             VALUES ('p1', 'b1', '/lib/copy.txt', '/covers/c.png', '2026-01-01')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        let err = delete_book_record_tx(&mut tx, "b1", "Book")
            .await
            .unwrap_err();
        assert!(err.to_string().contains("blocked"));
        drop(tx);
        assert_eq!(count(&pool, "books").await, 1);
        assert_eq!(count(&pool, "pending_purges").await, 0);

        sqlx::raw_sql("DROP TRIGGER fail_annotation_delete;")
            .execute(&pool)
            .await
            .unwrap();
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "INSERT INTO pending_purges (id, book_id, copy_path, cover_path, created_at) \
             VALUES ('p2', 'b1', '/lib/copy.txt', '/covers/c.png', '2026-01-01')",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        delete_book_record_tx(&mut tx, "b1", "Book").await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(count(&pool, "books").await, 0);
        assert_eq!(count(&pool, "pending_purges").await, 1);
        assert_eq!(count(&pool, "notes").await, 1);
        let (book_id, title): (Option<String>, Option<String>) =
            sqlx::query_as("SELECT book_id, book_title FROM notes WHERE id = 'n1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(book_id, None);
        assert_eq!(title.as_deref(), Some("Book"));
    }

    #[test]
    fn pending_cleanup_only_deletes_inside_library_and_never_original() {
        let base = std::env::temp_dir().join(format!(
            "readflow-purge-test-{}-{}",
            std::process::id(),
            chrono_like_now()
        ));
        let library_root = base.join("library");
        let data_root = base.join("data");
        let outside = base.join("original.txt");
        let inside = library_root.join("book.txt");
        let cover = data_root.join("covers").join("c.png");
        fs::create_dir_all(&library_root).unwrap();
        fs::create_dir_all(cover.parent().unwrap()).unwrap();
        fs::write(&inside, b"copy").unwrap();
        fs::write(&outside, b"origin").unwrap();
        fs::write(&cover, b"png").unwrap();

        // 正常路径：库内副本与封面都删除。
        process_pending_files(
            &data_root,
            &library_root,
            Some(inside.to_string_lossy().as_ref()),
            Some(outside.to_string_lossy().as_ref()),
            Some(cover.to_string_lossy().as_ref()),
        )
        .unwrap();
        assert!(!inside.exists());
        assert!(!cover.exists());
        assert!(outside.exists());

        // 越界路径：拒绝并保留原文件。
        let err = process_pending_files(
            &data_root,
            &library_root,
            Some(outside.to_string_lossy().as_ref()),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.contains("不在当前书库根内"));
        assert!(outside.exists());

        // 副本等于原始文件：拒绝并保留原文件。
        fs::write(&inside, b"copy2").unwrap();
        let err = process_pending_files(
            &data_root,
            &library_root,
            Some(inside.to_string_lossy().as_ref()),
            Some(inside.to_string_lossy().as_ref()),
            None,
        )
        .unwrap_err();
        assert!(err.contains("原始导入文件"));
        assert!(inside.exists());
        let _ = fs::remove_dir_all(&base);
    }
}
