use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::Path;

use crate::error::AppError;

/// 进程内持有的 OS 排他文件锁。进程退出或崩溃后由操作系统自动释放；
/// 不依赖删除锁文件或 PID 猜测。
#[derive(Debug)]
pub struct FileLock {
    file: File,
}

impl Drop for FileLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// 尝试获取排他锁；同一进程内重复打开同一锁文件会失败，因此调用方需复用同一个 guard。
pub fn try_acquire(path: &Path) -> Result<FileLock, AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            AppError::new("LOCK_DIR_FAILED", "无法创建锁文件目录").with_detail(err.to_string())
        })?;
    }
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(path)
        .map_err(|err| {
            AppError::new("LOCK_OPEN_FAILED", "无法打开锁文件").with_detail(err.to_string())
        })?;
    match file.try_lock() {
        Ok(()) => Ok(FileLock { file }),
        Err(TryLockError::WouldBlock) => Err(AppError::new(
            "LIBRARY_LOCKED",
            "另一个 ReadFlow 进程正在使用该书库或正在迁移，请稍后重试",
        )),
        Err(TryLockError::Error(err)) => {
            Err(AppError::new("LOCK_FAILED", "无法获取文件锁").with_detail(err.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("readflow-lock-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn second_acquire_on_same_lock_fails_then_releases() {
        let dir = temp_dir("same");
        let path = dir.join("library.lock");
        let first = try_acquire(&path).unwrap();
        let second = try_acquire(&path).unwrap_err();
        assert_eq!(second.code, "LIBRARY_LOCKED");
        drop(first);
        let third = try_acquire(&path).unwrap();
        drop(third);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn released_by_os_when_holder_process_is_killed() {
        let dir = temp_dir("cross-process");
        let path = dir.join("library.lock");
        let ready = dir.join("ready");
        let exe = std::env::current_exe().unwrap();
        let mut child = std::process::Command::new(exe)
            .args([
                "--exact",
                "locks::tests::helper_holds_lock",
                "--ignored",
                "--nocapture",
            ])
            .env("READFLOW_LOCK_HELPER", &path)
            .env("READFLOW_LOCK_READY", &ready)
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !ready.is_file() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        assert!(ready.is_file(), "子进程未按时获取锁");
        let blocked = try_acquire(&path).unwrap_err();
        assert_eq!(blocked.code, "LIBRARY_LOCKED");
        child.kill().unwrap();
        let _ = child.wait();
        let mut acquired = false;
        for _ in 0..50 {
            if try_acquire(&path).is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        assert!(acquired, "持锁进程被强杀后锁应自动释放");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn helper_holds_lock() {
        let Ok(path) = std::env::var("READFLOW_LOCK_HELPER") else {
            return;
        };
        let _guard = try_acquire(Path::new(&path)).unwrap();
        if let Ok(ready) = std::env::var("READFLOW_LOCK_READY") {
            let _ = fs::write(ready, b"1");
        }
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }
}
