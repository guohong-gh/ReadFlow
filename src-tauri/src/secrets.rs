use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// E2E 使用进程内凭据，避免读写真实的 Windows 凭据管理器。
fn memory_enabled() -> bool {
    matches!(
        std::env::var("READFLOW_KEYRING_MEMORY").as_deref(),
        Ok("1") | Ok("true") | Ok("TRUE")
    )
}

fn memory_store() -> &'static Mutex<HashMap<String, String>> {
    static STORE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn memory_key(service: &str, account: &str) -> String {
    format!("{service}\u{0}{account}")
}

fn lock_store() -> Result<std::sync::MutexGuard<'static, HashMap<String, String>>, String> {
    memory_store()
        .lock()
        .map_err(|_| "内存凭据锁已损坏".to_string())
}

pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
    if memory_enabled() {
        return Ok(lock_store()?.get(&memory_key(service, account)).cloned());
    }
    let entry = keyring::Entry::new(service, account).map_err(|err| err.to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

pub fn set(service: &str, account: &str, value: &str) -> Result<(), String> {
    if memory_enabled() {
        lock_store()?.insert(memory_key(service, account), value.to_string());
        return Ok(());
    }
    let entry = keyring::Entry::new(service, account).map_err(|err| err.to_string())?;
    entry.set_password(value).map_err(|err| err.to_string())
}

pub fn delete(service: &str, account: &str) -> Result<(), String> {
    if memory_enabled() {
        lock_store()?.remove(&memory_key(service, account));
        return Ok(());
    }
    let entry = keyring::Entry::new(service, account).map_err(|err| err.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}
