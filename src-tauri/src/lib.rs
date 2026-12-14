use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

const OTA_SHELL_VERSION: u32 = 2;
const OTA_ALLOWED_PREFIX: &str = "https://deemadison.github.io/OT-Tracker/";
const PREFERRED_PORT: u16 = 53123;
const MAX_HTTP_BODY_BYTES: usize = 25 * 1024 * 1024; // 25 MB safety cap

struct ServerRuntime {
    data_dir: PathBuf,
    active_ota_dir: RwLock<Option<PathBuf>>,
    migrate_kv_once: Mutex<Option<String>>,
}

struct TauriAppState {
    server_url: String,
    runtime: Arc<ServerRuntime>,
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn url_decode_component(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn url_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn send_http_bytes(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    cache_control: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: {}\r\nPragma: no-cache\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len(),
        cache_control
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn send_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    send_http_bytes(
        stream,
        status,
        &format!("{}; charset=utf-8", content_type),
        "no-store, no-cache, must-revalidate",
        body.as_bytes(),
    );
}

fn mime_for_path(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        _ => "application/octet-stream",
    }
}

fn is_static_asset_path(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    if lower.starts_with("assets/")
        || lower.starts_with("ota/")
        || lower.starts_with("templates/")
    {
        return true;
    }
    if let Some(ext) = Path::new(&lower).extension().and_then(|e| e.to_str()) {
        return ext != "html";
    }
    false
}

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let trimmed = local_app_data.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed).join("OT_Tracker");
            let _ = fs::create_dir_all(&dir);
            return dir;
        }
    }
    if let Ok(dir) = app.path().app_local_data_dir() {
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let fallback = std::env::temp_dir().join("OT_Tracker");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

fn is_valid_ota_dir(dir: &Path) -> bool {
    let index_ok = dir.join("index.html").is_file();
    if !index_ok {
        return false;
    }
    let assets_dir = dir.join("assets");
    if !assets_dir.is_dir() {
        return false;
    }
    fs::read_dir(&assets_dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("js"))
        })
        .unwrap_or(false)
}

fn move_dir_with_retry(src: &Path, dst: &Path) -> Result<(), String> {
    let mut last_err = String::new();
    for attempt in 1..=5 {
        if dst.exists() {
            let _ = fs::remove_dir_all(dst);
        }
        match fs::rename(src, dst) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e.to_string();
                if attempt < 5 {
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }
    Err(format!("ไม่สามารถสลับโฟลเดอร์อัปเดตได้: {}", last_err))
}

fn prepare_ota_state_on_startup(data_dir: &Path) -> Option<PathBuf> {
    let ota_dir = data_dir.join("web-dist");
    let ota_prev_dir = data_dir.join("web-dist-prev");
    let pending_marker = data_dir.join("ota_pending.txt");
    let bundled_ver_file = data_dir.join("tauri_bundled_version.txt");
    let current_bundled_ver = env!("CARGO_PKG_VERSION");

    // If user explicitly installed a newer Tauri .exe/.msi, clear older OTA overlay (never touches ot_database.json)
    let saved_bundled_ver = fs::read_to_string(&bundled_ver_file)
        .unwrap_or_default()
        .trim()
        .to_string();
    if saved_bundled_ver != current_bundled_ver {
        let _ = fs::remove_dir_all(&ota_dir);
        let _ = fs::remove_dir_all(&ota_prev_dir);
        let _ = fs::remove_file(&pending_marker);
        let _ = fs::write(&bundled_ver_file, current_bundled_ver);
        return None;
    }

    // Auto-rollback guard if newly applied OTA failed to call /__ota__/healthy before exit
    if pending_marker.is_file() {
        let _ = fs::remove_dir_all(&ota_dir);
        if is_valid_ota_dir(&ota_prev_dir) {
            let _ = move_dir_with_retry(&ota_prev_dir, &ota_dir);
        }
        let _ = fs::remove_file(&pending_marker);
    }

    if is_valid_ota_dir(&ota_dir) {
        Some(ota_dir)
    } else {
        None
    }
}

struct ParsedHttpRequest {
    method: String,
    raw_target: String,
    body: Vec<u8>,
}

fn read_http_request(stream: &mut TcpStream) -> Option<ParsedHttpRequest> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let mut raw: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end: usize;

    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return None,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
                if raw.len() > 65536 {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }

    let header_text = String::from_utf8_lossy(&raw[..header_end]);
    let mut lines = header_text.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let raw_target = parts.next()?.to_string();

    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(len) = v.trim().parse::<usize>() {
                    content_length = len;
                }
            }
        }
    }

    if content_length > MAX_HTTP_BODY_BYTES {
        return None;
    }

    let mut body = raw[header_end..].to_vec();
    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(chunk.len());
        match stream.read(&mut chunk[..to_read]) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    body.truncate(content_length);

    Some(ParsedHttpRequest {
        method,
        raw_target,
        body,
    })
}

fn apply_ota_bundle(runtime: &ServerRuntime, body: &[u8]) -> Result<String, (u16, String)> {
    let payload: serde_json::Value = serde_json::from_slice(body)
        .map_err(|_| (400, "ข้อมูลคำขออัปเดตไม่ถูกต้อง".to_string()))?;

    let bundle_url = payload
        .get("bundleUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let expected_sha = payload
        .get("sha256")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let web_version = payload
        .get("webVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if !bundle_url
        .to_ascii_lowercase()
        .starts_with(&OTA_ALLOWED_PREFIX.to_ascii_lowercase())
    {
        return Err((400, "URL อัปเดตไม่ได้รับอนุญาต".to_string()));
    }

    let sep = if bundle_url.contains('?') { '&' } else { '?' };
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let download_url = format!("{}{}t={}", bundle_url, sep, ts);

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| (500, format!("เตรียมตัวดาวน์โหลดไม่สำเร็จ: {}", e)))?;

    let resp = client
        .get(&download_url)
        .send()
        .map_err(|e| (500, format!("ดาวน์โหลดไฟล์อัปเดตไม่สำเร็จ: {}", e)))?;

    if !resp.status().is_success() {
        return Err((
            500,
            format!("ดาวน์โหลดไฟล์อัปเดตไม่สำเร็จ (HTTP {})", resp.status().as_u16()),
        ));
    }

    let zip_bytes = resp
        .bytes()
        .map_err(|e| (500, format!("อ่านข้อมูลไฟล์อัปเดตไม่สำเร็จ: {}", e)))?
        .to_vec();

    if !expected_sha.is_empty() {
        let digest = Sha256::digest(&zip_bytes);
        let actual_sha: String = digest.iter().map(|b| format!("{:02x}", b)).collect();
        if actual_sha != expected_sha {
            return Err((
                400,
                "ตรวจสอบความถูกต้องไฟล์ไม่ผ่าน (SHA-256 ไม่ตรง)".to_string(),
            ));
        }
    }

    let stage_dir = runtime.data_dir.join("web-dist-stage");
    let ota_dir = runtime.data_dir.join("web-dist");
    let ota_prev_dir = runtime.data_dir.join("web-dist-prev");
    let pending_marker = runtime.data_dir.join("ota_pending.txt");

    if stage_dir.exists() {
        let _ = fs::remove_dir_all(&stage_dir);
    }
    fs::create_dir_all(&stage_dir)
        .map_err(|e| (500, format!("สร้างโฟลเดอร์ชั่วคราวไม่สำเร็จ: {}", e)))?;

    let mut archive = zip::ZipArchive::new(Cursor::new(&zip_bytes))
        .map_err(|e| (400, format!("ไฟล์แพ็กเกจอัปเดตเสียหาย: {}", e)))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| (400, format!("อ่านไฟล์ในแพ็กเกจไม่สำเร็จ: {}", e)))?;

        let enclosed = match entry.enclosed_name() {
            Some(p) => p.to_path_buf(),
            None => {
                let _ = fs::remove_dir_all(&stage_dir);
                return Err((400, "พบเส้นทางไฟล์ไม่ปลอดภัยในแพ็กเกจ (Zip Slip)".to_string()));
            }
        };

        let dest_path = stage_dir.join(enclosed);
        if entry.is_dir() {
            fs::create_dir_all(&dest_path)
                .map_err(|e| (500, format!("สร้างโฟลเดอร์ไม่สำเร็จ: {}", e)))?;
        } else {
            if let Some(parent) = dest_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| (500, format!("สร้างโฟลเดอร์ปลายทางไม่สำเร็จ: {}", e)))?;
            }
            let mut outfile = fs::File::create(&dest_path)
                .map_err(|e| (500, format!("เขียนไฟล์ไม่สำเร็จ: {}", e)))?;
            std::io::copy(&mut entry, &mut outfile)
                .map_err(|e| (500, format!("แตกไฟล์อัปเดตไม่สำเร็จ: {}", e)))?;
        }
    }

    if !is_valid_ota_dir(&stage_dir) {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err((
            400,
            "แพ็กเกจอัปเดตไม่สมบูรณ์ (ไม่พบ index.html หรือไฟล์ระบบ)".to_string(),
        ));
    }

    if ota_dir.exists() {
        move_dir_with_retry(&ota_dir, &ota_prev_dir).map_err(|e| (500, e))?;
    }
    move_dir_with_retry(&stage_dir, &ota_dir).map_err(|e| (500, e))?;
    let _ = fs::write(&pending_marker, "1");

    if let Ok(mut guard) = runtime.active_ota_dir.write() {
        *guard = Some(ota_dir);
    }

    Ok(web_version)
}

fn resolve_safe_disk_file(root: &Path, rel_path: &str) -> Option<PathBuf> {
    let mut candidate = root.to_path_buf();
    for part in rel_path.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains('\\') || part.contains(':') {
            return None;
        }
        candidate.push(part);
    }
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

fn handle_local_http_client(
    mut stream: TcpStream,
    app: tauri::AppHandle,
    runtime: Arc<ServerRuntime>,
) {
    let Some(req) = read_http_request(&mut stream) else {
        return;
    };

    let raw_path = req.raw_target.split('?').next().unwrap_or("/");
    let url_path = url_decode_path(raw_path);

    if req.method == "OPTIONS" {
        send_http_bytes(&mut stream, "204 No Content", "text/plain", "no-store", b"");
        return;
    }

    if url_path == "/__ping__" {
        send_http_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#);
        return;
    }

    if url_path == "/__google_auth__/start" && req.method == "POST" {
        let client_id = serde_json::from_slice::<serde_json::Value>(&req.body)
            .ok()
            .and_then(|v| v.get("clientId").and_then(|s| s.as_str()).map(|s| s.to_string()))
            .unwrap_or_default();
        if client_id.trim().is_empty() {
            send_http_response(
                &mut stream,
                "400 Bad Request",
                "application/json",
                r#"{"ok":false,"error":"ไม่พบ Google Client ID"}"#,
            );
            return;
        }
        match launch_google_auth_loopback(app.clone(), client_id) {
            Ok(()) => {
                send_http_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#);
            }
            Err(msg) => {
                let err = serde_json::json!({ "ok": false, "error": msg });
                send_http_response(&mut stream, "500 Internal Server Error", "application/json", &err.to_string());
            }
        }
        return;
    }

    if url_path == "/__tauri_migrate__" {
        let payload = runtime
            .migrate_kv_once
            .lock()
            .ok()
            .and_then(|mut g| g.take())
            .unwrap_or_else(|| "{}".to_string());
        send_http_response(&mut stream, "200 OK", "application/json", &payload);
        return;
    }

    if url_path == "/__ota__/info" {
        let active_source = runtime
            .active_ota_dir
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|_| "ota"))
            .unwrap_or("bundled");
        let info = serde_json::json!({
            "platform": "tauri",
            "label": "Windows App (Tauri)",
            "shellVersion": OTA_SHELL_VERSION,
            "activeSource": active_source,
            "bundledVersion": env!("CARGO_PKG_VERSION"),
            "hasLocalGoogleAuth": true
        });
        send_http_response(&mut stream, "200 OK", "application/json", &info.to_string());
        return;
    }

    if url_path == "/__ota__/healthy" && req.method == "POST" {
        let _ = fs::remove_file(runtime.data_dir.join("ota_pending.txt"));
        send_http_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#);
        return;
    }

    if url_path == "/__ota__/apply" && req.method == "POST" {
        match apply_ota_bundle(&runtime, &req.body) {
            Ok(web_version) => {
                let ok = serde_json::json!({ "ok": true, "webVersion": web_version });
                send_http_response(&mut stream, "200 OK", "application/json", &ok.to_string());
            }
            Err((code, msg)) => {
                let status = if code == 400 {
                    "400 Bad Request"
                } else {
                    "500 Internal Server Error"
                };
                let err = serde_json::json!({ "ok": false, "error": msg });
                send_http_response(&mut stream, status, "application/json", &err.to_string());
            }
        }
        return;
    }

    if url_path == "/__db__" {
        let db_file = runtime.data_dir.join("ot_database.json");
        if req.method == "GET" {
            match fs::read(&db_file) {
                Ok(bytes) => {
                    send_http_bytes(
                        &mut stream,
                        "200 OK",
                        "application/json; charset=utf-8",
                        "no-store, no-cache, must-revalidate",
                        &bytes,
                    );
                }
                Err(_) => {
                    send_http_response(&mut stream, "404 Not Found", "application/json", r#"{"error":"not_found"}"#);
                }
            }
            return;
        } else if req.method == "POST" {
            if !req.body.is_empty() {
                let tmp_file = runtime.data_dir.join("ot_database.json.tmp");
                if fs::write(&tmp_file, &req.body).is_ok() {
                    if fs::rename(&tmp_file, &db_file).is_err() {
                        let _ = fs::write(&db_file, &req.body);
                        let _ = fs::remove_file(&tmp_file);
                    }
                }
            }
            send_http_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#);
            return;
        }
    }

    // Serve static frontend files (active OTA web-dist first, else bundled Tauri assets)
    let mut rel_path = url_path.trim_start_matches('/').to_string();
    if rel_path.is_empty() {
        rel_path = "index.html".to_string();
    }
    let is_static_asset = is_static_asset_path(&rel_path);

    let active_ota = runtime.active_ota_dir.read().ok().and_then(|g| g.clone());

    let resolved: Option<(Vec<u8>, String)> = if let Some(ota_root) = active_ota {
        if let Some(disk_file) = resolve_safe_disk_file(&ota_root, &rel_path) {
            fs::read(&disk_file).ok().map(|b| (b, rel_path.clone()))
        } else if is_static_asset {
            None
        } else {
            fs::read(ota_root.join("index.html"))
                .ok()
                .map(|b| (b, "index.html".to_string()))
        }
    } else {
        let resolver = app.asset_resolver();
        let asset = resolver
            .get(rel_path.clone())
            .or_else(|| resolver.get(format!("/{}", rel_path)));
        if let Some(a) = asset {
            Some((a.bytes().to_vec(), rel_path.clone()))
        } else if is_static_asset {
            None
        } else {
            resolver
                .get("index.html".to_string())
                .or_else(|| resolver.get("/index.html".to_string()))
                .map(|a| (a.bytes().to_vec(), "index.html".to_string()))
        }
    };

    if let Some((bytes, served_path)) = resolved {
        let mime = mime_for_path(&served_path);
        let lower = served_path.to_ascii_lowercase();
        let cache_ctrl = if lower.ends_with(".html") || lower == "sw.js" || lower == "manifest.json"
        {
            "no-store, no-cache, must-revalidate"
        } else {
            "no-cache"
        };
        send_http_bytes(&mut stream, "200 OK", mime, cache_ctrl, &bytes);
    } else {
        send_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain",
            &format!("Asset not found: {}", url_path),
        );
    }
}

fn start_local_ota_server(app: tauri::AppHandle, runtime: Arc<ServerRuntime>) -> Result<String, String> {
    let listener = TcpListener::bind(("127.0.0.1", PREFERRED_PORT))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
        .map_err(|e| format!("Failed to bind local OTA server: {}", e))?;

    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local server addr: {}", e))?
        .port();

    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if let Ok(stream) = incoming {
                let app_clone = app.clone();
                let runtime_clone = Arc::clone(&runtime);
                std::thread::spawn(move || {
                    handle_local_http_client(stream, app_clone, runtime_clone);
                });
            }
        }
    });

    Ok(format!("http://127.0.0.1:{}/", port))
}

#[tauri::command]
fn complete_tauri_bootstrap(
    state: tauri::State<'_, TauriAppState>,
    db_json: Option<String>,
    kv_json: Option<String>,
) -> Result<String, String> {
    let db_file = state.runtime.data_dir.join("ot_database.json");
    if let Some(raw_db) = db_json {
        let trimmed = raw_db.trim();
        if !trimmed.is_empty() && trimmed != "{}" {
            let should_write = if !db_file.is_file() {
                true
            } else {
                // Only overwrite existing disk DB if migrating payload has a strictly newer lastSaved timestamp
                let incoming_ts = serde_json::from_str::<serde_json::Value>(trimmed)
                    .ok()
                    .and_then(|v| v.get("lastSaved").and_then(|s| s.as_str()).map(|s| s.to_string()))
                    .unwrap_or_default();
                let disk_ts = fs::read_to_string(&db_file)
                    .ok()
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                    .and_then(|v| v.get("lastSaved").and_then(|s| s.as_str()).map(|s| s.to_string()))
                    .unwrap_or_default();
                !incoming_ts.is_empty() && incoming_ts > disk_ts
            };

            if should_write {
                let tmp = state.runtime.data_dir.join("ot_database.json.tmp");
                if fs::write(&tmp, trimmed.as_bytes()).is_ok() {
                    if fs::rename(&tmp, &db_file).is_err() {
                        let _ = fs::write(&db_file, trimmed.as_bytes());
                        let _ = fs::remove_file(&tmp);
                    }
                }
            }
        }
    }

    if let Some(raw_kv) = kv_json {
        let trimmed = raw_kv.trim();
        if !trimmed.is_empty() && trimmed != "{}" {
            if let Ok(mut guard) = state.runtime.migrate_kv_once.lock() {
                *guard = Some(trimmed.to_string());
            }
        }
    }

    let _ = fs::write(state.runtime.data_dir.join("tauri_migrated.txt"), "1");
    Ok(state.server_url.clone())
}

fn launch_google_auth_loopback(app: tauri::AppHandle, client_id: String) -> Result<(), String> {
    let addr = "127.0.0.1:42815";

    // Wake up and close any stale loopback listener from a previous interrupted login attempt
    if let Ok(mut old_stream) = TcpStream::connect_timeout(
        &addr.parse().map_err(|e| format!("{:?}", e))?,
        Duration::from_millis(200),
    ) {
        let _ = old_stream.write_all(b"GET /__cancel__ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        let _ = old_stream.flush();
        std::thread::sleep(Duration::from_millis(120));
    }

    let listener = TcpListener::bind(addr)
        .map_err(|e| format!("ไม่สามารถเปิดพอร์ตยืนยันตัวตน Google ({}) ได้: {}", addr, e))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure listener: {}", e))?;

    let scope = "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=token&scope={}&prompt=select_account",
        url_encode_component(client_id.trim()),
        url_encode_component("http://127.0.0.1:42815"),
        url_encode_component(scope)
    );

    let app_handle = app.clone();
    std::thread::spawn(move || {
        let start = Instant::now();
        let timeout = Duration::from_secs(125);

        while start.elapsed() < timeout {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                    let mut buf = [0u8; 8192];
                    let n = match stream.read(&mut buf) {
                        Ok(size) if size > 0 => size,
                        _ => continue,
                    };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let path = first_line.split_whitespace().nth(1).unwrap_or("/");

                    if path.starts_with("/__cancel__") {
                        send_http_response(&mut stream, "200 OK", "text/plain", "cancelled");
                        break;
                    }

                    if path.starts_with("/callback") {
                        let query = path.splitn(2, '?').nth(1).unwrap_or("");
                        let mut token = String::new();
                        for pair in query.split('&') {
                            let mut kv = pair.splitn(2, '=');
                            if kv.next() == Some("token") {
                                token = url_decode_component(kv.next().unwrap_or(""));
                                break;
                            }
                        }

                        send_http_response(&mut stream, "200 OK", "application/json", "{\"ok\":true}");

                        if !token.is_empty() {
                            if let Some(window) = app_handle.get_webview_window("main") {
                                if let Ok(json_token) = serde_json::to_string(&token) {
                                    let js = format!(
                                        "window.__onGoogleDriveAuthSuccess && window.__onGoogleDriveAuthSuccess({});",
                                        json_token
                                    );
                                    let _ = window.eval(&js);
                                    let _ = window.set_focus();
                                }
                            }
                            break;
                        }
                    } else {
                        let bridge_html = r#"<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <title>เชื่อมต่อ Google Drive - OT Tracker</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #1e293b; }
    .card { background: #fff; padding: 32px 36px; border-radius: 18px; box-shadow: 0 10px 30px rgba(15,23,42,.08); max-width: 420px; text-align: center; border: 1px solid #e2e8f0; }
    .icon { width: 52px; height: 52px; border-radius: 14px; background: #10b981; color: #fff; font-size: 26px; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 14px; }
    .err { background: #ef4444; }
    h2 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; font-size: 13px; color: #64748b; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div id="icon" class="icon">✓</div>
    <h2 id="title">กำลังส่งสิทธิ์กลับไปยังโปรแกรม OT Tracker...</h2>
    <p id="desc">กรุณารอสักครู่</p>
  </div>
  <script>
    (function() {
      var hash = window.location.hash ? window.location.hash.substring(1) : '';
      var params = new URLSearchParams(hash);
      var token = params.get('access_token');
      var err = params.get('error');
      if (token) {
        fetch('/callback?token=' + encodeURIComponent(token)).then(function() {
          document.getElementById('title').textContent = 'เข้าสู่ระบบ Google Drive สำเร็จ!';
          document.getElementById('desc').textContent = 'คุณสามารถปิดแท็บนี้และกลับไปใช้งานโปรแกรม OT Tracker ได้ทันที';
          setTimeout(function() { window.close(); }, 1500);
        });
      } else {
        document.getElementById('icon').className = 'icon err';
        document.getElementById('icon').textContent = '!';
        document.getElementById('title').textContent = 'ไม่สามารถเข้าสู่ระบบได้';
        document.getElementById('desc').textContent = err ? ('Google แจ้งเตือน: ' + err) : 'ไม่พบ Access Token กรุณาลองใหม่อีกครั้ง';
      }
    })();
  </script>
</body>
</html>"#;
                        send_http_response(&mut stream, "200 OK", "text/html", bridge_html);
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => break,
            }
        }
    });

    app.opener()
        .open_url(auth_url, None::<&str>)
        .map_err(|e| format!("ไม่สามารถเปิดเบราว์เซอร์ได้: {}", e))?;

    Ok(())
}

#[tauri::command]
fn start_google_auth(app: tauri::AppHandle, client_id: String) -> Result<(), String> {
    launch_google_auth_loopback(app, client_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = resolve_data_dir(app.handle());
            let initial_ota = prepare_ota_state_on_startup(&data_dir);
            let runtime = Arc::new(ServerRuntime {
                data_dir: data_dir.clone(),
                active_ota_dir: RwLock::new(initial_ota),
                migrate_kv_once: Mutex::new(None),
            });

            let server_url = start_local_ota_server(app.handle().clone(), Arc::clone(&runtime))?;
            let already_migrated = data_dir.join("tauri_migrated.txt").is_file();

            app.manage(TauriAppState {
                server_url: server_url.clone(),
                runtime,
            });

            if !cfg!(debug_assertions) && already_migrated {
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(parsed) = tauri::Url::parse(&server_url) {
                        let _ = window.navigate(parsed);
                    }
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_google_auth,
            complete_tauri_bootstrap
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
