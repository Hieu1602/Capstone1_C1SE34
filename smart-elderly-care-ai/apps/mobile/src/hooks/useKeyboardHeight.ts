/**
 * TỔNG QUAN FILE: useKeyboardHeight.ts (apps/mobile/src/hooks/useKeyboardHeight.ts)
 * - Vai trò: Custom hook lắng nghe sự kiện hiện/ẩn bàn phím trên iOS và Android để trả về chiều cao bàn phím theo pixel.
 * - Nơi sử dụng: Các `<Modal>` chứa ô nhập liệu trên Android/iOS trong `apps/mobile` (do Android Modal không tự đẩy nội dung khi mở bàn phím).
 * - Luồng dữ liệu: Đăng ký listener `Keyboard` của React Native -> cập nhật state `height` -> trả về `0` khi bàn phím đóng.
 */
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * Lắng nghe sự kiện bật/tắt bàn phím hệ thống và trả về chiều cao bàn phím hiện tại (px).
 *
 * @returns Chiều cao bàn phím hiện tại theo pixel (`0` khi bàn phím đang ẩn).
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  // Đăng ký sự kiện bật/tắt bàn phím theo từng nền tảng iOS và Android
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => setHeight(e.endCoordinates?.height || 0));
    const hideSub = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);
  return height;
}
