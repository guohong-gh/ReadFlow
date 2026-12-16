use sqlx::{Sqlite, Transaction};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::error::AppError;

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
        match instances.get(DB_URL) {
            Some(DbPool::Sqlite(pool)) => pool.clone(),
            _ => return Err(AppError::new("DB_NOT_READY", "数据库尚未加载")),
        }
    };

    let mut tx = pool.begin().await.map_err(db_error)?;
    delete_book_record_tx(&mut tx, &book_id, &book_title)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(())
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
}
