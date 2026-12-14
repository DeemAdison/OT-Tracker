import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Toast from 'vue-toastification';
import 'vue-toastification/dist/index.css';
import './style.css';
import App from './App.vue';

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
