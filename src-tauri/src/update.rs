//! 应用内更新：从 GitHub Releases 检查最新版本并下载 Windows 安装包。
//!
//! 只接受 `owner/repo` 形式的公开 GitHub 仓库；API 与下载地址均走 HTTPS，
//! 下载重定向只允许 GitHub 相关域名。若 Release 资产提供 `digest`（`sha256:...`），
//! 下载完成后会校验 SHA-256 再落盘为最终文件。

use futures_util::StreamExt;
use reqwest::Url;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Write as _;
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::error::AppError;

const GITHUB_API_BASE: &str = "https://api.github.com/repos";
const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;
const PROGRESS_STEP: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub size: u64,
    pub url: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: Option<String>,
    pub release_notes: String,
    pub published_at: Option<String>,
    pub html_url: String,
    pub asset: Option<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedUpdate {
    pub path: String,
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
    pub sha256_verified: bool,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: Option<String>,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    assets: Option<Vec<GithubAsset>>,
}

#[derive(Debug, Clone, Deserialize)]
struct GithubAsset {
    name: String,
    size: Option<u64>,
    browser_download_url: String,
    digest: Option<String>,
}

/// 校验 GitHub 仓库配置，接受 `owner/repo` 或 `https://github.com/owner/repo(.git)`。
pub fn normalize_repo(raw: &str) -> Result<String, AppError> {
    let mut text = raw.trim().trim_end_matches('/');
    if text.is_empty() {
        return Err(AppError::new(
            "UPDATE_REPO_INVALID",
            "请先填写 GitHub 仓库（owner/repo）",
        ));
    }
    if let Some(rest) = text
        .strip_prefix("https://github.com/")
        .or_else(|| text.strip_prefix("http://github.com/"))
    {
        text = rest.trim_end_matches('/');
    }
    let text = text.strip_suffix(".git").unwrap_or(text);
    let mut parts = text.split('/');
    let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(AppError::new(
            "UPDATE_REPO_INVALID",
            "GitHub 仓库格式应为 owner/repo",
        ));
    };
    let valid_part = |part: &str| {
        !part.is_empty()
            && part.len() <= 100
            && part != "."
            && part != ".."
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    if !valid_part(owner) || !valid_part(repo) {
        return Err(AppError::new(
            "UPDATE_REPO_INVALID",
            "GitHub 仓库格式应为 owner/repo",
        ));
    }
    Ok(format!("{owner}/{repo}"))
}

/// 解析版本号，支持 `v` 前缀、缺失的小版本段与预发布后缀。
fn parse_version(raw: &str) -> Option<(Vec<u64>, bool)> {
    let text = raw.trim().trim_start_matches(['v', 'V']);
    let text = text.split('+').next().unwrap_or(text);
    let (core, prerelease) = match text.split_once('-') {
        Some((core, suffix)) => (core, !suffix.trim().is_empty()),
        None => (text, false),
    };
    if core.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    for part in core.split('.') {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return None;
        }
        parts.push(digits.parse::<u64>().ok()?);
    }
    while parts.len() < 3 {
        parts.push(0);
    }
    Some((parts, prerelease))
}

/// 返回 `latest` 是否比 `current` 新；版本号非法时返回错误。
fn is_newer_version(current: &str, latest: &str) -> Result<bool, AppError> {
    let invalid = || {
        AppError::new(
            "UPDATE_VERSION_INVALID",
            "无法识别版本号，请检查 GitHub Release 的 tag 命名",
        )
    };
    let (current_parts, current_pre) = parse_version(current).ok_or_else(invalid)?;
    let (latest_parts, latest_pre) = parse_version(latest).ok_or_else(invalid)?;
    let len = current_parts.len().max(latest_parts.len());
    for index in 0..len {
        let a = current_parts.get(index).copied().unwrap_or(0);
        let b = latest_parts.get(index).copied().unwrap_or(0);
        if a != b {
            return Ok(b > a);
        }
    }
    // 主版本相同：正式版高于预发布版。
    Ok(current_pre && !latest_pre)
}

fn parse_asset_sha256(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex = raw
        .split_once(':')
        .map(|(algo, value)| {
            if algo.eq_ignore_ascii_case("sha256") {
                value.trim()
            } else {
                ""
            }
        })
        .unwrap_or(raw);
    if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

/// 选择 Windows 更新安装包：优先 `*setup*.exe` / `*installer*.exe`，其次 `.exe`、`.msi`。
fn choose_windows_asset(assets: &[GithubAsset]) -> Option<UpdateAsset> {
    let mut best: Option<(i32, &GithubAsset)> = None;
    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();
        if lower.ends_with(".sig") || lower.ends_with(".blockmap") {
            continue;
        }
        let score = if lower.ends_with(".exe") {
            let mut score = 30;
            if lower.contains("setup") || lower.contains("installer") {
                score += 20;
            }
            if lower.contains("portable") {
                score -= 10;
            }
            score
        } else if lower.ends_with(".msi") {
            let mut score = 20;
            if lower.contains("setup") || lower.contains("installer") {
                score += 20;
            }
            score
        } else {
            continue;
        };
        if best.is_none_or(|(best_score, _)| score > best_score) {
            best = Some((score, asset));
        }
    }
    best.map(|(_, asset)| UpdateAsset {
        name: asset.name.clone(),
        size: asset.size.unwrap_or(0),
        url: asset.browser_download_url.clone(),
        sha256: parse_asset_sha256(asset.digest.as_deref()),
    })
}

fn validate_download_url(repo: &str, raw: &str) -> Result<Url, AppError> {
    let url = Url::parse(raw).map_err(|_| {
        AppError::new(
            "UPDATE_URL_INVALID",
            "更新下载地址无效，只允许 GitHub Releases 链接",
        )
    })?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let prefix = format!("/{}/releases/download/", repo.to_ascii_lowercase());
    let path = url.path().to_ascii_lowercase();
    if url.scheme() != "https" || host != "github.com" || !path.starts_with(&prefix) {
        return Err(AppError::new(
            "UPDATE_URL_INVALID",
            "更新下载地址无效，只允许 GitHub Releases 链接",
        ));
    }
    Ok(url)
}

fn validate_asset_name(name: &str) -> Result<&str, AppError> {
    let lower = name.to_ascii_lowercase();
    let ok_name = !name.is_empty()
        && name.len() <= 200
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && (lower.ends_with(".exe") || lower.ends_with(".msi"));
    if !ok_name {
        return Err(AppError::new(
            "UPDATE_ASSET_INVALID",
            "更新安装包文件名无效（仅支持 .exe / .msi）",
        ));
    }
    Ok(name)
}

fn normalize_expected_sha256(raw: &str) -> Result<String, AppError> {
    let value = raw
        .trim()
        .split_once(':')
        .map(|(algo, value)| {
            if algo.eq_ignore_ascii_case("sha256") {
                value.trim()
            } else {
                ""
            }
        })
        .unwrap_or_else(|| raw.trim());
    if value.len() != 64 || !value.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::new(
            "UPDATE_CHECKSUM_INVALID",
            "更新校验值格式无效（需要 64 位 SHA-256）",
        ));
    }
    Ok(value.to_ascii_lowercase())
}

fn build_client(timeout: Duration) -> Result<reqwest::Client, AppError> {
    let redirect = Policy::custom(|attempt| {
        if attempt.previous().len() > 5 {
            return attempt.error("too many redirects");
        }
        let host = attempt.url().host_str().unwrap_or("").to_ascii_lowercase();
        match host.as_str() {
            "github.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
            | "api.github.com" => attempt.follow(),
            _ => attempt.error("redirect host not allowed"),
        }
    });
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .redirect(redirect)
        .user_agent(format!("ReadFlow/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| {
            AppError::new("UPDATE_CLIENT_FAILED", "无法初始化更新客户端")
                .with_detail(err.to_string())
        })
}

fn parse_release(current_version: &str, release: GithubRelease) -> Result<UpdateInfo, AppError> {
    let tag = release.tag_name.unwrap_or_default();
    let latest_version = tag.trim().trim_start_matches(['v', 'V']).to_string();
    if latest_version.is_empty() {
        return Err(AppError::new(
            "UPDATE_RESPONSE_INVALID",
            "GitHub Release 缺少版本号（tag）",
        ));
    }
    let has_update = is_newer_version(current_version, &latest_version)?;
    let assets = release.assets.unwrap_or_default();
    Ok(UpdateInfo {
        current_version: current_version
            .trim()
            .trim_start_matches(['v', 'V'])
            .to_string(),
        latest_version,
        has_update,
        release_name: release.name.filter(|name| !name.trim().is_empty()),
        release_notes: release.body.unwrap_or_default(),
        published_at: release.published_at,
        html_url: release.html_url.unwrap_or_default(),
        asset: choose_windows_asset(&assets),
    })
}

/// 查询 GitHub Releases 最新正式版；仅支持公开仓库，不需要 Token。
#[tauri::command]
pub async fn update_check(repo: String, current_version: String) -> Result<UpdateInfo, AppError> {
    let repo = normalize_repo(&repo)?;
    let client = build_client(Duration::from_secs(20))?;
    let url = format!("{GITHUB_API_BASE}/{repo}/releases/latest");
    let response = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|err| {
            AppError::new("UPDATE_NETWORK", "无法连接 GitHub，请检查网络后重试")
                .with_detail(err.to_string())
        })?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Err(AppError::new(
            "UPDATE_NOT_FOUND",
            "该 GitHub 仓库没有已发布的 Release，或仓库不存在/为私有",
        ));
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        return Err(AppError::new(
            "UPDATE_RATE_LIMIT",
            "GitHub API 访问受限（可能触发限流），请稍后再试",
        ));
    }
    if !status.is_success() {
        return Err(AppError::new(
            "UPDATE_HTTP",
            format!("检查更新失败（GitHub 返回 HTTP {}）", status.as_u16()),
        ));
    }
    let release = response.json::<GithubRelease>().await.map_err(|err| {
        AppError::new("UPDATE_RESPONSE_INVALID", "GitHub Release 返回内容无法解析")
            .with_detail(err.to_string())
    })?;
    parse_release(&current_version, release)
}

fn updates_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = crate::app_paths::app_data_root(app)?.join("updates");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 从 GitHub Releases 下载安装包到应用数据目录 `updates/`，并校验 SHA-256（若提供）。
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    repo: String,
    url: String,
    asset_name: String,
    expected_sha256: Option<String>,
) -> Result<DownloadedUpdate, AppError> {
    let repo = normalize_repo(&repo)?;
    let url = validate_download_url(&repo, &url)?;
    let name = validate_asset_name(&asset_name)?.to_string();
    let expected = match expected_sha256.filter(|value| !value.trim().is_empty()) {
        Some(value) => Some(normalize_expected_sha256(&value)?),
        None => None,
    };
    let dir = updates_dir(&app)?;
    let final_path = dir.join(&name);
    let tmp_path = dir.join(format!("{name}.download"));
    let _ = std::fs::remove_file(&tmp_path);

    let client = build_client(Duration::from_secs(600))?;
    let response = client
        .get(url)
        .header("Accept", "application/octet-stream")
        .send()
        .await
        .map_err(|err| {
            AppError::new("UPDATE_DOWNLOAD_FAILED", "下载更新失败，请检查网络后重试")
                .with_detail(err.to_string())
        })?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Err(AppError::new(
            "UPDATE_ASSET_NOT_FOUND",
            "GitHub Release 中找不到该安装包，可能已被删除",
        ));
    }
    if !status.is_success() {
        return Err(AppError::new(
            "UPDATE_DOWNLOAD_FAILED",
            format!("下载更新失败（GitHub 返回 HTTP {}）", status.as_u16()),
        ));
    }

    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(&tmp_path)?;
    let mut stream = response.bytes_stream();
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(err) => {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(
                    AppError::new("UPDATE_DOWNLOAD_FAILED", "下载中断，请检查网络后重试")
                        .with_detail(err.to_string()),
                );
            }
        };
        if downloaded.saturating_add(chunk.len() as u64) > MAX_UPDATE_BYTES {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(AppError::new(
                "UPDATE_TOO_LARGE",
                "更新安装包超过 512MB 上限，已取消下载",
            ));
        }
        file.write_all(&chunk)?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;
        if downloaded - last_emit >= PROGRESS_STEP || (total > 0 && downloaded >= total) {
            last_emit = downloaded;
            let _ = app.emit("update://progress", UpdateProgress { downloaded, total });
        }
    }
    file.flush()?;
    drop(file);

    let digest = hex::encode(hasher.finalize());
    let mut sha256_verified = false;
    if let Some(expected) = expected {
        if !digest.eq_ignore_ascii_case(&expected) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(AppError::new(
                "UPDATE_CHECKSUM_MISMATCH",
                "更新安装包校验失败，已删除下载文件，请稍后重试",
            ));
        }
        sha256_verified = true;
    }
    if final_path.exists() {
        std::fs::remove_file(&final_path)?;
    }
    std::fs::rename(&tmp_path, &final_path)?;
    let _ = app.emit(
        "update://progress",
        UpdateProgress {
            downloaded,
            total: if total == 0 { downloaded } else { total },
        },
    );
    Ok(DownloadedUpdate {
        path: final_path.to_string_lossy().to_string(),
        name,
        bytes: downloaded,
        sha256: digest,
        sha256_verified,
    })
}

fn is_inside_dir(file: &Path, dir: &Path) -> bool {
    match (std::fs::canonicalize(file), std::fs::canonicalize(dir)) {
        (Ok(file), Ok(dir)) => file.starts_with(dir) && file.is_file(),
        _ => false,
    }
}

#[cfg(windows)]
fn shell_execute_runas(file: &Path, params: Option<&str>) -> std::io::Result<()> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> *mut std::ffi::c_void;
    }

    fn wide(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    let operation = wide(OsStr::new("runas"));
    let file_w = wide(file.as_os_str());
    let params_w = params.map(|value| wide(OsStr::new(value)));
    // SW_SHOWNORMAL = 1
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            file_w.as_ptr(),
            params_w
                .as_ref()
                .map_or(std::ptr::null(), |value| value.as_ptr()),
            std::ptr::null(),
            1,
        )
    };
    // ShellExecuteW 返回值大于 32 才表示成功，否则是错误码。
    if (result as isize) <= 32 {
        Err(std::io::Error::from_raw_os_error(result as i32))
    } else {
        Ok(())
    }
}

fn launch_installer(file: &Path, is_msi: bool) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        // 安装版默认按机器安装，需要管理员权限；CreateProcess 无法提升权限（os error 740），
        // 必须通过 ShellExecuteW 的 runas 动作交由系统弹出 UAC。
        // NSIS 安装包支持静默更新：/S 静默安装，/UPDATE 保留数据与快捷方式，
        // /R 安装完成后由安装器以当前用户身份重新启动 ReadFlow。
        if is_msi {
            let params = format!("/i \"{}\" /qb /norestart", file.to_string_lossy());
            shell_execute_runas(Path::new("msiexec.exe"), Some(&params))
        } else {
            shell_execute_runas(file, Some("/S /UPDATE /R"))
        }
    }
    #[cfg(not(windows))]
    {
        if is_msi {
            Command::new("msiexec")
                .arg("/i")
                .arg(file)
                .spawn()
                .map(|_| ())
        } else {
            Command::new(file)
                .arg("/S")
                .arg("/UPDATE")
                .arg("/R")
                .spawn()
                .map(|_| ())
        }
    }
}

/// 启动已下载到 `updates/` 的安装包完成静默更新并自动重启。
/// 拒绝运行该目录之外的任何文件；安装器成功启动后，当前进程自动退出，
/// 由 NSIS 安装器的 `/R` 参数在安装完成后重新拉起新版本。
#[tauri::command]
pub fn update_open_installer(app: AppHandle, path: String) -> Result<(), AppError> {
    let dir = updates_dir(&app)?;
    let file = PathBuf::from(&path);
    if !is_inside_dir(&file, &dir) {
        return Err(AppError::new(
            "UPDATE_PATH_INVALID",
            "只能运行已下载到 ReadFlow 更新目录的安装包",
        ));
    }
    let lower = file.to_string_lossy().to_ascii_lowercase();
    let is_msi = if lower.ends_with(".exe") {
        false
    } else if lower.ends_with(".msi") {
        true
    } else {
        return Err(AppError::new(
            "UPDATE_ASSET_INVALID",
            "只能运行 .exe 或 .msi 更新安装包",
        ));
    };
    launch_installer(&file, is_msi).map_err(|err| {
        let hint = match err.raw_os_error() {
            Some(1223) => "已取消管理员授权（UAC）",
            Some(5) => "权限不足，请以管理员身份运行 ReadFlow 后重试",
            _ => "请确认已允许管理员授权（UAC）；如仍失败，请手动打开 updates 目录中的安装包",
        };
        AppError::new(
            "UPDATE_LAUNCH_FAILED",
            format!("无法启动更新安装程序：{hint}"),
        )
        .with_detail(err.to_string())
    })?;
    // 给前端返回结果并展示“正在重启更新”的短暂时间，然后退出当前进程，
    // 让安装器完成覆盖安装并通过 /R 自动重启新版本。
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        handle.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_github_repo_formats() {
        assert_eq!(
            normalize_repo("readflow/ReadFlow").unwrap(),
            "readflow/ReadFlow"
        );
        assert_eq!(
            normalize_repo(" https://github.com/readflow/ReadFlow.git ").unwrap(),
            "readflow/ReadFlow"
        );
        assert_eq!(
            normalize_repo("https://github.com/readflow/ReadFlow/").unwrap(),
            "readflow/ReadFlow"
        );
        assert!(normalize_repo("").is_err());
        assert!(normalize_repo("only-owner").is_err());
        assert!(normalize_repo("owner/repo/extra").is_err());
        assert!(normalize_repo("owner/../repo").is_err());
        assert!(normalize_repo("own er/repo").is_err());
    }

    #[test]
    fn compares_semver_like_versions() {
        assert!(is_newer_version("0.9.4", "0.9.5").unwrap());
        assert!(!is_newer_version("0.9.4", "0.9.4").unwrap());
        assert!(!is_newer_version("0.9.4", "0.9.3").unwrap());
        assert!(is_newer_version("0.9.4", "v0.10.0").unwrap());
        assert!(!is_newer_version("v1.0.0", "1.0.0").unwrap());
        assert!(is_newer_version("1.0.0-beta.1", "1.0.0").unwrap());
        assert!(!is_newer_version("1.0.0", "1.0.0-beta.1").unwrap());
        assert!(is_newer_version("0.9.4", "not-a-version").is_err());
    }

    #[test]
    fn chooses_windows_setup_asset_and_parses_digest() {
        let assets = vec![
            GithubAsset {
                name: "ReadFlow_0.9.5_x64-portable.exe".into(),
                size: Some(100),
                browser_download_url: "https://github.com/a/b/releases/download/v0.9.5/portal.exe"
                    .into(),
                digest: None,
            },
            GithubAsset {
                name: "ReadFlow_0.9.5_x64-setup.exe".into(),
                size: Some(200),
                browser_download_url: "https://github.com/a/b/releases/download/v0.9.5/setup.exe"
                    .into(),
                digest: Some(format!("sha256:{}", "A".repeat(64))),
            },
            GithubAsset {
                name: "ReadFlow_0.9.5_x64-setup.exe.sig".into(),
                size: Some(1),
                browser_download_url:
                    "https://github.com/a/b/releases/download/v0.9.5/setup.exe.sig".into(),
                digest: None,
            },
            GithubAsset {
                name: "ReadFlow_0.9.5_x64.msi".into(),
                size: Some(150),
                browser_download_url: "https://github.com/a/b/releases/download/v0.9.5/setup.msi"
                    .into(),
                digest: None,
            },
        ];
        let chosen = choose_windows_asset(&assets).unwrap();
        assert_eq!(chosen.name, "ReadFlow_0.9.5_x64-setup.exe");
        assert_eq!(chosen.size, 200);
        assert_eq!(chosen.sha256.as_deref(), Some("a".repeat(64).as_str()));
        assert!(
            choose_windows_asset(&[GithubAsset {
                name: "ReadFlow_0.9.5_x64.zip".into(),
                size: Some(100),
                browser_download_url: "https://github.com/a/b/releases/download/v0.9.5/x.zip"
                    .into(),
                digest: None,
            }])
            .is_none()
        );
    }

    #[test]
    fn validates_download_url_and_asset_name() {
        assert!(
            validate_download_url(
                "a/b",
                "https://github.com/a/b/releases/download/v0.9.5/ReadFlow_0.9.5_x64-setup.exe"
            )
            .is_ok()
        );
        assert!(
            validate_download_url(
                "a/b",
                "https://github.com/evil/b/releases/download/v1/x.exe"
            )
            .is_err()
        );
        assert!(
            validate_download_url("a/b", "http://github.com/a/b/releases/download/v1/x.exe")
                .is_err()
        );
        assert!(
            validate_download_url("a/b", "https://example.com/a/b/releases/download/v1/x.exe")
                .is_err()
        );
        assert!(validate_asset_name("ReadFlow_0.9.5_x64-setup.exe").is_ok());
        assert!(validate_asset_name("ReadFlow_0.9.5_x64.msi").is_ok());
        assert!(validate_asset_name("../evil.exe").is_err());
        assert!(validate_asset_name("evil.ps1").is_err());
        assert!(validate_asset_name("evil.exe?x=1").is_err());
    }

    #[test]
    fn parses_release_and_detects_update() {
        let release = GithubRelease {
            tag_name: Some("v0.9.5".into()),
            name: Some("ReadFlow 0.9.5".into()),
            body: Some("- 支持应用内更新".into()),
            html_url: Some("https://github.com/a/b/releases/tag/v0.9.5".into()),
            published_at: Some("2026-12-16T00:00:00Z".into()),
            assets: Some(vec![GithubAsset {
                name: "ReadFlow_0.9.5_x64-setup.exe".into(),
                size: Some(1234),
                browser_download_url:
                    "https://github.com/a/b/releases/download/v0.9.5/ReadFlow_0.9.5_x64-setup.exe"
                        .into(),
                digest: None,
            }]),
        };
        let info = parse_release("0.9.4", release).unwrap();
        assert!(info.has_update);
        assert_eq!(info.latest_version, "0.9.5");
        assert_eq!(info.asset.unwrap().name, "ReadFlow_0.9.5_x64-setup.exe");
        assert_eq!(
            normalize_expected_sha256(&"B".repeat(64)).unwrap(),
            "b".repeat(64)
        );
        assert!(normalize_expected_sha256("abc").is_err());
    }
}
