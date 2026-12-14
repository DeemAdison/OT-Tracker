<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import {
  RefreshCw,
  Download,
  X,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  ArrowRight,
  ShieldCheck,
  Check,
} from 'lucide-vue-next';
import { useToast } from 'vue-toastification';
import {
  APP_VERSION,
  CURRENT_RELEASE_NOTES,
  compareSemver,
  detectShellInfo,
  markOtaHealthy,
  checkOtaUpdate,
  applyOtaUpdate,
  formatBytes,
} from '../services/otaUpdater';

const toast = useToast();

const shellInfo = ref({ platform: 'web', label: 'Web', shellVersion: 999, supportsOta: true, activeSource: 'web' });
const updateState = ref(null);
const bannerDismissed = ref(false);
const showModal = ref(false);
const checking = ref(false);
const updating = ref(false);
const progressMsg = ref('');
const updateError = ref('');

const hasUpdate = computed(() => Boolean(updateState.value?.hasUpdate));
const needsShellUpgrade = computed(() => Boolean(updateState.value?.needsShellUpgrade));
const activeManifest = computed(() => updateState.value?.manifest || null);

const displaySections = computed(() => {
  const m = activeManifest.value;
  if (hasUpdate.value && m && Array.isArray(m.history) && m.history.length > 0) {
    const missed = m.history.filter(
      (entry) => entry && entry.version && compareSemver(entry.version, APP_VERSION) > 0 && Array.isArray(entry.changes) && entry.changes.length > 0
    );
    if (missed.length > 0) return missed;
  }
  if (hasUpdate.value && m) {
    const items = Array.isArray(m.changes) && m.changes.length > 0 ? m.changes : (m.notes ? [m.notes] : []);
    if (items.length > 0) return [{ version: m.webVersion, changes: items }];
  }
  if (Array.isArray(CURRENT_RELEASE_NOTES.history) && CURRENT_RELEASE_NOTES.history.length > 0) {
    return CURRENT_RELEASE_NOTES.history.slice(0, 3);
  }
  const fallback = Array.isArray(CURRENT_RELEASE_NOTES.changes) && CURRENT_RELEASE_NOTES.changes.length > 0
    ? CURRENT_RELEASE_NOTES.changes
    : ['ปรับปรุงประสิทธิภาพและความเสถียรของระบบ OT Tracker'];
  return [{ version: APP_VERSION, changes: fallback }];
});

const POPUP_SHOWN_KEY = 'ot_ota_popup_shown_version';
const AUTO_POLL_INTERVAL_MS = 3 * 60 * 1000; // เช็กอัตโนมัติทุก 3 นาทีขณะเปิดแอปค้างไว้
const MIN_AUTO_CHECK_GAP_MS = 30 * 1000; // กันเช็กถี่เกินไปเวลาสลับหน้าต่างไปมา

let lastCheckAt = 0;
let pollTimer = null;
let initTimer = null;

async function runCheck(silent = true) {
  if (checking.value || updating.value) return;
  if (silent) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (Date.now() - lastCheckAt < MIN_AUTO_CHECK_GAP_MS) return;
  }
  checking.value = true;
  lastCheckAt = Date.now();
  updateError.value = '';
  try {
    const res = await checkOtaUpdate();
    shellInfo.value = res.shell || shellInfo.value;
    if (!res.ok) {
      if (!silent) toast.warning(res.error || 'ไม่สามารถเช็กอัปเดตได้ (กรุณาเช็กการเชื่อมต่ออินเทอร์เน็ต)');
      return;
    }
    updateState.value = res;
    if (res.hasUpdate) {
      const latestVer = String(res.manifest?.webVersion || '');
      let alreadyPoppedVer = '';
      try {
        alreadyPoppedVer = sessionStorage.getItem(POPUP_SHOWN_KEY) || '';
      } catch {}

      if (latestVer && alreadyPoppedVer !== latestVer) {
        bannerDismissed.value = false;
      }

      // เด้งเป็น Popup อัตโนมัติทันทีที่พบเวอร์ชันใหม่ (1 ครั้งต่อเวอร์ชันในรอบเปิดแอปนั้น เพื่อไม่ให้รบกวนซ้ำหากผู้ใช้กด "ไว้ทีหลัง")
      if (!silent || res.forceUpdate || (latestVer && alreadyPoppedVer !== latestVer)) {
        showModal.value = true;
        if (latestVer) {
          try {
            sessionStorage.setItem(POPUP_SHOWN_KEY, latestVer);
          } catch {}
        }
      }
    } else if (!silent) {
      toast.success(`คุณใช้งาน OT Tracker เวอร์ชันล่าสุดแล้ว (v${APP_VERSION})`);
    }
  } finally {
    checking.value = false;
  }
}

function handleWindowFocusOrVisible() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  runCheck(true);
}

function handleKeydown(ev) {
  if (ev.key === 'Escape' && showModal.value && !updating.value && !updateState.value?.forceUpdate) {
    showModal.value = false;
  }
}

async function handleApplyUpdate() {
  if (!activeManifest.value || updating.value) return;
  updating.value = true;
  updateError.value = '';
  progressMsg.value = 'กำลังเตรียมการอัปเดต...';
  try {
    await applyOtaUpdate(activeManifest.value, (st) => {
      if (st?.message) progressMsg.value = st.message;
      else if (st?.status === 'downloading') progressMsg.value = 'กำลังดาวน์โหลดไฟล์อัปเดต...';
      else if (st?.status === 'verifying') progressMsg.value = 'กำลังตรวจสอบความถูกต้องไฟล์ (SHA-256)...';
      else if (st?.status === 'extracting') progressMsg.value = 'กำลังแตกไฟล์และสลับเวอร์ชัน...';
      else if (st?.status === 'reloading' || st?.status === 'done') progressMsg.value = 'อัปเดตเสร็จสิ้น! กำลังรีโหลด...';
    });
  } catch (err) {
    updating.value = false;
    updateError.value = err.message || 'อัปเดตไม่สำเร็จ';
    toast.error(updateError.value);
  }
}

function openExternalReleases() {
  const url = activeManifest.value?.releasesPageUrl || 'https://github.com/deemadison/OT-Tracker/releases';
  if (window.Android && typeof window.Android.openExternalUrl === 'function') {
    window.Android.openExternalUrl(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

function openWhatsNew() {
  updateError.value = '';
  showModal.value = true;
}

defineExpose({
  runCheck,
  openWhatsNew,
  shellInfo,
  APP_VERSION,
});

onMounted(async () => {
  shellInfo.value = await detectShellInfo();
  await markOtaHealthy();
  initTimer = setTimeout(() => runCheck(true), 2000);
  pollTimer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      runCheck(true);
    }
  }, AUTO_POLL_INTERVAL_MS);
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleWindowFocusOrVisible);
    window.addEventListener('online', handleWindowFocusOrVisible);
    window.addEventListener('keydown', handleKeydown);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleWindowFocusOrVisible);
  }
});

onUnmounted(() => {
  if (initTimer) clearTimeout(initTimer);
  if (pollTimer) clearInterval(pollTimer);
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleWindowFocusOrVisible);
    window.removeEventListener('online', handleWindowFocusOrVisible);
    window.removeEventListener('keydown', handleKeydown);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleWindowFocusOrVisible);
  }
});
</script>

<template>
  <!-- Top Update Notification Banner (subtle reminder if user clicked 'ไว้ทีหลัง') -->
  <Transition
    enter-active-class="transition duration-300 ease-out"
    enter-from-class="-translate-y-full opacity-0"
    enter-to-class="translate-y-0 opacity-100"
    leave-active-class="transition duration-200 ease-in"
    leave-from-class="translate-y-0 opacity-100"
    leave-to-class="-translate-y-full opacity-0"
  >
    <div
      v-if="hasUpdate && !bannerDismissed"
      class="bg-gradient-to-r from-[#b31b27] via-[#9f1722] to-[#87121c] text-white px-4 py-2.5 text-xs sm:text-sm font-thai shadow-md"
    >
      <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center space-x-2.5 min-w-0">
          <span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-white/15 shrink-0">
            <Sparkles class="w-3.5 h-3.5" />
          </span>
          <span class="font-semibold truncate">
            มีอัปเดตใหม่ OT Tracker v{{ activeManifest?.webVersion }}
            <span v-if="activeManifest?.size" class="opacity-85 font-normal">({{ formatBytes(activeManifest.size) }})</span>
          </span>
        </div>
        <div class="flex items-center space-x-2 shrink-0">
          <button
            type="button"
            @click="openWhatsNew"
            class="px-3.5 py-1 rounded-full bg-white text-[#b31b27] font-bold text-xs shadow-sm hover:bg-red-50 transition-all active:scale-95"
          >
            ดูรายละเอียด / อัปเดต
          </button>
          <button
            v-if="!updateState?.forceUpdate"
            type="button"
            @click="bannerDismissed = true"
            class="p-1 rounded-full hover:bg-white/15 transition-colors"
            aria-label="ปิดแถบแจ้งอัปเดต"
          >
            <X class="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  </Transition>

  <!-- Premium What's New & Real-Time OTA Update Popup Modal -->
  <Transition
    enter-active-class="transition duration-250 ease-out"
    enter-from-class="opacity-0"
    enter-to-class="opacity-100"
    leave-active-class="transition duration-200 ease-in"
    leave-from-class="opacity-100"
    leave-to-class="opacity-0"
  >
    <div
      v-if="showModal"
      class="fixed inset-0 z-[80] bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4 font-thai"
      @click.self="!updating && !updateState?.forceUpdate && (showModal = false)"
    >
      <div
        class="relative bg-white dark:bg-slate-900 rounded-3xl shadow-[0_24px_64px_-12px_rgba(15,23,42,0.45)] border border-slate-200/80 dark:border-slate-700/80 max-w-lg w-full overflow-hidden animate-ota-pop"
      >
        <!-- Hero Header -->
        <div
          :class="[
            'relative px-6 pt-6 pb-5 text-white overflow-hidden',
            hasUpdate
              ? 'bg-gradient-to-br from-[#c41e2c] via-[#b31b27] to-[#7f101a]'
              : 'bg-gradient-to-br from-emerald-600 via-emerald-700 to-teal-800'
          ]"
        >
          <!-- Soft Ambient Glow Orbs -->
          <div class="pointer-events-none absolute -top-12 -right-10 w-44 h-44 rounded-full bg-white/15 blur-2xl"></div>
          <div class="pointer-events-none absolute -bottom-14 -left-10 w-36 h-36 rounded-full bg-black/15 blur-2xl"></div>

          <div class="relative flex items-start justify-between gap-3">
            <div class="flex items-start space-x-3.5 min-w-0">
              <div class="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 backdrop-blur-sm flex items-center justify-center shadow-inner shrink-0">
                <Sparkles v-if="hasUpdate" class="w-6 h-6 text-white" />
                <CheckCircle2 v-else class="w-6 h-6 text-white" />
              </div>
              <div class="min-w-0">
                <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 border border-white/20 text-[11px] font-semibold tracking-wide mb-1.5">
                  <span
                    :class="[
                      'w-1.5 h-1.5 rounded-full',
                      hasUpdate ? 'bg-amber-300 animate-pulse' : 'bg-emerald-300'
                    ]"
                  ></span>
                  <span>{{ hasUpdate ? 'มีเวอร์ชันใหม่พร้อมอัปเดต' : 'ใช้งานเวอร์ชันล่าสุดแล้ว' }}</span>
                </div>
                <h3 class="font-bold text-lg sm:text-xl leading-snug text-white">
                  {{ hasUpdate ? `OT Tracker v${activeManifest?.webVersion}` : `มีอะไรใหม่ใน v${APP_VERSION}` }}
                </h3>
                <p v-if="hasUpdate && activeManifest?.notes" class="text-xs text-white/85 mt-1 leading-relaxed line-clamp-2">
                  {{ activeManifest.notes }}
                </p>
              </div>
            </div>

            <button
              v-if="!updating && !updateState?.forceUpdate"
              type="button"
              @click="showModal = false"
              class="p-1.5 rounded-full bg-white/10 hover:bg-white/25 text-white/90 hover:text-white transition-colors shrink-0"
              aria-label="ปิดหน้าต่าง"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- Body -->
        <div class="p-6 space-y-4">
          <!-- Version Transition Strip -->
          <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70">
            <div class="flex items-center gap-2">
              <span class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs font-semibold text-slate-600 dark:text-slate-300 shadow-sm">
                v{{ APP_VERSION }}
              </span>
              <template v-if="hasUpdate">
                <ArrowRight class="w-4 h-4 text-[#b31b27] dark:text-red-400 shrink-0" />
                <span class="px-2.5 py-1 rounded-lg bg-[#b31b27]/10 dark:bg-red-500/20 border border-[#b31b27]/25 dark:border-red-400/30 font-mono text-xs font-bold text-[#b31b27] dark:text-red-300">
                  v{{ activeManifest?.webVersion }}
                </span>
              </template>
            </div>

            <div class="flex items-center gap-1.5 text-[11px] font-medium text-[#5e6266] dark:text-slate-400">
              <span class="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-700/70 text-slate-700 dark:text-slate-200 font-semibold">
                {{ shellInfo.label }}
              </span>
              <span v-if="hasUpdate && activeManifest?.size" class="font-mono">
                • {{ formatBytes(activeManifest.size) }}
              </span>
            </div>
          </div>

          <!-- Release Notes List -->
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <p class="text-xs font-bold uppercase tracking-wide text-[#5e6266] dark:text-slate-400">
                {{ hasUpdate ? (displaySections.length > 1 ? `สรุปการเปลี่ยนแปลง (${displaySections.length} เวอร์ชัน)` : 'รายละเอียดการปรับปรุง') : 'ประวัติการอัปเดตล่าสุด' }}
              </p>
            </div>

            <div class="max-h-56 overflow-y-auto pr-1 space-y-2.5">
              <div
                v-for="(sec, sIdx) in displaySections"
                :key="sec.version || sIdx"
                class="relative rounded-2xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 p-4 space-y-2.5"
              >
                <div v-if="displaySections.length > 1 || sec.date" class="flex items-center justify-between">
                  <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-[#b31b27]/10 dark:bg-red-500/20 text-[#b31b27] dark:text-red-300 font-mono text-[11px] font-bold">
                    v{{ sec.version }}
                  </span>
                  <span v-if="sec.date" class="text-[11px] text-slate-400 dark:text-slate-500 font-medium">
                    {{ sec.date }}
                  </span>
                </div>
                <ul class="space-y-2">
                  <li
                    v-for="(item, idx) in sec.changes"
                    :key="idx"
                    class="flex items-start gap-2.5 text-xs sm:text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed"
                  >
                    <span class="mt-0.5 w-4 h-4 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                      <Check class="w-2.5 h-2.5 stroke-[3]" />
                    </span>
                    <span>{{ item }}</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <!-- Shell Upgrade Warning -->
          <div
            v-if="hasUpdate && needsShellUpgrade"
            class="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5 leading-relaxed"
          >
            <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span>เวอร์ชันนี้มีการอัปเกรดโครงสร้างโปรแกรมหลัก กรุณาดาวน์โหลดตัวติดตั้งเวอร์ชันใหม่ (ข้อมูลเดิมของคุณจะไม่สูญหาย)</span>
          </div>

          <!-- Updating Progress -->
          <div
            v-if="updating"
            class="p-3.5 rounded-2xl bg-red-50/70 dark:bg-red-950/30 border border-red-200/80 dark:border-red-900/60 space-y-2"
          >
            <div class="flex items-center gap-2.5 text-xs text-[#b31b27] dark:text-red-300 font-semibold">
              <RefreshCw class="w-4 h-4 animate-spin shrink-0" />
              <span>{{ progressMsg || 'กำลังติดตั้งอัปเดต...' }}</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-red-200/70 dark:bg-red-950 overflow-hidden">
              <div class="h-full w-2/3 rounded-full bg-gradient-to-r from-[#b31b27] to-rose-500 animate-pulse"></div>
            </div>
          </div>

          <!-- Error Message -->
          <div
            v-if="updateError"
            class="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
          >
            <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5" />
            <span>{{ updateError }}</span>
          </div>

          <!-- Security & Data Preservation Note -->
          <div
            v-if="hasUpdate && !updating"
            class="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900/50 text-[11px] text-emerald-800 dark:text-emerald-300"
          >
            <ShieldCheck class="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>ตรวจความถูกต้องด้วย SHA-256 อัตโนมัติ • ข้อมูล OT และ Google Drive เดิมอยู่ครบ 100%</span>
          </div>

          <!-- Footer Actions -->
          <div class="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              v-if="!updating && !updateState?.forceUpdate"
              type="button"
              @click="showModal = false"
              class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-[#5e6266] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {{ hasUpdate ? 'ไว้ทีหลัง' : 'ปิดหน้าต่าง' }}
            </button>

            <button
              v-if="hasUpdate && needsShellUpgrade"
              type="button"
              @click="openExternalReleases"
              class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#b31b27] to-[#961520] hover:from-[#9e1621] hover:to-[#7e111a] text-white text-xs sm:text-sm font-bold shadow-lg shadow-red-900/20 flex items-center gap-2 transition-all active:scale-[0.98]"
            >
              <ExternalLink class="w-4 h-4" />
              <span>ดาวน์โหลดตัวติดตั้งใหม่</span>
            </button>

            <button
              v-else-if="hasUpdate"
              type="button"
              :disabled="updating"
              @click="handleApplyUpdate"
              class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#b31b27] to-[#961520] hover:from-[#9e1621] hover:to-[#7e111a] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-lg shadow-red-900/20 flex items-center gap-2 transition-all active:scale-[0.98]"
            >
              <Download v-if="!updating" class="w-4 h-4" />
              <RefreshCw v-else class="w-4 h-4 animate-spin" />
              <span>{{ updating ? 'กำลังอัปเดต...' : `อัปเดตเป็น v${activeManifest?.webVersion} เลย` }}</span>
            </button>

            <button
              v-else
              type="button"
              :disabled="checking"
              @click="runCheck(false)"
              class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#b31b27] to-[#961520] hover:from-[#9e1621] hover:to-[#7e111a] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-lg shadow-red-900/20 flex items-center gap-2 transition-all active:scale-[0.98]"
            >
              <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': checking }" />
              <span>{{ checking ? 'กำลังเช็ก...' : 'เช็กอัปเดตอีกครั้ง' }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
@keyframes otaPopIn {
  0% {
    opacity: 0;
    transform: translateY(10px) scale(0.96);
  }
  100% {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.animate-ota-pop {
  animation: otaPopIn 0.24s cubic-bezier(0.16, 1, 0.3, 1);
}
</style>
