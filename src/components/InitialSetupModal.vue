<script setup>
import { ref } from 'vue';
import { useOtStore } from '../stores/otStore';
import { useToast } from 'vue-toastification';
import { parseAttendancePdf } from '../services/pdfParser';
import { 
  Sparkles, 
  UploadCloud, 
  User, 
  Building2, 
  Briefcase, 
  Sliders, 
  KeyRound, 
  ArrowRight,
  CheckCircle2,
  Loader2,
  Cloud,
  FileJson,
  RotateCcw
} from 'lucide-vue-next';

const props = defineProps({
  show: Boolean,
});

const emit = defineEmits(['completed']);
const store = useOtStore();
const toast = useToast();

const form = ref({
  employeeName: '',
  department: '',
  position: '',
  positionLevel: '',
  rateWeekday: 50,
  rateHoliday: 60,
  pin: '1234',
  isConfigured: true,
});

const isProcessingPdf = ref(false);
const autoDetectedSuccess = ref(false);
const errorMsg = ref('');

// Migration & Restore state
const isSyncingGoogle = ref(false);
const isImportingJson = ref(false);
const jsonFileInput = ref(null);

async function handleGoogleRestore() {
  isSyncingGoogle.value = true;
  errorMsg.value = '';
  try {
    const res = await store.loginGoogle();
    if (!store.isFirstRun) {
      toast.success('เชื่อมต่อและดึงข้อมูลเดิมจาก Google Drive สำเร็จแล้ว!');
      emit('completed');
    } else {
      // Connected to a brand-new Google account with no previous OT backup yet
      if (res?.profile?.name && !form.value.employeeName) {
        form.value.employeeName = res.profile.name;
      }
      toast.info('เชื่อมต่อ Google Drive สำเร็จแล้ว (ยังไม่มีข้อมูลสำรองเดิม) กรุณากรอกข้อมูลด้านล่างเพื่อเริ่มใช้งาน');
    }
  } catch (err) {
    console.error('Google Restore in setup error:', err);
    errorMsg.value = 'ไม่สามารถดึงข้อมูลจาก Google Drive ได้: ' + (err.message || 'โปรดตรวจสอบการเชื่อมต่อ');
  } finally {
    isSyncingGoogle.value = false;
  }
}

function triggerJsonInput() {
  if (jsonFileInput.value) jsonFileInput.value.click();
}

async function handleJsonFile(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  isImportingJson.value = true;
  errorMsg.value = '';
  try {
    const result = await store.restoreData(file);
    toast.success(`นำเข้าไฟล์สำรองสำเร็จ (${result.logsCount} รายการบันทึก OT)`);
    emit('completed');
  } catch (err) {
    console.error('JSON import in setup error:', err);
    errorMsg.value = 'นำเข้าไฟล์สำรองไม่สำเร็จ: ' + (err.message || 'รูปแบบไฟล์ไม่ถูกต้อง');
  } finally {
    isImportingJson.value = false;
    if (jsonFileInput.value) jsonFileInput.value.value = '';
  }
}

// Handle Auto-detect from PDF
async function handlePdfUpload(e) {
  const file = e.target.files[0];
  if (!file) return;

  isProcessingPdf.value = true;
  errorMsg.value = '';
  autoDetectedSuccess.value = false;

  try {
    const parsed = await parseAttendancePdf(file);
    if (parsed.employeeName) form.value.employeeName = parsed.employeeName;
    if (parsed.department) form.value.department = parsed.department;
    if (parsed.position) form.value.position = parsed.position;

    autoDetectedSuccess.value = true;
    toast.success('ดึงข้อมูลจาก PDF สำเร็จแล้ว กรุณาตรวจสอบความถูกต้อง');
  } catch (err) {
    errorMsg.value = 'ไม่สามารถอ่านข้อมูลจาก PDF ได้: ' + (err.message || 'โปรดตรวจสอบไฟล์');
  } finally {
    isProcessingPdf.value = false;
  }
}

async function handleSave() {
  if (!form.value.employeeName.trim()) {
    errorMsg.value = 'กรุณาระบุชื่อ - สกุล ของผู้ปฏิบัติงาน';
    return;
  }
  if (!form.value.department.trim()) {
    errorMsg.value = 'กรุณาระบุหน่วยงาน / สังกัด';
    return;
  }

  await store.updateSettings({
    ...form.value,
    isConfigured: true,
  });

  toast.success(`ยินดีต้อนรับคุณ ${form.value.employeeName} เข้าสู่ระบบ!`);
  emit('completed');
}
</script>

<template>
  <div v-if="show" class="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
    <div class="relative bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden transform transition-all flex flex-col max-h-[90vh] text-slate-800 dark:text-slate-100">

      <!-- Live Loading Overlay while connecting & restoring from Google Drive -->
      <div
        v-if="isSyncingGoogle"
        class="absolute inset-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm flex flex-col items-center justify-center p-8 text-center space-y-4"
      >
        <div class="relative">
          <div class="w-16 h-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shadow-sm">
            <Cloud class="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
          </div>
          <Loader2 class="w-6 h-6 text-primary animate-spin absolute -bottom-1.5 -right-1.5 bg-white dark:bg-slate-900 rounded-full p-0.5 shadow" />
        </div>
        <div class="space-y-1.5 max-w-sm">
          <h3 class="text-base font-bold text-slate-800 dark:text-white">
            กำลังโหลดข้อมูลจาก Google Drive
          </h3>
          <p class="text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {{ store.cloudSync.syncStage || 'กำลังเชื่อมต่อและดึงข้อมูลของคุณ กรุณารอสักครู่...' }}
          </p>
        </div>
        <div class="w-56 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div class="h-full w-1/2 bg-primary rounded-full animate-pulse"></div>
        </div>
        <p class="text-[11px] text-slate-400 dark:text-slate-500">
          ระบบจะพาเข้าสู่หน้าปฏิทินโดยอัตโนมัติเมื่อโหลดเสร็จ
        </p>
      </div>
      
      <!-- Header Banner -->
      <div class="px-8 pt-8 pb-6 bg-gradient-to-r from-red-50 via-white to-red-50 dark:from-red-950/30 dark:via-slate-900 dark:to-red-950/30 border-b border-slate-200 dark:border-slate-800 text-center relative">
        <div class="w-14 h-14 rounded-2xl bg-primary text-white flex items-center justify-center mx-auto shadow-md shadow-red-200 dark:shadow-red-950/40 mb-3">
          <Sparkles class="w-7 h-7" />
        </div>
        <h2 class="text-xl font-bold text-slate-800 dark:text-white">
          ยินดีต้อนรับสู่ระบบบันทึกและคำนวณเงิน OT
        </h2>
        <p class="text-xs text-secondary dark:text-slate-400 mt-1 max-w-md mx-auto leading-relaxed">
          กรุณาระบุข้อมูลเริ่มต้นของคุณสำหรับใช้จัดทำเอกสารเบิกจ่าย (ทำเพียงครั้งแรกครั้งเดียว)
        </p>
      </div>

      <!-- Form Body -->
      <div class="p-8 space-y-6 overflow-y-auto flex-1">
        
        <!-- New Device / Migration Banner: Restore from Cloud or JSON -->
        <div class="p-4 rounded-2xl bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/30 border border-amber-200 dark:border-amber-900/60 space-y-2.5">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-amber-950 dark:text-amber-200 flex items-center space-x-1.5">
              <span>🔄 ย้ายเครื่องใหม่ / มีข้อมูลเดิมอยู่แล้วใช่หรือไม่?</span>
            </span>
          </div>
          <p class="text-[11px] text-amber-800/90 dark:text-amber-300/80 leading-relaxed">
            หากคุณเคยบันทึกข้อมูลไว้บนเครื่องอื่น สามารถดึงข้อมูลเดิมทั้งหมดกลับมาได้ทันที ไม่ต้องกรอกใหม่:
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            <button
              @click="handleGoogleRestore"
              :disabled="isSyncingGoogle"
              type="button"
              class="p-2.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-amber-100/60 dark:hover:bg-slate-700 border border-amber-200 dark:border-amber-800 text-xs font-bold text-amber-950 dark:text-amber-200 flex items-center justify-center space-x-2 transition shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Loader2 v-if="isSyncingGoogle" class="w-4 h-4 animate-spin text-amber-600" />
              <Cloud v-else class="w-4 h-4 text-emerald-600" />
              <span>{{ isSyncingGoogle ? 'กำลังดึงข้อมูล...' : 'ดึงข้อมูลจาก Google Drive' }}</span>
            </button>

            <button
              @click="triggerJsonInput"
              :disabled="isImportingJson"
              type="button"
              class="p-2.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-amber-100/60 dark:hover:bg-slate-700 border border-amber-200 dark:border-amber-800 text-xs font-bold text-amber-950 dark:text-amber-200 flex items-center justify-center space-x-2 transition shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Loader2 v-if="isImportingJson" class="w-4 h-4 animate-spin text-amber-600" />
              <FileJson v-else class="w-4 h-4 text-blue-600" />
              <span>{{ isImportingJson ? 'กำลังนำเข้า...' : 'นำเข้าไฟล์สำรอง (.json)' }}</span>
            </button>
            <input 
              ref="jsonFileInput" 
              type="file" 
              accept=".json,application/json,text/plain,*/*" 
              class="hidden" 
              @change="handleJsonFile" 
            />
          </div>
        </div>

        <div class="relative flex py-1 items-center">
          <div class="flex-grow border-t border-slate-200 dark:border-slate-800"></div>
          <span class="flex-shrink mx-3 text-[11px] font-semibold text-slate-400 dark:text-slate-500">หรือตั้งค่าเริ่มต้นสำหรับผู้ใช้ใหม่</span>
          <div class="flex-grow border-t border-slate-200 dark:border-slate-800"></div>
        </div>

        <!-- Quick Option: Upload PDF to Auto-fill -->
        <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-dashed border-slate-300 dark:border-slate-700 hover:border-primary transition text-center">
          <input 
            ref="pdfInput" 
            type="file" 
            accept="application/pdf" 
            class="hidden" 
            @change="handlePdfUpload" 
          />
          
          <div v-if="isProcessingPdf" class="py-2 flex items-center justify-center space-x-2 text-xs font-semibold text-primary">
            <Loader2 class="w-4 h-4 animate-spin" />
            <span>กำลังดึงข้อมูลจากไฟล์ PDF...</span>
          </div>

          <div v-else-if="autoDetectedSuccess" class="py-1 flex items-center justify-center space-x-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>ดึงข้อมูลชื่อ-สังกัด-ตำแหน่ง เรียบร้อยแล้ว (สามารถแก้ไขเพิ่มเติมได้ด้านล่าง)</span>
          </div>

          <div v-else class="space-y-1">
            <button 
              type="button" 
              @click="$refs.pdfInput.click()"
              class="inline-flex items-center space-x-1.5 text-xs font-bold text-primary hover:text-primary-hover transition cursor-pointer"
            >
              <UploadCloud class="w-4 h-4" />
              <span>⚡ คลิกเลือกไฟล์ PDF สแกนเวลา (เพื่อดึงข้อมูลชื่อและสังกัดอัตโนมัติ)</span>
            </button>
            <p class="text-[11px] text-slate-400 dark:text-slate-500">หรือกรอกข้อมูลด้วยตนเองในช่องด้านล่าง</p>
          </div>
        </div>

        <!-- Error Message -->
        <div v-if="errorMsg" class="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl text-xs text-red-700 dark:text-red-300 font-semibold">
          {{ errorMsg }}
        </div>

        <!-- Input Fields -->
        <div class="space-y-4">
          
          <!-- Name -->
          <div>
            <label class="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center space-x-1">
              <User class="w-3.5 h-3.5 text-primary" />
              <span>ชื่อ - สกุล <span class="text-red-500">*</span></span>
            </label>
            <input 
              v-model="form.employeeName" 
              type="text" 
              placeholder="เช่น นายสมชาย ใจดี" 
              class="w-full text-sm p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary transition"
            />
          </div>

          <!-- Department & Position Grid -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center space-x-1">
                <Building2 class="w-3.5 h-3.5 text-secondary dark:text-slate-400" />
                <span>หน่วยงาน / สังกัด <span class="text-red-500">*</span></span>
              </label>
              <input 
                v-model="form.department" 
                type="text" 
                placeholder="เช่น กรมทรัพย์สินทางปัญญา" 
                class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary transition"
              />
            </div>

            <div>
              <label class="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center space-x-1">
                <Briefcase class="w-3.5 h-3.5 text-secondary dark:text-slate-400" />
                <span>ตำแหน่ง</span>
              </label>
              <input 
                v-model="form.position" 
                type="text" 
                placeholder="เช่น นักวิชาการพาณิชย์" 
                class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary transition"
              />
            </div>
          </div>

          <!-- Position Level -->
          <div>
            <label class="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              ระดับตำแหน่ง (ถ้ามี)
            </label>
            <input 
              v-model="form.positionLevel" 
              type="text" 
              placeholder="เช่น ชำนาญการ, ปฏิบัติการ หรือระดับไม่มีระดับตำแหน่ง" 
              class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary transition"
            />
          </div>

          <!-- Hourly Rates -->
          <div class="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label class="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                วันปกติ (บาท/ชม.)
              </label>
              <input 
                v-model.number="form.rateWeekday" 
                type="number" 
                class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary font-bold text-center"
              />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                วันหยุด (บาท/ชม.)
              </label>
              <input 
                v-model.number="form.rateHoliday" 
                type="number" 
                class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-primary font-bold text-center"
              />
            </div>
          </div>

          <!-- PIN -->
          <div class="pt-2 border-t border-slate-100 dark:border-slate-800">
            <label class="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center space-x-1">
              <KeyRound class="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
              <span>ตั้งรหัส PIN เข้าใช้งาน (4-6 หลัก)</span>
            </label>
            <input 
              v-model="form.pin" 
              type="password" 
              maxlength="6" 
              placeholder="1234" 
              class="w-full text-sm p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary font-bold tracking-widest text-center"
            />
            <p class="text-[11px] text-slate-400 dark:text-slate-500 mt-1">รหัสเริ่มต้นคือ 1234 (สามารถเปลี่ยนได้ตามต้องการ)</p>
          </div>

        </div>

      </div>

      <!-- Footer Button -->
      <div class="px-8 py-5 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-200 dark:border-slate-800">
        <button 
          @click="handleSave"
          type="button" 
          class="w-full py-3.5 rounded-2xl bg-primary hover:bg-primary-hover text-white text-sm font-bold shadow-lg shadow-red-200 dark:shadow-red-950/40 transition flex items-center justify-center space-x-2 cursor-pointer"
        >
          <span>บันทึกข้อมูลและเริ่มใช้งาน</span>
          <ArrowRight class="w-4 h-4" />
        </button>
      </div>

    </div>
  </div>
</template>
