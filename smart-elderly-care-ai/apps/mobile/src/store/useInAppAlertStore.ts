// ==============================================================================
// useInAppAlertStore.ts – Quản lý trạng thái Alert Modal trong App
// ------------------------------------------------------------------------------
// Thay thế hoàn toàn hộp thoại hệ thống / window.alert trình duyệt.
// Hiển thị hộp thoại thông báo chuẩn giao diện Mobile ngay trong khung ứng dụng.
// ==============================================================================

import { create } from 'zustand';

export interface AlertButton {
  text?: string;
  // eslint-disable-next-line @typescript-eslint/ban-types
  onPress?: ((value?: any) => any) | Function;
  style?: 'default' | 'cancel' | 'destructive';
  isPreferred?: boolean;
}

export type AlertType = 'error' | 'success' | 'warning' | 'info';

export interface InAppAlertData {
  title: string;
  message?: string;
  buttons?: AlertButton[];
  type?: AlertType;
  cancelable?: boolean;
}

interface InAppAlertState {
  visible: boolean;
  alertData: InAppAlertData | null;
  showAlert: (
    title: string,
    message?: string,
    buttons?: AlertButton[],
    type?: AlertType,
    options?: { cancelable?: boolean }
  ) => void;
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

export const useInAppAlertStore = create<InAppAlertState>((set) => ({
  visible: false,
  alertData: null,

  showAlert: (title, message, buttons, type, options) => {
    const resolvedType = resolveAlertType(title, message, buttons, type);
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

  hideAlert: () => set({ visible: false, alertData: null }),
}));
