/**
 * TỔNG QUAN FILE: useAuthStore.ts (apps/web/src/store)
 * - Vai trò: Store Zustand quản lý phiên đăng nhập quản trị viên (`token`, `user`, `isAuthenticated`) trên `apps/web`.
 * - Ai gọi / Nơi sử dụng: `App.tsx`, màn hình đăng nhập Admin và mọi request interceptor cần token.
 * - Luồng dữ liệu: Đọc sẵn token từ `localStorage` (chỉ chấp nhận tài khoản `role === 'admin'`); cung cấp `login`/`logout` đồng bộ giữa Zustand state, `localStorage` và `authApi.logout`.
 */

import { create } from 'zustand';
import { User } from '../types';
import { authApi } from '../services/api';

/** Cấu trúc state và action xác thực của Admin Web Store. */
interface AuthState {
  token: string | null;
  user: User | null;
  isAuthenticated: boolean;
  /** Lưu token và thông tin quản trị viên vào `localStorage` rồi cập nhật store. */
  login: (token: string, user: User) => void;
  /** Gọi API đăng xuất, xóa thông tin phiên khỏi `localStorage` và reset state về chưa đăng nhập. */
  logout: () => void;
}

const savedToken = typeof window !== 'undefined' ? localStorage.getItem('seca_admin_token') : null;
const savedUser = typeof window !== 'undefined' ? localStorage.getItem('seca_admin_user') : null;

let initialUser: User | null = null;
let initialAuth = false;

if (savedUser && savedToken) {
  // Parse dữ liệu người dùng lưu sẵn trong localStorage và bắt lỗi JSON hỏng để tránh crash khi khởi tạo store.
  try {
    const parsed = JSON.parse(savedUser);
    // Chỉ khôi phục phiên đăng nhập từ localStorage nếu vai trò là admin, ngược lại xóa sạch token trái phép.
    if (parsed.role === 'admin') {
      initialUser = parsed;
      initialAuth = true;
    } else {
      localStorage.removeItem('seca_admin_token');
      localStorage.removeItem('seca_admin_user');
    }
  } catch {
    // Ignore parse error
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: initialAuth ? savedToken : null,
  user: initialUser,
  isAuthenticated: initialAuth,

  login: (token, user) => {
    localStorage.setItem('seca_admin_token', token);
    localStorage.setItem('seca_admin_user', JSON.stringify(user));
    set({ token, user, isAuthenticated: true });
  },

  logout: () => {
    const user = get().user;
    authApi.logout(user?.full_name, user?.role).catch(() => {});
    localStorage.removeItem('seca_admin_token');
    localStorage.removeItem('seca_admin_user');
    set({ token: null, user: null, isAuthenticated: false });
  },
}));

