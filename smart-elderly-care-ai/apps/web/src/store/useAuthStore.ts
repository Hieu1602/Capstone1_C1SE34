// src/store/useAuthStore.ts - Zustand store for Admin Auth

import { create } from 'zustand';
import { User } from '../types';
import { authApi } from '../services/api';

interface AuthState {
  token: string | null;
  user: User | null;
  isAuthenticated: boolean;
  login: (token: string, user: User) => void;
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

