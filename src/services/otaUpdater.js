import pkg from '../../package.json';
import localReleaseNotes from '../../release-notes.json';

export const APP_VERSION = String(pkg.version || '2.0.0');
export const CURRENT_RELEASE_NOTES = localReleaseNotes || { version: APP_VERSION, notes: '', changes: [] };
export const DEFAULT_MANIFEST_URL = 'https://deemadison.github.io/OT-Tracker/ota/manifest.json';

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

let cachedShellInfo = null;

export function resetShellInfoCache() {
  cachedShellInfo = null;
}

export async function detectShellInfo() {
  if (cachedShellInfo) return cachedShellInfo;

  // 1. macOS Native Shell (Objective-C WKWebView)
  if (window.webkit?.messageHandlers?.nativeApplyOtaUpdate) {
    const injected = window.__OT_SHELL_INFO__ || {};
    cachedShellInfo = {
      platform: 'macos',
      label: 'macOS App',
      shellVersion: Number(injected.shellVersion || 2),
      activeSource: injected.activeSource || 'bundled',
      supportsOta: true,
    };
    return cachedShellInfo;
  }

  // Legacy macOS Shell (v1 without OTA handler)
  if (window.webkit?.messageHandlers?.nativeSaveDatabase) {
    cachedShellInfo = {
      platform: 'macos',
      label: 'macOS App (รุ่นเก่า)',
      shellVersion: 1,
      activeSource: 'bundled',
      supportsOta: false,
    };
    return cachedShellInfo;
  }

  // 2. Android Native Shell (WebAppInterface)
  if (window.Android) {
    if (typeof window.Android.getShellInfo === 'function') {
      try {
        const info = JSON.parse(window.Android.getShellInfo() || '{}');
        cachedShellInfo = {
          platform: 'android',
          label: 'Android App',
          shellVersion: Number(info.shellVersion || 2),
          activeSource: info.activeSource || 'bundled',
          supportsOta: typeof window.Android.applyOtaUpdate === 'function',
        };
        return cachedShellInfo;
      } catch {}
    }
    cachedShellInfo = {
      platform: 'android',
      label: 'Android App (รุ่นเก่า)',
      shellVersion: 1,
      activeSource: 'bundled',
      supportsOta: false,
    };
    return cachedShellInfo;
  }

  // 3. Tauri Native Desktop App (Windows/macOS .exe/.msi)
  const host = (window.location.hostname || '').toLowerCase();
  const isTauri = Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__ || host.includes('tauri.localhost'));
  if (isTauri) {
    // Tauri v2.0.6+ runs a Pure-Rust local OTA server on 127.0.0.1:<port> exposing /__ota__/info
    if (host === '127.0.0.1' || host === 'localhost') {
      try {
        const res = await fetch('/__ota__/info', { cache: 'no-store' });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && ct.includes('application/json')) {
          const info = await res.json();
          const hasLocalGoogleAuth = Boolean(info.hasLocalGoogleAuth);
          window.__OT_TAURI_LOCAL_AUTH__ = hasLocalGoogleAuth;
          cachedShellInfo = {
            platform: 'tauri',
            label: info.label || 'Windows App (Tauri)',
            shellVersion: Number(info.shellVersion || 2),
            activeSource: info.activeSource || 'bundled',
            supportsOta: true,
            hasLocalGoogleAuth,
          };
          return cachedShellInfo;
        }
      } catch {}
    }
    cachedShellInfo = {
      platform: 'tauri',
      label: 'Windows App (Tauri รุ่นเก่า)',
      shellVersion: 1,
      activeSource: 'bundled',
      supportsOta: false,
    };
    return cachedShellInfo;
  }

  // 4. Windows Local PowerShell Server (http://127.0.0.1:<port>/__ota__/info)
  if (host === '127.0.0.1' || host === 'localhost') {
    try {
      const res = await fetch('/__ota__/info', { cache: 'no-store' });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && ct.includes('application/json')) {
        const info = await res.json();
        cachedShellInfo = {
          platform: 'windows',
          label: 'Windows App',
          shellVersion: Number(info.shellVersion || 2),
          activeSource: info.activeSource || 'bundled',
          supportsOta: true,
        };
        return cachedShellInfo;
      }
    } catch {}

    // If running on non-Vite local port (e.g. legacy Windows App v1 on 53123 without /__ota__/info),
    // do NOT fall through to 'web' (which would just reload the old bundled files without updating!)
    const port = String(window.location.port || '');
    const isViteDev = port === '3000' || port === '5173' || port === '4173';
    if (!isViteDev) {
      cachedShellInfo = {
        platform: 'windows',
        label: 'Windows App (รุ่นเก่า)',
        shellVersion: 1,
        activeSource: 'bundled',
        supportsOta: false,
      };
      return cachedShellInfo;
    }
  }

  // 5. Web / PWA (GitHub Pages or Browser)
  cachedShellInfo = {
    platform: 'web',
    label: 'Web / PWA',
    shellVersion: 999,
    activeSource: 'web',
    supportsOta: true,
  };
  return cachedShellInfo;
}

export async function markOtaHealthy() {
  try {
    const shell = await detectShellInfo();
    if (shell.platform === 'macos' && window.webkit?.messageHandlers?.nativeOtaHealthy) {
      window.webkit.messageHandlers.nativeOtaHealthy.postMessage({ version: APP_VERSION });
    } else if (shell.platform === 'android' && typeof window.Android?.markOtaHealthy === 'function') {
      window.Android.markOtaHealthy(APP_VERSION);
    } else if ((shell.platform === 'windows' || shell.platform === 'tauri') && shell.supportsOta) {
      fetch('/__ota__/healthy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: APP_VERSION }),
      }).catch(() => {});
    }
  } catch {}
}

export async function checkOtaUpdate() {
  const shell = await detectShellInfo();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${DEFAULT_MANIFEST_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const manifest = await resp.json();
    if (!manifest || !manifest.webVersion) throw new Error('รูปแบบไฟล์ manifest ไม่ถูกต้อง');

    const hasUpdate = compareSemver(manifest.webVersion, APP_VERSION) > 0;
    const minShell = Number(manifest.minShellVersion || 1);
    const needsShellUpgrade = shell.platform !== 'web' && (!shell.supportsOta || shell.shellVersion < minShell);

    return {
      ok: true,
      shell,
      currentVersion: APP_VERSION,
      manifest,
      hasUpdate,
      needsShellUpgrade,
      forceUpdate: Boolean(hasUpdate && manifest.forceUpdate),
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      shell,
      currentVersion: APP_VERSION,
      error: err.name === 'AbortError' ? 'หมดเวลาเชื่อมต่อเซิร์ฟเวอร์อัปเดต' : (err.message || 'ไม่สามารถเช็กอัปเดตได้'),
    };
  }
}

export async function applyOtaUpdate(manifest, onProgress = () => {}) {
  const shell = await detectShellInfo();
  if (!manifest || !manifest.bundleUrl) {
    throw new Error('ไม่พบลิงก์ไฟล์อัปเดต');
  }

  // Case A: Web / PWA -> unregister SW, clear all caches, punch through HTTP max-age=600 cache & reload fresh
  if (shell.platform === 'web') {
    onProgress({ status: 'downloading', message: 'กำลังล้างแคชและดึงเวอร์ชันล่าสุด...' });
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
    }
    if ('caches' in window) {
      const keys = await caches.keys().catch(() => []);
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
    }
    const ts = String(Date.now());
    let targetUrl = window.location.href;
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('_ota', ts);
      targetUrl = u.toString();
      // Force Edge/Chrome to bypass GitHub Pages 10-minute HTTP cache before navigation
      await fetch(targetUrl, { cache: 'no-store' }).catch(() => {});
    } catch {}
    onProgress({ status: 'reloading', message: 'กำลังโหลดเวอร์ชันใหม่...' });
    setTimeout(() => {
      try {
        window.location.replace(targetUrl);
      } catch {
        window.location.reload();
      }
    }, 350);
    return { ok: true };
  }

  // Case B: Windows Local Server (PowerShell or Pure-Rust Tauri /__ota__/apply)
  if ((shell.platform === 'windows' || shell.platform === 'tauri') && shell.supportsOta) {
    onProgress({ status: 'downloading', message: 'กำลังดาวน์โหลดและตรวจ SHA-256...' });
    const res = await fetch('/__ota__/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bundleUrl: manifest.bundleUrl,
        sha256: manifest.sha256 || '',
        webVersion: manifest.webVersion || '',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `อัปเดตไม่สำเร็จ (HTTP ${res.status})`);
    }
    onProgress({ status: 'reloading', message: 'กำลังล้างแคชเก่าและรีโหลดโปรแกรม...' });
    // Clear any legacy SW/Cache Storage on 127.0.0.1 so Edge loads the new hashed assets cleanly
    if ('caches' in window) {
      const keys = await caches.keys().catch(() => []);
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
    }
    setTimeout(() => {
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('_ota', String(Date.now()));
        window.location.replace(u.toString());
      } catch {
        window.location.reload();
      }
    }, 450);
    return { ok: true };
  }

  // Case C: macOS Native WKWebView / Android Native WebView
  return new Promise((resolve, reject) => {
    window.__onNativeOtaStatus = (payload) => {
      if (!payload) return;
      onProgress(payload);
      if (payload.status === 'done' || payload.status === 'reloading') {
        resolve({ ok: true });
      } else if (payload.status === 'error') {
        reject(new Error(payload.error || 'ติดตั้งอัปเดตไม่สำเร็จ'));
      }
    };

    if (shell.platform === 'macos' && window.webkit?.messageHandlers?.nativeApplyOtaUpdate) {
      onProgress({ status: 'downloading', message: 'กำลังดาวน์โหลดแพ็กเกจอัปเดต...' });
      window.webkit.messageHandlers.nativeApplyOtaUpdate.postMessage({
        bundleUrl: manifest.bundleUrl,
        sha256: manifest.sha256 || '',
        webVersion: manifest.webVersion || '',
      });
      return;
    }

    if (shell.platform === 'android' && typeof window.Android?.applyOtaUpdate === 'function') {
      onProgress({ status: 'downloading', message: 'กำลังดาวน์โหลดแพ็กเกจอัปเดต...' });
      window.Android.applyOtaUpdate(
        manifest.bundleUrl,
        manifest.sha256 || '',
        manifest.webVersion || ''
      );
      return;
    }

    reject(new Error('แพลตฟอร์มรุ่นนี้ยังไม่รองรับ OTA กรุณาติดตั้งเวอร์ชันใหม่'));
  });
}
