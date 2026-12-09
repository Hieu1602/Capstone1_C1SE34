/**
 * ============================================================================
 * TỆP: useDoctorAppointmentsStore.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand quản lý, đồng bộ và sắp xếp danh sách lịch hẹn khám
 *   của Bác sĩ theo thời gian tăng dần, tích hợp cơ chế chống gọi trùng request
 *   đồng thời (in-flight request deduplication).
 * - Ai gọi / Nơi sử dụng:
 *   + `features/doctor/screens/DoctorAppointmentsScreen.tsx`: Lấy, hiển thị và làm mới
 *     danh sách lịch khám khi có sự kiện `APPOINTMENT_*` trên `alertsWS`.
 *   + `features/doctor/screens/DoctorHomeScreen.tsx`: Đọc lịch khám và nạp nhanh từ cache/API.
 *   + `features/doctor/screens/DoctorPatientsScreen.tsx`: Gọi `upsertAppointments()` sau
 *     khi đặt lịch khám mới cho bệnh nhân.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `fetchAppointments()`: Nếu đang có request `_inFlightFetch` chưa xong -> trả về
 *      chính Promise đó để tránh gọi API lặp. Chỉ bật `loading = true` ở lần tải đầu tiên.
 *   2. Gọi `doctorApi.getAppointments()` -> sắp xếp bằng `sortAppointmentsAsc()` theo
 *      `scheduled_at` -> lưu vào `appointments` và ghi `lastFetchedAt`; nếu lỗi giữ nguyên cache.
 *   3. Hỗ trợ cập nhật cục bộ tức thì qua `setAppointments`, `upsertAppointments`,
 *      `updateAppointmentStatus`, `removeAppointment`, và `reset`.
 * ============================================================================
 */

// Store Zustand quản lý, đồng bộ và sắp xếp danh sách lịch hẹn khám của bác sĩ kèm chống gọi trùng request
import { create } from 'zustand';
import { doctorApi } from '../services/api';
import type { AppointmentItem } from '../features/doctor/components/types';

// Store Zustand quản lý danh sách lịch hẹn khám của bác sĩ
/** Kiểu trạng thái và các hành động quản lý lịch hẹn bác sĩ. */
interface DoctorAppointmentsState {
  /** Danh sách lịch hẹn khám của bác sĩ (được sắp xếp theo `scheduled_at` tăng dần). */
  appointments: AppointmentItem[];
  /** Cờ báo trạng thái đang tải lần đầu (chỉ bật khi danh sách đang rỗng). */
  loading: boolean;
  /** Mốc thời gian (Unix epoch ms) lần tải dữ liệu thành công gần nhất từ API. */
  lastFetchedAt: number | null;
  /** Gọi API tải danh sách lịch hẹn mới nhất từ backend (chống gọi trùng nếu đang tải). */
  fetchAppointments: () => Promise<AppointmentItem[]>;
  /** Ghi đè toàn bộ danh sách lịch hẹn và tự động sắp xếp tăng dần theo thời gian. */
  setAppointments: (items: AppointmentItem[]) => void;
  /** Thêm mới hoặc cập nhật đè các lịch hẹn theo `id` rồi sắp xếp lại toàn bộ danh sách. */
  upsertAppointments: (items: AppointmentItem[]) => void;
  /** Cập nhật nhanh trạng thái (và trường bổ sung nếu có) cho 1 lịch hẹn theo `id`. */
  updateAppointmentStatus: (
    id: string,
    status: AppointmentItem['status'],
    extra?: Partial<AppointmentItem>
  ) => void;
  /** Xóa 1 lịch hẹn khỏi store theo `id`. */
  removeAppointment: (id: string) => void;
  /** Đặt lại toàn bộ state của store về trạng thái rỗng ban đầu. */
  reset: () => void;
}

/** Sắp xếp danh sách lịch hẹn theo thời gian (`scheduled_at`) tăng dần mà không làm thay đổi mảng gốc. */
const sortAppointmentsAsc = (items: AppointmentItem[]): AppointmentItem[] =>
  [...items].sort(
    (a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
  );

/** Promise dùng chung cho request đang chạy (ngăn nhiều component gọi `fetchAppointments` cùng lúc). */
let _inFlightFetch: Promise<AppointmentItem[]> | null = null;

/** Store toàn cục lưu trữ, đồng bộ và cập nhật trạng thái lịch hẹn của bác sĩ. */
export const useDoctorAppointmentsStore = create<DoctorAppointmentsState>((set, get) => ({
  /** Mảng lịch hẹn ban đầu rỗng. */
  appointments: [],
  /** Trạng thái loading khởi tạo là `false`. */
  loading: false,
  /** Chưa tải lần nào nên `lastFetchedAt = null`. */
  lastFetchedAt: null,

  /**
   * Tải danh sách lịch hẹn từ backend:
   * - Tái sử dụng `_inFlightFetch` nếu có một lời gọi khác đang chạy dở.
   * - Giữ nguyên `appointments` cũ nếu API lỗi mạng hoặc trả về sai định dạng.
   */
  fetchAppointments: async () => {
    if (_inFlightFetch) return _inFlightFetch;
    const isInitialLoad = get().appointments.length === 0;
    if (isInitialLoad) set({ loading: true });

    _inFlightFetch = (async () => {
      // Gọi API lấy lịch hẹn bác sĩ, sắp xếp tăng dần theo giờ khám hoặc giữ cache cũ khi lỗi mạng
      try {
        const res = await doctorApi.getAppointments();
        if (res?.data && Array.isArray(res.data)) {
          const sorted = sortAppointmentsAsc(res.data);
          set({ appointments: sorted, lastFetchedAt: Date.now() });
          return sorted;
        }
        return get().appointments;
      } catch {
        return get().appointments;
      } finally {
        _inFlightFetch = null;
        if (isInitialLoad || get().loading) set({ loading: false });
      }
    })();

    return _inFlightFetch;
  },

  /** Thay thế toàn bộ danh sách lịch hẹn và sắp xếp tăng dần theo thời gian. */
  setAppointments: (items) => {
    set({ appointments: sortAppointmentsAsc(items) });
  },

  /** Trộn (upsert) các lịch hẹn mới/vừa sửa vào danh sách hiện tại (lọc trùng theo `id`) rồi sắp xếp lại. */
  upsertAppointments: (items) => {
    const incomingIds = new Set(items.map((item) => item.id));
    const remaining = get().appointments.filter((existing) => !incomingIds.has(existing.id));
    set({ appointments: sortAppointmentsAsc([...items, ...remaining]) });
  },

  /** Cập nhật nhanh trạng thái và thông tin bổ sung (`extra`) của một lịch hẹn theo `id`. */
  updateAppointmentStatus: (id, status, extra) => {
    set({
      appointments: get().appointments.map((apt) =>
        apt.id === id ? { ...apt, status, ...(extra || {}) } : apt
      ),
    });
  },

  /** Loại bỏ một lịch hẹn khỏi danh sách trong store theo `id`. */
  removeAppointment: (id) => {
    set({
      appointments: get().appointments.filter((apt) => apt.id !== id),
    });
  },

  /** Đưa toàn bộ dữ liệu store lịch hẹn bác sĩ về trạng thái ban đầu. */
  reset: () => {
    set({ appointments: [], loading: false, lastFetchedAt: null });
  },
}));
