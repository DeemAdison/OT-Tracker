package th.go.dip.ottracker;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import android.webkit.JsResult;
import androidx.webkit.WebViewAssetLoader;
import android.os.Message;
import org.json.JSONObject;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

public class MainActivity extends AppCompatActivity {

    private static final String TAG = "OTTracker";
    private static final int SHELL_VERSION = 2;
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private ActivityResultLauncher<Intent> fileChooserLauncher;
    private volatile boolean usingOtaBundle = false;
    private final AtomicBoolean otaUpdating = new AtomicBoolean(false);

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Resolve active OTA overlay with auto-rollback safety before serving WebView assets
        resolveInitialOtaState();
        final WebViewAssetLoader.AssetsPathHandler bundledHandler = new WebViewAssetLoader.AssetsPathHandler(this);
        final WebViewAssetLoader.PathHandler overlayHandler = path -> {
            if (usingOtaBundle) {
                WebResourceResponse otaResp = serveFromOtaDir(path);
                if (otaResp != null) return otaResp;
            }
            return bundledHandler.handle(path);
        };

        // Map root "/" to OTA overlay first, falling back to bundled assets (keeps origin identical so localStorage stays intact)
        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", overlayHandler)
            .build();

        // Register File Chooser for PDF / Backup selection
        fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (filePathCallback != null) {
                    Uri[] results = null;
                    if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                        if (result.getData().getClipData() != null) {
                            int count = result.getData().getClipData().getItemCount();
                            results = new Uri[count];
                            for (int i = 0; i < count; i++) {
                                results[i] = result.getData().getClipData().getItemAt(i).getUri();
                            }
                        } else if (result.getData().getData() != null) {
                            results = new Uri[]{result.getData().getData()};
                        }
                    }
                    filePathCallback.onReceiveValue(results);
                    filePathCallback = null;
                }
            }
        );

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);

        // Bridge to native Android features (File saving & Notifications)
        webView.addJavascriptInterface(new WebAppInterface(this), "Android");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                Log.e(TAG, "Web error: " + error.getDescription() + " url: " + request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (url.startsWith("https://appassets.androidplatform.net/") || 
                    url.startsWith("file://") || 
                    url.startsWith("blob:") || 
                    url.startsWith("data:")) {
                    return false;
                }
                // External web links open in external browser
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(intent);
                } catch (Exception ignored) {}
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                WebView tempWebView = new WebView(MainActivity.this);
                tempWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String url = request.getUrl().toString();
                        try {
                            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                            startActivity(intent);
                        } catch (Exception ignored) {}
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(tempWebView);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("ระบบบันทึก OT")
                        .setMessage(message)
                        .setPositiveButton("ตกลง", (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.confirm())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("ยืนยันการดำเนินการ")
                        .setMessage(message)
                        .setPositiveButton("ตกลง", (dialog, which) -> result.confirm())
                        .setNegativeButton("ยกเลิก", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                Log.d(TAG, consoleMessage.message() + " -- Line "
                        + consoleMessage.lineNumber() + " of "
                        + consoleMessage.sourceId());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback,
                                            FileChooserParams fileChooserParams) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent = fileChooserParams.createIntent();
                try {
                    fileChooserLauncher.launch(intent);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        // Handle Back button
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    MainActivity.super.onBackPressed();
                }
            }
        });

        // Load index.html directly from root of virtual origin https://appassets.androidplatform.net/index.html
        webView.loadUrl("https://appassets.androidplatform.net/index.html");
    }

    // =========================================================================
    // OTA Web-Bundle Auto-Updater (SHA-256 + Zip-Slip Guard + Auto-Rollback)
    // =========================================================================
    private File otaDistDir() {
        return new File(getFilesDir(), "web-dist");
    }

    private File otaPrevDir() {
        return new File(getFilesDir(), "web-dist-prev");
    }

    private File otaPendingMarker() {
        return new File(getFilesDir(), "ota_pending.txt");
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        f.delete();
    }

    private void resolveInitialOtaState() {
        File otaDir = otaDistDir();
        File prevDir = otaPrevDir();
        File marker = otaPendingMarker();

        if (marker.exists()) {
            int attempts = 1;
            try (BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(marker), StandardCharsets.UTF_8))) {
                String s = br.readLine();
                if (s != null) attempts = Integer.parseInt(s.trim());
            } catch (Exception ignored) { }

            if (attempts >= 1) {
                deleteRecursive(otaDir);
                if (new File(prevDir, "index.html").isFile()) {
                    prevDir.renameTo(otaDir);
                }
                marker.delete();
            } else {
                try (FileOutputStream fos = new FileOutputStream(marker)) {
                    fos.write("1".getBytes(StandardCharsets.UTF_8));
                } catch (Exception ignored) { }
            }
        }
        usingOtaBundle = new File(otaDir, "index.html").isFile();
    }

    public String getOtaShellInfoJson() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("platform", "android");
            obj.put("shellVersion", SHELL_VERSION);
            obj.put("activeSource", usingOtaBundle ? "ota" : "bundled");
            return obj.toString();
        } catch (Exception e) {
            return "{\"platform\":\"android\",\"shellVersion\":2,\"activeSource\":\"bundled\"}";
        }
    }

    public void markOtaHealthy() {
        File marker = otaPendingMarker();
        if (marker.exists()) marker.delete();
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        return "application/octet-stream";
    }

    private WebResourceResponse serveFromOtaDir(String rawPath) {
        try {
            File otaRoot = otaDistDir();
            String rootCanonical = otaRoot.getCanonicalPath();
            String rel = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath)) ? "index.html" : rawPath;
            while (rel.startsWith("/")) rel = rel.substring(1);

            File target = new File(otaRoot, rel);
            String targetCanonical = target.getCanonicalPath();
            if (!targetCanonical.startsWith(rootCanonical + File.separator) || !target.isFile()) {
                target = new File(otaRoot, "index.html");
                if (!target.isFile()) return null;
            }

            String mime = guessMimeType(target.getName());
            String encoding = (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg"))
                    ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, new FileInputStream(target));
        } catch (Exception e) {
            return null;
        }
    }

    private void emitOtaStatus(String status, String message, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("status", status);
            if (message != null) obj.put("message", message);
            if (error != null) obj.put("error", error);
            String js = "if (window.__onNativeOtaStatus) window.__onNativeOtaStatus(" + obj.toString() + ");";
            runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(js, null);
            });
        } catch (Exception ignored) { }
    }

    public void applyOtaUpdate(String bundleUrl, String expectedSha256, String webVersion) {
        if (bundleUrl == null || !bundleUrl.startsWith("https://deemadison.github.io/OT-Tracker/")) {
            emitOtaStatus("error", null, "URL อัปเดตไม่ได้รับอนุญาต");
            return;
        }
        if (!otaUpdating.compareAndSet(false, true)) return;

        emitOtaStatus("downloading", "กำลังดาวน์โหลดแพ็กเกจอัปเดต...", null);

        new Thread(() -> {
            HttpURLConnection conn = null;
            File zipFile = new File(getCacheDir(), "ota-download.zip");
            File stageDir = new File(getFilesDir(), "web-dist-stage");
            try {
                if (zipFile.exists()) zipFile.delete();
                deleteRecursive(stageDir);

                conn = (HttpURLConnection) new URL(bundleUrl).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(45000);
                conn.setRequestProperty("Cache-Control", "no-cache");

                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new IllegalStateException("เซิร์ฟเวอร์ตอบกลับ HTTP " + code);
                }

                MessageDigest md = MessageDigest.getInstance("SHA-256");
                byte[] buf = new byte[128 * 1024];
                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 128 * 1024);
                     FileOutputStream fos = new FileOutputStream(zipFile)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        md.update(buf, 0, n);
                    }
                    fos.flush();
                }

                emitOtaStatus("verifying", "กำลังตรวจสอบความถูกต้องไฟล์ (SHA-256)...", null);
                byte[] digest = md.digest();
                StringBuilder hex = new StringBuilder(digest.length * 2);
                for (byte b : digest) {
                    hex.append(Character.forDigit((b >> 4) & 0xF, 16));
                    hex.append(Character.forDigit(b & 0xF, 16));
                }
                String actualSha = hex.toString();
                if (expectedSha256 != null && !expectedSha256.trim().isEmpty()
                        && !actualSha.equalsIgnoreCase(expectedSha256.trim())) {
                    throw new SecurityException("ตรวจสอบ SHA-256 ไม่ผ่าน กรุณาลองใหม่อีกครั้ง");
                }

                emitOtaStatus("extracting", "กำลังแตกไฟล์และสลับเวอร์ชัน...", null);
                if (!stageDir.mkdirs() && !stageDir.isDirectory()) {
                    throw new IllegalStateException("สร้างโฟลเดอร์ชั่วคราวไม่สำเร็จ");
                }
                String stageCanonical = stageDir.getCanonicalPath();

                try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
                    ZipEntry entry;
                    while ((entry = zis.getNextEntry()) != null) {
                        if (entry.isDirectory()) {
                            zis.closeEntry();
                            continue;
                        }
                        File outFile = new File(stageDir, entry.getName());
                        String outCanonical = outFile.getCanonicalPath();
                        if (!outCanonical.startsWith(stageCanonical + File.separator)) {
                            throw new SecurityException("ตรวจพบไฟล์ที่ไม่ปลอดภัยในแพ็กเกจอัปเดต");
                        }
                        File parent = outFile.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();
                        try (FileOutputStream fos = new FileOutputStream(outFile)) {
                            int n;
                            while ((n = zis.read(buf)) != -1) fos.write(buf, 0, n);
                        }
                        zis.closeEntry();
                    }
                }
                zipFile.delete();

                if (!new File(stageDir, "index.html").isFile()) {
                    throw new IllegalStateException("แพ็กเกจอัปเดตไม่สมบูรณ์ (ไม่พบ index.html)");
                }

                // Atomic swap with previous version kept for auto-rollback
                File otaDir = otaDistDir();
                File prevDir = otaPrevDir();
                deleteRecursive(prevDir);
                if (otaDir.exists()) otaDir.renameTo(prevDir);
                if (!stageDir.renameTo(otaDir)) {
                    if (prevDir.exists()) prevDir.renameTo(otaDir);
                    throw new IllegalStateException("สลับโฟลเดอร์เวอร์ชันใหม่ไม่สำเร็จ");
                }

                try (FileOutputStream fos = new FileOutputStream(otaPendingMarker())) {
                    fos.write("0".getBytes(StandardCharsets.UTF_8));
                } catch (Exception ignored) { }

                usingOtaBundle = true;
                emitOtaStatus("reloading", "อัปเดตเป็น v" + (webVersion != null ? webVersion : "") + " เรียบร้อย! กำลังรีโหลด...", null);
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.postDelayed(() -> {
                            webView.clearCache(true);
                            webView.loadUrl("https://appassets.androidplatform.net/index.html");
                        }, 450);
                    }
                });
            } catch (Throwable e) {
                deleteRecursive(stageDir);
                if (zipFile.exists()) zipFile.delete();
                emitOtaStatus("error", null, e.getMessage() != null ? e.getMessage() : "อัปเดตไม่สำเร็จ");
            } finally {
                if (conn != null) conn.disconnect();
                otaUpdating.set(false);
            }
        }).start();
    }

    // =========================================================================
    // Native Google OAuth Loopback Server (Port 42815)
    // =========================================================================
    private ServerSocket oAuthServerSocket = null;
    private Thread oAuthServerThread = null;
    private volatile boolean isListeningAuth = false;

    public synchronized void stopLocalOAuthServer() {
        isListeningAuth = false;
        if (oAuthServerSocket != null) {
            try {
                oAuthServerSocket.close();
            } catch (Exception ignored) {}
            oAuthServerSocket = null;
        }
        if (oAuthServerThread != null) {
            oAuthServerThread.interrupt();
            oAuthServerThread = null;
        }
    }

    public synchronized void startLocalOAuthServer(String clientId) {
        stopLocalOAuthServer();
        isListeningAuth = true;

        oAuthServerThread = new Thread(() -> {
            try {
                oAuthServerSocket = new ServerSocket();
                oAuthServerSocket.setReuseAddress(true);
                oAuthServerSocket.bind(new InetSocketAddress("127.0.0.1", 42815));
                Log.d(TAG, "OAuth local server listening on 127.0.0.1:42815");

                // Launch system browser (Chrome/default browser)
                String scope = "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
                String authUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=" + Uri.encode(clientId)
                        + "&redirect_uri=" + Uri.encode("http://127.0.0.1:42815")
                        + "&response_type=token"
                        + "&scope=" + Uri.encode(scope);

                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(authUrl));
                browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(browserIntent);

                while (isListeningAuth && oAuthServerSocket != null && !oAuthServerSocket.isClosed()) {
                    Socket clientSocket = oAuthServerSocket.accept();
                    new Thread(() -> handleOAuthClient(clientSocket)).start();
                }
            } catch (Exception e) {
                if (isListeningAuth) {
                    Log.e(TAG, "OAuth server exception: " + e.getMessage(), e);
                }
            }
        });
        oAuthServerThread.start();
    }

    private void handleOAuthClient(Socket clientSocket) {
        try {
            BufferedReader reader = new BufferedReader(new InputStreamReader(clientSocket.getInputStream(), StandardCharsets.UTF_8));
            String line = reader.readLine();
            if (line == null) {
                clientSocket.close();
                return;
            }

            Log.d(TAG, "OAuth request: " + line);

            if (line.contains("/token?") || line.contains("access_token=")) {
                String token = null;
                int tokenIdx = line.indexOf("access_token=");
                if (tokenIdx != -1) {
                    String after = line.substring(tokenIdx + "access_token=".length());
                    int endIdx = after.indexOf('&');
                    int spaceIdx = after.indexOf(' ');
                    int cutIdx = -1;
                    if (endIdx != -1 && spaceIdx != -1) {
                        cutIdx = Math.min(endIdx, spaceIdx);
                    } else if (endIdx != -1) {
                        cutIdx = endIdx;
                    } else if (spaceIdx != -1) {
                        cutIdx = spaceIdx;
                    }
                    token = (cutIdx != -1) ? after.substring(0, cutIdx) : after;
                }

                OutputStream out = clientSocket.getOutputStream();
                String resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\nOK";
                out.write(resp.getBytes(StandardCharsets.UTF_8));
                out.flush();
                clientSocket.close();

                if (token != null && !token.isEmpty()) {
                    final String finalToken = token;
                    runOnUiThread(() -> {
                        if (webView != null) {
                            webView.evaluateJavascript("if (window.__onGoogleDriveAuthSuccess) window.__onGoogleDriveAuthSuccess('" + finalToken + "');", null);
                        }
                        try {
                            Intent bringBack = new Intent(MainActivity.this, MainActivity.class);
                            bringBack.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                            startActivity(bringBack);
                        } catch (Exception ignored) {}
                    });
                    stopLocalOAuthServer();
                }
            } else {
                String html = "<!DOCTYPE html>"
                        + "<html><head><meta charset='utf-8'><title>เชื่อมต่อสำเร็จ</title>"
                        + "<meta name='viewport' content='width=device-width, initial-scale=1'>"
                        + "<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;color:#1e293b;}"
                        + ".card{background:white;padding:32px 24px;border-radius:20px;box-shadow:0 10px 25px rgba(0,0,0,0.06);text-align:center;max-width:360px;margin:16px;border:1px solid #e2e8f0;}"
                        + "h2{color:#16a34a;margin:12px 0 8px;font-size:18px;}p{font-size:13px;color:#64748b;margin:0 0 16px;line-height:1.6;}"
                        + ".badge{display:inline-block;padding:4px 12px;background:#dcfce7;color:#15803d;border-radius:30px;font-weight:bold;font-size:11px;}"
                        + ".btn{display:inline-block;background:#b31b27;color:white;padding:10px 20px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:13px;}"
                        + "</style></head><body>"
                        + "<div class='card'>"
                        + "<div class='badge'>OT Tracker</div>"
                        + "<h2>✅ เชื่อมต่อ Google Drive สำเร็จ!</h2>"
                        + "<p>ระบบกำลังซิงค์ข้อมูลกลับไปยังแอป OT Tracker บนมือถือของคุณ...<br>คุณสามารถสลับกลับไปที่แอปได้ทันทีครับ</p>"
                        + "<a href='#' onclick='window.close();' class='btn'>ปิดหน้านี้</a>"
                        + "</div>"
                        + "<script>"
                        + "const hash = window.location.hash.substring(1);"
                        + "if (hash) {"
                        + "  fetch('/token?' + hash).then(() => setTimeout(() => window.close(), 1200));"
                        + "} else {"
                        + "  const params = new URLSearchParams(window.location.search);"
                        + "  if (params.get('access_token')) {"
                        + "    fetch('/token?' + params.toString()).then(() => setTimeout(() => window.close(), 1200));"
                        + "  }"
                        + "}"
                        + "</script></body></html>";

                byte[] htmlBytes = html.getBytes(StandardCharsets.UTF_8);
                OutputStream out = clientSocket.getOutputStream();
                String header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: "
                        + htmlBytes.length + "\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
                out.write(header.getBytes(StandardCharsets.UTF_8));
                out.write(htmlBytes);
                out.flush();
                clientSocket.close();
            }
        } catch (Exception e) {
            Log.e(TAG, "Error handling OAuth client: " + e.getMessage());
            try {
                clientSocket.close();
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onDestroy() {
        stopLocalOAuthServer();
        super.onDestroy();
    }
}
