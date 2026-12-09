<script setup>
import { ref, computed, onMounted } from 'vue';
import { RefreshCw, Download, X, Sparkles, CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-vue-next';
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

async function runCheck(silent = true) {
  if (checking.value) return;
  checking.value = true;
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
      bannerDismissed.value = false;
      if (res.forceUpdate || !silent) {
        showModal.value = true;
      }
    } else if (!silent) {
      toast.success(`คุณใช้งาน OT Tracker เวอร์ชันล่าสุดแล้ว (v${APP_VERSION})`);
    }
  } finally {
    checking.value = false;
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
  setTimeout(() => runCheck(true), 2500);
});
</script>

<template>
  <!-- Top Update Notification Banner -->
  <div
    v-if="hasUpdate && !bannerDismissed"
    class="bg-primary text-white px-4 py-2.5 text-xs sm:text-sm font-thai shadow-sm"
  >
    <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center space-x-2 min-w-0">
        <Sparkles class="w-4 h-4 shrink-0" />
        <span class="font-semibold truncate">
          มี OT Tracker เวอร์ชันใหม่ v{{ activeManifest?.webVersion }}
          <span v-if="activeManifest?.size" class="opacity-85 font-normal">({{ formatBytes(activeManifest.size) }})</span>
        </span>
      </div>
      <div class="flex items-center space-x-2 shrink-0">
        <button
          type="button"
          @click="openWhatsNew"
          class="px-3 py-1 rounded-lg bg-white text-primary font-bold text-xs hover:bg-red-50 transition-colors"
        >
          ดูรายละเอียด / อัปเดต
        </button>
        <button
          v-if="!updateState?.forceUpdate"
          type="button"
          @click="bannerDismissed = true"
          class="p-1 rounded-lg hover:bg-white/15 transition-colors"
          aria-label="ปิดแถบแจ้งอัปเดต"
        >
          <X class="w-4 h-4" />
        </button>
      </div>
    </div>
  </div>

  <!-- What's New & OTA Update Modal -->
  <div
    v-if="showModal"
    class="fixed inset-0 z-[80] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 font-thai"
  >
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
      <div class="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div class="flex items-center space-x-2">
          <Download v-if="hasUpdate" class="w-5 h-5 text-primary" />
          <CheckCircle2 v-else class="w-5 h-5 text-emerald-600" />
          <h3 class="font-bold text-base text-slate-900 dark:text-white">
            {{ hasUpdate ? `อัปเดตใหม่ OT Tracker v${activeManifest?.webVersion}` : `มีอะไรใหม่ใน v${APP_VERSION}` }}
          </h3>
        </div>
        <button
          v-if="!updating && !updateState?.forceUpdate"
          type="button"
          @click="showModal = false"
          class="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="p-5 space-y-4">
        <!-- Version Badge -->
        <div class="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <span>
            {{ hasUpdate ? `v${APP_VERSION} → v${activeManifest?.webVersion}` : `เวอร์ชันปัจจุบัน v${APP_VERSION}` }}
          </span>
          <span class="text-slate-500 dark:text-slate-400">
            {{ shellInfo.label }}
            <template v-if="hasUpdate && activeManifest?.size"> • {{ formatBytes(activeManifest.size) }}</template>
          </span>
        </div>

        <!-- Release Notes List (supports multi-version history when user skipped releases) -->
        <div class="max-h-64 overflow-y-auto pr-1 space-y-2.5">
          <p class="text-xs font-bold text-slate-600 dark:text-slate-300">
            {{ hasUpdate ? (displaySections.length > 1 ? `สรุปการเปลี่ยนแปลงทั้งหมด (${displaySections.length} เวอร์ชันที่ข้ามมา):` : 'มีอะไรใหม่ในการอัปเดตครั้งนี้:') : 'ประวัติการอัปเดตล่าสุด:' }}
          </p>
          <div
            v-for="(sec, sIdx) in displaySections"
            :key="sec.version || sIdx"
            class="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 rounded-xl p-3.5 space-y-1.5"
          >
            <div v-if="displaySections.length > 1 || sec.date" class="flex items-center justify-between text-[11px] font-bold text-primary dark:text-red-400">
              <span>v{{ sec.version }}</span>
              <span v-if="sec.date" class="text-slate-400 font-normal">{{ sec.date }}</span>
            </div>
            <ul class="space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-200 list-disc pl-5">
              <li v-for="(item, idx) in sec.changes" :key="idx" class="leading-relaxed">
                {{ item }}
              </li>
            </ul>
          </div>
        </div>

        <!-- Shell Upgrade Warning -->
        <div
          v-if="hasUpdate && needsShellUpgrade"
          class="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-start space-x-2"
        >
          <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5" />
          <span>เวอร์ชันนี้มีการอัปเกรดโครงสร้างโปรแกรมหลัก กรุณาดาวน์โหลดตัวติดตั้งเวอร์ชันใหม่ (ข้อมูลเดิมของคุณจะไม่สูญหาย)</span>
        </div>

        <!-- Updating Progress -->
        <div
          v-if="updating"
          class="p-3 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 text-xs text-blue-700 dark:text-blue-200 flex items-center space-x-2.5"
        >
          <RefreshCw class="w-4 h-4 animate-spin shrink-0" />
          <span class="font-medium">{{ progressMsg || 'กำลังอัปเดต...' }}</span>
        </div>

        <!-- Error Message -->
        <div
          v-if="updateError"
          class="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300"
        >
          {{ updateError }}
        </div>

        <!-- Actions -->
        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            v-if="!updating && !updateState?.forceUpdate"
            type="button"
            @click="showModal = false"
            class="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            ปิด
          </button>

          <button
            v-if="hasUpdate && needsShellUpgrade"
            type="button"
            @click="openExternalReleases"
            class="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-red-800 flex items-center space-x-1.5"
          >
            <ExternalLink class="w-3.5 h-3.5" />
            <span>ดาวน์โหลดตัวติดตั้งใหม่</span>
          </button>

          <button
            v-else-if="hasUpdate"
            type="button"
            :disabled="updating"
            @click="handleApplyUpdate"
            class="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-red-800 disabled:opacity-50 flex items-center space-x-1.5"
          >
            <Download class="w-3.5 h-3.5" />
            <span>{{ updating ? 'กำลังอัปเดต...' : `อัปเดตเป็น v${activeManifest?.webVersion} เลย` }}</span>
          </button>

          <button
            v-else
            type="button"
            :disabled="checking"
            @click="runCheck(false)"
            class="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-red-800 disabled:opacity-50 flex items-center space-x-1.5"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': checking }" />
            <span>{{ checking ? 'กำลังเช็ก...' : 'เช็กอัปเดตอีกครั้ง' }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
