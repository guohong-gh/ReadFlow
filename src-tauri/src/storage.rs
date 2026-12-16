use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::books::sanitize_id;
use crate::error::AppError;

/// 副本统一放在 `<根目录>/books` 下。
const BOOKS_SUBDIR: &str = "books";
/// 允许通过环境变量指定副本根目录，便于测试或把书库放到别的盘。
const DIR_ENV: &str = "READFLOW_BOOKS_DIR";
const ALLOWED_EXTS: [&str; 5] = ["epub", "pdf", "txt", "md", "markdown"];
/// 文件名里保留的书名长度，避免超过 Windows 路径长度限制。
const MAX_STEM_CHARS: usize = 80;
/// 临时文件后缀，写完后再改名，避免读到半个文件。
const PART_SUFFIX: &str = ".part";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyInfo {
    pub path: String,
    pub dir: String,
    /// "install" 安装目录 / "appdata" 数据目录 / "custom" 环境变量指定
    pub location: String,
    /// 安装目录不可写时为 true，界面需要提示用户
    pub fell_back: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BooksDirInfo {
    pub dir: String,
    pub location: String,
    pub install_dir: String,
    pub fell_back: bool,
}

#[derive(Debug, Clone)]
struct BooksDir {
    dir: PathBuf,
    location: &'static str,
    fell_back: bool,
}

/// 程序所在目录。`cargo run` / `tauri dev` 时程序位于 `target/<profile>`，
/// 此时上溯到仓库根，避免把书复制进构建产物（`cargo clean` 会连副本一起删掉）。
fn install_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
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

fn probe_writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-test");
    match fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn app_books_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|err| {
            AppError::new("PATH_ERROR", "无法定位应用数据目录").with_detail(err.to_string())
        })?
        .join(BOOKS_SUBDIR))
}

fn resolve_books_dir(app: &AppHandle) -> Result<BooksDir, AppError> {
    if let Ok(raw) = std::env::var(DIR_ENV) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed).join(BOOKS_SUBDIR);
            if probe_writable(&dir) {
                return Ok(BooksDir {
                    dir,
                    location: "custom",
                    fell_back: false,
                });
            }
            return Err(AppError::new(
                "BOOKS_DIR_UNWRITABLE",
                "环境变量 READFLOW_BOOKS_DIR 指定的目录不可写",
            )
            .with_detail(trimmed.to_string()));
        }
    }

    // 首选软件安装目录：绿色版旁边、安装版装在哪就跟着装在哪。
    if let Some(base) = install_dir() {
        let dir = base.join(BOOKS_SUBDIR);
        if probe_writable(&dir) {
            return Ok(BooksDir {
                dir,
                location: "install",
                fell_back: false,
            });
        }
    }

    // 安装目录不可写（例如 Program Files 下没有写权限）时回退到用户数据目录。
    let dir = app_books_dir(app)?;
    if !probe_writable(&dir) {
        return Err(AppError::new(
            "BOOKS_DIR_UNAVAILABLE",
            "安装目录与用户数据目录都无法写入，无法保存书籍副本",
        ));
    }
    Ok(BooksDir {
        dir,
        location: "appdata",
        fell_back: true,
    })
}

/// 把书名清洗成 Windows 可用的文件名主干。
pub(crate) fn sanitize_stem(title: &str) -> String {
    let mut out = String::new();
    let mut chars = 0usize;
    let mut last_space = false;

    for ch in title.chars() {
        if chars >= MAX_STEM_CHARS {
            break;
        }
        match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\u{0}'..='\u{1f}' => {
                out.push('_');
                chars += 1;
                last_space = false;
            }
            c if c.is_whitespace() => {
                if !last_space && !out.is_empty() {
                    out.push(' ');
                    chars += 1;
                    last_space = true;
                }
            }
            c => {
                out.push(c);
                chars += 1;
                last_space = false;
            }
        }
    }

    let trimmed = out.trim_start().trim_end_matches('.').trim_end();
    trimmed.to_string()
}

fn extension_of(path: &Path) -> Result<String, AppError> {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !ALLOWED_EXTS.contains(&ext.as_str()) {
        return Err(AppError::new("UNSUPPORTED_FORMAT", "暂不支持该文件格式"));
    }
    Ok(ext)
}

/// `书名 [书籍短 ID].ext`：可读、且同目录内不会重名。
fn target_path(dir: &Path, book_id: &str, title: &str, ext: &str) -> PathBuf {
    let short = &book_id[..book_id.len().min(8)];
    let stem = sanitize_stem(title);
    let name = if stem.is_empty() {
        format!("{short}.{ext}")
    } else {
        format!("{stem} [{short}].{ext}")
    };
    dir.join(name)
}

fn part_path(dir: &Path, book_id: &str, ext: &str) -> PathBuf {
    dir.join(format!(".{book_id}.{ext}{PART_SUFFIX}"))
}

fn copy_blocking(
    books: BooksDir,
    book_id: String,
    source: PathBuf,
    title: String,
) -> Result<CopyInfo, AppError> {
    let meta = fs::metadata(&source).map_err(|_| AppError::new("FILE_MISSING", "原文件不存在"))?;
    if !meta.is_file() {
        return Err(AppError::new("FILE_MISSING", "原文件不存在或不是文件"));
    }
    let ext = extension_of(&source)?;
    let target = target_path(&books.dir, &book_id, &title, &ext);

    if source != target {
        let temp = part_path(&books.dir, &book_id, &ext);
        if temp.exists() {
            let _ = fs::remove_file(&temp);
        }
        fs::copy(&source, &temp)?;
        let copied = fs::metadata(&temp)?.len();
        if copied != meta.len() {
            let _ = fs::remove_file(&temp);
            return Err(AppError::new("COPY_INCOMPLETE", "副本写入不完整，请重试"));
        }
        // 书名变了会换文件名，旧副本由调用方删除；这里只处理同名覆盖。
        if target.exists() {
            fs::remove_file(&target)?;
        }
        fs::rename(&temp, &target)?;
    }

    Ok(CopyInfo {
        path: target.to_string_lossy().to_string(),
        dir: books.dir.to_string_lossy().to_string(),
        location: books.location.to_string(),
        fell_back: books.fell_back,
    })
}

fn candidate_roots(app: &AppHandle) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(raw) = std::env::var(DIR_ENV) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            roots.push(PathBuf::from(trimmed).join(BOOKS_SUBDIR));
        }
    }
    if let Some(base) = install_dir() {
        roots.push(base.join(BOOKS_SUBDIR));
    }
    if let Ok(dir) = app_books_dir(app) {
        roots.push(dir);
    }
    roots
}

#[tauri::command]
pub async fn book_copy(
    app: AppHandle,
    book_id: String,
    source_path: String,
    title: String,
) -> Result<CopyInfo, AppError> {
    let id = sanitize_id(&book_id)?.to_string();
    let books = resolve_books_dir(&app)?;
    // 大文件复制放到阻塞线程池，避免卡住界面。
    tauri::async_runtime::spawn_blocking(move || {
        copy_blocking(books, id, PathBuf::from(source_path), title)
    })
    .await
    .map_err(|err| AppError::new("BOOK_COPY", format!("副本任务失败：{err}")))?
}

#[tauri::command]
pub fn book_copy_delete(app: AppHandle, path: String) -> Result<(), AppError> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Ok(());
    }
    let canonical = target
        .canonicalize()
        .map_err(|_| AppError::new("FILE_MISSING", "副本文件不存在"))?;
    let in_roots = candidate_roots(&app).into_iter().any(|root| {
        root.canonicalize()
            .map(|dir| canonical.starts_with(dir))
            .unwrap_or(false)
    });
    if !in_roots {
        return Err(AppError::new("FORBIDDEN", "非法的副本路径"));
    }
    fs::remove_file(&canonical)?;
    Ok(())
}

#[tauri::command]
pub fn book_dir_info(app: AppHandle) -> Result<BooksDirInfo, AppError> {
    let books = resolve_books_dir(&app)?;
    Ok(BooksDirInfo {
        dir: books.dir.to_string_lossy().to_string(),
        location: books.location.to_string(),
        install_dir: install_dir()
            .map(|dir| dir.to_string_lossy().to_string())
            .unwrap_or_default(),
        fell_back: books.fell_back,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "readflow-storage-test-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sanitize_stem_replaces_illegal_characters() {
        assert_eq!(
            sanitize_stem(r#"万历十五年: 黄仁宇/著*?"#),
            "万历十五年_ 黄仁宇_著__"
        );
        assert_eq!(sanitize_stem("  multiple   spaces  "), "multiple spaces");
        assert_eq!(sanitize_stem("trailing dots..."), "trailing dots");
        assert_eq!(sanitize_stem("   "), "");
    }

    #[test]
    fn sanitize_stem_truncates_long_titles() {
        let long = "书".repeat(200);
        assert_eq!(sanitize_stem(&long).chars().count(), MAX_STEM_CHARS);
    }

    #[test]
    fn target_path_keeps_title_and_short_id() {
        let dir = Path::new("C:\\ReadFlow\\books");
        let id = "05461e4c-66a5-4c9e-87a0-d3a293839229";
        let target = target_path(dir, id, "万历十五年", "epub");
        assert_eq!(
            target,
            dir.join("万历十五年 [05461e4c].epub"),
            "副本文件名应包含书名与短 ID"
        );
        let unnamed = target_path(dir, id, "   ", "pdf");
        assert_eq!(unnamed, dir.join("05461e4c.pdf"));
    }

    #[test]
    fn copy_blocking_writes_file_next_to_install_dir() {
        let source_dir = temp_dir("source");
        let source = source_dir.join("sample.epub");
        fs::write(&source, b"book-content").unwrap();

        let books_dir = temp_dir("books");
        let books = BooksDir {
            dir: books_dir.clone(),
            location: "install",
            fell_back: false,
        };
        let info = copy_blocking(
            books,
            "abcdef01-2345".to_string(),
            source.clone(),
            "示例书".to_string(),
        )
        .unwrap();

        assert_eq!(info.location, "install");
        assert_eq!(fs::read(&info.path).unwrap(), b"book-content");
        assert!(Path::new(&info.path).starts_with(&books_dir));
        assert_eq!(
            Path::new(&info.path).file_name().unwrap().to_str().unwrap(),
            "示例书 [abcdef01].epub"
        );

        // 再复制一次应覆盖同名文件而不是残留 .part。
        fs::write(&source, b"book-content-v2").unwrap();
        let again = copy_blocking(
            BooksDir {
                dir: books_dir.clone(),
                location: "install",
                fell_back: false,
            },
            "abcdef01-2345".to_string(),
            source,
            "示例书".to_string(),
        )
        .unwrap();
        assert_eq!(fs::read(&again.path).unwrap(), b"book-content-v2");
        let leftovers = fs::read_dir(&books_dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(PART_SUFFIX))
            .count();
        assert_eq!(leftovers, 0, "不应残留 .part 临时文件");

        let _ = fs::remove_dir_all(&source_dir);
        let _ = fs::remove_dir_all(&books_dir);
    }

    #[test]
    fn copy_blocking_rejects_unsupported_extension() {
        let dir = temp_dir("bad-ext");
        let source = dir.join("notes.docx");
        fs::write(&source, b"x").unwrap();
        let err = copy_blocking(
            BooksDir {
                dir: dir.clone(),
                location: "install",
                fell_back: false,
            },
            "abcdef01".to_string(),
            source,
            "文档".to_string(),
        )
        .unwrap_err();
        assert_eq!(err.code, "UNSUPPORTED_FORMAT");
        let _ = fs::remove_dir_all(&dir);
    }
}
