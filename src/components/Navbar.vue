<script setup>
import { computed } from 'vue';
import { useToast } from 'vue-toastification';
import { useOtStore } from '../stores/otStore';
import { THAI_MONTHS } from '../services/pdfParser';
import { 
  FileUp, 
  Scale, 
  Download, 
  Settings as SettingsIcon,
  Calendar,
  AlertCircle,
  LogOut,
  ChevronLeft,
  ChevronRight,
  Printer,
  Sun,
  Moon,
  Cloud,
  RefreshCw
} from 'lucide-vue-next';

const emit = defineEmits(['open-upload', 'open-reconcile', 'open-export', 'open-preview', 'open-settings']);
const store = useOtStore();
const toast = useToast();

async function handleCloudClick() {
  if (!store.cloudSync.isConnected) {
    emit('open-settings', 'cloud');
    return;
  }
  try {
    const res = await store.syncGoogleDrive(true);
    toast.success(res?.message || 'ซิงค์ข้อมูล Google Drive สำเร็จ');
  } catch (err) {
    console.error('Navbar cloud sync error:', err);
    toast.error(err?.message || 'การซิงค์ข้อมูล Google Drive ขัดข้อง');
  }
}

// Dynamic Year list (Supports past years and auto-expands into the future without limits)
const thaiYears = computed(() => {
  const currentBYear = new Date().getFullYear() + 543;
  const activeYear = store.currentYear || currentBYear;
  const minYear = Math.min(2565, activeYear - 3);
  const maxYear = Math.max(currentBYear + 6, activeYear + 5, 2575);
  
  const years = [];
  for (let y = minYear; y <= maxYear; y++) {
    years.push(y);
  }
  return years;
});

const unresolvedBadge = computed(() => store.unresolvedCount);

// Compact last sync time badge (e.g. "10:35" or "หมดอายุ")
const lastSyncShortText = computed(() => {
  if (!store.cloudSync.isConnected) return '';
  if (store.cloudSync.isSyncing) return 'กำลังซิงค์...';
  if (store.cloudSync.isTokenExpired) return 'หมดอายุ';
  if (!store.cloudSync.lastSyncTime) return 'ซิงค์แล้ว';
  try {
    const d = new Date(store.cloudSync.lastSyncTime);
    if (Number.isNaN(d.getTime())) return 'ซิงค์แล้ว';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return 'ซิงค์แล้ว';
  }
});

// Short Thai months (ม.ค., ก.พ., ...)
const shortThaiMonths = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
</script>

<template>
  <header class="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-30 shadow-xs transition-colors duration-200">
    <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
      
      <!-- Top Row -->
      <div class="flex justify-between items-center h-16 gap-3">
        
        <!-- Logo & Title -->
        <div class="flex items-center space-x-3">
          <div class="w-10 h-10 rounded-xl bg-primary flex items-center justify-center text-white shadow-md font-bold text-lg shrink-0">
            OT
          </div>
          <div>
            <div class="flex items-center space-x-2">
              <span class="text-base font-bold text-slate-800 dark:text-slate-100 leading-tight">ระบบบันทึกและคำนวณเงิน OT</span>
              <span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-secondary dark:text-slate-400 font-medium hidden sm:inline">
                ประจำบุคคล
              </span>
            </div>
            <p class="text-xs text-secondary dark:text-slate-400">
              <span v-if="store.settings.employeeName">
                {{ store.settings.department ? store.settings.department + ' • ' : '' }}{{ store.settings.employeeName }}
              </span>
              <span v-else class="text-primary hover:underline cursor-pointer font-medium" @click="emit('open-settings')">
                ⚙️ คลิกเพื่อตั้งค่าชื่อและสังกัดของคุณ
              </span>
            </p>
          </div>
        </div>

        <!-- Month & Year Quick Switcher (Buttons < Month Year >) -->
        <div class="flex items-center bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-1 shadow-2xs">
          <!-- Prev Month -->
          <button 
            @click="store.prevMonth()" 
            type="button" 
            title="เดือนก่อนหน้า"
            class="w-8 h-8 sm:w-8.5 sm:h-8.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-primary dark:hover:text-primary hover:bg-white dark:hover:bg-slate-700 active:scale-90 rounded-lg transition touch-manipulation cursor-pointer"
          >
            <ChevronLeft class="w-4 h-4" />
          </button>

          <!-- Month Selector Dropdown -->
          <select 
            :value="store.currentMonth" 
            @change="store.setMonth(Number($event.target.value))"
            class="bg-transparent text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer py-1.5 px-1.5 rounded touch-manipulation"
          >
            <option v-for="(m, idx) in THAI_MONTHS" :key="idx" :value="idx + 1" class="dark:bg-slate-800 text-slate-800 dark:text-slate-100">
              {{ m }}
            </option>
          </select>

          <!-- Year Selector Dropdown -->
          <select 
            :value="store.currentYear" 
            @change="store.setYear(Number($event.target.value))"
            class="bg-transparent text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer py-1.5 px-1 rounded border-l border-slate-200 dark:border-slate-700 touch-manipulation"
          >
            <option v-for="y in thaiYears" :key="y" :value="y" class="dark:bg-slate-800 text-slate-800 dark:text-slate-100">
              {{ y }}
            </option>
          </select>

          <!-- Next Month -->
          <button 
            @click="store.nextMonth()" 
            type="button" 
            title="เดือนถัดไป"
            class="w-8 h-8 sm:w-8.5 sm:h-8.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-primary dark:hover:text-primary hover:bg-white dark:hover:bg-slate-700 active:scale-90 rounded-lg transition touch-manipulation cursor-pointer"
          >
            <ChevronRight class="w-4 h-4" />
          </button>
        </div>

        <!-- Jump to Current Month Button (Shown when user is looking at another month) -->
        <button 
          v-if="!store.isCurrentSystemMonth"
          @click="store.goToCurrentMonth()"
          type="button"
          class="inline-flex items-center space-x-1 min-h-[36px] sm:min-h-[38px] px-2 sm:px-2.5 py-1 text-xs font-bold rounded-xl text-primary bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 hover:bg-rose-100 dark:hover:bg-rose-900/80 transition shadow-2xs active:scale-95 touch-manipulation cursor-pointer"
          title="สลับกลับมาที่เดือนและปีปัจจุบันตามนาฬิกาของเครื่อง"
        >
          <Calendar class="w-3.5 h-3.5 shrink-0" />
          <span class="hidden sm:inline">เดือนปัจจุบัน</span>
          <span class="sm:hidden">ปัจจุบัน</span>
        </button>

        <!-- Action Buttons -->
        <div class="flex items-center space-x-1 sm:space-x-1.5">
          
          <!-- Upload PDF Button -->
          <button 
            @click="emit('open-upload')"
            class="inline-flex items-center space-x-1 min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium rounded-xl text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 active:scale-95 transition shadow-2xs touch-manipulation cursor-pointer"
            title="นำเข้าไฟล์ PDF รายงานการลงเวลา"
          >
            <FileUp class="w-4 h-4 text-primary" />
            <span class="hidden md:inline">นำเข้า PDF</span>
          </button>

          <!-- Reconcile Button with Alert Badge -->
          <button 
            @click="emit('open-reconcile')"
            class="relative inline-flex items-center space-x-1 min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium rounded-xl text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 active:scale-95 transition shadow-2xs touch-manipulation cursor-pointer"
            title="ตรวจสอบการกระทบยอดเวลา"
          >
            <Scale class="w-4 h-4 text-amber-600" />
            <span class="hidden md:inline">กระทบยอด</span>
            <span 
              v-if="unresolvedBadge > 0"
              class="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-white shadow"
            >
              {{ unresolvedBadge }}
            </span>
          </button>

          <!-- Unified Export & Print Center Button -->
          <button 
            @click="emit('open-preview')"
            class="inline-flex items-center space-x-1.5 min-h-[38px] px-3 sm:px-3.5 py-1.5 text-xs sm:text-sm font-semibold rounded-xl text-white bg-primary hover:bg-primary-hover active:scale-95 transition shadow-sm touch-manipulation cursor-pointer"
            title="ดูตัวอย่าง ส่งออก Excel / Word และพิมพ์เอกสารราชการ"
          >
            <Printer class="w-4 h-4" />
            <span class="hidden sm:inline">ส่งออก / พิมพ์เอกสาร</span>
            <span class="sm:hidden">ส่งออก</span>
          </button>

          <!-- Cloud Sync Quick Status & Button -->
          <button 
            @click="handleCloudClick"
            class="relative min-h-[36px] sm:min-h-[38px] px-2.5 flex items-center justify-center space-x-1.5 rounded-xl transition touch-manipulation cursor-pointer active:scale-95 border border-transparent"
            :class="[
              store.cloudSync.isConnected 
                ? (store.cloudSync.isTokenExpired 
                    ? 'text-amber-600 dark:text-amber-400 bg-amber-50/70 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-900/50 hover:bg-amber-100/70' 
                    : 'text-emerald-700 dark:text-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200/70 dark:border-emerald-900/50 hover:bg-emerald-100/60')
                : 'text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
            ]"
            :title="store.cloudSync.isConnected 
              ? (store.cloudSync.isSyncing 
                  ? 'กำลังซิงค์ข้อมูล Google Drive...' 
                  : (store.cloudSync.isTokenExpired 
                      ? 'เซสชัน Google Drive หมดอายุ (คลิกเพื่อต่ออายุและซิงค์ทันที)' 
                      : 'ซิงค์กับ Google Drive แล้ว (คลิกเพื่อซิงค์ทันที)')) 
              : 'เชื่อมต่อ Google Drive ส่วนตัว (คลิกเพื่อตั้งค่า)'"
          >
            <RefreshCw v-if="store.cloudSync.isSyncing" class="w-4 h-4 animate-spin text-emerald-600 dark:text-emerald-400 shrink-0" />
            <Cloud v-else class="w-4 h-4 shrink-0" />
            <span
              v-if="lastSyncShortText"
              class="hidden xl:inline text-[11px] font-semibold leading-none whitespace-nowrap"
            >
              {{ lastSyncShortText }}
            </span>
            
            <!-- Status dot: Amber if expired, Green if active -->
            <span 
              v-if="store.cloudSync.isConnected && !store.cloudSync.isSyncing"
              :class="[
                'absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full ring-2 ring-white dark:ring-slate-900 xl:hidden',
                store.cloudSync.isTokenExpired ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
              ]"
            ></span>
          </button>

          <!-- Dark Mode Toggle Button (ข้อ 5) -->
          <button 
            @click="store.toggleTheme()"
            class="w-9 sm:w-10 h-9 sm:h-10 flex items-center justify-center text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-90 rounded-xl transition touch-manipulation cursor-pointer"
            :title="store.isDark ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืดถนอมสายตา'"
          >
            <Sun v-if="store.isDark" class="w-4 h-4 text-amber-400" />
            <Moon v-else class="w-4 h-4 text-slate-600" />
          </button>

          <!-- Settings Button -->
          <button 
            @click="emit('open-settings')"
            class="w-9 sm:w-10 h-9 sm:h-10 flex items-center justify-center text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-90 rounded-xl transition touch-manipulation cursor-pointer"
            title="ตั้งค่าส่วนบุคคล"
          >
            <SettingsIcon class="w-4 h-4" />
          </button>

          <!-- Logout / Lock Button -->
          <button 
            @click="store.logout()"
            class="w-9 sm:w-10 h-9 sm:h-10 flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 active:scale-90 rounded-xl transition touch-manipulation cursor-pointer"
            title="ล็อกหน้าจอ / ออกจากระบบ"
          >
            <LogOut class="w-4 h-4" />
          </button>

        </div>

      </div>

      <!-- Quick 12-Month Switcher Bar (ข้อ 2: เลือกเดือนได้ในคลิกเดียว) -->
      <div class="py-2 overflow-x-auto flex items-center space-x-1.5 border-t border-slate-100 dark:border-slate-800 scrollbar-none overscroll-x-contain">
        <span class="text-[11px] font-semibold text-slate-400 dark:text-slate-500 px-1 hidden sm:inline select-none">
          เลือกเดือน:
        </span>
        <button
          v-for="(shortM, idx) in shortThaiMonths"
          :key="idx"
          @click="store.setMonth(idx + 1)"
          type="button"
          :title="store.yearMonthCounts[idx + 1] ? `${THAI_MONTHS[idx]} ${store.currentYear} • มีบันทึก OT ${store.yearMonthCounts[idx + 1]} วัน` : `${THAI_MONTHS[idx]} ${store.currentYear}`"
          :class="[
            'min-h-[34px] px-3 py-1 text-xs font-semibold rounded-xl transition whitespace-nowrap active:scale-95 touch-manipulation cursor-pointer select-none relative inline-flex items-center space-x-1',
            store.currentMonth === (idx + 1)
              ? 'bg-primary text-white shadow-xs font-bold'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-200'
          ]"
        >
          <span>{{ shortM }}</span>
          <!-- Count badge for months that already have OT logs -->
          <span
            v-if="store.yearMonthCounts[idx + 1] > 0"
            :class="[
              'text-[9px] leading-none font-bold px-1.5 py-0.5 rounded-full',
              store.currentMonth === (idx + 1)
                ? 'bg-white/25 text-white'
                : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
            ]"
          >
            {{ store.yearMonthCounts[idx + 1] }}
          </span>
          <!-- Dot indicator for system real-time current month -->
          <span 
            v-if="store.currentYear === store.systemToday.year && (idx + 1) === store.systemToday.month"
            :class="[
              'absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full',
              store.currentMonth === (idx + 1) ? 'bg-white' : 'bg-primary animate-pulse'
            ]"
            title="เดือนปัจจุบันตามเวลาจริง"
          ></span>
        </button>
      </div>

    </div>
  </header>
</template>
