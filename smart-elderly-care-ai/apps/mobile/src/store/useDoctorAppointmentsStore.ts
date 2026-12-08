// Store Zustand quản lý, đồng bộ và sắp xếp danh sách lịch hẹn khám của bác sĩ kèm chống gọi trùng request
import { create } from 'zustand';
import { doctorApi } from '../services/api';
import type { AppointmentItem } from '../features/doctor/components/types';

// Store Zustand quản lý danh sách lịch hẹn khám của bác sĩ
/** Kiểu trạng thái và các hành động quản lý lịch hẹn bác sĩ. */
interface DoctorAppointmentsState {
  appointments: AppointmentItem[];
  loading: boolean;
  lastFetchedAt: number | null;
  fetchAppointments: () => Promise<AppointmentItem[]>;
  setAppointments: (items: AppointmentItem[]) => void;
  upsertAppointments: (items: AppointmentItem[]) => void;
  updateAppointmentStatus: (
    id: string,
    status: AppointmentItem['status'],
    extra?: Partial<AppointmentItem>
  ) => void;
  removeAppointment: (id: string) => void;
  reset: () => void;
}

/** Sắp xếp danh sách lịch hẹn theo thời gian tăng dần. */
const sortAppointmentsAsc = (items: AppointmentItem[]): AppointmentItem[] =>
  [...items].sort(
    (a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
  );

let _inFlightFetch: Promise<AppointmentItem[]> | null = null;

/** Store toàn cục lưu trữ, đồng bộ và cập nhật trạng thái lịch hẹn của bác sĩ. */
export const useDoctorAppointmentsStore = create<DoctorAppointmentsState>((set, get) => ({
  appointments: [],
  loading: false,
  lastFetchedAt: null,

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

  setAppointments: (items) => {
    set({ appointments: sortAppointmentsAsc(items) });
  },

  upsertAppointments: (items) => {
    const incomingIds = new Set(items.map((item) => item.id));
    const remaining = get().appointments.filter((existing) => !incomingIds.has(existing.id));
    set({ appointments: sortAppointmentsAsc([...items, ...remaining]) });
  },

  updateAppointmentStatus: (id, status, extra) => {
    set({
      appointments: get().appointments.map((apt) =>
        apt.id === id ? { ...apt, status, ...(extra || {}) } : apt
      ),
    });
  },

  removeAppointment: (id) => {
    set({
      appointments: get().appointments.filter((apt) => apt.id !== id),
    });
  },

  reset: () => {
    set({ appointments: [], loading: false, lastFetchedAt: null });
  },
}));
