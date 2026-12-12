/**
 * ============================================================================
 * TỆP: useInAppAlertStore.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand quản lý trạng thái bật/tắt và nội dung của hộp thoại
 *   thông báo tùy chỉnh ngay trong ứng dụng (`InAppAlertModal`), nhằm thay thế
 *   hoàn toàn `window.alert` mặc định xấu của trình duyệt ("localhost:8081 says").
 * - Ai gọi / Nơi sử dụng:
 *   + `components/InAppAlertModal.tsx`: Lắng nghe `visible`, `alertData`, `hideAlert`
 *     để render hộp thoại giao diện Mobile ở tầng gốc ứng dụng (`App.tsx`).
 *   + `i18n/LocalizedComponents.tsx`: `LocalizedAlert.alert()` gọi `showAlert()` sau
 *     khi đã dịch đa ngôn ngữ tiêu đề, nội dung và các nút bấm.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Bất kỳ màn hình nào gọi `LocalizedAlert.alert(...)` -> truyền qua `showAlert()`.
 *   2. Nếu người gọi không chỉ định `type`, hàm tự phân tích từ khóa trong `title + message`
 *      để suy ra giao diện `'success' | 'error' | 'warning' | 'info'`.
 *   3. Nếu không truyền danh sách nút bấm, mặc định gắn 1 nút `'Đồng ý'`.
 *   4. Khi người dùng bấm nút trên Modal -> `InAppAlertModal` gọi `hideAlert()` rồi
 *      thực thi callback `btn.onPress()`.
 * ============================================================================
 */

// ==============================================================================
// useInAppAlertStore.ts – Quản lý trạng thái Alert Modal trong App
// ------------------------------------------------------------------------------
// Thay thế hoàn toàn hộp thoại hệ thống / window.alert trình duyệt.
// Hiển thị hộp thoại thông báo chuẩn giao diện Mobile ngay trong khung ứng dụng.
// ==============================================================================

import { create } from 'zustand';

/**
 * Cấu hình một nút bấm hiển thị bên dưới hộp thoại thông báo trong App.
 */
export interface AlertButton {
  /** Nhãn chữ hiển thị trên nút (ví dụ: `'Đồng ý'`, `'Hủy'`, `'Xóa'`). */
  text?: string;
  /** Hàm callback được gọi khi người dùng nhấn nút này. */
  // eslint-disable-next-line @typescript-eslint/ban-types
  onPress?: ((value?: any) => any) | Function;
  /** Kiểu nút quyết định màu sắc hiển thị: `'default'` (chính), `'cancel'` (hủy), `'destructive'` (nguy hiểm/đỏ). */
  style?: 'default' | 'cancel' | 'destructive';
  /** Gợi ý đánh dấu nút ưu tiên trên iOS/Modal. */
  isPreferred?: boolean;
}

/**
 * Chủ đề trực quan (màu sắc + icon) của hộp thoại thông báo.
 */
export type AlertType = 'error' | 'success' | 'warning' | 'info';

/**
 * Gói dữ liệu đầy đủ để `InAppAlertModal` hiển thị một hộp thoại thông báo.
 */
export interface InAppAlertData {
  /** Tiêu đề của hộp thoại. */
  title: string;
  /** Nội dung giải thích chi tiết (tùy chọn). */
  message?: string;
  /** Danh sách nút hành động (nếu bỏ trống sẽ tự tạo nút `'Đồng ý'`). */
  buttons?: AlertButton[];
  /** Phân loại biểu tượng/màu sắc của hộp thoại. */
  type?: AlertType;
  cancelable?: boolean;
}

/**
 * Định nghĩa State và Actions của `useInAppAlertStore`.
 */
interface InAppAlertState {
  /** Cờ bật/tắt hiển thị Modal thông báo trên màn hình. */
  visible: boolean;
  /** Dữ liệu hộp thoại đang hiển thị (`null` khi Modal đang đóng). */
  alertData: InAppAlertData | null;
  /** Mở hộp thoại thông báo với tiêu đề, nội dung, danh sách nút và phân loại tùy chọn. */
  showAlert: (
    title: string,
    message?: string,
    buttons?: AlertButton[],
    type?: AlertType,
    options?: { cancelable?: boolean }
  ) => void;
  /** Đóng hộp thoại thông báo và xóa `alertData` về `null`. */
  hideAlert: () => void;
}

const ERROR_KEYWORDS = [
  'không thành công',
  'thất bại',
  'lỗi',
  'sai',
  'không chính xác',
  'không hợp lệ',
  'không thể',
  'khóa',
  'chưa được đăng ký',
  'từ chối',
  'error',
  'failed',
];

const SUCCESS_KEYWORDS = [
  'thành công',
  'success',
  'đã gửi',
  'hoàn tất',
  'đã cập nhật',
  'đã lưu',
  'đã xác nhận',
];

const WARNING_KEYWORDS = [
  'chú ý',
  'cảnh báo',
  'warning',
  'thiếu',
  'chưa lưu',
  'xác nhận xóa',
];

/** Phân loại mức độ thông báo ưu tiên từ explicitType, lỗi, thành công rồi cảnh báo. */
export function resolveAlertType(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  explicitType?: AlertType,
): AlertType {
  if (explicitType) {
    return explicitType;
  }

  const combined = `${title || ''} ${message || ''}`.toLowerCase();
  if (ERROR_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'error';
  }
  if (SUCCESS_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'success';
  }
  if (
    buttons?.some((b) => b.style === 'destructive') ||
    WARNING_KEYWORDS.some((kw) => combined.includes(kw))
  ) {
    return 'warning';
  }
  return 'info';
}

/**
 * Store Zustand toàn cục điều khiển hiển thị hộp thoại thông báo `InAppAlertModal`.
 */
export const useInAppAlertStore = create<InAppAlertState>((set) => ({
  /** Mặc định ẩn hộp thoại thông báo. */
  visible: false,
  /** Dữ liệu hộp thoại ban đầu là `null`. */
  alertData: null,

  /**
   * Hiển thị hộp thoại thông báo trong App.
   * Nếu tham số `type` không được truyền, tự động đoán `success` / `error` / `warning` / `info`
   * thông qua `resolveAlertType`.
   */
  showAlert: (title, message, buttons, type, options) => {
    const resolvedType = resolveAlertType(title, message, buttons, type);
    // Đảm bảo luôn có ít nhất 1 nút để người dùng đóng hộp thoại
    const defaultButtons: AlertButton[] =
      buttons && buttons.length > 0
        ? buttons
        : [{ text: 'Đồng ý', style: 'default' }];

    set({
      visible: true,
      alertData: {
        title: title || 'Thông báo',
        message: message || '',
        buttons: defaultButtons,
        type: resolvedType,
        cancelable: options?.cancelable !== false,
      },
    });
  },

  /** Đóng Modal và dọn sạch `alertData` về `null`. */
  hideAlert: () => set({ visible: false, alertData: null }),
}));
