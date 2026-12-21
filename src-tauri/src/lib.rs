mod ai;
mod app_paths;
mod backup;
mod books;
mod data_migration;
mod db;
mod db_ops;
mod download;
mod error;
mod library;
mod locks;
mod logging;
mod secrets;
mod storage;
mod text_export;
mod textcache;
mod update;

use tauri::Manager;
use tauri_plugin_sql::{Migration, MigrationKind};

fn sqlite_migrations() -> Vec<Migration> {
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
        Migration {
            version: 5,
            description: "library relpath, removed_at and pending_purges",
            sql: db::MIGRATION_V5,
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut sql_builder = tauri_plugin_sql::Builder::default()
        .add_migrations("sqlite:readflow.db", sqlite_migrations());
    // 测试/隔离运行覆盖数据根时，数据库 URL 为绝对路径；为它注册同一组迁移。
    if let Some(url) = app_paths::custom_db_url() {
        sql_builder = sql_builder.add_migrations(&url, sqlite_migrations());
    }
    // 生产安装版把应用目录（数据库、设置、日志、WebView2 等）统一切到 `<安装目录>\data`；
    // 首次启动先把旧 `%APPDATA%\com.readflow.app` 数据完整复制到新根，失败则回退旧目录保证可读。
    let mut data_override = app_paths::context_directories_override();
    if let Some(root) = data_override.clone()
        && let Err(err) = data_migration::prepare_data_root(&root)
    {
        eprintln!("数据目录迁移失败，暂继续使用旧数据目录：{err}");
        data_override = None;
    }
    let mut context = tauri::generate_context!();
    if let Some(root) = data_override {
        context.config_mut().app.app_directories_override =
            Some(tauri::utils::config::AppDirectoriesOverride::Root(root));
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            if let Ok(root) = app_paths::app_data_root(app.handle()) {
                let _ = app_paths::ensure_dir(&root);
                data_migration::finalize_library_remap(&root);
                data_migration::repair_cover_paths(&root);
                data_migration::reconcile_library_root(&root);
            }
            if let Err(err) = logging::init(app.handle()) {
                eprintln!("日志初始化失败: {err}");
            }
            backup::apply_pending_restore(app.handle());
            app.manage(ai::AiState::default());
            app.manage(download::DownloadState::default());
            app.manage(library::LibraryState::default());
            Ok(())
        })
        .plugin(sql_builder.build())
        .invoke_handler(tauri::generate_handler![
            app_paths::app_paths_info_cmd,
            library::app_paths_info,
            library::library_info,
            library::library_change_root,
            library::library_migration_resume,
            library::library_migration_rollback,
            library::library_migration_cleanup_old,
            library::library_repair_paths,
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
            db_ops::purge_book_record,
            db_ops::list_pending_purges,
            db_ops::retry_pending_purges,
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
        .run(context)
        .expect("error while running ReadFlow");
}
