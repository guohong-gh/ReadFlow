mod ai;
mod backup;
mod books;
mod db;
mod db_ops;
mod download;
mod error;
mod logging;
mod secrets;
mod storage;
mod text_export;
mod textcache;
mod update;

use tauri::Manager;
use tauri_plugin_sql::{Migration, MigrationKind};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            if let Err(err) = logging::init(app.handle()) {
                eprintln!("日志初始化失败: {err}");
            }
            backup::apply_pending_restore(app.handle());
            app.manage(ai::AiState::default());
            app.manage(download::DownloadState::default());
            Ok(())
        })
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(
                    "sqlite:readflow.db",
                    vec![
                        Migration {
                            version: 1,
                            description: "initial schema",
                            sql: db::INIT_SCHEMA,
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 2,
                            description: "drop unused reading sessions",
                            sql: "DROP TABLE IF EXISTS reading_sessions;",
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 3,
                            description: "add books storage path for local copies",
                            sql: "ALTER TABLE books ADD COLUMN storage_path TEXT;",
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 4,
                            description: "add locate history table",
                            sql: db::LOCATE_HISTORY_SCHEMA,
                            kind: MigrationKind::Up,
                        },
                    ],
                )
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            books::book_inspect,
            books::book_read_file,
            books::book_read_range,
            books::book_read_text,
            books::file_stat,
            books::cover_save,
            books::cover_read,
            books::cover_delete,
            textcache::textcache_read,
            textcache::textcache_write,
            textcache::textcache_delete,
            text_export::text_export_write,
            update::update_check,
            update::update_download,
            update::update_open_installer,
            storage::book_copy,
            storage::book_copy_delete,
            storage::book_dir_info,
            db_ops::delete_book_record,
            backup::backup_stage_path,
            backup::backup_finalize,
            backup::backup_validate,
            backup::backup_restore_prepare,
            backup::backup_take_restore_result,
            backup::backup_has_pending_restore,
            ai::secret_has,
            ai::secret_hint,
            ai::secret_set,
            ai::secret_delete,
            ai::ai_test,
            ai::ai_stream,
            ai::ai_cancel,
            download::download_search,
            download::download_start,
            download::download_cancel,
            download::download_cleanup,
            download::download_fetch_cover,
            logging::log_event,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReadFlow");
}
