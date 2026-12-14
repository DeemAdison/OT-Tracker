import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Toast from 'vue-toastification';
import 'vue-toastification/dist/index.css';
import './style.css';
import App from './App.vue';

function safeParseLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function bootstrapTauriOtaRuntime() {
  if (typeof window === 'undefined') return false;
  const host = (window.location.hostname || '').toLowerCase();
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;

  // 1. One-time zero-data-loss migration from legacy http://tauri.localhost to Pure-Rust local OTA server (http://127.0.0.1:<port>)
  if (invoke && host.includes('tauri.localhost')) {
    try {
      const settings = safeParseLocal('ot_tracker_settings', {});
      const presets = safeParseLocal('ot_tracker_presets', []);
      const dailyLogs = safeParseLocal('ot_tracker_daily_logs', []);
      const attendanceScans = safeParseLocal('ot_tracker_attendance', []);
      const customHolidays = safeParseLocal('ot_tracker_custom_holidays', []);
      const tombstones = safeParseLocal('ot_tracker_tombstones', {});
      const lastSaved = localStorage.getItem('ot_tracker_last_local_save') || new Date().toISOString();

      const hasExistingDb =
        (Array.isArray(dailyLogs) && dailyLogs.length > 0) ||
        Boolean(settings && (settings.isConfigured || settings.employeeName)) ||
        (Array.isArray(attendanceScans) && attendanceScans.length > 0);

      const dbJson = hasExistingDb
        ? JSON.stringify({
            settings,
            presets,
            dailyLogs,
            attendanceScans,
            customHolidays,
            tombstones,
            lastSaved,
          })
        : null;

      // Also carry over Google Drive connection, dark mode, and last viewed month
      const kv = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('ot_gdrive_') || k === 'ot_theme' || k === 'ot_last_year' || k === 'ot_last_month')) {
          const val = localStorage.getItem(k);
          if (val !== null) kv[k] = val;
        }
      }
      const kvJson = Object.keys(kv).length > 0 ? JSON.stringify(kv) : null;

      const targetUrl = await invoke('complete_tauri_bootstrap', { dbJson, kvJson });
      if (typeof targetUrl === 'string' && targetUrl.startsWith('http://127.0.0.1:')) {
        window.location.replace(targetUrl);
        return true;
      }
    } catch (err) {
      console.warn('[OT-Tracker Tauri Bootstrap] Falling back to bundled origin:', err);
    }
    return false;
  }

  // 2. On first arrival at http://127.0.0.1:<port>, restore migrated auxiliary keys (Google Drive session, theme, month)
  if ((window.__TAURI_INTERNALS__ || window.__TAURI__) && (host === '127.0.0.1' || host === 'localhost')) {
    try {
      const resp = await fetch('/__tauri_migrate__', { cache: 'no-store' });
      if (resp.ok && (resp.headers.get('content-type') || '').includes('application/json')) {
        const kv = await resp.json();
        if (kv && typeof kv === 'object') {
          for (const [k, v] of Object.entries(kv)) {
            if (typeof v === 'string' && localStorage.getItem(k) === null) {
              localStorage.setItem(k, v);
            }
          }
        }
      }
    } catch {}
  }

  return false;
}

async function startApp() {
  const redirected = await bootstrapTauriOtaRuntime();
  if (redirected) return;

  const app = createApp(App);
  const pinia = createPinia();

  app.config.errorHandler = (err, _instance, info) => {
    console.error('[OT-Tracker Vue Error]', info, err);
  };

  app.use(pinia);
  app.use(Toast, {
    position: 'top-right',
    timeout: 3000,
    closeOnClick: true,
    pauseOnFocusLoss: false,
    pauseOnHover: true,
    draggable: true,
    draggablePercent: 0.6,
    showCloseButtonOnHover: false,
    hideProgressBar: false,
    closeButton: 'button',
    icon: true,
    rtl: false
  });

  app.mount('#app');

  if (typeof window !== 'undefined') {
    window.__OT_APP_MOUNTED__ = true;
    try {
      sessionStorage.removeItem('ot_boot_recovered_v3');
      sessionStorage.removeItem('ot_local_sw_cleaned');
      const url = new URL(window.location.href);
      if (url.searchParams.has('_ota') || url.searchParams.has('_ot_recover')) {
        url.searchParams.delete('_ota');
        url.searchParams.delete('_ot_recover');
        window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
      }
    } catch {}
  }
}

startApp();
