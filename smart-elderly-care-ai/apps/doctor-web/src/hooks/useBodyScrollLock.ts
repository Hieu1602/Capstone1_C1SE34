/**
 * ============================================================================
 * TỔNG QUAN FILE: useBodyScrollLock.ts (apps/doctor-web/src/hooks/)
 * ============================================================================
 * - Vai trò: Custom Hook khóa thanh cuộn của trang web phía sau khi đang mở Modal hoặc Drawer.
 * - Ai dùng: Các modal/ngăn kéo trên Doctor Web để tránh cuộn nhầm nền phía dưới.
 * ============================================================================
 */
import { useEffect } from 'react';

/**
 * Hook useBodyScrollLock: Khóa cuộn `document.body` khi hộp thoại đang mở.
 * - Tham số `active`: `true` -> thêm class `overflow-hidden` lên body; `false` -> giữ nguyên (mặc định `true`).
 * - Tự động gỡ `overflow-hidden` khi đóng modal hoặc chuyển trang.
 */
export const useBodyScrollLock = (active = true) => {
  // Thêm class overflow-hidden lên body khi active bật và khôi phục lại lúc đóng/unmount
  useEffect(() => {
    if (!active) return;
    document.body.classList.add('overflow-hidden');
    return () => document.body.classList.remove('overflow-hidden');
  }, [active]);
};
