/**
 * ============================================================================
 * TỆP: useEscalationStore.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand quản lý cấu hình tự động gọi điện khẩn cấp (Auto-call SOS)
 *   và trạng thái Modal đếm ngược leo thang sự cố (`activeEscalation`) khi có té ngã
 *   hoặc chỉ số sinh hiệu nguy kịch.
 * - Ai gọi / Nơi sử dụng:
 *   + `App.tsx`: Gọi `loadSettings()` ngay sau khi người dùng đăng nhập để nạp cấu hình từ `AsyncStorage`.
 *   + `components/CriticalEscalationModal.tsx`: Đọc `activeEscalation`, `autoCallEnabled` và
 *     gọi `markEscalated()`, `clearEscalation()` trong quá trình đếm ngược tự động quay số 115.
 *   + `features/auth/components/settings/NotificationSettingsModal.tsx`: Đọc/thay đổi công tắc
 *     `autoCallEnabled` và thời gian chờ `autoCallDelaySec`.
 *   + `services/websocket.ts`: Gọi `triggerEscalation()` khi nhận cảnh báo nguy hiểm,
 *     `markEscalated()` khi nhận `INCIDENT_ESCALATED`, và `clearEscalation()` khi sự cố được xử lý/hồi phục.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `loadSettings()` đọc 2 key từ `AsyncStorage` (mặc định bật `true` và trễ `30` giây).
 *   2. Khi có cảnh báo khẩn cấp từ WebSocket -> `triggerEscalation()` kiểm tra `isDoctorSession()`
 *      (không hiện ở máy Bác sĩ) rồi đặt `activeEscalation` ở trạng thái `'COUNTDOWN'`.
 *   3. Hết thời gian đếm ngược (hoặc nhận `INCIDENT_ESCALATED` từ server) -> `markEscalated()` chuyển
 *      trạng thái sang `'ESCALATED'`. Khi người nhà bấm an toàn/xác nhận -> `clearEscalation()` đóng Modal.
 * ============================================================================
 */

// Store Zustand quản lý cấu hình tự động gọi khẩn cấp và trạng thái modal đếm ngược leo thang sự cố
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isDoctorSession } from '../services/emergency';

/** Key lưu tùy chọn bật/tắt tự động gọi khẩn cấp trong `AsyncStorage`. */
const AUTO_ESCALATION_KEY = '@seca_auto_escalation_enabled';
/** Key lưu số giây đếm ngược trước khi tự động gọi khẩn cấp trong `AsyncStorage`. */
const AUTO_ESCALATION_DELAY_KEY = '@seca_auto_escalation_delay';

/**
 * Dữ liệu của sự cố đang hiển thị trên Modal đếm ngược leo thang khẩn cấp (`CriticalEscalationModal`).
 */
export interface ActiveEscalation {
  /** ID sự cố kích hoạt modal đếm ngược. */
  incidentId: string;
  /** Mã loại cảnh báo (ví dụ: `'FALL_DETECTED'`, `'CRITICAL_TRIAD'`, `'LOW_SPO2'`). */
  alertType: string;
  /** Tên sự cố hiển thị lớn trên Modal, ví dụ `'Khách té ngã'`. */
  title?: string;
  /** Tên người cao tuổi gặp sự cố để hiển thị nổi bật trên Modal. */
  patientName: string;
  /** Địa điểm xảy ra sự cố (địa chỉ nhà hoặc vị trí camera). */
  location: string;
  /** Thông điệp mô tả chi tiết tình trạng sự cố. */
  message: string;
  /** Ảnh chụp nhanh hiện trường từ camera AI (nếu có). */
  thumbnailUrl?: string | null;
  /** Thời gian đếm ngược tính bằng giây trước khi tự động quay số cấp cứu. */
  delaySeconds: number;
  /** Giai đoạn hiện tại của modal: `'COUNTDOWN'` (đang đếm ngược) hoặc `'ESCALATED'` (đã leo thang gọi). */
  status: 'COUNTDOWN' | 'ESCALATED';
  /** Thời điểm phát sinh sự cố (chuỗi ISO 8601). */
  createdAt: string;
}

/**
 * Định nghĩa toàn bộ State và Actions của `useEscalationStore`.
 */
interface EscalationStoreState {
  /** Có cho phép tự động gọi khẩn cấp khi hết thời gian đếm ngược hay không (mặc định `true`). */
  autoCallEnabled: boolean;
  /** Số giây chờ đếm ngược mặc định (từ 10 đến 300 giây, mặc định 30s). */
  autoCallDelaySec: number;
  /** Sự cố đang mở trên Modal đếm ngược (null nếu không có sự cố nào đang leo thang). */
  activeEscalation: ActiveEscalation | null;
  /** Cờ cho biết đã nạp xong cấu hình từ `AsyncStorage` hay chưa. */
  isLoaded: boolean;
  /** Đọc lại cấu hình tự động gọi khẩn cấp từ `AsyncStorage`. */
  loadSettings: () => Promise<void>;
  /** Bật/tắt chế độ tự động gọi khẩn cấp và lưu bền vững xuống `AsyncStorage`. */
  setAutoCallEnabled: (enabled: boolean) => Promise<void>;
  /** Cập nhật số giây trễ đếm ngược (giới hạn 10-300 giây) và lưu xuống `AsyncStorage`. */
  setAutoCallDelaySec: (seconds: number) => Promise<void>;
  /** Kích hoạt Modal đếm ngược khẩn cấp cho sự cố mới (tự bỏ qua nếu đang ở phiên Bác sĩ). */
  triggerEscalation: (payload: Omit<ActiveEscalation, 'delaySeconds' | 'status'> & { delaySeconds?: number }) => void;
  /** Đánh dấu sự cố khớp `incidentId` đã chuyển sang trạng thái `'ESCALATED'`. */
  markEscalated: (incidentId: string) => void;
  /** Đóng Modal đếm ngược (nếu truyền `incidentId` thì chỉ đóng khi khớp đúng sự cố đó). */
  clearEscalation: (incidentId?: string) => void;
}

/**
 * Store Zustand điều phối cấu hình tự động gọi cấp cứu và vòng đời Modal đếm ngược khẩn cấp.
 */
export const useEscalationStore = create<EscalationStoreState>((set, get) => ({
  /** Mặc định bật tự động gọi khẩn cấp để đảm bảo an toàn cho người cao tuổi. */
  autoCallEnabled: true,
  /** Thời gian đếm ngược mặc định là 45 giây. */
  autoCallDelaySec: 45,
  /** Chưa có sự cố nào đang mở Modal leo thang. */
  activeEscalation: null,
  /** Chưa đọc cấu hình từ AsyncStorage lúc khởi tạo. */
  isLoaded: false,

  /**
   * Đọc song song cấu hình bật/tắt và thời gian trễ từ `AsyncStorage`.
   * Nếu lỗi I/O bộ nhớ vẫn đặt `isLoaded = true` và giữ nguyên giá trị mặc định.
   */
  loadSettings: async () => {
    // Đọc cấu hình bật tắt và thời gian trễ tự gọi khẩn cấp từ AsyncStorage, fallback về mặc định nếu lỗi đọc
    try {
      const [enabledStr, delayStr] = await Promise.all([
        AsyncStorage.getItem(AUTO_ESCALATION_KEY),
        AsyncStorage.getItem(AUTO_ESCALATION_DELAY_KEY),
      ]);
      set({
        autoCallEnabled: enabledStr === null ? true : enabledStr === 'true',
        autoCallDelaySec: delayStr ? Math.max(10, Number(delayStr) || 45) : 45,
        isLoaded: true,
      });
    } catch {
      set({ isLoaded: true });
    }
  },

  /** Cập nhật cờ `autoCallEnabled` trong RAM và lưu xuống `AsyncStorage` (bỏ qua lỗi ghi). */
  setAutoCallEnabled: async (enabled: boolean) => {
    set({ autoCallEnabled: enabled });
    // Lưu trạng thái bật hoặc tắt tự gọi khẩn cấp xuống AsyncStorage và bỏ qua lỗi ghi bộ nhớ cục bộ
    try {
      await AsyncStorage.setItem(AUTO_ESCALATION_KEY, String(enabled));
    } catch {}
  },

  /**
   * Cập nhật thời gian trễ đếm ngược (kẹp trong khoảng an toàn `[10, 300]` giây)
   * và lưu bền vững xuống `AsyncStorage`.
   */
  setAutoCallDelaySec: async (seconds: number) => {
    const valid = Math.max(10, Math.min(300, seconds));
    set({ autoCallDelaySec: valid });
    // Lưu thời gian trễ đếm ngược tự gọi khẩn cấp đã giới hạn 10-300 giây xuống AsyncStorage, bỏ qua lỗi bộ nhớ
    try {
      await AsyncStorage.setItem(AUTO_ESCALATION_DELAY_KEY, String(valid));
    } catch {}
  },

  /**
   * Mở Modal đếm ngược khẩn cấp cho một sự cố mới:
   * - Bỏ qua nếu thiết bị đang đăng nhập bằng vai trò Bác sĩ.
   * - Không mở đè nếu đang đếm ngược đúng `incidentId` này.
   */
  triggerEscalation: (payload) => {
    // Máy bác sĩ không hiện đếm ngược tự gọi 115 (bác sĩ không gọi SOS thay gia đình)
    if (isDoctorSession()) return;
    const { autoCallDelaySec, activeEscalation } = get();
    // Tránh mở đè nếu đang hiển thị đúng incidentId này
    if (activeEscalation && activeEscalation.incidentId === payload.incidentId) {
      return;
    }
    set({
      activeEscalation: {
        ...payload,
        delaySeconds: payload.delaySeconds || autoCallDelaySec || 15,
        status: 'COUNTDOWN',
      },
    });
  },

  /** Chuyển trạng thái của sự cố đang đếm ngược sang `'ESCALATED'` khi hết giờ hoặc có lệnh từ server. */
  markEscalated: (incidentId: string) => {
    set((state) => {
      if (!state.activeEscalation || state.activeEscalation.incidentId !== incidentId) {
        return state;
      }
      return {
        activeEscalation: {
          ...state.activeEscalation,
          status: 'ESCALATED',
        },
      };
    });
  },

  /** Đóng Modal đếm ngược (xóa `activeEscalation` về `null`). Nếu truyền `incidentId` thì chỉ xóa khi khớp ID. */
  clearEscalation: (incidentId?: string) => {
    set((state) => {
      if (!state.activeEscalation) return state;
      if (incidentId && state.activeEscalation.incidentId !== incidentId) return state;
      return { activeEscalation: null };
    });
  },
}));
