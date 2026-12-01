use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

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

fn send_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{}",
        status,
        content_type,
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

#[tauri::command]
fn start_google_auth(app: tauri::AppHandle, client_id: String) -> Result<(), String> {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![start_google_auth])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
