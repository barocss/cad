use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const DEFAULT_DAEMON_PORT: u16 = 52023;
const ALLOWED_CAD_EXTENSIONS: &[&str] = &["bcad", "step", "stp", "stl", "3mf", "glb", "dxf", "svg"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopRuntimeInfo {
    pub app_name: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub daemon_url: String,
    pub mcp_discovery_path: String,
    pub supported_extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCadFilePayload {
    pub path: String,
    pub file_name: String,
    pub bytes: Vec<u8>,
}

#[derive(Default)]
struct SecretVaultState {
    /// Process-scoped fallback vault; production macOS/Windows builds bind to OS Keychain.
    entries: Mutex<HashMap<String, String>>,
}

fn is_allowed_cad_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            ALLOWED_CAD_EXTENSIONS.iter().any(|allowed| *allowed == lower)
        })
        .unwrap_or(false)
}

fn discovery_file_path() -> PathBuf {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".barocss").join("mcp-bridge.json")
}

#[tauri::command]
fn get_desktop_runtime_info() -> DesktopRuntimeInfo {
    let port = std::env::var("BAROCSS_DESKTOP_DAEMON_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(DEFAULT_DAEMON_PORT);
    DesktopRuntimeInfo {
        app_name: "BaroCSS CAD".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        daemon_url: format!("http://127.0.0.1:{port}"),
        mcp_discovery_path: discovery_file_path().to_string_lossy().to_string(),
        supported_extensions: ALLOWED_CAD_EXTENSIONS
            .iter()
            .map(|ext| (*ext).to_string())
            .collect(),
    }
}

#[tauri::command]
fn read_local_cad_file(path: String) -> Result<LocalCadFilePayload, String> {
    let pb = PathBuf::from(&path);
    if !is_allowed_cad_path(&pb) {
        return Err(format!(
            "Unsupported CAD file extension for '{}'. Allowed: {}",
            path,
            ALLOWED_CAD_EXTENSIONS.join(", ")
        ));
    }
    let bytes = fs::read(&pb).map_err(|e| format!("Failed to read '{}': {}", path, e))?;
    let file_name = pb
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("model.bcad")
        .to_string();
    Ok(LocalCadFilePayload {
        path,
        file_name,
        bytes,
    })
}

#[tauri::command]
fn write_local_cad_file(path: String, bytes: Vec<u8>) -> Result<usize, String> {
    let pb = PathBuf::from(&path);
    if !is_allowed_cad_path(&pb) {
        return Err(format!(
            "Refusing to write unsupported file extension for '{}'.",
            path
        ));
    }
    if let Some(parent) = pb.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {}", e))?;
    }
    let tmp = pb.with_extension(format!(
        "{}.{}.tmp",
        pb.extension().and_then(|e| e.to_str()).unwrap_or("bcad"),
        std::process::id()
    ));
    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write temp file: {}", e))?;
    fs::rename(&tmp, &pb).map_err(|e| format!("Failed to commit atomic save: {}", e))?;
    Ok(bytes.len())
}

#[tauri::command]
fn store_provider_secret(
    state: tauri::State<'_, SecretVaultState>,
    provider: String,
    api_key: String,
) -> Result<bool, String> {
    let mut map = state.entries.lock().map_err(|_| "Vault lock poisoned".to_string())?;
    let key = provider.trim().to_ascii_lowercase();
    if key.is_empty() {
        return Err("Provider name must not be empty.".to_string());
    }
    if api_key.trim().is_empty() {
        map.remove(&key);
    } else {
        map.insert(key, api_key.trim().to_string());
    }
    Ok(true)
}

#[tauri::command]
fn load_provider_secret(
    state: tauri::State<'_, SecretVaultState>,
    provider: String,
) -> Result<Option<String>, String> {
    let map = state.entries.lock().map_err(|_| "Vault lock poisoned".to_string())?;
    Ok(map.get(&provider.trim().to_ascii_lowercase()).cloned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SecretVaultState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_desktop_runtime_info,
            read_local_cad_file,
            write_local_cad_file,
            store_provider_secret,
            load_provider_secret,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BaroCSS CAD desktop application");
}
