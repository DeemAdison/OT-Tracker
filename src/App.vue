<script setup>
import { ref, computed, onMounted } from 'vue';
import { Loader2, Cloud } from 'lucide-vue-next';
import { useOtStore } from './stores/otStore';
import LoginView from './components/LoginView.vue';
import Navbar from './components/Navbar.vue';
import CalendarView from './components/CalendarView.vue';
import DailyLogModal from './components/DailyLogModal.vue';
import ReconciliationModal from './components/ReconciliationModal.vue';
import UploadPdfModal from './components/UploadPdfModal.vue';
import InitialSetupModal from './components/InitialSetupModal.vue';
import SettingsModal from './components/SettingsModal.vue';
import PrintPreviewModal from './components/PrintPreviewModal.vue';
import OtaUpdateModal from './components/OtaUpdateModal.vue';
import { APP_VERSION, markOtaHealthy } from './services/otaUpdater';

const store = useOtStore();
const otaRef = ref(null);

// Modal States
const showDailyModal = ref(false);
const selectedDay = ref(1);
const showReconcileModal = ref(false);
const showUploadModal = ref(false);
const showSettingsModal = ref(false);
const settingsInitialTab = ref('profile');
const showPrintPreviewModal = ref(false);

const hasOpenModal = computed(() =>
  showDailyModal.value ||
  showReconcileModal.value ||
  showUploadModal.value ||
  showSettingsModal.value ||
  showPrintPreviewModal.value ||
  (store.isAuthenticated && store.isFirstRun)
);

function handleOpenSettings(tab = 'profile') {
  settingsInitialTab.value = typeof tab === 'string' ? tab : 'profile';
  showSettingsModal.value = true;
}

function handleSelectDay(day) {
  selectedDay.value = day;
  showDailyModal.value = true;
}

function handleEditFromReconcile(day) {
  showReconcileModal.value = false;
  selectedDay.value = day;
  showDailyModal.value = true;
}

function handlePdfUploaded() {
  showUploadModal.value = false;
  // Automatically open reconciliation modal after PDF upload
  showReconcileModal.value = true;
}

onMounted(async () => {
  await store.init();
  // Report healthy immediately once app mounts (even on PIN screen) so OTA auto-rollback clears right after reload
  markOtaHealthy();
});

</script>

<template>
  <!-- Login / Lock Screen -->
  <LoginView v-if="!store.isAuthenticated" />

  <!-- Main Authenticated App Dashboard -->
  <div v-else class="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col font-thai text-slate-800 dark:text-slate-100 transition-colors">
    <!-- OTA Auto-Update Banner & What's New Modal -->
    <OtaUpdateModal ref="otaRef" />

    <!-- Top Navigation -->
    <Navbar 
      @open-upload="showUploadModal = true"
      @open-reconcile="showReconcileModal = true"
      @open-export="showPrintPreviewModal = true"
      @open-settings="handleOpenSettings"
      @open-preview="showPrintPreviewModal = true"
    />

    <!-- Main Content Area -->
    <main class="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
      
      <div v-if="store.isLoading && !store.initialized" class="text-center py-20">
        <p class="text-sm font-semibold text-slate-500 dark:text-slate-400">กำลังโหลดระบบฐานข้อมูล...</p>
      </div>

      <div v-else>
        <!-- Calendar View -->
        <CalendarView 
          :has-open-modal="hasOpenModal"
          @select-day="handleSelectDay"
          @open-reconcile="showReconcileModal = true"
        />
      </div>

    </main>

    <!-- Footer -->
    <footer class="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 py-4 px-4 text-center text-xs text-secondary dark:text-slate-400">
      <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <span>ระบบบันทึกและคำนวณเงิน OT (Personal OT Tracker) • {{ store.settings.department || 'บันทึกเวลาทำงานล่วงเวลาส่วนบุคคล' }}</span>
        <span class="hidden sm:inline">•</span>
        <span class="font-mono font-semibold text-slate-600 dark:text-slate-300">
          v{{ APP_VERSION }} ({{ otaRef?.shellInfo?.label || 'App' }})
        </span>
        <button
          type="button"
          @click="otaRef?.runCheck(false)"
          class="underline text-primary hover:text-red-800 font-semibold ml-1"
        >
          เช็กอัปเดต
        </button>
        <button
          type="button"
          @click="otaRef?.openWhatsNew()"
          class="underline text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 ml-1"
        >
          มีอะไรใหม่
        </button>
      </div>
    </footer>

    <!-- Modals -->
    <InitialSetupModal 
      :show="store.isAuthenticated && store.isFirstRun"
      @completed="store.loadCurrentMonthData()"
    />

    <DailyLogModal 
      :show="showDailyModal"
      :day="selectedDay"
      @close="showDailyModal = false"
      @next-day="(next) => { selectedDay = next; }"
    />

    <ReconciliationModal 
      :show="showReconcileModal"
      @close="showReconcileModal = false"
      @edit-day="handleEditFromReconcile"
      @open-upload="showReconcileModal = false; showUploadModal = true"
      @open-preview="showReconcileModal = false; showPrintPreviewModal = true"
    />

    <UploadPdfModal 
      :show="showUploadModal"
      @close="showUploadModal = false"
      @uploaded="handlePdfUploaded"
    />

    <!-- Unified Document Center (Preview, Print & Export) -->
    <PrintPreviewModal 
      :show="showPrintPreviewModal"
      @close="showPrintPreviewModal = false"
      @open-reconcile="showPrintPreviewModal = false; showReconcileModal = true"
      @open-settings="showPrintPreviewModal = false; handleOpenSettings('profile')"
    />

    <SettingsModal 
      :show="showSettingsModal"
      :initial-tab="settingsInitialTab"
      @close="showSettingsModal = false"
    />

    <!-- Subtle Floating Sync Pill during background / manual sync on dashboard -->
    <div
      v-if="store.cloudSync.isSyncing && store.cloudSync.syncStage && !store.cloudSync.showLoadingOverlay && !(store.isAuthenticated && store.isFirstRun)"
      class="fixed bottom-4 right-4 z-40 px-3.5 py-2 rounded-xl bg-slate-900/90 dark:bg-slate-800/95 text-white text-xs font-semibold shadow-lg border border-slate-700 flex items-center space-x-2"
    >
      <Loader2 class="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
      <span>{{ store.cloudSync.syncStage }}</span>
    </div>

  </div>

  <!-- Global Google Drive Loading Overlay (covers both LoginView redirect return and Main Dashboard) -->
  <div
    v-if="store.cloudSync.showLoadingOverlay && !(store.isAuthenticated && store.isFirstRun)"
    class="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 font-thai"
  >
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl px-7 py-6 max-w-sm w-full text-center space-y-3">
      <div class="relative inline-flex items-center justify-center">
        <div class="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center">
          <Cloud class="w-7 h-7 text-emerald-600 dark:text-emerald-400" />
        </div>
        <Loader2 class="w-5 h-5 text-primary animate-spin absolute -bottom-1 -right-1 bg-white dark:bg-slate-900 rounded-full p-0.5 shadow" />
      </div>
      <div class="space-y-1">
        <h4 class="text-sm font-bold text-slate-800 dark:text-white">กำลังโหลดข้อมูลจาก Google Drive</h4>
        <p class="text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {{ store.cloudSync.syncStage || 'กำลังซิงค์ข้อมูลของคุณ กรุณารอสักครู่...' }}
        </p>
      </div>
      <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
        <div class="h-full w-2/3 bg-primary rounded-full animate-pulse"></div>
      </div>
    </div>
  </div>
</template>

