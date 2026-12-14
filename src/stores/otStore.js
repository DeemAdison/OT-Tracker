import { defineStore } from 'pinia';
import {
  initDb,
  getSettings,
  saveSettings as dbSaveSettings,
  getDailyLogs,
  getAllDailyLogs,
  saveDailyLog,
  deleteDailyLog,
  getPresets,
  savePreset as dbSavePreset,
  deletePreset as dbDeletePreset,
  saveAttendanceScans,
  getAttendanceScans,
  clearAllData,
  getCustomHolidays,
  saveCustomHoliday as dbSaveCustomHoliday,
  deleteCustomHoliday as dbDeleteCustomHoliday,
  recordTombstone,
  recordHolidayTombstone,
  restoreBackupData,
  normalizeAttendanceScan,
  DEFAULT_SETTINGS
} from '../services/db';
import { parseAttendancePdf, THAI_MONTHS } from '../services/pdfParser';
import { exportToExcel, exportToWord, exportDatabaseBackup, importDatabaseBackup } from '../services/exportService';
import { calculateCivilServiceOtHours, getCivilServiceReportTimes, getThaiHoliday, isWeekend } from '../services/thaiHolidays';

function resolveScanExpectation(rawScan, customHol) {
  const norm = normalizeAttendanceScan(rawScan);
  const baseIsHoliday = norm.dayType === 'holiday' || norm.remark === 'วันหยุดราชการ';
  const effectiveIsHoliday = customHol ? Boolean(customHol.isHoliday) : baseIsHoliday;
  const effectiveDayType = effectiveIsHoliday ? 'holiday' : 'weekday';

  let rawHours = Number(norm.otHours);
  const needsRecalc = Number.isNaN(rawHours) || effectiveDayType !== norm.dayType;
  if (needsRecalc) {
    if (effectiveIsHoliday) {
      rawHours = (norm.scanIn && norm.scanOut)
        ? calculateCivilServiceOtHours({ dayType: 'holiday', startTime: norm.scanIn, endTime: norm.scanOut })
        : 0;
    } else {
      rawHours = norm.scanOut
        ? calculateCivilServiceOtHours({ dayType: 'weekday', startTime: '16:30', endTime: norm.scanOut })
        : 0;
    }
  }
  const expectedHours = effectiveIsHoliday ? Math.min(7, Math.max(0, rawHours || 0)) : Math.min(4, Math.max(0, rawHours || 0));
  return {
    scan: { ...norm, dayType: effectiveDayType, otHours: expectedHours },
    expectedHours,
    isScanHoliday: effectiveIsHoliday
  };
}
import {
  isGoogleConnected,
  getGoogleUser,
  isAutoSyncEnabled,
  setAutoSync,
  getLastSyncTime,
  loginGoogleDrive,
  consumeOAuthRedirectHash,
  disconnectGoogleDrive,
  syncWithGoogleDrive,
  getClientId,
  setClientId,
  DEFAULT_CLIENT_ID,
  setManualAccessToken,
  getDirectOAuthUrl,
  isTokenExpired,
  getValidAccessToken,
  findSyncFile,
  getCloudRevisions,
  downloadCloudRevision,
  listAllCloudFiles,
  downloadSyncFile
} from '../services/googleDriveSync';

export const useOtStore = defineStore('ot', {
  state: () => {
    // Read actual real-time date from user's device
    const now = new Date();
    const systemYear = now.getFullYear() + 543;
    const systemMonth = now.getMonth() + 1;

    let initialYear = systemYear;
    let initialMonth = systemMonth;
    try {
      const parsedY = parseInt(localStorage.getItem('ot_last_year') || '', 10);
      const parsedM = parseInt(localStorage.getItem('ot_last_month') || '', 10);
      if (Number.isFinite(parsedY) && parsedY >= 2400 && parsedY <= 2700) initialYear = parsedY;
      if (Number.isFinite(parsedM) && parsedM >= 1 && parsedM <= 12) initialMonth = parsedM;
    } catch (e) {}

    return {
      initialized: false,
      isAuthenticated: false, // สถานะยืนยันตัวตน
      currentYear: initialYear, // อิงตามปี พ.ศ. ของเอกสารราชการ
      currentMonth: initialMonth,   // เดือนที่เลือกล่าสุด
      settings: { ...DEFAULT_SETTINGS },
      dailyLogs: [],
      attendanceScans: [],
      customHolidays: [],
      presets: [],
      yearMonthCounts: {},
      isLoading: false,
      isDark: false,
      cloudSync: {
        isConnected: false,
        user: null,
        isSyncing: false,
        syncStage: '',
        showLoadingOverlay: false,
        isTokenExpired: false,
        lastSyncTime: null,
        error: null,
        autoSync: true,
        clientId: DEFAULT_CLIENT_ID
      }
    };
  },


  getters: {
    monthName: (state) => THAI_MONTHS[state.currentMonth - 1] || '',
    
    // ตรวจสอบว่าเดือน/ปีที่กำลังดูอยู่ เป็นเดือนและปีปัจจุบันของเครื่องผู้ใช้หรือไม่
    isCurrentSystemMonth: (state) => {
      const now = new Date();
      return state.currentYear === (now.getFullYear() + 543) && state.currentMonth === (now.getMonth() + 1);
    },

    // วันที่และเดือนปัจจุบันของเครื่องผู้ใช้
    systemToday: () => {
      const now = new Date();
      return {
        year: now.getFullYear() + 543,
        month: now.getMonth() + 1,
        day: now.getDate()
      };
    },

    // ตรวจสอบว่าเป็นการเข้าใช้งานครั้งแรกหรือไม่ (ยังไม่เคยระบุชื่อ)
    isFirstRun: (state) => !state.settings.isConfigured || !state.settings.employeeName,

    // Logs keyed by day number 1-31

    logsByDay: (state) => {
      const map = {};
      for (const log of state.dailyLogs) {
        map[log.day] = log;
      }
      return map;
    },

    // Scans keyed by day number 1-31
    scansByDay: (state) => {
      const map = {};
      for (const scan of state.attendanceScans) {
        map[scan.day] = scan;
      }
      return map;
    },

    // Custom holidays keyed by day number 1-31
    customHolidaysByDay: (state) => {
      const map = {};
      for (const h of state.customHolidays) {
        map[h.day] = h;
      }
      return map;
    },

    // Resolve holiday info considering custom overrides
    getDayHolidayInfo: (state) => (day) => {
      // 1. Check if user explicitly overridden this day
      const custom = state.customHolidays.find(h => Number(h.day) === Number(day));
      if (custom) {
        return custom.isHoliday 
          ? { isHoliday: true, name: custom.name || 'วันหยุดพิเศษ (กำหนดเอง)', isCustom: true, overrideId: custom.id }
          : { isHoliday: false, name: custom.name || 'วันทำการปกติ (กำหนดเอง)', isCustom: true, overrideId: custom.id };
      }

      // 2. Check official Thai Public Holiday
      const thHoliday = getThaiHoliday(state.currentYear, state.currentMonth, day);
      if (thHoliday) {
        return { isHoliday: true, name: thHoliday.name, isOfficial: true };
      }

      // 3. Check weekend (Sat / Sun)
      if (isWeekend(state.currentYear, state.currentMonth, day)) {
        return { isHoliday: true, name: 'วันหยุดสุดสัปดาห์', isWeekend: true };
      }

      return null;
    },

    // Summary totals for current month
    summary: (state) => {
      let weekdayHours = 0;
      let holidayHours = 0;
      let claimedCount = 0;

      for (const log of state.dailyLogs) {
        const hrs = Number(log.hours) || 0;
        if (!log.isClaimed || hrs <= 0) continue;
        claimedCount++;
        if (log.dayType === 'holiday') {
          holidayHours += hrs;
        } else {
          weekdayHours += hrs;
        }
      }

      const rateWeekday = state.settings.rateWeekday || 50;
      const rateHoliday = state.settings.rateHoliday || 60;
      const weekdayAmount = weekdayHours * rateWeekday;
      const holidayAmount = holidayHours * rateHoliday;
      const totalAmount = weekdayAmount + holidayAmount;
      const totalHours = weekdayHours + holidayHours;

      return {
        weekdayHours,
        holidayHours,
        totalHours,
        weekdayAmount,
        holidayAmount,
        totalAmount,
        claimedCount,
      };
    },

    // Smart Discrepancy Analysis (Comparing Daily Logs vs PDF Scans)
    discrepancies: (state) => {
      const results = [];
      const logsMap = {};
      const scansMap = {};

      for (const log of state.dailyLogs) logsMap[log.day] = log;
      for (const scan of state.attendanceScans) scansMap[scan.day] = scan;

      // Scan all 31 days
      for (let day = 1; day <= 31; day++) {
        const log = logsMap[day];
        const rawScan = scansMap[day];
        const customHol = state.customHolidays.find(h => Number(h.day) === Number(day));

        // Case A: Have both log and scan
        if (log && rawScan) {
          const { scan, expectedHours, isScanHoliday } = resolveScanExpectation(rawScan, customHol);
          const isHoliday = isScanHoliday || log.dayType === 'holiday';
          const loggedHours = Number(log.hours) || 0;

          if (isScanHoliday && log.dayType !== 'holiday') {
            results.push({
              day,
              type: 'type_conflict',
              severity: 'warning',
              title: 'ประเภทวันไม่ตรงกัน',
              message: `ใน PDF ระบุเป็นวันหยุดราชการ แต่บันทึกไว้เป็นวันทำการปกติ`,
              expectedHours,
              log,
              scan,
            });
          } else if (!isScanHoliday && log.dayType === 'holiday') {
            results.push({
              day,
              type: 'type_conflict',
              severity: 'warning',
              title: 'ประเภทวันไม่ตรงกัน',
              message: `ใน PDF ระบุเป็นวันทำการปกติ แต่บันทึกไว้เป็นวันหยุด (60 บ./ชม.)`,
              expectedHours,
              log,
              scan,
            });
          } else if (log.isClaimed && expectedHours === 0 && loggedHours > 0) {
            results.push({
              day,
              type: 'hours_mismatch',
              severity: 'danger',
              title: 'เวลาสแกนไม่ถึงเกณฑ์เบิก OT (0 ชม.)',
              message: `บันทึกขอเบิกไว้ ${loggedHours} ชม. แต่เวลาสแกนจริง (${scan.scanIn || '-'} - ${scan.scanOut || '-'} น.) คำนวณสิทธิ์ OT ได้ 0 ชม.`,
              expectedHours,
              log,
              scan,
            });
          } else if (expectedHours > 0 && loggedHours !== expectedHours) {
            results.push({
              day,
              type: 'hours_mismatch',
              severity: 'danger',
              title: 'จำนวนชั่วโมงไม่ตรงกับเวลาสแกนจริง',
              message: isHoliday 
                ? `บันทึกไว้ ${loggedHours} ชม. แต่สแกนออกจริง ${scan.scanOut} น. (วันหยุดคำนวณหักพักเที่ยงได้สูงสุด ${expectedHours} ชม.)`
                : `บันทึกไว้ ${loggedHours} ชม. (${log.startTime}-${log.endTime}) แต่สแกนออกจริง ${scan.scanOut} น. (วันปกติคิดได้สูงสุด ${expectedHours} ชม.)`,
              expectedHours,
              log,
              scan,
            });
          } else {
            results.push({
              day,
              type: 'matched',
              severity: 'success',
              title: 'ข้อมูลตรงกันสมบูรณ์',
              message: `บันทึกตรงกับเวลาสแกนจริง (${loggedHours} ชม.)`,
              expectedHours,
              log,
              scan,
            });
          }
        }
        // Case B: Logged, but NO scan found in PDF (ลืมสแกนนิ้ว / เครื่องไม่ติด)
        else if (log && !rawScan) {
          results.push({
            day,
            type: 'missing_scan',
            severity: 'warning',
            title: 'ไม่พบเวลาสแกนใน PDF',
            message: `ลงบันทึกงานไว้ ${log.hours} ชม. แต่ในรายงาน PDF ไม่พบเวลาสแกน`,
            expectedHours: 0,
            log,
            scan: null,
          });
        }
        // Case C: Scan has OT (>16:30), but NOT logged yet (ตกหล่นยังไม่ได้บันทึกงาน)
        else if (!log && rawScan) {
          const { scan, expectedHours } = resolveScanExpectation(rawScan, customHol);
          if (expectedHours > 0) {
            results.push({
              day,
              type: 'unlogged_scan',
              severity: 'info',
              title: 'พบเวลาสแกน OT ตกค้าง ยังไม่ได้ลงบันทึกงาน',
              message: `สแกนออก ${scan.scanOut} น. (มีสิทธิ์เบิก ${expectedHours} ชม.) แต่ยังไม่ได้ลงบันทึกงาน`,
              expectedHours,
              log: null,
              scan,
            });
          }
        }
      }

      return results;
    },

    // Total unresolved issues count
    unresolvedCount: (state) => {
      // @ts-ignore
      const disc = state.discrepancies || [];
      return disc.filter(d => d.type === 'hours_mismatch' || d.type === 'type_conflict' || d.type === 'unlogged_scan' || d.type === 'missing_scan').length;
    }
  },

  actions: {
    initTheme() {
      const saved = localStorage.getItem('ot_theme');
      if (saved === 'dark' || (!saved && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
        this.isDark = true;
        document.documentElement.classList.add('dark');
      } else {
        this.isDark = false;
        document.documentElement.classList.remove('dark');
      }
    },

    toggleTheme() {
      this.isDark = !this.isDark;
      if (this.isDark) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('ot_theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('ot_theme', 'light');
      }
    },

    async prevMonth() {
      let y = this.currentYear;
      let m = this.currentMonth - 1;
      if (m < 1) {
        m = 12;
        y -= 1;
      }
      await this.setMonthAndYear(y, m);
    },

    async nextMonth() {
      let y = this.currentYear;
      let m = this.currentMonth + 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      await this.setMonthAndYear(y, m);
    },

    async setMonth(m) {
      await this.setMonthAndYear(this.currentYear, m);
    },

    async setYear(y) {
      await this.setMonthAndYear(y, this.currentMonth);
    },

    async init() {
      if (this.initialized) return;
      this.initTheme();
      this.initCloudSync();
      this.isLoading = true;
      try {
        await initDb();
        this.settings = await getSettings();
        this.presets = await getPresets();

        // Complete Google OAuth Full-Page Redirect Flow if returning from browser login
        try {
          if (typeof window !== 'undefined' && window.location?.hash?.includes('access_token=')) {
            this.cloudSync.showLoadingOverlay = true;
            this.cloudSync.syncStage = 'กำลังยืนยันบัญชี Google และโหลดข้อมูลจาก Drive...';
          }
          const oauthResult = await consumeOAuthRedirectHash();
          if (oauthResult && oauthResult.profile) {
            this.cloudSync.isConnected = true;
            this.cloudSync.user = oauthResult.profile;
            this.cloudSync.isTokenExpired = false;
            this.cloudSync.error = null;
            try {
              if (sessionStorage.getItem('ot_oauth_return_auth') === '1') {
                sessionStorage.removeItem('ot_oauth_return_auth');
                this.isAuthenticated = true;
              }
            } catch (e) {}
            await this.syncGoogleDrive(true);
          }
        } catch (oauthErr) {
          console.warn('OAuth redirect callback error:', oauthErr);
          this.cloudSync.error = oauthErr.message || 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ';
        } finally {
          this.cloudSync.showLoadingOverlay = false;
          this.cloudSync.syncStage = '';
        }

        await this.loadCurrentMonthData();
        this.initialized = true;

        if (typeof window !== 'undefined' && !window.__otDatabaseSyncBound) {
          window.__otDatabaseSyncBound = true;
          window.addEventListener('ot:database_synced', async () => {
            this.settings = await getSettings();
            this.presets = await getPresets();
            await this.loadCurrentMonthData();
          });
        }

        // Silent background sync if already connected
        if (this.cloudSync.isConnected && this.cloudSync.autoSync && typeof navigator !== 'undefined' && navigator.onLine) {
          setTimeout(() => {
            this.syncGoogleDrive(false).catch((e) => {
              console.warn('Initial background sync note:', e);
            });
          }, 1500);
        }
      } catch (err) {
        console.error('Failed to init OT store:', err);
      } finally {
        this.isLoading = false;
      }
    },

    async setMonthAndYear(year, month) {
      this.currentYear = year;
      this.currentMonth = month;
      try {
        localStorage.setItem('ot_last_year', String(year));
        localStorage.setItem('ot_last_month', String(month));
      } catch (e) {}
      await this.loadCurrentMonthData();
    },

    // สลับกลับมาที่เดือนและปีปัจจุบันตามนาฬิกาเครื่องทันที
    async goToCurrentMonth() {
      const now = new Date();
      const sysYear = now.getFullYear() + 543;
      const sysMonth = now.getMonth() + 1;
      await this.setMonthAndYear(sysYear, sysMonth);
    },

    async refreshYearMonthCounts() {
      try {
        const allLogs = await getAllDailyLogs();
        const targetYear = Number(this.currentYear);
        const counts = {};
        for (const l of allLogs) {
          const lY = Number(l.year);
          const lM = Number(l.month);
          const yearMatch = lY === targetYear || lY + 543 === targetYear || lY - 543 === targetYear;
          if (yearMatch && lM >= 1 && lM <= 12) {
            counts[lM] = (counts[lM] || 0) + 1;
          }
        }
        this.yearMonthCounts = counts;
      } catch (err) {
        console.warn('Failed to refresh yearMonthCounts:', err);
      }
    },

    async loadCurrentMonthData() {
      this.isLoading = true;
      try {
        this.dailyLogs = await getDailyLogs(this.currentYear, this.currentMonth);
        this.attendanceScans = await getAttendanceScans(this.currentYear, this.currentMonth);
        this.customHolidays = await getCustomHolidays(this.currentYear, this.currentMonth);
        await this.refreshYearMonthCounts();
      } catch (err) {
        console.error('Failed to load month data:', err);
      } finally {
        this.isLoading = false;
      }
    },

    async addCustomHoliday(holiday) {
      const targetDay = Number(holiday.day);
      const targetYear = Number(holiday.year || this.currentYear);
      const targetMonth = Number(holiday.month || this.currentMonth);
      const saved = await dbSaveCustomHoliday({
        ...holiday,
        day: targetDay,
        year: targetYear,
        month: targetMonth,
        isHoliday: Boolean(holiday.isHoliday)
      });

      // Replace if exists in current state
      const idx = this.customHolidays.findIndex(h => h.id === saved.id || (Number(h.year) === targetYear && Number(h.month) === targetMonth && Number(h.day) === targetDay));
      if (idx >= 0) {
        this.customHolidays[idx] = saved;
      } else {
        this.customHolidays.push(saved);
      }
      this.customHolidays.sort((a, b) => a.day - b.day);
      await this.refreshYearMonthCounts();
      this.triggerAutoSync();
      return saved;
    },

    async removeCustomHoliday(idOrDay) {
      const target = this.customHolidays.find(h => h.id === idOrDay || Number(h.day) === Number(idOrDay));
      if (target) {
        recordHolidayTombstone(target);
      } else {
        recordHolidayTombstone({ year: this.currentYear, month: this.currentMonth, day: idOrDay, id: idOrDay });
      }

      await dbDeleteCustomHoliday(idOrDay, this.currentYear, this.currentMonth);
      this.customHolidays = this.customHolidays.filter(h => h.id !== idOrDay && Number(h.day) !== Number(idOrDay));
      this.triggerAutoSync();
    },

    // Quick Toggle Day Type (Weekday ⇄ Holiday)
    async toggleDayType(day) {
      const targetDay = Number(day);
      const existingCustom = this.customHolidays.find(h => Number(h.day) === targetDay);
      
      const officialInfo = getThaiHoliday(this.currentYear, this.currentMonth, targetDay);
      const weekend = isWeekend(this.currentYear, this.currentMonth, targetDay);
      const isDefaultHoliday = Boolean(officialInfo || weekend);

      let willBeHoliday = false;

      if (existingCustom) {
        // If already custom overridden, remove the override first
        await this.removeCustomHoliday(existingCustom.id);
        
        // Revert target state: if existing custom was holiday, user wants it to be weekday!
        // If reverting to default resulted in the same holiday status, force opposite custom override
        if (existingCustom.isHoliday && isDefaultHoliday) {
          // It was holiday, default is also holiday, user wants WEEKDAY!
          willBeHoliday = false;
          await this.addCustomHoliday({
            day: targetDay,
            year: this.currentYear,
            month: this.currentMonth,
            name: 'วันทำการปกติ (กำหนดเอง)',
            isHoliday: false
          });
        } else if (!existingCustom.isHoliday && !isDefaultHoliday) {
          // It was weekday, default is also weekday, user wants HOLIDAY!
          willBeHoliday = true;
          await this.addCustomHoliday({
            day: targetDay,
            year: this.currentYear,
            month: this.currentMonth,
            name: 'วันหยุดพิเศษ (กำหนดเอง)',
            isHoliday: true
          });
        } else {
          // Clean reversion to default state
          willBeHoliday = isDefaultHoliday;
        }
      } else {
        // No custom override yet: flip opposite to default
        willBeHoliday = !isDefaultHoliday;
        await this.addCustomHoliday({
          day: targetDay,
          year: this.currentYear,
          month: this.currentMonth,
          name: willBeHoliday ? 'วันหยุดพิเศษ (กำหนดเอง)' : 'วันทำการปกติ (กำหนดเอง)',
          isHoliday: willBeHoliday
        });
      }

      // If there is an existing log on this day, update its dayType and normalize times/hours
      const log = this.logsByDay[targetDay];
      if (log) {
        const newDayType = willBeHoliday ? 'holiday' : 'weekday';
        let newStartTime = log.startTime;
        let newEndTime = log.endTime;
        let newHours = log.hours;

        if (newDayType === 'holiday') {
          // Switching from weekday to holiday: standard holiday shift 08:30-16:30
          if (newStartTime === '16:30' || !newStartTime) {
            newStartTime = '08:30';
            newEndTime = '16:30';
            newHours = Math.min(7, Math.max(1, newHours || 7));
          }
        } else {
          // Switching from holiday to weekday: standard weekday OT starts after 16:30
          if (newStartTime === '08:30' || !newStartTime) {
            newStartTime = '16:30';
            const clampedH = Math.min(4, Math.max(1, newHours > 4 ? 4 : newHours));
            newEndTime = `${16 + clampedH}:30`;
            newHours = clampedH;
          } else {
            newHours = Math.min(4, newHours);
          }
        }

        await this.saveLog({
          ...log,
          dayType: newDayType,
          startTime: newStartTime,
          endTime: newEndTime,
          hours: newHours,
        });
      }

      return willBeHoliday;
    },

    async saveLog(logData) {
      const rate = logData.dayType === 'holiday' 
        ? (this.settings.rateHoliday || 60)
        : (this.settings.rateWeekday || 50);

      const maxH = logData.dayType === 'holiday' ? 7 : 4;
      const rawHours = Number(logData.hours) || 0;
      const hours = Math.min(maxH, Math.max(0, rawHours));
      const amount = hours * rate;
      const targetDay = Number(logData.day);

      const item = {
        ...logData,
        day: targetDay,
        year: this.currentYear,
        month: this.currentMonth,
        hours,
        rate,
        amount,
        isClaimed: logData.isClaimed !== undefined ? logData.isClaimed : true
      };

      const saved = await saveDailyLog(item);
      const idx = this.dailyLogs.findIndex(l => l.id === saved.id || Number(l.day) === targetDay);
      if (idx >= 0) {
        this.dailyLogs[idx] = saved;
      } else {
        this.dailyLogs.push(saved);
      }
      this.dailyLogs.sort((a, b) => a.day - b.day);

      // Auto-sync custom holiday override if user explicitly set dayType in modal
      const isDefaultHoliday = Boolean(getThaiHoliday(this.currentYear, this.currentMonth, targetDay) || isWeekend(this.currentYear, this.currentMonth, targetDay));
      const logIsHoliday = saved.dayType === 'holiday';
      if (logIsHoliday !== isDefaultHoliday) {
        await this.addCustomHoliday({
          day: targetDay,
          year: this.currentYear,
          month: this.currentMonth,
          name: logIsHoliday ? 'วันหยุดพิเศษ (กำหนดเอง)' : 'วันทำการปกติ (กำหนดเอง)',
          isHoliday: logIsHoliday
        });
      } else {
        // If changed back to match default, remove any redundant custom override
        const existing = this.customHolidays.find(h => Number(h.day) === targetDay);
        if (existing) {
          await this.removeCustomHoliday(existing.id);
        }
      }

      await this.refreshYearMonthCounts();
      this.triggerAutoSync();
      return saved;
    },

    async deleteLog(id, day = null) {
      const targetDay = (day !== null && day !== undefined) ? Number(day) : (this.dailyLogs.find(l => l.id === id)?.day);
      const existing = targetDay ? this.logsByDay[targetDay] : this.dailyLogs.find(l => l.id === id);

      await deleteDailyLog(id, targetDay ? { year: this.currentYear, month: this.currentMonth, day: targetDay } : null);
      this.dailyLogs = this.dailyLogs.filter(l => {
        if (id && l.id === id) return false;
        if (targetDay && Number(l.day) === targetDay) return false;
        return true;
      });
      if (targetDay) {
        const canonicalKey = `${this.currentYear}-${String(this.currentMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
        const thaiDateKey = `${targetDay} ${THAI_MONTHS[this.currentMonth - 1]} ${this.currentYear}`;
        recordTombstone(canonicalKey);
        recordTombstone(thaiDateKey);
        const altY = this.currentYear > 2400 ? this.currentYear - 543 : this.currentYear + 543;
        recordTombstone(`${altY}-${String(this.currentMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`);
        recordTombstone(`${targetDay} ${THAI_MONTHS[this.currentMonth - 1]} ${altY}`);
      }
      if (existing?.date) {
        recordTombstone(existing.date);
      }
      if (existing?.id) {
        recordTombstone(existing.id);
      }
      if (id) {
        recordTombstone(id);
      }
      await this.refreshYearMonthCounts();
      this.triggerAutoSync();
    },

    async updateSettings(newSettings) {
      this.settings = await dbSaveSettings({ ...this.settings, ...newSettings });
      this.triggerAutoSync();
    },

    async addPreset(preset) {
      const saved = await dbSavePreset(preset);
      this.presets.push(saved);
      await this.refreshYearMonthCounts();
      this.triggerAutoSync();
      return saved;
    },

    async removePreset(id) {
      await dbDeletePreset(id);
      this.presets = this.presets.filter(p => p.id !== id);
      this.triggerAutoSync();
    },

    // Import and parse PDF
    async importPdf(file) {
      this.isLoading = true;
      try {
        const parsed = await parseAttendancePdf(file);
        
        // Auto-update year and month if found in PDF
        if (parsed.year) this.currentYear = parsed.year;
        if (parsed.month) this.currentMonth = parsed.month;
        try {
          localStorage.setItem('ot_last_year', String(this.currentYear));
          localStorage.setItem('ot_last_month', String(this.currentMonth));
        } catch (e) {}

        // Auto-detect and populate user profile if empty
        const updates = {};
        if (parsed.employeeName && !this.settings.employeeName) updates.employeeName = parsed.employeeName;
        if (parsed.position && !this.settings.position) updates.position = parsed.position;
        if (parsed.department && !this.settings.department) updates.department = parsed.department;
        if (Object.keys(updates).length > 0) {
          await this.updateSettings(updates);
        }

        // Save Scans to DB & reload logs/holidays for the PDF's month so reconciliation compares the exact same month
        await saveAttendanceScans(this.currentYear, this.currentMonth, parsed.records);
        this.dailyLogs = await getDailyLogs(this.currentYear, this.currentMonth);
        this.attendanceScans = await getAttendanceScans(this.currentYear, this.currentMonth);
        this.customHolidays = await getCustomHolidays(this.currentYear, this.currentMonth);
        this.triggerAutoSync();

        return { success: true, count: parsed.records.length };
      } catch (err) {
        console.error('Failed to parse PDF:', err);
        throw err;
      } finally {
        this.isLoading = false;
      }
    },

    // Auto resolve all discrepancies by syncing hours & times to PDF scans
    async autoResolveAll() {
      const scansMap = {};
      for (const scan of this.attendanceScans) scansMap[scan.day] = scan;

      for (const log of this.dailyLogs) {
        const rawScan = scansMap[log.day];
        if (!rawScan) continue;
        const customHol = this.customHolidays.find(h => Number(h.day) === Number(log.day));
        const { scan, expectedHours, isScanHoliday } = resolveScanExpectation(rawScan, customHol);
        if (expectedHours > 0) {
          const sTime = scan.scanIn || (isScanHoliday ? '08:30' : '16:30');
          const eTime = scan.scanOut || '16:30';

          // Adjust log hours and times to actual scan
          await this.saveLog({
            ...log,
            dayType: isScanHoliday ? 'holiday' : 'weekday',
            hours: expectedHours,
            startTime: sTime,
            endTime: eTime,
            scanOut: scan.scanOut,
            scanIn: scan.scanIn,
            isClaimed: true,
          });
        }
      }

      // Add unlogged scans as new entries with default preset
      const defaultDesc = this.presets[0]?.description || 'ปฏิบัติหน้าที่ตามที่ได้รับมอบหมาย';
      for (const rawScan of this.attendanceScans) {
        const customHol = this.customHolidays.find(h => Number(h.day) === Number(rawScan.day));
        const { scan, expectedHours, isScanHoliday } = resolveScanExpectation(rawScan, customHol);
        if (expectedHours > 0) {
          const exists = this.dailyLogs.some(l => l.day === scan.day);
          if (!exists) {
            const sTime = scan.scanIn || (isScanHoliday ? '08:30' : '16:30');
            const eTime = scan.scanOut || '16:30';

            await this.saveLog({
              day: scan.day,
              date: scan.date,
              dayType: isScanHoliday ? 'holiday' : 'weekday',
              startTime: sTime,
              endTime: eTime,
              hours: expectedHours,
              taskDesc: defaultDesc,
              scanIn: scan.scanIn,
              scanOut: scan.scanOut,
              isClaimed: true
            });
          }
        }
      }
    },

    // Export Excel
    async downloadExcel() {
      return await exportToExcel({
        settings: this.settings,
        year: this.currentYear,
        month: this.currentMonth,
        logs: this.dailyLogs
      });
    },

    // Export Word
    async downloadWord() {
      return await exportToWord({
        settings: this.settings,
        year: this.currentYear,
        month: this.currentMonth,
        logs: this.dailyLogs
      });
    },

    // Backup & Restore Actions
    async backupData() {
      return await exportDatabaseBackup();
    },

    async restoreData(file) {
      this.isLoading = true;
      try {
        const result = await importDatabaseBackup(file);
        this.settings = await getSettings();
        this.presets = await getPresets();

        // If the backup contains logs, align current view to the restored log's month/year
        if (result.firstLog?.year && result.firstLog?.month) {
          const lYear = Number(result.firstLog.year);
          const lMonth = Number(result.firstLog.month);
          if (lYear > 0 && lMonth >= 1 && lMonth <= 12) {
            this.currentYear = lYear;
            this.currentMonth = lMonth;
            localStorage.setItem('ot_last_year', String(this.currentYear));
            localStorage.setItem('ot_last_month', String(this.currentMonth));
          }
        }

        await this.loadCurrentMonthData();
        // Immediately sync to Google Drive to propagate restored data and clear cloud tombstones
        try {
          await this.syncGoogleDrive(false);
        } catch (e) {
          console.warn('Sync after restore failed quietly:', e);
        }
        return result;
      } finally {
        this.isLoading = false;
      }
    },

    // Authentication Actions
    login(pin) {
      const validPin = this.settings.pin || '1234';
      if (String(pin).trim() === String(validPin).trim()) {
        this.isAuthenticated = true;
        return true;
      }
      return false;
    },

    logout() {
      this.isAuthenticated = false;
    },

    async updatePin(newPin) {
      await this.updateSettings({ pin: newPin });
    },

    // Clear / Reset Database Data
    async clearDatabase() {
      await clearAllData();
      this.dailyLogs = [];
      this.attendanceScans = [];
      this.customHolidays = [];
      this.yearMonthCounts = {};
    },

    // ---------------- Google Drive Cloud Sync Actions ----------------
    initCloudSync() {
      try {
        this.cloudSync.isConnected = isGoogleConnected();
        this.cloudSync.user = getGoogleUser();
        this.cloudSync.autoSync = isAutoSyncEnabled();
        this.cloudSync.lastSyncTime = getLastSyncTime();
        this.cloudSync.clientId = getClientId();
        this.cloudSync.isTokenExpired = isTokenExpired();
      } catch (e) {
        console.warn('Failed to init cloud sync state:', e);
      }
    },

    async loginGoogle() {
      this.cloudSync.isSyncing = true;
      this.cloudSync.showLoadingOverlay = true;
      this.cloudSync.syncStage = 'กำลังรอการยืนยันตัวตนจากบัญชี Google...';
      this.cloudSync.error = null;
      try {
        const { profile } = await loginGoogleDrive({ promptConsent: true });
        this.cloudSync.isConnected = true;
        this.cloudSync.user = profile;
        this.cloudSync.syncStage = 'ยืนยันตัวตนสำเร็จ! กำลังโหลดข้อมูลจาก Google Drive...';
        // Immediate bidirectional sync on login (bypass self-lock held by loginGoogle)
        const syncResult = await this.syncGoogleDrive(true, { bypassLock: true });
        return { success: true, profile, syncResult };
      } catch (err) {
        this.cloudSync.isTokenExpired = true;
        this.cloudSync.error = err.message || 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ';
        throw err;
      } finally {
        this.cloudSync.isSyncing = false;
        this.cloudSync.showLoadingOverlay = false;
        this.cloudSync.syncStage = '';
      }
    },

    async saveManualToken(token) {
      this.cloudSync.isSyncing = true;
      this.cloudSync.showLoadingOverlay = true;
      this.cloudSync.syncStage = 'กำลังตรวจสอบ Token และโหลดข้อมูลจาก Google Drive...';
      this.cloudSync.error = null;
      try {
        const { profile } = await setManualAccessToken(token);
        this.cloudSync.isConnected = true;
        this.cloudSync.user = profile;
        const syncResult = await this.syncGoogleDrive(true, { bypassLock: true });
        return { success: true, profile, syncResult };
      } catch (err) {
        this.cloudSync.error = err.message || 'บันทึก Token ไม่สำเร็จ';
        throw err;
      } finally {
        this.cloudSync.isSyncing = false;
        this.cloudSync.showLoadingOverlay = false;
        this.cloudSync.syncStage = '';
      }
    },

    getOAuthUrl() {
      return getDirectOAuthUrl();
    },

    disconnectGoogle() {
      disconnectGoogleDrive();
      this.cloudSync.isConnected = false;
      this.cloudSync.user = null;
      this.cloudSync.error = null;
      this.cloudSync.lastSyncTime = null;
    },

    toggleAutoSync(val) {
      this.cloudSync.autoSync = val;
      setAutoSync(val);
    },

    updateClientId(newId) {
      setClientId(newId);
      this.cloudSync.clientId = getClientId();
    },

    async syncGoogleDrive(allowPrompt = false, { bypassLock = false } = {}) {
      if (this.cloudSync.isSyncing && !bypassLock) return;
      if (!this.cloudSync.isConnected && !allowPrompt) return;

      this.cloudSync.isSyncing = true;
      if (!this.cloudSync.syncStage) {
        this.cloudSync.syncStage = 'กำลังโหลดข้อมูลจาก Google Drive...';
      }
      this.cloudSync.error = null;
      try {
        const res = await syncWithGoogleDrive({
          allowPrompt,
          onProgress: (msg) => {
            this.cloudSync.syncStage = msg;
          }
        });
        this.cloudSync.lastSyncTime = res.lastSync;
        this.cloudSync.isTokenExpired = false;
        this.cloudSync.syncStage = 'กำลังเปิดข้อมูลในปฏิทิน...';
        // Refresh local store immediately so UI & InitialSetupModal react without manual page reload
        const loadedSettings = await getSettings();
        if (loadedSettings.employeeName && !loadedSettings.isConfigured) {
          loadedSettings.isConfigured = true;
          await dbSaveSettings(loadedSettings);
        }
        this.settings = loadedSettings;
        this.presets = await getPresets();
        await this.loadCurrentMonthData();

        // Auto-navigate to latest month with data if current month has no logs
        if (this.dailyLogs.length === 0) {
          await this.alignToLatestMonthWithData();
        }

        return res;
      } catch (err) {
        console.warn('Google Drive Sync error:', err);
        if (err.message && err.message.includes('หมดอายุ')) {
          this.cloudSync.isTokenExpired = true;
        }
        this.cloudSync.error = err.message || 'การซิงค์ข้อมูลกับ Google Drive ขัดข้อง';
        throw err;
      } finally {
        if (!bypassLock) {
          this.cloudSync.isSyncing = false;
          this.cloudSync.syncStage = '';
        }
      }
    },

    async alignToLatestMonthWithData() {
      try {
        const allLogs = await getAllDailyLogs();
        if (allLogs && allLogs.length > 0) {
          const sorted = [...allLogs].sort((a, b) => {
            const yA = Number(a.year) > 2400 ? Number(a.year) : Number(a.year) + 543;
            const yB = Number(b.year) > 2400 ? Number(b.year) : Number(b.year) + 543;
            const scoreA = yA * 10000 + (Number(a.month) || 0) * 100 + (Number(a.day) || 0);
            const scoreB = yB * 10000 + (Number(b.month) || 0) * 100 + (Number(b.day) || 0);
            return scoreB - scoreA;
          });
          const latest = sorted[0];
          if (latest.year && latest.month && (Number(latest.year) !== this.currentYear || Number(latest.month) !== this.currentMonth)) {
            this.currentYear = Number(latest.year);
            this.currentMonth = Number(latest.month);
            localStorage.setItem('ot_last_year', String(this.currentYear));
            localStorage.setItem('ot_last_month', String(this.currentMonth));
            await this.loadCurrentMonthData();
          }
        }
      } catch (e) {
        console.warn('Failed to align month to latest data:', e);
      }
    },

    // Disaster Recovery: Fetch Revision History from Google Drive
    async fetchCloudRevisions() {
      const token = await getValidAccessToken({ allowPrompt: true });
      const activeFile = await findSyncFile(token);
      if (!activeFile?.id) {
        throw new Error('ไม่พบไฟล์สำรองบน Google Drive');
      }
      const revisions = await getCloudRevisions(token, activeFile.id);
      return { file: activeFile, revisions };
    },

    // Disaster Recovery: Restore a specific Revision from Google Drive
    async restoreFromCloudRevision(revisionId, fileId) {
      this.isLoading = true;
      try {
        const token = await getValidAccessToken({ allowPrompt: true });
        const targetFileId = fileId || (await findSyncFile(token))?.id;
        if (!targetFileId) throw new Error('ไม่พบรหัสไฟล์บน Google Drive');

        const revisionData = await downloadCloudRevision(token, targetFileId, revisionId);
        const result = await restoreBackupData(revisionData);

        this.settings = await getSettings();
        this.presets = await getPresets();
        await this.loadCurrentMonthData();

        if (this.dailyLogs.length === 0) {
          await this.alignToLatestMonthWithData();
        }

        // Immediately sync restored version back to Google Drive to ensure cloud is in sync
        try {
          await this.syncGoogleDrive(false);
        } catch (e) {
          console.warn('Sync after revision restore failed quietly:', e);
        }

        return result;
      } finally {
        this.isLoading = false;
      }
    },

    // Disaster Recovery: List all files in Google Drive appDataFolder
    async fetchAllCloudFiles() {
      const token = await getValidAccessToken({ allowPrompt: true });
      return await listAllCloudFiles(token);
    },

    // Disaster Recovery: Restore a specific File from Google Drive
    async restoreFromCloudFile(fileId) {
      this.isLoading = true;
      try {
        const token = await getValidAccessToken({ allowPrompt: true });
        const fileData = await downloadSyncFile(token, fileId);
        const result = await restoreBackupData(fileData);

        this.settings = await getSettings();
        this.presets = await getPresets();
        await this.loadCurrentMonthData();

        if (this.dailyLogs.length === 0) {
          await this.alignToLatestMonthWithData();
        }

        try {
          await this.syncGoogleDrive(false);
        } catch (e) {
          console.warn('Sync after file restore failed quietly:', e);
        }

        return result;
      } finally {
        this.isLoading = false;
      }
    },

    triggerAutoSync() {
      if (!this.cloudSync.isConnected || !this.cloudSync.autoSync) return;
      if (this._autoSyncTimer) clearTimeout(this._autoSyncTimer);
      this._autoSyncTimer = setTimeout(async () => {
        try {
          await this.syncGoogleDrive(false);
        } catch (e) {
          console.warn('Auto-sync failed quietly:', e);
        }
      }, 2500);
    }
  }
});

