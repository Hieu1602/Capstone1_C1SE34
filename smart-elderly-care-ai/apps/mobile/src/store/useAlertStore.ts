/**
 * ============================================================================
 * TỆP: useAlertStore.ts
 * TÁC GIẢ: Phan Nguyễn Giáng My
 * TỔNG QUAN FILE:
 * - Vai trò: Domain Store Zustand quản lý tập trung danh sách sự cố / thông báo
 *   cảnh báo (`incidents`), trạng thái còi hú khẩn cấp (`sirenActive`) và chế độ
 *   tạm tắt chuông báo động (`alarmSnooze`). Tách biệt theo nguyên lý SRP.
 * - Ai gọi / Nơi sử dụng:
 *   + `store/useVitalStore.ts` & `store/index.ts`: Gom và re-export ra các màn hình.
 *   + `components/CriticalEscalationModal.tsx`, `features/alerts/screens/AlertsListScreen.tsx`,
 *     `AlertsListScreen.helpers.ts`, `IncidentDetailScreen.tsx`, `CameraDetailScreen.tsx`,
 *     `features/history/MedicalReportScreen.tsx`: Đọc `incidents`, xác nhận/mở lại sự cố.
 *   + `features/doctor/screens/DoctorHomeScreen.tsx`, `NotificationsBottomSheet.tsx`:
 *     Quản lý danh sách thông báo & cảnh báo phía Bác sĩ.
 *   + `navigation/AppNavigator.tsx`: Đếm sự cố chưa xử lý để hiển thị badge.
 *   + `store/useAuthStore.ts` & `RegisterScreen.tsx`: Gọi `resetAlertStore()` khi đổi tài khoản/đăng xuất.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `fetchNotifications()` tải song song 100 thông báo chung và các thông báo lịch khám
 *      riêng biệt (`APPOINTMENT_NOTIFICATION_TYPES`) -> gộp, sắp xếp mới nhất và khử trùng lặp.
 *   2. `addIncident()` chống trùng theo ID và nhóm nhịp tim trong 30 giây -> đẩy lên đầu
 *      danh sách (giữ tối đa 200 mục) và tự bật `sirenActive` nếu mức độ `CRITICAL`.
 *   3. `acknowledgeIncident()` / `acknowledgeAll()` dùng Optimistic Update (cập nhật RAM 0ms +
 *      tắt còi ngay lập tức qua `notificationService.stopEmergencyAlarm()`) rồi đồng bộ xuống API.
 * ============================================================================
 */

import { create } from 'zustand';
import { incidentsApi } from '../services/api';

/**
 * Danh sách các mã thông báo liên quan đến lịch khám bệnh cần tải bổ sung riêng
 * để không bị trôi mất khi hệ thống có quá nhiều cảnh báo sinh hiệu hoặc nhắc uống thuốc.
 */
const APPOINTMENT_NOTIFICATION_TYPES = [
  'APPOINTMENT_SCHEDULED',
  'APPOINTMENT_CONFIRMED',
  'APPOINTMENT_CANCELLED',
  'APPOINTMENT_RESCHEDULED',
  'APPOINTMENT_COMPLETED',
] as const;

// ---- Định nghĩa kiểu dữ liệu (Types) ----
/**
 * Cấu trúc một bản ghi sự cố / cảnh báo / thông báo trong hệ thống SECA.
 */
export interface Incident {
  /** ID duy nhất (UUID hoặc mã tạm phía client) của sự cố/thông báo. */
  id: string;
  /** Mã thiết bị phát sinh cảnh báo (camera, vòng đeo tay hoặc `'system'`). */
  device_id?: string;
  /** ID người cao tuổi liên quan đến sự cố (nếu có). */
  elderly_id?: string | null;
  /** Tên người cao tuổi hiển thị trên thẻ cảnh báo. */
  patient_name?: string | null;
  /** Nhịp tim đo được tại thời điểm xảy ra sự cố (bpm). */
  heart_rate?: number | null;
  /** Nồng độ oxy máu SpO2 tại thời điểm xảy ra sự cố (%). */
  spo2?: number | null;
  /** Phân loại sự cố (ví dụ: `'FALL_DETECTED'`, `'HIGH_HEART_RATE'`, `'APPOINTMENT_SCHEDULED'`). */
  alert_type: string;
  /** Mức độ nghiêm trọng của cảnh báo: `'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'`. */
  alert_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  /** Nội dung thông điệp mô tả cảnh báo cho người dùng. */
  message: string;
  /** Độ tin cậy của mô hình AI khi phát hiện sự cố (0 - 1 hoặc %). */
  confidence?: number | null;
  /** Nguồn phát hiện sự cố (ví dụ: camera, smartband, AI fusion). */
  sources?: string | null;
  /** Đường dẫn video bằng chứng sự cố từ camera AI (null nếu không có). */
  video_clip_url: string | null;
  /** Đường dẫn ảnh chụp nhanh (snapshot) tại thời điểm phát hiện sự cố. */
  thumbnail_url: string | null;
  /** Cờ đánh dấu sự cố đã được người nhà/bác sĩ xác nhận xử lý hay chưa. */
  is_acknowledged: boolean;
  /** ID hoặc định danh của người đã bấm xác nhận xử lý sự cố. */
  acknowledged_by?: string | null;
  /** Tên hiển thị của người đã xác nhận xử lý sự cố. */
  acknowledged_by_name?: string | null;
  /** Thời điểm xác nhận xử lý (chuỗi ISO 8601). */
  acknowledged_at?: string | null;
  /** Ghi chú xử lý ngắn hoặc mã tham chiếu bổ sung (ví dụ `appointment_id`). */
  note?: string | null;
  /** Chuỗi ghi chú mở rộng hoặc metadata dạng key-value phân tách bằng `|`. */
  notes?: string | null;
  /** Thời điểm tạo sự cố (chuỗi ISO 8601). */
  created_at: string;
}

/**
 * Thông tin cấu hình chế độ tạm tắt / hoãn chuông báo động (Alarm Snooze).
 */
export interface AlarmSnoozeInfo {
  /** Có đang bật tạm tắt chuông báo động hay không. */
  active: boolean;
  /** Mốc thời gian kết thúc tạm tắt chuông (Unix epoch ms, `null` nếu không hẹn giờ). */
  until: number | null;
  /** Thời lượng tạm tắt chuông tính bằng phút (mặc định 15 phút). */
  durationMinutes: number;
  /** Chế độ thay thế khi tạm tắt còi: chỉ rung (`'VIBRATE'`) hoặc im lặng (`'SILENT'`). */
  mode: 'VIBRATE' | 'SILENT';
  /** Có đồng bộ trạng thái tạm tắt chuông cho toàn bộ thành viên trong nhà hay không. */
  syncAll: boolean;
}

/**
 * Định nghĩa toàn bộ State và Actions của `useAlertStore`.
 */
interface AlertState {
  /** Danh sách sự cố và thông báo hiện có trong RAM (sắp xếp mới nhất lên đầu, tối đa 200 khi thêm mới). */
  incidents: Incident[];
  /** Trạng thái cấu hình tạm tắt chuông báo động hiện tại. */
  alarmSnooze: AlarmSnoozeInfo;
  /** Cờ cho biết còi báo động khẩn cấp trên giao diện có đang kích hoạt hay không. */
  sirenActive: boolean;

  // Actions
  /** Tải đồng bộ danh sách sự cố và lịch khám từ API backend. */
  fetchNotifications: () => Promise<Incident[] | null>;
  /** Ghi đè toàn bộ danh sách `incidents` trong store. */
  setIncidents: (incidents: Incident[]) => void;
  /** Thêm 1 sự cố mới lên đầu danh sách (có lọc trùng ID và chống spam nhịp tim trong 30 giây). */
  addIncident: (incident: Incident) => void;
  /** localOnly: chỉ cập nhật RAM (dùng khi nhận INCIDENT_RESOLVED từ server) – không gọi lại API để tránh vòng lặp */
  acknowledgeIncident: (incidentId: string, note?: string, user?: string, localOnly?: boolean) => void;
  /** Mở lại một sự cố đã đóng (đặt `is_acknowledged = false`) khi người nhà báo vẫn chưa an toàn. */
  reopenIncident: (incidentId: string, note?: string) => void;
  /** Đánh dấu đã xử lý tất cả thông báo thường (giữ nguyên lời mời vào nhà và cảnh báo khẩn cấp của bác sĩ). */
  acknowledgeAll: () => Promise<void>;
  /** Bật hoặc cập nhật cấu hình tạm tắt chuông báo động và tự tắt `sirenActive`. */
  setAlarmSnooze: (snooze: Partial<AlarmSnoozeInfo>) => void;
  /** Hủy chế độ tạm tắt chuông, khôi phục về giá trị mặc định `DEFAULT_SNOOZE`. */
  cancelAlarmSnooze: () => void;
  /** Bật/tắt trạng thái còi hú; khi truyền `false` sẽ gọi dừng ngay chuông & rung ở `notificationService`. */
  setSirenActive: (active: boolean) => void;
  /** Xóa toàn bộ state cảnh báo về mặc định (gọi khi đăng xuất hoặc đổi tài khoản). */
  resetAlertStore: () => void;
}

/** Giá trị mặc định ban đầu cho chế độ tạm tắt chuông báo động (15 phút, chỉ rung). */
const DEFAULT_SNOOZE: AlarmSnoozeInfo = {
  active: false,
  until: null,
  durationMinutes: 15,
  mode: 'VIBRATE',
  syncAll: true,
};

const REMINDER_DEDUP_TYPES = new Set(['MEDICATION_REMINDER', 'HYDRATION_REMINDER']);
const DEVICE_STATUS_DEDUP_TYPES = new Set(['DEVICE_OFFLINE', 'DEVICE_DISCONNECTED']);
const DEVICE_STATUS_DEDUP_WINDOW_MS = 60 * 60 * 1000;

/**
 * Tạo khóa chống trùng lặp theo ngày (UTC+7) cho thông báo nhắc uống thuốc / uống nước.
 * Trả về `null` với các loại cảnh báo khác.
 */
export const getReminderDedupKey = (incident: Pick<Incident, 'alert_type' | 'created_at' | 'notes' | 'note' | 'message'>): string | null => {
  if (!REMINDER_DEDUP_TYPES.has(incident.alert_type)) return null;
  const createdMs = Date.parse(incident.created_at || '');
  const vnDay = Number.isFinite(createdMs)
    ? new Date(createdMs + 7 * 3600 * 1000).toISOString().slice(0, 10)
    : 'unknown-day';
  const notes = (incident.notes || incident.note || '').trim();
  const detail = notes.includes('TIME:') ? '' : (incident.message || '').trim();
  return `${incident.alert_type}|${vnDay}|${notes}|${detail}`;
};

const isSameDeviceStatusWithinWindow = (a: Incident, b: Incident): boolean => {
  if (!DEVICE_STATUS_DEDUP_TYPES.has(a.alert_type) || a.alert_type !== b.alert_type) return false;
  const devA = (a.device_id || '').toLowerCase();
  const devB = (b.device_id || '').toLowerCase();
  if (devA && devB && devA !== devB) return false;
  const tsA = Date.parse(a.created_at || '');
  const tsB = Date.parse(b.created_at || '');
  if (!Number.isFinite(tsA) || !Number.isFinite(tsB)) return true;
  return Math.abs(tsA - tsB) <= DEVICE_STATUS_DEDUP_WINDOW_MS;
};

/** Cảnh báo khẩn cấp: chỉ tắt bằng thao tác "Đã xử lý" rõ ràng, không bằng "đã đọc" */
export const isUrgentIncident = (inc?: { alert_level?: string | null } | null) =>
  inc?.alert_level === 'HIGH' || inc?.alert_level === 'CRITICAL';

/**
 * Kiểm tra sự cố có thuộc mức độ nguy kịch (`CRITICAL`, hoặc sự cố `FALL_DETECTED` đời cũ chưa gắn `alert_level`)
 * để quyết định có kích hoạt còi hú báo động hay không.
 */
// Kiểm tra sự cố có thuộc mức độ khẩn cấp nghiêm trọng hay không
export const isCriticalIncident = (inc?: { alert_level?: string | null; alert_type?: string | null } | null) =>
  Boolean(inc && (inc.alert_level === 'CRITICAL' || (!inc.alert_level && inc.alert_type === 'FALL_DETECTED')));

/**
 * Zustand Store quản lý trạng thái sự cố cảnh báo, tạm hoãn chuông và còi báo động khẩn cấp.
 */
export const useAlertStore = create<AlertState>()((set, _get) => ({
  /** Danh sách sự cố/thông báo ban đầu rỗng. */
  incidents: [],
  /** Trạng thái tạm tắt chuông khởi tạo từ `DEFAULT_SNOOZE`. */
  alarmSnooze: { ...DEFAULT_SNOOZE },
  /** Mặc định còi báo động đang tắt. */
  sirenActive: false,

  /**
   * Tải danh sách sự cố và thông báo lịch khám từ API backend (`incidentsApi.list`).
   * Gộp 2 luồng kết quả, sắp xếp theo thời gian mới nhất và lọc bỏ bản ghi trùng `id`.
   */
  fetchNotifications: async () => {
    // Tải song song danh sách sự cố và thông báo lịch khám để tránh bị trôi tin, bắt lỗi mạng trả về null
    try {
      // Thông báo lịch khám được tải riêng: nhà có nhiều nhắc thuốc/cảnh báo sẽ đẩy chúng ra khỏi 100 bản ghi mới nhất
      const [res, aptRes] = await Promise.all([
        incidentsApi.list(),
        incidentsApi.list(undefined, 100, APPOINTMENT_NOTIFICATION_TYPES).catch(() => null),
      ]);
      if (res.data && Array.isArray(res.data)) {
        const aptItems: Incident[] = Array.isArray(aptRes?.data) ? aptRes.data : [];
        const merged: Incident[] = [...res.data, ...aptItems].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        const seen = new Set<string>();
        const seenReminders = new Map<string, number>();
        const seenDeviceAlerts = new Map<string, number[]>();
        const unique: Incident[] = [];
        for (const item of merged) {
          if (!item.id || seen.has(item.id)) continue;
          seen.add(item.id);
          const remKey = getReminderDedupKey(item);
          if (remKey) {
            const existingIdx = seenReminders.get(remKey);
            if (existingIdx !== undefined) {
              if (item.is_acknowledged && !unique[existingIdx].is_acknowledged) {
                unique[existingIdx] = item;
              }
              continue;
            }
            seenReminders.set(remKey, unique.length);
          }
          if (DEVICE_STATUS_DEDUP_TYPES.has(item.alert_type)) {
            const devKey = `${item.alert_type}|${(item.device_id || '').toLowerCase()}`;
            const indices = seenDeviceAlerts.get(devKey) || [];
            const dupIdx = indices.find((idx) => isSameDeviceStatusWithinWindow(unique[idx], item));
            if (dupIdx !== undefined) {
              if (item.is_acknowledged && !unique[dupIdx].is_acknowledged) {
                unique[dupIdx] = item;
              }
              continue;
            }
            indices.push(unique.length);
            seenDeviceAlerts.set(devKey, indices);
          }
          unique.push(item);
        }
        set({ incidents: unique });
        return unique;
      }
    } catch (e) {
      console.warn('fetchNotifications API fallback:', e);
    }
    return null;
  },

  /** Thay thế toàn bộ danh sách `incidents` trong store (thường dùng khi khởi tạo lại từ màn hình). */
  setIncidents: (incidents: Incident[]) => set({ incidents }),

  /**
   * Thêm một sự cố/thông báo mới vào đầu danh sách (giữ tối đa 200 phần tử).
   * Tự động bỏ qua nếu trùng `id` hoặc trùng nhóm cảnh báo nhịp tim/cùng loại trong 30 giây gần nhất.
   */
  addIncident: (incident: Incident) =>
    set((state) => {
      // 1. Chống trùng lặp theo ID
      const existing = state.incidents.find((i) => i.id === incident.id);
      if (existing) {
        // Té ngã báo mức HIGH ở giây 10 được nâng lên CRITICAL ở giây 15 bằng cùng ID: cập nhật tại chỗ.
        if (incident.alert_level !== 'CRITICAL' || existing.alert_level === 'CRITICAL' || existing.is_acknowledged) return state;
        return {
          incidents: state.incidents.map((i) =>
            i.id === incident.id
              ? { ...i, alert_level: 'CRITICAL', message: incident.message, notes: incident.notes ?? i.notes }
              : i
          ),
          sirenActive: true,
        };
      }
      // 2. Chống trùng lặp nhắc thuốc / uống nước hoặc mất kết nối camera cùng thiết bị trong 60 phút
      const remKey = getReminderDedupKey(incident);
      if (remKey && state.incidents.some((i) => getReminderDedupKey(i) === remKey)) {
        return state;
      }
      if (
        DEVICE_STATUS_DEDUP_TYPES.has(incident.alert_type) &&
        state.incidents.some((i) => isSameDeviceStatusWithinWindow(i, incident))
      ) {
        return state;
      }
      // 3. Chống trùng lặp theo nhóm sinh hiệu/thiết bị trong vòng 30 giây
      const now = Date.now();
      const isDuplicateRecent = state.incidents.some((i) => {
        if (remKey) return false;
        if (i.device_id && incident.device_id && i.device_id !== incident.device_id) return false;
        const diffMs = Math.abs(now - new Date(i.created_at).getTime());
        if (diffMs > 30000) return false;
        const hrGroup = ['HIGH_HEART_RATE', 'LOW_HEART_RATE', 'SUDDEN_HR_SPIKE', 'SUDDEN_HR_DROP'];
        if (hrGroup.includes(i.alert_type) && hrGroup.includes(incident.alert_type)) {
          return true;
        }
        return i.alert_type === incident.alert_type;
      });

      if (isDuplicateRecent) {
        return state;
      }
      return {
        incidents: [incident, ...state.incidents].slice(0, 200),
        sirenActive: incident.alert_level === 'CRITICAL' ? true : state.sirenActive,
      };
    }),

  /**
   * Xác nhận đã xử lý một sự cố cụ thể:
   * - Bước 0: Tắt ngay còi báo động và rung thiết bị (dùng dynamic require tránh vòng lặp import).
   * - Bước 1: Cập nhật Optimistic UI trong RAM và chỉ tắt `sirenActive` nếu không còn sự cố `CRITICAL` nào khác chưa xử lý.
   * - Bước 2: Gửi API xác nhận lên backend (bỏ qua nếu `localOnly = true`).
   */
  acknowledgeIncident: async (incidentId: string, note?: string, user: string = 'Demo User', localOnly = false) => {
    // 0. Tắt ngay lập tức chuông báo động và rung điện thoại khi bấm Đã xử lý (0ms)
    try {
      const { notificationService } = require('../services/notificationService');
      notificationService.stopEmergencyAlarm();
    } catch {}

    // 1. Optimistic Update tức thời trong RAM (0ms)
    set((state) => {
      const updatedIncidents = state.incidents.map((inc) =>
        inc.id === incidentId
          ? {
              ...inc,
              is_acknowledged: true,
              acknowledged_by: user,
              acknowledged_by_name: user,
              acknowledged_at: new Date().toISOString(),
              note: note ?? inc.note,
            }
          : inc
      );

      const hasOtherCritical = updatedIncidents.some(
        (inc) => !inc.is_acknowledged && isCriticalIncident(inc)
      );

      return {
        incidents: updatedIncidents,
        sirenActive: hasOtherCritical,
      };
    });

    // 2. Đồng bộ ngầm xuống backend
    if (localOnly) return;
    // Gửi xác nhận đã xử lý sự cố lên server và chỉ ghi cảnh báo nếu lỗi mạng để giữ trạng thái optimistic
    try {
      await incidentsApi.acknowledge(incidentId, note);
    } catch (e) {
      console.warn('acknowledgeIncident API error:', e);
    }
  },

  /**
   * Xác nhận xử lý hàng loạt tất cả thông báo:
   * - Ngắt ngay chuông báo động/rung điện thoại.
   * - Giữ nguyên lời mời vào nhà chờ xác nhận (`HOUSE_INVITE_PENDING`) và giữ nguyên cảnh báo khẩn cấp nếu là Bác sĩ.
   * - Sau đó gọi `incidentsApi.acknowledgeAll()` đồng bộ xuống backend.
   */
  acknowledgeAll: async () => {
    // 0. Tắt ngay lập tức chuông báo động và rung điện thoại khi bấm Đã xử lý tất cả (0ms)
    try {
      const { notificationService } = require('../services/notificationService');
      notificationService.stopEmergencyAlarm();
    } catch {}

    // 1. Optimistic Update tức thời trong RAM (0ms) — giữ nguyên lời mời chờ xác nhận.
    // Bác sĩ: giống backend, "đánh dấu tất cả" không đụng tới cảnh báo khẩn cấp HIGH/CRITICAL
    const { useAuthStore } = require('./useAuthStore');
    const isDoctor = useAuthStore.getState().userRole === 'doctor' || useAuthStore.getState().role === 'doctor';
    set((state) => ({
      incidents: state.incidents.map((inc) =>
        inc.alert_type === 'HOUSE_INVITE_PENDING' || (isDoctor && isUrgentIncident(inc))
          ? inc
          : {
              ...inc,
              is_acknowledged: true,
              acknowledged_at: new Date().toISOString(),
            }
      ),
      sirenActive: false,
    }));

    // 2. Đồng bộ ngầm xuống backend (bắt lỗi mạng để không làm sập UI)
    try {
      await incidentsApi.acknowledgeAll();
    } catch (e) {
      console.warn('acknowledgeAll error:', e);
    }
  },

  /**
   * Mở lại một sự cố đã từng đánh dấu xử lý (khi phát hiện người cao tuổi vẫn chưa an toàn).
   * Nếu sự cố ở mức CRITICAL thì kích hoạt lại `sirenActive = true`.
   */
  reopenIncident: (incidentId: string, note?: string) =>
    set((state) => {
      const updatedIncidents = state.incidents.map((inc) =>
        inc.id === incidentId
          ? {
              ...inc,
              is_acknowledged: false,
              acknowledged_by: undefined,
              acknowledged_by_name: undefined,
              acknowledged_at: undefined,
              note: note ?? 'Chưa an toàn - Cần tiếp tục hỗ trợ',
            }
          : inc
      );

      const reopened = updatedIncidents.find((i) => i.id === incidentId);
      const isCritical = isCriticalIncident(reopened);

      return {
        incidents: updatedIncidents,
        sirenActive: isCritical ? true : state.sirenActive,
      };
    }),

  /** Bật/cập nhật cấu hình tạm tắt chuông báo động (Alarm Snooze) và tắt ngay còi hú. */
  setAlarmSnooze: (snooze: Partial<AlarmSnoozeInfo>) =>
    set((state) => ({
      alarmSnooze: { ...state.alarmSnooze, ...snooze },
      sirenActive: false,
    })),

  /** Hủy chế độ tạm tắt chuông và đưa `alarmSnooze` về giá trị mặc định. */
  cancelAlarmSnooze: () => set({ alarmSnooze: { ...DEFAULT_SNOOZE } }),

  /**
   * Điều chỉnh trạng thái còi báo động (`sirenActive`).
   * Khi đặt `active = false`, lập tức gọi `notificationService.stopEmergencyAlarm()` để ngắt chuông & rung.
   */
  setSirenActive: (active: boolean) => {
    set({ sirenActive: active });
    if (!active) {
      // Tắt ngay chuông báo động và rung điện thoại khi xác nhận xử lý, bỏ qua lỗi nếu service thông báo chưa sẵn sàng
      try {
        const { notificationService } = require('../services/notificationService');
        notificationService.stopEmergencyAlarm();
      } catch {}
    }
  },

  /** Đặt lại toàn bộ dữ liệu của `useAlertStore` về trạng thái rỗng ban đầu (khi đăng xuất / chuyển tài khoản). */
  resetAlertStore: () =>
    set({
      incidents: [],
      alarmSnooze: { ...DEFAULT_SNOOZE },
      sirenActive: false,
    }),
}));
