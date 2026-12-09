/**
 * ============================================================================
 * TỆP: useDoctorPatientsStore.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand quản lý danh sách bệnh nhân (người cao tuổi) thuộc
 *   quyền phụ trách của Bác sĩ, đồng thời lưu cache hồ sơ chi tiết và đơn thuốc
 *   theo từng `patientId` kèm cơ chế chống gọi trùng API (`inFlightFetch`).
 * - Ai gọi / Nơi sử dụng:
 *   + `features/doctor/screens/DoctorHomeScreen.tsx`: Đọc `patients`, gọi `fetchPatients()`
 *     và cập nhật sinh hiệu mới từ WebSocket vào danh sách bệnh nhân qua `setPatients()`.
 *   + `features/doctor/screens/DoctorPatientDetailScreen.tsx`: Đọc/lưu `patientDetailsCache`
 *     và `prescriptionsCache` giúp mở màn hình chi tiết tức thì không phải đợi API.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `fetchPatients()`: Nếu đang có `inFlightFetch` thì trả về Promise đó (tránh gọi trùng).
 *   2. Gọi `doctorApi.getPatients()` -> trích mảng bằng `extractPatientsArray` -> chuẩn hóa
 *      bằng `normalizePatientsList` -> lưu vào `patients` và `lastFetchedAt`.
 *   3. Nếu API lỗi hoặc payload sai định dạng -> ghi `error` nhưng vẫn giữ nguyên danh sách
 *      đang hiển thị để tránh màn hình trắng.
 * ============================================================================
 */

// Store Zustand quản lý danh sách bệnh nhân, cache hồ sơ chi tiết và đơn thuốc cho bác sĩ kèm chống trùng request
import { create } from 'zustand';
import { doctorApi } from '../services/api';
import {
  PatientCardData,
  PatientDetail,
  PrescriptionItem,
  extractPatientsArray,
  normalizePatientsList,
} from '../features/doctor/components/types';

/**
 * Định nghĩa State và Actions của `useDoctorPatientsStore`.
 */
interface DoctorPatientsState {
  /** Danh sách thẻ bệnh nhân đã chuẩn hóa phục vụ hiển thị cho Bác sĩ. */
  patients: PatientCardData[];
  /** Bộ nhớ đệm hồ sơ chi tiết bệnh nhân ánh xạ theo `patientId` (`Record<patientId, PatientDetail>`). */
  patientDetailsCache: Record<string, PatientDetail>;
  /** Bộ nhớ đệm danh sách đơn thuốc ánh xạ theo `patientId` (`Record<patientId, PrescriptionItem[]>`). */
  prescriptionsCache: Record<string, PrescriptionItem[]>;
  /** Cờ đánh dấu đang tải danh sách bệnh nhân từ backend. */
  loading: boolean;
  /** Mốc thời gian (Unix epoch ms) lần tải danh sách bệnh nhân thành công gần nhất. */
  lastFetchedAt: number | null;
  /** Thông báo lỗi gần nhất nếu API thất bại hoặc payload không hợp lệ (null nếu bình thường). */
  error: string | null;
  /** Tải và chuẩn hóa danh sách bệnh nhân từ backend (có chống trùng request). */
  fetchPatients: () => Promise<PatientCardData[]>;
  /** Ghi đè nhanh danh sách `patients` (dùng khi cập nhật sinh hiệu WebSocket hoặc đồng bộ từ màn hình khác). */
  setPatients: (items: PatientCardData[]) => void;
  /** Lưu cache hồ sơ chi tiết của một bệnh nhân theo `patientId`. */
  setPatientDetailCache: (patientId: string, detail: PatientDetail) => void;
  /** Lưu cache danh sách đơn thuốc của một bệnh nhân theo `patientId`. */
  setPrescriptionsCache: (patientId: string, items: PrescriptionItem[]) => void;
  /** Xóa toàn bộ danh sách, cache và trạng thái tải về giá trị mặc định. */
  reset: () => void;
}

/** Biến giữ Promise đang tải danh sách bệnh nhân để tránh gửi nhiều request giống nhau cùng lúc. */
let inFlightFetch: Promise<PatientCardData[]> | null = null;

/**
 * Store Zustand quản lý danh sách bệnh nhân và cache chi tiết/đơn thuốc cho luồng Bác sĩ.
 */
export const useDoctorPatientsStore = create<DoctorPatientsState>((set, get) => ({
  /** Danh sách bệnh nhân khởi tạo rỗng. */
  patients: [],
  /** Cache hồ sơ chi tiết ban đầu rỗng. */
  patientDetailsCache: {},
  /** Cache đơn thuốc ban đầu rỗng. */
  prescriptionsCache: {},
  /** Trạng thái loading khởi tạo là `false`. */
  loading: false,
  /** Chưa tải lần nào nên `lastFetchedAt = null`. */
  lastFetchedAt: null,
  /** Chưa có lỗi nên `error = null`. */
  error: null,

  /**
   * Gọi `doctorApi.getPatients()` để tải danh sách bệnh nhân:
   * - Nếu đã có request đang chạy (`inFlightFetch`), trả lại Promise đó ngay.
   * - Khi payload không phải mảng hợp lệ hoặc gặp lỗi mạng/server, đặt `error` và giữ nguyên `patients` cũ.
   */
  fetchPatients: async () => {
    if (inFlightFetch) return inFlightFetch;

    set({ loading: true, error: null });
    inFlightFetch = (async () => {
      // Tải và chuẩn hóa danh sách bệnh nhân cho bác sĩ, giữ nguyên dữ liệu cũ khi payload sai định dạng hoặc lỗi API
      try {
        const res = await doctorApi.getPatients();
        const rawArray = extractPatientsArray(res?.data);
        if (rawArray === null) {
          // Giữ nguyên dữ liệu đã có trong store nếu payload trả về undefined/sai format
          set({ error: 'Dữ liệu danh sách bệnh nhân không hợp lệ.' });
          return get().patients;
        }
        const normalized = normalizePatientsList(rawArray);
        set({
          patients: normalized,
          lastFetchedAt: Date.now(),
          error: null,
        });
        return normalized;
      } catch (err: any) {
        // Giữ nguyên dữ liệu đã có trong store khi API lỗi (401/403/500/network)
        set({
          error: err?.response?.data?.detail || err?.message || 'Không thể tải danh sách bệnh nhân.',
        });
        return get().patients;
      } finally {
        set({ loading: false });
        inFlightFetch = null;
      }
    })();

    return inFlightFetch;
  },

  /** Cập nhật trực tiếp danh sách thẻ bệnh nhân trong store. */
  setPatients: (items) => {
    set({ patients: items });
  },

  /** Ghi hồ sơ chi tiết của `patientId` vào `patientDetailsCache` để truy cập nhanh khi mở lại màn hình. */
  setPatientDetailCache: (patientId, detail) => {
    if (!patientId) return;
    set((state) => ({
      patientDetailsCache: {
        ...state.patientDetailsCache,
        [String(patientId)]: detail,
      },
    }));
  },

  /** Ghi danh sách đơn thuốc của `patientId` vào `prescriptionsCache`. */
  setPrescriptionsCache: (patientId, items) => {
    if (!patientId) return;
    set((state) => ({
      prescriptionsCache: {
        ...state.prescriptionsCache,
        [String(patientId)]: items,
      },
    }));
  },

  /** Đặt lại toàn bộ state và hủy tham chiếu `inFlightFetch` về mặc định. */
  reset: () => {
    inFlightFetch = null;
    set({
      patients: [],
      patientDetailsCache: {},
      prescriptionsCache: {},
      loading: false,
      lastFetchedAt: null,
      error: null,
    });
  },
}));
