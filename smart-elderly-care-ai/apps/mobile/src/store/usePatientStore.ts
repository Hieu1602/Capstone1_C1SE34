/**
 * ============================================================================
 * TỔNG QUAN FILE: usePatientStore.ts
 * ============================================================================
 * - Tác giả: Phan Nguyễn Giáng My
 * - Vai trò: Zustand Domain Store chuyên trách quản lý:
 *     1. Danh sách người cao tuổi trong hộ gia đình / phạm vi theo dõi (`patientsList`, `activePatientId`).
 *     2. Hồ sơ bệnh án điện tử (`patientRecord`: bệnh nền, dị ứng, bác sĩ phụ trách, lịch hẹn).
 *     3. Lịch nhắc uống thuốc, bữa ăn, uống nước trong ngày (`todayReminders`) kèm thông báo đến giờ.
 *     4. Đăng ký khuôn mặt AI (ArcFace Face Enrollment) cho người cao tuổi.
 * - Ai gọi / Nơi sử dụng:
 *     - Các màn hình Mobile: `HomeScreen.tsx`, `PatientMedicalRecordScreen.tsx`,
 *       `MedicationReminderScreen.tsx`, `AlertsListScreen.tsx`, `MedicalReportScreen.tsx`,
 *       `SmartbandDetailScreen.tsx`, `AlgoConfigScreen.tsx`, `RegisterScreen.tsx`.
 *     - Điều hướng & Thành phần dùng chung: `AppNavigator.tsx`, `IncidentAlertCard.tsx`,
 *       `AlertDetailModal.tsx`, `MedicationAlertCard.tsx`.
 *     - Store liên quan: `useVitalStore.ts` (gộp lại qua Facade), `useAuthStore.ts` (gọi `resetPatientStore` khi đăng xuất/đổi hộ), `store/index.ts`.
 * - Luồng dữ liệu:
 *     UI Screen -> gọi action của `usePatientStore` -> kiểm tra trạng thái hộ gia đình từ `useAuthStore`
 *     -> gọi REST API (`patientApi` / `remindersApi` trong `services/api.ts`) -> cập nhật Zustand state
 *     -> React Native tự động re-render các component đang subscribe.
 * ============================================================================
 */

import { create } from 'zustand';
import { remindersApi, patientApi } from '../services/api';

// ---- Định nghĩa kiểu dữ liệu (Types) ----

/** Một mục bệnh lý nền hoặc tình trạng sức khỏe trong hồ sơ bệnh án của người cao tuổi. */
export interface MedicalConditionItem {
  /** Mã định danh duy nhất của bệnh nền. */
  id: string;
  /** Tên bệnh lý (ví dụ: "Tăng huyết áp", "Đái tháo đường type 2"). */
  name: string;
  /** Mức độ nghiêm trọng dùng để tô màu thẻ cảnh báo trên UI. */
  severity: 'warning' | 'danger' | 'info';
  /** Ghi chú lâm sàng hoặc hướng dẫn theo dõi thêm. */
  note: string;
}

/** Cấu trúc đầy đủ của Hồ sơ bệnh án điện tử (Patient Medical Record) trả về từ Backend. */
export interface PatientMedicalRecord {
  /** ID bản ghi hồ sơ (có thể là UUID string hoặc number tùy endpoint). */
  id?: string | number;
  /** ID người cao tuổi (elderly_id) tương ứng trong CSDL. */
  patient_id: number;
  /** Họ và tên đầy đủ của người cao tuổi. */
  name: string;
  /** Năm sinh dạng chuỗi (ví dụ: "1948"). */
  birth_year: string;
  /** Tuổi hiện tại (tính theo năm sinh). */
  age: number;
  /** Giới tính thô từ backend (sẽ được format sang tiếng Việt qua `formatGenderVN`). */
  gender: string;
  /** Nhóm máu (ví dụ: "O+", "A+"). */
  blood_type: string;
  /** Chiều cao (đơn vị cm). */
  height_cm: number;
  /** Cân nặng (đơn vị kg). */
  weight_kg: number;
  /** Chỉ số khối cơ thể BMI. */
  bmi: number;
  /** Nhãn/mã bảo mật nhận diện hồ sơ. */
  security_badge: string;
  /** Danh sách các bệnh lý nền đang theo dõi. */
  conditions: MedicalConditionItem[];
  /** Thông tin dị ứng thuốc (chuỗi mô tả). */
  drug_allergies: string;
  /** Thông tin dị ứng thực phẩm. */
  food_allergies: string;
  /** Ghi chú chế độ dinh dưỡng / kiêng cữ. */
  dietary_notes: string;
  /** Tên bác sĩ điều trị chính. */
  doctor_name: string;
  /** Số điện thoại liên hệ bác sĩ. */
  doctor_phone: string;
  /** Chuyên khoa của bác sĩ. */
  doctor_specialty: string;
  /** Bệnh viện / cơ sở y tế công tác. */
  hospital: string;
  /** Thời gian hoặc mô tả lịch tái khám kế tiếp. */
  next_appointment: string;
  /** URL ảnh đại diện của bác sĩ (có thể null). */
  doctor_avatar_url?: string | null;
  /** URL ảnh đại diện / khuôn mặt đã đăng ký của người cao tuổi (có thể null). */
  avatar_url?: string | null;
  /** Cờ cho biết người cao tuổi đã đăng ký khuôn mặt AI (ArcFace) để nhận diện trên Camera chưa. */
  has_face_enrolled?: boolean;
  /** Ngày mục tiêu đang xem dữ liệu lịch sử (định dạng YYYY-MM-DD). */
  target_date?: string;
  /** Danh sách dữ liệu sinh hiệu trong ngày đính kèm theo hồ sơ (nếu có). */
  daily_vitals?: any[];
  /** Danh sách sự kiện/cảnh báo trong ngày đính kèm theo hồ sơ (nếu có). */
  daily_events?: any[];
}

/** Một cữ nhắc uống thuốc trong ngày. */
export interface ReminderItem {
  /** ID của lịch nhắc (tiền tố `rx-med-` nếu sinh từ đơn thuốc bác sĩ, `med-` nếu tạo tạm cục bộ). */
  id: string;
  /** Tên thuốc hoặc tên cữ thuốc. */
  name: string;
  /** Giờ uống theo định dạng `"HH:MM"` (ví dụ: `"08:00"`). */
  time: string;
  /** Buổi trong ngày: Sáng (`MORNING`), Trưa (`NOON`), Tối (`EVENING`). */
  session: 'MORNING' | 'NOON' | 'EVENING' | string;
  /** Liều lượng (ví dụ: `"1 viên"`, `"5ml"`). */
  dose: string;
  /** Công dụng / mục đích điều trị của thuốc. */
  purpose: string;
  /** Hướng dẫn uống thuốc (ví dụ: `"Uống sau ăn"`). */
  instructions?: string;
  /** Trạng thái đã uống hay chưa. */
  taken: boolean;
  /** Thời điểm thực tế người dùng xác nhận đã uống (ví dụ: `"08:05"`). */
  takenAt?: string;
  /** Mốc giờ tạm hoãn nhắc lại (khi người dùng bấm "Nhắc lại sau"). */
  snoozedUntil?: string;
}

/** Tổng hợp toàn bộ lịch nhắc nhở chăm sóc trong ngày (thuốc, bữa ăn, uống nước, đơn bác sĩ). */
export interface RemindersData {
  /** Ngày áp dụng lịch nhắc (định dạng `YYYY-MM-DD`). */
  date: string;
  /** Tổng số cữ thuốc trong ngày. */
  total_medications: number;
  /** Số cữ thuốc đã đánh dấu hoàn thành. */
  completed_medications: number;
  /** Cờ bật/tắt tính năng loa Hub phát giọng nói nhắc uống thuốc tại nhà. */
  hub_voice_reminder_enabled: boolean;
  /** Danh sách các cữ thuốc trong ngày (đã gộp và khử trùng lặp). */
  medications: ReminderItem[];
  /** Danh sách nhắc bữa ăn (Sáng/Trưa/Tối) kèm ghi chú dinh dưỡng. */
  meals: Array<{ name: string; time: string; completed: boolean; note: string }>;
  /** Danh sách nhắc uống nước trong ngày (tùy chọn). */
  hydrations?: Array<{ id?: string; time: string; amount: string; note: string; done: boolean }>;
  /** Danh sách đơn thuốc do bác sĩ kê đơn gắn kèm (nếu backend trả về). */
  doctor_prescriptions?: any[];
}

/** Danh sách thuốc mặc định rỗng dùng làm fallback an toàn khi chưa có dữ liệu. */
export const DEFAULT_MEDICATIONS: ReminderItem[] = [];

/** Hợp đồng (interface) định nghĩa toàn bộ State và Actions của `usePatientStore`. */
interface PatientState {
  /** Hồ sơ bệnh án chi tiết của người cao tuổi đang được chọn (`activePatientId`). */
  patientRecord: PatientMedicalRecord | null;
  /** Danh sách toàn bộ người cao tuổi thuộc quyền quản lý/theo dõi của người dùng. */
  patientsList: any[];
  /** ID người cao tuổi đang được chọn làm trọng tâm hiển thị trên toàn app. */
  activePatientId: string | number | null;
  /** Dữ liệu nhắc nhở thuốc/ăn/uống nước của ngày hôm nay. */
  todayReminders: RemindersData | null;
  /** Cờ loading khi đang tải lịch nhắc nhở (`fetchReminders`). */
  isLoadingReminders: boolean;
  /** Cờ loading khi đang tải chi tiết hồ sơ bệnh án (`fetchPatientRecord`). */
  isLoadingPatient: boolean;
  /** Cờ loading khi đang tải danh sách người cao tuổi (`fetchPatientsList`). */
  isLoadingList: boolean;

  // Actions
  /** Tải lịch nhắc nhở hôm nay từ backend và kích hoạt thông báo nếu đến giờ uống thuốc. */
  fetchReminders: (patientId?: string | number) => Promise<RemindersData | null>;
  /** Đánh dấu đã uống/chưa uống thuốc theo cơ chế Optimistic Update (cập nhật ngay, rollback nếu lỗi). */
  markMedicationTaken: (idOrName: string, taken?: boolean, takenAt?: string, patientId?: string | number) => Promise<void>;
  /** Tạm hoãn nhắc nhở một cữ thuốc cục bộ thêm `minutes` phút. */
  snoozeMedication: (idOrName: string, minutes?: number) => void;
  /** Tải danh sách người cao tuổi từ API, tự động chọn hồ sơ mặc định và tải bệnh án tương ứng. */
  fetchPatientsList: () => Promise<any[]>;
  /** Chuyển người cao tuổi đang theo dõi (`activePatientId`) và tải ngay hồ sơ bệnh án của người đó. */
  setActivePatientId: (patientId: string | number) => void;
  /** Tạo mới hồ sơ người cao tuổi trên backend rồi làm mới danh sách. */
  createPatient: (data: any) => Promise<any>;
  /** Xóa hồ sơ người cao tuổi theo ID và tự chuyển sang hồ sơ kế tiếp nếu còn. */
  deletePatient: (patientId: string | number) => Promise<boolean>;
  /** Tải chi tiết hồ sơ bệnh án điện tử theo `patientId` và tùy chọn ngày `target_date`. */
  fetchPatientRecord: (patientId?: number | string | null, target_date?: string) => Promise<PatientMedicalRecord | null>;
  /** Cập nhật thông tin hồ sơ bệnh án (cập nhật state ngay rồi đồng bộ lên server). */
  updatePatientRecord: (patientId: number | string, data: Partial<PatientMedicalRecord>) => Promise<PatientMedicalRecord | null>;
  /** Gửi ảnh khuôn mặt lên server để đăng ký nhận diện AI (ArcFace) và cập nhật avatar mới. */
  enrollPatientFace: (patientId: number | string, formData: FormData) => Promise<any>;
  /** Đặt lại toàn bộ state của store về rỗng ban đầu (dùng khi đăng xuất/rời nhà). */
  resetPatientStore: () => void;
}

/**
 * Tập hợp các khóa chống trùng lặp ở cấp module (`YYYY-MM-DD_id_HH:MM`).
 * Đảm bảo mỗi cữ thuốc đến giờ chỉ bắn thông báo "ting ting" một lần trong phiên chạy app.
 */
const notifiedMedDueIds = new Set<string>();

/**
 * Zustand Store quản lý hồ sơ người cao tuổi, bệnh án và lịch nhắc uống thuốc.
 * Dùng `create<PatientState>()(...)` theo cú pháp TypeScript chuẩn của Zustand v4/v5.
 */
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

  /**
   * Tải danh sách người cao tuổi mà tài khoản hiện tại được phép xem.
   * Bao gồm bước kiểm tra hộ gia đình trước và sau khi gọi API để ngăn rò rỉ/hiển thị nhầm dữ liệu khi người dùng vừa rời hộ.
   */
  fetchPatientsList: async () => {
    // Kiểm tra quyền tài khoản và hộ gia đình trước khi gọi API để chặn tải bệnh nhân khi chưa có nhà.
    // Dùng dynamic `require('./useAuthStore')` để tránh lỗi circular dependency giữa 2 store.
    try {
      const authState = require('./useAuthStore').useAuthStore.getState();
      const isSpecial = authState.userRole === 'admin' || authState.userRole === 'doctor' || authState.role === 'admin' || authState.role === 'doctor';
      // Tài khoản thường (chủ hộ / thành viên) chưa tham gia hộ gia đình nào thì trả về rỗng ngay.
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
        // Kiểm tra lại hộ gia đình sau phản hồi API để tránh ghi đè danh sách bệnh nhân nếu người dùng vừa rời hộ trong lúc request đang bay.
        try {
          const currentAuth = require('./useAuthStore').useAuthStore.getState();
          const currentIsSpecial = currentAuth.userRole === 'admin' || currentAuth.userRole === 'doctor' || currentAuth.role === 'admin' || currentAuth.role === 'doctor';
          if (!currentIsSpecial && (!currentAuth.household_id || currentAuth.has_house === false)) {
            set({ patientsList: [], activePatientId: null, patientRecord: null, isLoadingList: false });
            return [];
          }
        } catch {}

        // Chỉ giữ các bản ghi hợp lệ có tên (hỗ trợ cả field `name` hoặc `full_name`).
        const list = res.data.filter((p: any) => p && (p.name || p.full_name));
        const currentActive = get().activePatientId;
        // Giữ nguyên người đang chọn nếu vẫn tồn tại trong danh sách mới; ngược lại chọn người đầu tiên.
        const exists = list.some((p: any) => p.id === currentActive || p.elderly_id === currentActive);
        const newActive = exists ? currentActive : (list[0]?.id || list[0]?.elderly_id || null);
        set({
          patientsList: list,
          activePatientId: newActive,
          patientRecord: list.length === 0 ? null : get().patientRecord,
          isLoadingList: false,
        });
        // Khi có ID bệnh nhân đang hoạt động, tự động tải tiếp hồ sơ bệnh án chi tiết của người đó.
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
    // Fallback an toàn: nếu API thất bại hoặc dữ liệu không phải mảng thì xóa sạch danh sách hiện tại.
    set({ patientsList: [], activePatientId: null, patientRecord: null, isLoadingList: false });
    return [];
  },

  /**
   * Đặt người cao tuổi đang được chọn (`activePatientId`) và lập tức tải hồ sơ bệnh án mới.
   */
  setActivePatientId: (patientId: string | number) => {
    set({ activePatientId: patientId });
    get().fetchPatientRecord(patientId);
  },

  /**
   * Tạo hồ sơ người cao tuổi mới trên máy chủ.
   * Sau khi tạo thành công sẽ tải lại danh sách và tự động chọn người vừa tạo.
   */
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

  /**
   * Xóa một hồ sơ người cao tuổi theo ID.
   * Sau khi xóa thành công sẽ làm mới danh sách và chọn người đầu tiên còn lại (nếu có).
   */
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

  /**
   * Tải lịch nhắc nhở chăm sóc hôm nay (thuốc, bữa ăn, uống nước) cho một người cao tuổi.
   * Đồng thời thực hiện khử trùng lặp thuốc từ đơn bác sĩ và kích hoạt thông báo cục bộ khi đến giờ uống.
   */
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
      // Xác định ID bệnh nhân theo thứ tự ưu tiên: tham số truyền vào -> activePatientId -> bệnh nhân đầu danh sách.
      const firstPatient = get().patientsList?.[0];
      const targetId = patientId || get().activePatientId || firstPatient?.id || firstPatient?.elderly_id || undefined;
      const res = await remindersApi.getToday(targetId);
      if (res.data) {
        const rawMeds = Array.isArray(res.data.medications) ? res.data.medications : [];
        // Khử trùng lặp: nếu bác sĩ đã kê đơn (`rx-med-*`) trùng cả tên và giờ với lịch tự tạo, ưu tiên giữ bản ghi từ đơn bác sĩ.
        const rxKeys = new Set(
          rawMeds
            .filter((m: any) => String(m.id || '').startsWith('rx-med-'))
            .map((m: any) => `${m.name}__${m.time}`)
        );
        const dedupedRaw = rawMeds.filter(
          (m: any) => String(m.id || '').startsWith('rx-med-') || !rxKeys.has(`${m.name}__${m.time}`)
        );
        // Chuẩn hóa kiểu dữ liệu từng cữ thuốc để tránh undefined/null gây lỗi hiển thị trên UI.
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
              // Tách chuỗi `"HH:MM"` thành giờ và phút để tạo mốc thời gian trong ngày hôm nay.
              const [h, m] = med.time.split(':').map((v: string) => parseInt(v, 10) || 0);
              const medDate = new Date();
              medDate.setHours(h, m, 0, 0);
              // Tính độ lệch phút: âm là chưa tới giờ (tối đa sớm 15 phút), dương là đã qua giờ uống (tối đa trễ 60 phút).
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
    // Nếu lỗi mạng, giữ nguyên `state.todayReminders` hiện có (hoặc khởi tạo rỗng nếu chưa từng có) và tắt loading.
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

  /**
   * Đánh dấu một cữ thuốc đã uống (`taken = true`) hoặc bỏ đánh dấu (`taken = false`).
   * Áp dụng Optimistic Update: cập nhật giao diện ngay lập tức, sau đó gọi API đồng bộ và tự rollback nếu server lỗi.
   */
  markMedicationTaken: async (idOrName: string, taken: boolean = true, takenAt?: string, patientId?: string | number) => {
    const timeStr = takenAt || new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

    // Lưu lại trạng thái trước khi cập nhật để hoàn tác (rollback) nếu đồng bộ máy chủ thất bại.
    const currentMeds = get().todayReminders?.medications || [];
    const prevItem = currentMeds.find((m) => m.id === idOrName || m.name === idOrName);
    const prevTaken = prevItem ? prevItem.taken : false;
    const prevTakenAt = prevItem ? prevItem.takenAt : undefined;

    // Cập nhật lạc quan (Optimistic update) lên Zustand state để người dùng thấy tick xanh ngay lập tức.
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
      // Chỉ gọi API toggle đối với các bản ghi đã lưu trên server (bỏ qua ID tạm `'med-*'` chỉ tồn tại ở client).
      if (idOrName && !idOrName.startsWith('med-')) {
        const firstPatient = get().patientsList?.[0];
        const targetId = patientId || get().activePatientId || firstPatient?.id || firstPatient?.elderly_id || undefined;
        await remindersApi.toggle(idOrName, targetId, taken);
      }
    } catch (error) {
      console.warn('markMedicationTaken API toggle failed, rolling back optimistic update:', error);
      // Hoàn tác cập nhật lạc quan về trạng thái cũ để tránh lệch dữ liệu giữa giao diện và máy chủ.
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

  /**
   * Tạm hoãn nhắc uống một cữ thuốc thêm số phút chỉ định (mặc định 15 phút) ở phía client.
   */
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

  /**
   * Tải hồ sơ bệnh án điện tử chi tiết của một người cao tuổi (có thể lọc kèm ngày `target_date`).
   */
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

    // Nếu caller không truyền `patientId`, tự lấy `activePatientId` đang chọn trong store.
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

  /**
   * Cập nhật thông tin hồ sơ bệnh án của người cao tuổi.
   * Ghi ngay vào state để UI mượt mà, đồng thời gọi PUT lên backend và hợp nhất bản ghi phản hồi.
   */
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

  /**
   * Đăng ký ảnh khuôn mặt cho người cao tuổi để hệ thống AI Camera (ArcFace) nhận diện.
   * Đính kèm timestamp `?t=...` vào `avatar_url` nhằm tránh React Native `Image` hiển thị lại ảnh cũ trong cache.
   */
  enrollPatientFace: async (patientId: number | string, formData: FormData) => {
    // Tải ảnh khuôn mặt đăng ký AI, thêm timestamp chống cache ảnh đại diện và ném lỗi nếu API thất bại.
    try {
      const res = await patientApi.enrollFace(patientId, formData);
      if (res.data) {
        // Tạo URL mới kèm tham số timestamp để ép trình tải ảnh làm mới cache.
        const freshAvatarUrl = res.data.avatar_url
          ? `${res.data.avatar_url}${res.data.avatar_url.includes('?') ? '&' : '?'}t=${Date.now()}`
          : res.data.avatar_url;
        const targetId = String(res.data.elderly_id || patientId);
        // Đồng bộ trạng thái đã đăng ký khuôn mặt và avatar mới vào cả `patientRecord` lẫn `patientsList`.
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

  /**
   * Xóa sạch toàn bộ dữ liệu bệnh nhân và lịch nhắc trong store về trạng thái khởi tạo ban đầu.
   * Thường được gọi từ `useAuthStore` hoặc `RegisterScreen` khi đăng xuất, đổi tài khoản hoặc rời hộ.
   */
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
