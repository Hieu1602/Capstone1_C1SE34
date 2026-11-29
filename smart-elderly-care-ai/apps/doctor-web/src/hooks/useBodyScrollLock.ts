import { useEffect } from 'react';

/** Khóa cuộn trang nền khi modal/drawer đang mở */
export const useBodyScrollLock = (active = true) => {
  useEffect(() => {
    if (!active) return;
    document.body.classList.add('overflow-hidden');
    return () => document.body.classList.remove('overflow-hidden');
  }, [active]);
};
