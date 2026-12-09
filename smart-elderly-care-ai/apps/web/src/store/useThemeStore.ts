/**
 * TỔNG QUAN FILE: useThemeStore.ts (apps/web/src/store)
 * - Vai trò: Store Zustand quản lý giao diện Sáng/Tối (`isDark`, `toggleTheme`) trên `apps/web` và tự đồng bộ class `'dark'` trên `<html>`.
 * - Ai gọi / Nơi sử dụng: Thanh tiêu đề / Cài đặt giao diện trong `apps/web`.
 * - Luồng dữ liệu: Khởi tạo giá trị từ `localStorage('seca_theme')` khi load module -> cập nhật DOM class `'dark'` và lưu lại vào `localStorage` mỗi lần chuyển theme.
 */

import { create } from 'zustand';

/** State và action điều khiển chế độ Sáng/Tối của Web Admin. */
interface ThemeState {
  isDark: boolean;
  /** Đảo trạng thái giao diện Sáng/Tối và đồng bộ class `'dark'` lên `document.documentElement`. */
  toggleTheme: () => void;
}

export const useThemeStore = create<ThemeState>((set) => ({
  isDark: localStorage.getItem('seca_theme') === 'dark',
  toggleTheme: () =>
    set((state) => {
      const next = !state.isDark;
      if (next) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('seca_theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('seca_theme', 'light');
      }
      return { isDark: next };
    }),
}));

// Initialize theme on load
if (localStorage.getItem('seca_theme') === 'dark') {
  document.documentElement.classList.add('dark');
} else {
  document.documentElement.classList.remove('dark');
}

