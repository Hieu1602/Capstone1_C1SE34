/**
 * ============================================================================
 * TỆP: usePatientStore.ts
 * TÁC GIẢ: Phan Nguyễn Giáng My
 * MÔ TẢ:
 *   Domain Store quản lý hồ sơ bệnh án điện tử (Patient Medical Record),
 *   lịch nhắc uống thuốc & dinh dưỡng (Reminders) và đăng ký khuôn mặt AI
 *   (Face Enrollment) cho người cao tuổi.
 * ============================================================================
 */

import { create } from 'zustand';
import { remindersApi, patientApi } from '../services/api';

// ---- Định nghĩa kiểu dữ liệu (Types) ----
export interface MedicalConditionItem {
  id: string;
  name: string;
  severity: 'warning' | 'danger' | 'info';
  note: string;
}

export interface PatientMedicalRecord {
  id?: string | number;
  patient_id: number;
  name: string;
  birth_year: string;
  age: number;
  gender: string;
  blood_type: string;
  height_cm: number;
  weight_kg: number;
  bmi: number;
  security_badge: string;
  conditions: MedicalConditionItem[];
  drug_allergies: string;
  food_allergies: string;
  dietary_notes: string;
  doctor_name: string;
  doctor_phone: string;
  doctor_specialty: string;
  hospital: string;
  next_appointment: string;
  doctor_avatar_url?: string | null;
  avatar_url?: string | null;
  has_face_enrolled?: boolean;
  target_date?: string;
  daily_vitals?: any[];
  daily_events?: any[];
}

export interface ReminderItem {
  id: string;
  name: string;
  time: string;
  session: 'MORNING' | 'NOON' | 'EVENING' | string;
  dose: string;
  purpose: string;
  instructions?: string;
  taken: boolean;
  takenAt?: string;
  snoozedUntil?: string;
}

export interface RemindersData {
  date: string;
  total_medications: number;
  completed_medications: number;
  hub_voice_reminder_enabled: boolean;
  medications: ReminderItem[];
  meals: Array<{ name: string; time: string; completed: boolean; note: string }>;
  hydrations?: Array<{ id?: string; time: string; amount: string; note: string; done: boolean }>;
  doctor_prescriptions?: any[];
}

export const DEFAULT_MEDICATIONS: ReminderItem[] = [];

interface PatientState {
  patientRecord: PatientMedicalRecord | null;
  patientsList: any[];
  activePatientId: string | number | null;
  todayReminders: RemindersData | null;
  isLoadingReminders: boolean;
  isLoadingPatient: boolean;
  isLoadingList: boolean;

  // Actions
  fetchReminders: (patientId?: string | number) => Promise<RemindersData | null>;
  markMedicationTaken: (idOrName: string, taken?: boolean, takenAt?: string, patientId?: string | number) => Promise<void>;
  snoozeMedication: (idOrName: string, minutes?: number) => void;
  fetchPatientsList: () => Promise<any[]>;
  setActivePatientId: (patientId: string | number) => void;
  createPatient: (data: any) => Promise<any>;
  deletePatient: (patientId: string | number) => Promise<boolean>;
  fetchPatientRecord: (patientId?: number | string | null, target_date?: string) => Promise<PatientMedicalRecord | null>;
  updatePatientRecord: (patientId: number | string, data: Partial<PatientMedicalRecord>) => Promise<PatientMedicalRecord | null>;
  enrollPatientFace: (patientId: number | string, formData: FormData) => Promise<any>;
  resetPatientStore: () => void;
}

const notifiedMedDueIds = new Set<string>();

export const usePatientStore = create<PatientState>()((set, get) => ({
  patientRecord: null,
  patientsList: [],
  activePatientId: null,
  todayReminders: {
    date: new Date().toISOString().split('T')[0],
    total_medications: 0,
    completed_medications: 0,
    hub_voice_reminder_enabled: true,
    medications: [],
    meals: [],
  },
  isLoadingReminders: false,
  isLoadingPatient: false,
  isLoadingList: false,

  fetchPatientsList: async () => {
    // Kiểm tra quyền tài khoản và hộ gia đình trước khi gọi API để chặn tải bệnh nhân khi chưa có nhà.
    try {
      const authState = require('./useAuthStore').useAuthStore.getState();
      const isSpecial = authState.userRole === 'admin' || authState.userRole === 'doctor' || authState.role === 'admin' || authState.role === 'doctor';
      if (!isSpecial && (!authState.household_id || authState.has_house === false)) {
        set({ patientsList: [], activePatientId: null, patientRecord: null, isLoadingList: false });
        return [];
      }
    } catch {}

    set({ isLoadingList: true });
    // Gọi API lấy danh sách người cao tuổi, đồng bộ hồ sơ đang chọn và xóa rỗng state nếu mất kết nối.
    try {
      const res = await patientApi.list();
      if (Array.isArray(res.data)) {
        // Kiểm tra lại hộ gia đình sau phản hồi API để tránh ghi đè danh sách bệnh nhân nếu người dùng vừa rời hộ.
        try {
          const currentAuth = require('./useAuthStore').useAuthStore.getState();
          const currentIsSpecial = currentAuth.userRole === 'admin' || currentAuth.userRole === 'doctor' || currentAuth.role === 'admin' || currentAuth.role === 'doctor';
          if (!currentIsSpecial && (!currentAuth.household_id || currentAuth.has_house === false)) {
            set({ patientsList: [], activePatientId: null, patientRecord: null, isLoadingList: false });
            return [];
          }
        } catch {}

        const list = res.data.filter((p: any) => p && (p.name || p.full_name));
        const currentActive = get().activePatientId;
        const exists = list.some((p: any) => p.id === currentActive || p.elderly_id === currentActive);
        const newActive = exists ? currentActive : (list[0]?.id || list[0]?.elderly_id || null);
        set({
          patientsList: list,
          activePatientId: newActive,
          patientRecord: list.length === 0 ? null : get().patientRecord,
          isLoadingList: false,
        });
        if (newActive) {
          get().fetchPatientRecord(newActive);
        } else {
          set({ patientRecord: null });
        }
        return list;
      }
    } catch (e) {
      console.warn('fetchPatientsList API fallback:', e);
    }
    set({ patientsList: [], activePatientId: null, patientRecord: null, isLoadingList: false });
    return [];
  },

  setActivePatientId: (patientId: string | number) => {
    set({ activePatientId: patientId });
    get().fetchPatientRecord(patientId);
  },

  createPatient: async (data: any) => {
    // Gửi yêu cầu tạo hồ sơ bệnh nhân mới, tải lại danh sách và tự động chọn người vừa tạo hoặc ném lỗi API.
    try {
      const res = await patientApi.create(data);
      if (res.data) {
        await get().fetchPatientsList();
        if (res.data.id) {
          get().setActivePatientId(res.data.id);
        }
        return res.data;
      }
    } catch (e) {
      console.warn('createPatient API error:', e);
      throw e;
    }
    return null;
  },

  deletePatient: async (patientId: string | number) => {
    // Gọi API xóa hồ sơ bệnh nhân, cập nhật lại danh sách và chuyển sang người kế tiếp hoặc báo lỗi nếu thất bại.
    try {
      const res = await patientApi.delete(patientId);
      if (res.data?.success) {
        const updatedList = await get().fetchPatientsList();
        const nextId = updatedList[0]?.id || updatedList[0]?.elderly_id || null;
        if (nextId) {
          get().setActivePatientId(nextId);
        } else {
          set({ activePatientId: null, patientRecord: null });
        }
        return true;
      }
    } catch (e) {
      console.warn('deletePatient API error:', e);
      throw e;
    }
    return false;
  },

  fetchReminders: async (patientId?: string | number) => {
    // Kiểm tra quyền tài khoản và hộ gia đình trước khi tải nhắc nhở để tránh gọi API thừa khi chưa vào hộ.
    try {
      const authState = require('./useAuthStore').useAuthStore.getState();
      const isSpecial = authState.userRole === 'admin' || authState.userRole === 'doctor' || authState.role === 'admin' || authState.role === 'doctor';
      if (!isSpecial && (!authState.household_id || authState.has_house === false)) {
        set({
          todayReminders: {
            date: new Date().toISOString().split('T')[0],
            total_medications: 0,
            completed_medications: 0,
            hub_voice_reminder_enabled: true,
            medications: [],
            meals: [],
          },
          isLoadingReminders: false,
        });
        return null;
      }
    } catch {}

    set({ isLoadingReminders: true });
    // Tải lịch nhắc uống thuốc hôm nay, lọc trùng đơn bác sĩ, bắn thông báo khi đến giờ và fallback giữ state cũ.
    try {
      const firstPatient = get().patientsList?.[0];
      const targetId = patientId || get().activePatientId || firstPatient?.id || firstPatient?.elderly_id || undefined;
      const res = await remindersApi.getToday(targetId);
      if (res.data) {
        const rawMeds = Array.isArray(res.data.medications) ? res.data.medications : [];
        const rxKeys = new Set(
          rawMeds
            .filter((m: any) => String(m.id || '').startsWith('rx-med-'))
            .map((m: any) => `${m.name}__${m.time}`)
        );
        const dedupedRaw = rawMeds.filter(
          (m: any) => String(m.id || '').startsWith('rx-med-') || !rxKeys.has(`${m.name}__${m.time}`)
        );
        const meds: ReminderItem[] = dedupedRaw.map((m: any) => ({
          ...m,
          takenAt: m.takenAt || undefined,
          instructions: m.instructions !== undefined && m.instructions !== null ? String(m.instructions) : undefined,
        }));
        const completed = meds.filter((m: any) => m.taken).length;
        const normalized: RemindersData = {
          ...res.data,
          medications: meds,
          total_medications: meds.length,
          completed_medications: completed,
        };
        set({ todayReminders: normalized, isLoadingReminders: false });

        // Bắn thông báo lên thanh thông báo Android (ting ting) khi có cữ thuốc đến giờ uống (±15 phút) chưa uống
        try {
          const { notificationService } = require('../services/notificationService');
          const now = new Date();
          const todayKey = normalized.date || now.toISOString().split('T')[0];
          for (const med of meds) {
            if (!med.taken && med.time) {
              const [h, m] = med.time.split(':').map((v: string) => parseInt(v, 10) || 0);
              const medDate = new Date();
              medDate.setHours(h, m, 0, 0);
              const diffMin = Math.floor((now.getTime() - medDate.getTime()) / 60000);
              const dedupKey = `${todayKey}_${med.id || med.name}_${med.time}`;
              if (diffMin >= -15 && diffMin <= 60 && !notifiedMedDueIds.has(dedupKey)) {
                notifiedMedDueIds.add(dedupKey);
                notificationService.showTingTingNotification?.(
                  `💊 Nhắc uống thuốc (${med.time})`,
                  `Đã đến giờ uống thuốc "${med.name}" (${med.dose || '1 liều'}). Cụ nhớ uống thuốc đúng giờ nhé!`,
                  { alert_type: 'MEDICATION_REMINDER', reminder_id: med.id }
                );
              }
            }
          }
        } catch {}

        return normalized;
      }
    } catch (e) {
      console.warn('fetchReminders API fallback:', e);
    }
    set((state) => ({
      todayReminders: state.todayReminders || {
        date: new Date().toISOString().split('T')[0],
        total_medications: 0,
        completed_medications: 0,
        hub_voice_reminder_enabled: true,
        medications: [],
        meals: [],
      },
      isLoadingReminders: false,
    }));
    return null;
  },

  markMedicationTaken: async (idOrName: string, taken: boolean = true, takenAt?: string, patientId?: string | number) => {
    const timeStr = takenAt || new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

    // Save previous state for rollback if server synchronization fails
    const currentMeds = get().todayReminders?.medications || [];
    const prevItem = currentMeds.find((m) => m.id === idOrName || m.name === idOrName);
    const prevTaken = prevItem ? prevItem.taken : false;
    const prevTakenAt = prevItem ? prevItem.takenAt : undefined;

    // Optimistic update
    set((state) => {
      const currentList = state.todayReminders?.medications || [];

      const updated = currentList.map((m) => {
        if (m.id === idOrName || m.name === idOrName) {
          return {
            ...m,
            taken,
            takenAt: taken ? timeStr : undefined,
          };
        }
        return m;
      });

      const completedCount = updated.filter((m) => m.taken).length;
      return {
        todayReminders: state.todayReminders
          ? {
              ...state.todayReminders,
              total_medications: updated.length,
              completed_medications: completedCount,
              medications: updated,
            }
          : {
              date: new Date().toISOString().split('T')[0],
              total_medications: updated.length,
              completed_medications: completedCount,
              hub_voice_reminder_enabled: true,
              medications: updated,
              meals: [],
            },
      };
    });

    // Đồng bộ trạng thái đã uống thuốc lên máy chủ và hoàn tác cập nhật lạc quan trên giao diện nếu API gặp lỗi.
    try {
      if (idOrName && !idOrName.startsWith('med-')) {
        const firstPatient = get().patientsList?.[0];
        const targetId = patientId || get().activePatientId || firstPatient?.id || firstPatient?.elderly_id || undefined;
        await remindersApi.toggle(idOrName, targetId, taken);
      }
    } catch (error) {
      console.warn('markMedicationTaken API toggle failed, rolling back optimistic update:', error);
      // Rollback optimistic update to prevent UI/server desync
      set((state) => {
        const currentList = state.todayReminders?.medications || [];
        const reverted = currentList.map((m) => {
          if (m.id === idOrName || m.name === idOrName) {
            return {
              ...m,
              taken: prevTaken,
              takenAt: prevTakenAt,
            };
          }
          return m;
        });
        const completedCount = reverted.filter((m) => m.taken).length;
        return {
          todayReminders: state.todayReminders
            ? {
                ...state.todayReminders,
                total_medications: reverted.length,
                completed_medications: completedCount,
                medications: reverted,
              }
            : null,
        };
      });
      throw error;
    }
  },

  snoozeMedication: (idOrName: string, minutes: number = 15) => {
    const nextTime = new Date(Date.now() + minutes * 60000);
    const timeStr = nextTime.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    set((state) => {
      if (!state.todayReminders?.medications) return state;
      const updated = state.todayReminders.medications.map((m) => {
        if (m.id === idOrName || m.name === idOrName) {
          return { ...m, snoozedUntil: timeStr };
        }
        return m;
      });
      return {
        todayReminders: {
          ...state.todayReminders,
          medications: updated,
        },
      };
    });
  },

  fetchPatientRecord: async (patientId?: number | string | null, target_date?: string) => {
    // Kiểm tra quyền và hộ gia đình trước khi tải bệnh án nhằm chặn gọi API khi tài khoản chưa thuộc hộ nào.
    try {
      const authState = require('./useAuthStore').useAuthStore.getState();
      const isSpecial = authState.userRole === 'admin' || authState.userRole === 'doctor' || authState.role === 'admin' || authState.role === 'doctor';
      // Chặn tải bệnh án nếu không phải bác sĩ hay quản trị viên mà tài khoản chưa tham gia hộ gia đình nào.
      if (!isSpecial && (!authState.household_id || authState.has_house === false)) {
        set({ patientRecord: null, isLoadingPatient: false });
        return null;
      }
    } catch {}

    const targetId = patientId ?? get().activePatientId;
    // Thoát sớm và xóa sạch bệnh án đang hiển thị nếu chưa xác định được mã người cao tuổi cần truy vấn.
    if (!targetId) {
      set({ patientRecord: null, isLoadingPatient: false });
      return null;
    }
    set({ isLoadingPatient: true });
    // Gọi API lấy hồ sơ bệnh án chi tiết theo mã bệnh nhân và ngày chọn, đặt rỗng fallback nếu truy vấn lỗi.
    try {
      const res = await patientApi.getMedicalRecord(targetId, target_date);
      if (res.data && res.data.name && res.data.name.trim() !== '') {
        set({ patientRecord: res.data, isLoadingPatient: false });
        return res.data;
      }
    } catch (e) {
      console.warn('fetchPatientRecord API fallback:', e);
    }
    set({ patientRecord: null, isLoadingPatient: false });
    return null;
  },

  updatePatientRecord: async (patientId: number | string = 1, data: Partial<PatientMedicalRecord>) => {
    // Cập nhật ngay vào state để giao diện phản hồi tức thì
    set((state) => ({
      patientRecord: state.patientRecord ? { ...state.patientRecord, ...data } : (data as PatientMedicalRecord),
    }));
    // Gửi cập nhật hồ sơ bệnh án lên máy chủ và ghi nhận lỗi dự phòng mà không làm gián đoạn phản hồi giao diện.
    try {
      const res = await patientApi.updateMedicalRecord(patientId, data);
      if (res.data) {
        set((state) => ({
          patientRecord: state.patientRecord ? { ...state.patientRecord, ...res.data } : res.data,
        }));
        return res.data;
      }
    } catch (e) {
      console.warn('updatePatientRecord API fallback:', e);
    }
    return null;
  },

  enrollPatientFace: async (patientId: number | string, formData: FormData) => {
    // Tải ảnh khuôn mặt đăng ký AI, thêm timestamp chống cache ảnh đại diện và ném lỗi nếu API thất bại.
    try {
      const res = await patientApi.enrollFace(patientId, formData);
      if (res.data) {
        const freshAvatarUrl = res.data.avatar_url
          ? `${res.data.avatar_url}${res.data.avatar_url.includes('?') ? '&' : '?'}t=${Date.now()}`
          : res.data.avatar_url;
        const targetId = String(res.data.elderly_id || patientId);
        set((state) => ({
          patientRecord: state.patientRecord
            ? {
                ...state.patientRecord,
                avatar_url: freshAvatarUrl,
                has_face_enrolled: true,
              }
            : state.patientRecord,
          patientsList: (state.patientsList || []).map((p: any) =>
            String(p.id) === targetId
              ? { ...p, avatar_url: freshAvatarUrl, has_face_enrolled: true }
              : p
          ),
        }));
        return res.data;
      }
    } catch (e) {
      console.warn('enrollPatientFace API error:', e);
      throw e;
    }
    return null;
  },

  resetPatientStore: () =>
    set({
      patientRecord: null,
      patientsList: [],
      activePatientId: null,
      todayReminders: {
        date: new Date().toISOString().split('T')[0],
        total_medications: 0,
        completed_medications: 0,
        hub_voice_reminder_enabled: true,
        medications: [],
        meals: [],
      },
      isLoadingReminders: false,
      isLoadingPatient: false,
      isLoadingList: false,
    }),
}));
