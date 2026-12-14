/**
 * Local-First JSON Database Service for Personal OT Management
 * จัดเก็บข้อมูลแบบ JSON บน localStorage พร้อม Auto-Sync ลงไฟล์ดิสก์จริงบน macOS และ Windows (ไม่ใช้ SQLite)
 */

import { getThaiHoliday, isWeekend, calculateCivilServiceOtHours } from './thaiHolidays.js';

const LOCAL_STORAGE_KEY_LOGS = 'ot_tracker_daily_logs';
const LOCAL_STORAGE_KEY_SETTINGS = 'ot_tracker_settings';
const LOCAL_STORAGE_KEY_PRESETS = 'ot_tracker_presets';
const LOCAL_STORAGE_KEY_ATTENDANCE = 'ot_tracker_attendance';
const LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS = 'ot_tracker_custom_holidays';
const LOCAL_STORAGE_KEY_TOMBSTONES = 'ot_tracker_tombstones';
const LOCAL_STORAGE_KEY_LAST_SAVED = 'ot_tracker_last_local_save';

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) {
      return Array.isArray(parsed) ? parsed : fallback;
    }
    if (fallback && typeof fallback === 'object') {
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    }
    return parsed ?? fallback;
  } catch (e) {
    console.warn(`Corrupted localStorage key "${key}" recovered with fallback:`, e);
    return fallback;
  }
}

export function getTombstones() {
  return safeReadJson(LOCAL_STORAGE_KEY_TOMBSTONES, {});
}

export function saveTombstones(tombstones) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY_TOMBSTONES, JSON.stringify(tombstones || {}));
  } catch (e) {
    console.warn('Failed to save tombstones:', e);
  }
}

export function recordTombstone(dateKey) {
  if (!dateKey) return;
  const tombstones = getTombstones();
  tombstones[dateKey] = new Date().toISOString();
  saveTombstones(tombstones);
}

export function clearTombstone(dateKey) {
  if (!dateKey) return;
  const tombstones = getTombstones();
  if (tombstones[dateKey]) {
    delete tombstones[dateKey];
    saveTombstones(tombstones);
  }
}

export function recordHolidayTombstone(holiday) {
  if (!holiday) return;
  const tombstones = getTombstones();
  const now = new Date().toISOString();

  if (holiday.id) {
    tombstones[`holiday_${holiday.id}`] = now;
  }
  if (holiday.year && holiday.month && holiday.day) {
    const y = Number(holiday.year);
    const m = String(holiday.month).padStart(2, '0');
    const d = String(holiday.day).padStart(2, '0');
    tombstones[`holiday_${y}-${m}-${d}`] = now;
    const altY = y > 2400 ? y - 543 : y + 543;
    tombstones[`holiday_${altY}-${m}-${d}`] = now;
  }
  if (holiday.date) {
    tombstones[`holiday_${holiday.date}`] = now;
  }
  saveTombstones(tombstones);
}

export function clearHolidayTombstone(holiday) {
  if (!holiday) return;
  const tombstones = getTombstones();
  const keysToRemove = [];
  if (holiday.id) keysToRemove.push(`holiday_${holiday.id}`);
  if (holiday.year && holiday.month && holiday.day) {
    const y = Number(holiday.year);
    const m = String(holiday.month).padStart(2, '0');
    const d = String(holiday.day).padStart(2, '0');
    keysToRemove.push(`holiday_${y}-${m}-${d}`);
    const altY = y > 2400 ? y - 543 : y + 543;
    keysToRemove.push(`holiday_${altY}-${m}-${d}`);
  }
  if (holiday.date) keysToRemove.push(`holiday_${holiday.date}`);

  let changed = false;
  for (const k of keysToRemove) {
    if (tombstones[k]) {
      delete tombstones[k];
      changed = true;
    }
  }
  if (changed) {
    saveTombstones(tombstones);
  }
}

// Default initial settings (Generic for any user)
export const DEFAULT_SETTINGS = {
  isConfigured: false,
  employeeName: '',
  position: '',
  positionLevel: '',
  department: '',
  rateWeekday: 50,
  rateHoliday: 60,
  normalWorkStart: '08:30',
  normalWorkEnd: '16:30',
  pin: '1234',
  wordTopMargin: 1.5,
};

// Default initial presets
export const DEFAULT_PRESETS = [
  { id: '1', title: 'ปฏิบัติหน้าที่ตามมอบหมาย', description: 'ปฏิบัติหน้าที่ตามที่ได้รับมอบหมาย' },
  { id: '2', title: 'ตรวจสอบคำขอนิติบุคคล', description: 'ตรวจสอบคำขอจดทะเบียนนิติบุคคลและเอกสารแนบ' },
  { id: '3', title: 'บันทึกข้อมูลเข้าระบบ', description: 'บันทึกและปรับปรุงข้อมูลในระบบสารสนเทศ' },
  { id: '4', title: 'จัดทำรายงานและประสานงาน', description: 'จัดทำรายงานสรุปข้อมูลและประสานงานหน่วยงานที่เกี่ยวข้อง' },
];

export async function initDb() {
  // 1. Check if Native macOS App has already preloaded the database
  if (typeof window !== 'undefined' && window.__INITIAL_NATIVE_DB__) {
    try {
      const parsed = typeof window.__INITIAL_NATIVE_DB__ === 'string'
        ? JSON.parse(window.__INITIAL_NATIVE_DB__)
        : window.__INITIAL_NATIVE_DB__;
      applyNativePayload(parsed);
    } catch (e) {
      console.warn('Failed to parse __INITIAL_NATIVE_DB__:', e);
    }
  }

  // 2. Request database from macOS native wrapper if available
  if (typeof window !== 'undefined' && window.webkit?.messageHandlers?.nativeLoadDatabase) {
    try {
      window.webkit.messageHandlers.nativeLoadDatabase.postMessage({});
    } catch (e) {}
  } else if (typeof window !== 'undefined' && window.location && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
    // 3. Load database from Windows Local PowerShell Server (/__db__) if running locally
    try {
      const resp = await fetch('/__db__', { cache: 'no-store' });
      if (resp.ok && (resp.headers.get('content-type') || '').includes('application/json')) {
        const diskPayload = await resp.json();
        applyNativePayload(diskPayload);
      }
    } catch {
      // Dev server without /__db__ endpoint — safely ignore
    }
  }

  // Initialize LocalStorage defaults if empty (without triggering disk overwrite)
  if (!localStorage.getItem(LOCAL_STORAGE_KEY_SETTINGS)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_SETTINGS, JSON.stringify(DEFAULT_SETTINGS));
  }
  if (!localStorage.getItem(LOCAL_STORAGE_KEY_PRESETS)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_PRESETS, JSON.stringify(DEFAULT_PRESETS));
  }
  if (!localStorage.getItem(LOCAL_STORAGE_KEY_LOGS)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify([]));
  }
  if (!localStorage.getItem(LOCAL_STORAGE_KEY_ATTENDANCE)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_ATTENDANCE, JSON.stringify([]));
  }
  if (!localStorage.getItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify([]));
  }
  return true;
}

// ---------------- Native & Local Server Disk Sync Layer ----------------
export function syncToNativeStorage() {
  if (typeof window === 'undefined') return;
  try {
    const nowIso = new Date().toISOString();
    localStorage.setItem(LOCAL_STORAGE_KEY_LAST_SAVED, nowIso);

    const payload = {
      settings: safeReadJson(LOCAL_STORAGE_KEY_SETTINGS, {}),
      presets: safeReadJson(LOCAL_STORAGE_KEY_PRESETS, []),
      dailyLogs: safeReadJson(LOCAL_STORAGE_KEY_LOGS, []),
      attendanceScans: safeReadJson(LOCAL_STORAGE_KEY_ATTENDANCE, []),
      customHolidays: safeReadJson(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, []),
      tombstones: safeReadJson(LOCAL_STORAGE_KEY_TOMBSTONES, {}),
      lastSaved: nowIso
    };

    // 1. macOS Native Desktop App
    if (window.webkit?.messageHandlers?.nativeSaveDatabase) {
      window.webkit.messageHandlers.nativeSaveDatabase.postMessage(payload);
      return;
    }

    // 2. Windows Local PowerShell Server (127.0.0.1 / localhost)
    if (window.location && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
      fetch('/__db__', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('Native storage sync error:', err);
  }
}

// Global hooks for native app lifecycle
if (typeof window !== 'undefined') {
  window.__syncDatabaseToNative = syncToNativeStorage;
  window.addEventListener('beforeunload', syncToNativeStorage);
  window.addEventListener('pagehide', syncToNativeStorage);

  window.__onNativeDatabaseLoaded = function(jsonStrOrObj) {
    try {
      const data = typeof jsonStrOrObj === 'string' ? JSON.parse(jsonStrOrObj) : jsonStrOrObj;
      applyNativePayload(data);
    } catch (e) {
      console.warn('Failed to parse native database callback:', e);
    }
  };
}

/**
 * ป้องกัน Race Condition: เขียนทับ localStorage จากไฟล์บนดิสก์เฉพาะเมื่อ
 * - localStorage ยังว่างเปล่า (เช่น เปลี่ยนพอร์ตหรือล้างแคช) หรือ
 * - เวลา lastSaved บนดิสก์ใหม่กว่าเวลาบันทึกล่าสุดในเครื่อง
 */
export function applyNativePayload(payload) {
  if (!payload || typeof payload !== 'object') return false;

  const existingLogs = (() => {
    try { return JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY_LOGS) || '[]'); } catch { return []; }
  })();
  const existingSettings = (() => {
    try { return JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY_SETTINGS) || '{}'); } catch { return {}; }
  })();
  const localLastSaved = new Date(localStorage.getItem(LOCAL_STORAGE_KEY_LAST_SAVED) || '1970-01-01').getTime();
  const diskLastSaved = new Date(payload.lastSaved || payload.exportedAt || '1970-01-01').getTime();

  const localIsEmpty = existingLogs.length === 0 && !existingSettings.isConfigured && !existingSettings.employeeName;
  const diskHasData = (Array.isArray(payload.dailyLogs) && payload.dailyLogs.length > 0)
    || Boolean(payload.settings && (payload.settings.isConfigured || payload.settings.employeeName));

  // ถ้า local มีข้อมูลอยู่แล้วและใหม่กว่าดิสก์ ห้ามเอาข้อมูลเก่าจากดิสก์มาทับ!
  if (!localIsEmpty && localLastSaved > 0 && diskLastSaved <= localLastSaved) {
    return false;
  }
  if (localIsEmpty && !diskHasData) {
    return false;
  }

  if (payload.settings && typeof payload.settings === 'object') {
    localStorage.setItem(LOCAL_STORAGE_KEY_SETTINGS, JSON.stringify({ ...DEFAULT_SETTINGS, ...payload.settings }));
  }
  if (Array.isArray(payload.presets) && payload.presets.length > 0) {
    localStorage.setItem(LOCAL_STORAGE_KEY_PRESETS, JSON.stringify(payload.presets));
  }
  if (Array.isArray(payload.dailyLogs)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify(payload.dailyLogs));
  }
  if (Array.isArray(payload.attendanceScans)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_ATTENDANCE, JSON.stringify(payload.attendanceScans.map(normalizeAttendanceScan)));
  }
  if (Array.isArray(payload.customHolidays)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify(payload.customHolidays));
  }
  if (payload.tombstones && typeof payload.tombstones === 'object') {
    localStorage.setItem(LOCAL_STORAGE_KEY_TOMBSTONES, JSON.stringify(payload.tombstones));
  }
  if (payload.lastSaved || payload.exportedAt) {
    localStorage.setItem(LOCAL_STORAGE_KEY_LAST_SAVED, payload.lastSaved || payload.exportedAt);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ot:database_synced'));
  }
  return true;
}

// ---------------- Settings ----------------
export async function getSettings() {
  const saved = safeReadJson(LOCAL_STORAGE_KEY_SETTINGS, {});
  return { ...DEFAULT_SETTINGS, ...saved };
}

export async function saveSettings(settings) {
  const data = { ...DEFAULT_SETTINGS, ...settings, updatedAt: settings.updatedAt || new Date().toISOString() };
  localStorage.setItem(LOCAL_STORAGE_KEY_SETTINGS, JSON.stringify(data));
  syncToNativeStorage();
  return data;
}

// ---------------- Daily Logs ----------------
export async function getDailyLogs(year, month) {
  const targetYear = Number(year);
  const targetMonth = Number(month);

  const allLogs = safeReadJson(LOCAL_STORAGE_KEY_LOGS, []);
  return allLogs.filter(l => {
    if (!l || typeof l !== 'object') return false;
    const lY = Number(l.year);
    const lM = Number(l.month);
    const yearMatch = lY === targetYear || lY + 543 === targetYear || lY - 543 === targetYear;
    const monthMatch = lM === targetMonth;
    return yearMatch && monthMatch;
  }).sort((a, b) => Number(a.day) - Number(b.day));
}

export async function saveDailyLog(log) {
  const nowIso = new Date().toISOString();
  const item = {
    ...log,
    id: log.id || `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    date: log.date || `${log.year}-${String(log.month).padStart(2, '0')}-${String(log.day).padStart(2, '0')}`,
    hours: Number(log.hours) || 0,
    rate: Number(log.rate) || 50,
    amount: Number(log.amount) || 0,
    createdAt: log.createdAt || nowIso,
    updatedAt: nowIso
  };

  // Clear tombstone so this date can be synced properly
  clearTombstone(item.date);
  if (item.year && item.month && item.day) {
    const padM = String(item.month).padStart(2, '0');
    const padD = String(item.day).padStart(2, '0');
    clearTombstone(`${item.year}-${padM}-${padD}`);
    const altY = item.year > 2400 ? item.year - 543 : item.year + 543;
    clearTombstone(`${altY}-${padM}-${padD}`);
  }
  if (item.id) clearTombstone(item.id);

  const allLogs = safeReadJson(LOCAL_STORAGE_KEY_LOGS, []);
  const idx = allLogs.findIndex(l => l && (l.id === item.id || (Number(l.year) === Number(item.year) && Number(l.month) === Number(item.month) && Number(l.day) === Number(item.day))));
  if (idx >= 0) {
    allLogs[idx] = item;
  } else {
    allLogs.push(item);
  }
  localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify(allLogs));
  syncToNativeStorage();
  return item;
}

export async function deleteDailyLog(id, extraQuery = null) {
  const allLogs = safeReadJson(LOCAL_STORAGE_KEY_LOGS, []);
  const filtered = allLogs.filter(l => {
    if (!l || typeof l !== 'object') return false;
    if (id && l.id === id) return false;
    if (extraQuery && extraQuery.year && extraQuery.month && extraQuery.day) {
      if (Number(l.year) === Number(extraQuery.year) &&
          Number(l.month) === Number(extraQuery.month) &&
          Number(l.day) === Number(extraQuery.day)) {
        return false;
      }
    }
    return true;
  });
  localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify(filtered));
  syncToNativeStorage();
  return true;
}

// ---------------- Task Presets ----------------
export async function getPresets() {
  return safeReadJson(LOCAL_STORAGE_KEY_PRESETS, [...DEFAULT_PRESETS]);
}

export async function savePreset(preset) {
  const item = {
    ...preset,
    id: preset.id || `preset_${Date.now()}`
  };
  const presets = await getPresets();
  const idx = presets.findIndex(p => p.id === item.id);
  if (idx >= 0) presets[idx] = item;
  else presets.push(item);
  localStorage.setItem(LOCAL_STORAGE_KEY_PRESETS, JSON.stringify(presets));
  syncToNativeStorage();
  return item;
}

export async function deletePreset(id) {
  const presets = await getPresets();
  const filtered = presets.filter(p => p.id !== id);
  localStorage.setItem(LOCAL_STORAGE_KEY_PRESETS, JSON.stringify(filtered));
  syncToNativeStorage();
  return true;
}

// ---------------- Attendance Scans from PDF ----------------
/**
 * ซ่อมและเติมฟิลด์ dayType / otHours / otStartTime / otEndTime ของข้อมูลสแกนจาก PDF อัตโนมัติ
 * ป้องกันกรณีข้อมูลเดิมจาก Backup / Google Drive Sync เก่าที่ไม่มีฟิลด์ otHours ทำให้หน้ากระทบยอดเห็นเป็นว่างหรือ 0 ชม.
 */
export function normalizeAttendanceScan(s) {
  if (!s || typeof s !== 'object') return s;
  const year = Number(s.year);
  const month = Number(s.month);
  const day = Number(s.day);
  const scanIn = (s.scanIn || s.scan_in || '').trim();
  const scanOut = (s.scanOut || s.scan_out || '').trim();
  const remark = s.remark || '';

  let dayType = s.dayType || s.day_type;
  if (dayType !== 'holiday' && dayType !== 'weekday') {
    const hasHolidayRemark = remark.includes('วันหยุด');
    const isOfficialHol = (year && month && day) ? (isWeekend(year, month, day) || Boolean(getThaiHoliday(year, month, day))) : false;
    dayType = (hasHolidayRemark || isOfficialHol) ? 'holiday' : 'weekday';
  }

  let otHours;
  const hasStoredOt = s.otHours !== undefined && s.otHours !== null && s.otHours !== '' && !Number.isNaN(Number(s.otHours));
  if (hasStoredOt) {
    otHours = Number(s.otHours);
  } else if (dayType === 'holiday') {
    otHours = (scanIn && scanOut)
      ? calculateCivilServiceOtHours({ dayType: 'holiday', startTime: scanIn, endTime: scanOut })
      : 0;
  } else {
    otHours = scanOut
      ? calculateCivilServiceOtHours({ dayType: 'weekday', startTime: '16:30', endTime: scanOut })
      : 0;
  }

  let otStartTime = s.otStartTime || '';
  let otEndTime = s.otEndTime || '';
  if (otHours > 0) {
    if (dayType === 'holiday') {
      if (!otStartTime) otStartTime = scanIn || '08:30';
      if (!otEndTime) otEndTime = scanOut || '16:30';
    } else {
      if (!otStartTime) otStartTime = '16:30';
      if (!otEndTime) otEndTime = `${String(16 + Math.min(4, otHours)).padStart(2, '0')}:30`;
    }
  }

  return {
    ...s,
    id: s.id || `scan_${year}_${month}_${day}`,
    date: s.date || `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    month,
    day,
    scanIn,
    scanOut,
    workHours: s.workHours || s.work_hours || '',
    remark,
    dayType,
    otHours,
    otStartTime,
    otEndTime
  };
}

export async function saveAttendanceScans(year, month, scans) {
  const normalizedScans = (scans || []).map(normalizeAttendanceScan);
  let all = safeReadJson(LOCAL_STORAGE_KEY_ATTENDANCE, []);
  all = all.filter(s => s && !(Number(s.year) === Number(year) && Number(s.month) === Number(month)));
  all.push(...normalizedScans);
  localStorage.setItem(LOCAL_STORAGE_KEY_ATTENDANCE, JSON.stringify(all));
  syncToNativeStorage();
  return normalizedScans;
}

export async function getAttendanceScans(year, month) {
  const all = safeReadJson(LOCAL_STORAGE_KEY_ATTENDANCE, []);
  return all
    .filter(s => s && Number(s.year) === Number(year) && Number(s.month) === Number(month))
    .map(normalizeAttendanceScan)
    .sort((a, b) => Number(a.day) - Number(b.day));
}

// ---------------- Custom Holidays & Day Overrides ----------------
export async function getCustomHolidays(year, month) {
  const all = safeReadJson(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, []).filter(h => h && typeof h === 'object');
  if (year && month) {
    return all.filter(h => Number(h.year) === Number(year) && Number(h.month) === Number(month))
      .map(h => ({ ...h, year: Number(h.year), month: Number(h.month), day: Number(h.day) }))
      .sort((a, b) => a.day - b.day);
  }
  return all.map(h => ({ ...h, year: Number(h.year), month: Number(h.month), day: Number(h.day) }))
    .sort((a, b) => (a.year - b.year) || (a.month - b.month) || (a.day - b.day));
}

export async function saveCustomHoliday(holiday) {
  const item = {
    id: holiday.id || `ch_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    date: holiday.date || `${holiday.year}-${String(holiday.month).padStart(2, '0')}-${String(holiday.day).padStart(2, '0')}`,
    year: Number(holiday.year),
    month: Number(holiday.month),
    day: Number(holiday.day),
    name: holiday.name || (holiday.isHoliday ? 'วันหยุดพิเศษ (กำหนดเอง)' : 'วันทำการปกติ (กำหนดเอง)'),
    isHoliday: holiday.isHoliday !== undefined ? Boolean(holiday.isHoliday) : true,
    createdAt: holiday.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  clearHolidayTombstone(item);

  let list = safeReadJson(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, []);
  list = list.filter(h => h && h.id !== item.id && !(Number(h.year) === item.year && Number(h.month) === item.month && Number(h.day) === item.day));
  list.push(item);
  localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify(list));
  syncToNativeStorage();
  return item;
}

export async function deleteCustomHoliday(idOrDay, year, month) {
  let list = safeReadJson(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, []).filter(h => h && typeof h === 'object');

  const toDelete = list.filter(h => {
    if (h.id === idOrDay) return true;
    if (year && month && Number(h.year) === Number(year) && Number(h.month) === Number(month) && Number(h.day) === Number(idOrDay)) return true;
    if (!year && !month && Number(h.day) === Number(idOrDay)) return true;
    return false;
  });

  for (const h of toDelete) {
    recordHolidayTombstone(h);
  }

  if (year && month && idOrDay) {
    recordHolidayTombstone({ year, month, day: idOrDay, id: idOrDay });
  } else if (idOrDay) {
    recordHolidayTombstone({ id: idOrDay });
  }

  list = list.filter(h => !toDelete.includes(h) && h.id !== idOrDay && !(year && month && Number(h.year) === Number(year) && Number(h.month) === Number(month) && Number(h.day) === Number(idOrDay)));
  localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify(list));
  syncToNativeStorage();
  return true;
}

// ---------------- Clear / Reset Database ----------------
export async function clearAllData() {
  localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify([]));
  localStorage.setItem(LOCAL_STORAGE_KEY_ATTENDANCE, JSON.stringify([]));
  localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify([]));
  syncToNativeStorage();
  return true;
}

// ---------------- Full Database Backup & Restore ----------------
export async function getAllDailyLogs() {
  return safeReadJson(LOCAL_STORAGE_KEY_LOGS, []).filter(l => l && typeof l === 'object');
}

export async function getAllAttendanceScans() {
  const all = safeReadJson(LOCAL_STORAGE_KEY_ATTENDANCE, []).filter(s => s && typeof s === 'object');
  return all.map(normalizeAttendanceScan);
}

export async function createBackupData() {
  const settings = await getSettings();
  const presets = await getPresets();
  const dailyLogs = await getAllDailyLogs();
  const attendanceScans = await getAllAttendanceScans();
  const customHolidays = await getCustomHolidays();
  const tombstones = getTombstones();

  return {
    version: '1.0',
    app: 'OT_Tracker',
    exportedAt: new Date().toISOString(),
    settings,
    presets,
    dailyLogs,
    attendanceScans,
    customHolidays,
    tombstones,
  };
}

/**
 * กู้คืนหรือบันทึกชุดข้อมูลทั้งหมดลงเครื่อง
 * @param {Object} rawBackup
 * @param {Object} options - { preserveTimestamps: true } เมื่อเรียกจาก Google Drive Sync เพื่อไม่ให้รีเซ็ต updatedAt จริงของรายการ
 */
export async function restoreBackupData(rawBackup, { preserveTimestamps = false } = {}) {
  if (!rawBackup || typeof rawBackup !== 'object') {
    throw new Error('รูปแบบไฟล์สำรองข้อมูลไม่ถูกต้อง');
  }

  let backup = rawBackup;
  if (Array.isArray(rawBackup)) {
    backup = { dailyLogs: rawBackup };
  } else if (rawBackup.data && typeof rawBackup.data === 'object' && !Array.isArray(rawBackup.data)) {
    backup = { ...rawBackup.data, ...rawBackup };
  }

  const settings = backup.settings || backup.ot_tracker_settings || null;
  const presets = backup.presets || backup.taskPresets || backup.task_presets || backup.ot_tracker_presets || null;
  const rawLogs = backup.dailyLogs || backup.daily_logs || backup.logs || backup.ot_tracker_daily_logs || null;
  const rawScans = backup.attendanceScans || backup.attendance_scans || backup.scans || backup.ot_tracker_attendance || null;
  const rawHolidays = backup.customHolidays || backup.custom_holidays || backup.holidays || backup.ot_tracker_custom_holidays || null;
  const rawTombstones = backup.tombstones || backup.ot_tracker_tombstones || {};

  const nowIso = new Date().toISOString();

  // Normalize Daily Logs items
  const dailyLogs = Array.isArray(rawLogs) ? rawLogs.map(l => {
    let y = Number(l.year) || (l.date ? parseInt(l.date.split('-')[0], 10) : 0);
    const m = Number(l.month) || (l.date ? parseInt(l.date.split('-')[1], 10) : 0);
    const d = Number(l.day) || (l.date ? parseInt(l.date.split('-')[2], 10) : 0);
    if (y && y < 2400) {
      y = y + 543;
    }
    const existingUpdatedAt = l.updatedAt || l.updated_at || l.createdAt || l.created_at || nowIso;
    return {
      id: l.id || `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      date: l.date || (y && m && d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : ''),
      year: y,
      month: m,
      day: d,
      dayType: l.dayType || l.day_type || 'weekday',
      startTime: l.startTime || l.start_time || '16:30',
      endTime: l.endTime || l.end_time || '17:30',
      hours: Number(l.hours) || 0,
      rate: Number(l.rate) || 50,
      amount: Number(l.amount) || 0,
      taskDesc: l.taskDesc || l.task_desc || '',
      tasks: Array.isArray(l.tasks) ? l.tasks : undefined,
      jid: l.jid || '',
      project: l.project || '',
      isClaimed: l.isClaimed !== undefined ? Boolean(l.isClaimed) : (l.is_claimed !== undefined ? Boolean(l.is_claimed) : true),
      scanIn: l.scanIn || l.scan_in || '',
      scanOut: l.scanOut || l.scan_out || '',
      createdAt: l.createdAt || l.created_at || nowIso,
      updatedAt: preserveTimestamps ? existingUpdatedAt : nowIso
    };
  }) : null;

  // Manage tombstones
  const targetTombstones = typeof rawTombstones === 'object' ? { ...rawTombstones } : {};
  if (!preserveTimestamps && dailyLogs) {
    for (const l of dailyLogs) {
      if (l.date) {
        delete targetTombstones[l.date];
        clearTombstone(l.date);
      }
      if (l.year && l.month && l.day) {
        const padM = String(l.month).padStart(2, '0');
        const padD = String(l.day).padStart(2, '0');
        const beKey = `${l.year}-${padM}-${padD}`;
        delete targetTombstones[beKey];
        clearTombstone(beKey);
        const altY = l.year > 2400 ? l.year - 543 : l.year + 543;
        const ceKey = `${altY}-${padM}-${padD}`;
        delete targetTombstones[ceKey];
        clearTombstone(ceKey);
      }
      if (l.id) {
        delete targetTombstones[l.id];
        clearTombstone(l.id);
      }
    }
  }
  saveTombstones(targetTombstones);

  if (settings && typeof settings === 'object') {
    const mergedSettings = {
      ...DEFAULT_SETTINGS,
      ...settings,
      updatedAt: preserveTimestamps ? (settings.updatedAt || nowIso) : nowIso
    };
    localStorage.setItem(LOCAL_STORAGE_KEY_SETTINGS, JSON.stringify(mergedSettings));
  }

  if (Array.isArray(presets)) {
    const normPresets = presets.map((p, idx) => ({
      id: p.id || `preset_${idx + 1}`,
      title: p.title || '',
      description: p.description || ''
    }));
    localStorage.setItem(LOCAL_STORAGE_KEY_PRESETS, JSON.stringify(normPresets));
  }

  if (Array.isArray(dailyLogs)) {
    localStorage.setItem(LOCAL_STORAGE_KEY_LOGS, JSON.stringify(dailyLogs));
  }

  if (Array.isArray(rawScans)) {
    const attendanceScans = rawScans.map(normalizeAttendanceScan);
    localStorage.setItem(LOCAL_STORAGE_KEY_ATTENDANCE, JSON.stringify(attendanceScans));
  }

  if (Array.isArray(rawHolidays)) {
    const customHolidays = rawHolidays.map(h => ({
      id: h.id || `hol_${h.year}_${h.month}_${h.day}`,
      date: h.date || `${h.year}-${String(h.month).padStart(2, '0')}-${String(h.day).padStart(2, '0')}`,
      year: Number(h.year),
      month: Number(h.month),
      day: Number(h.day),
      name: h.name || '',
      isHoliday: h.isHoliday !== undefined ? Boolean(h.isHoliday) : (h.is_holiday !== undefined ? Boolean(h.is_holiday) : true),
      createdAt: h.createdAt || h.created_at || nowIso,
      updatedAt: preserveTimestamps ? (h.updatedAt || h.updated_at || nowIso) : nowIso
    }));

    if (!preserveTimestamps) {
      for (const h of customHolidays) {
        clearHolidayTombstone(h);
      }
    }
    localStorage.setItem(LOCAL_STORAGE_KEY_CUSTOM_HOLIDAYS, JSON.stringify(customHolidays));
  }

  syncToNativeStorage();

  return {
    success: true,
    logsCount: dailyLogs ? dailyLogs.length : 0,
    firstLog: dailyLogs && dailyLogs.length > 0 ? dailyLogs[0] : null,
    scansCount: rawScans ? rawScans.length : 0,
    holidaysCount: rawHolidays ? rawHolidays.length : 0
  };
}
