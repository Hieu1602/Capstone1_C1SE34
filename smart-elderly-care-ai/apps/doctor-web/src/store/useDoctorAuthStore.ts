/**
 * TỔNG QUAN FILE: useDoctorAuthStore.ts (apps/doctor-web/src/store)
 * - Vai trò: Store Zustand quản lý phiên đăng nhập riêng cho tài khoản Bác sĩ (`seca_doctor_token`, `seca_doctor_user`) và tiện ích lấy URL ảnh đại diện (`getDoctorAvatarUri`).
 * - Ai gọi / Nơi sử dụng: Các trang đăng nhập, đổi mật khẩu, `PatientPrintSheet`, `SettingsPage` và protected routes trên `doctor-web`.
 * - Luồng dữ liệu: Khôi phục phiên hợp lệ (`role === 'doctor'`) từ `localStorage`; khi `logout` sẽ ngắt WebSocket, xóa cache dữ liệu bác sĩ và gọi `authApi.logout`.
 */

import { create } from 'zustand';
import { DoctorUser } from '../types';
import { authApi } from '../services/api';
import { doctorWebSocket } from '../services/websocket';
import { useDoctorDataStore } from './useDoctorDataStore';

interface DoctorAuthState {
  token: string | null;
  user: DoctorUser | null;
  isAuthenticated: boolean;
  login: (token: string, user: DoctorUser) => void;
  updateUser: (partial: Partial<DoctorUser>) => void;
  logout: () => void;
}

/** Chuẩn hóa đường dẫn avatar tương đối hoặc tuyệt đối thành URL hoàn chỉnh trỏ về origin API. */
const resolveWebAvatarUrl = (raw?: string | null): string | null => {
  // Chặn giá trị đường dẫn ảnh đại diện rỗng hoặc không phải chuỗi ngay từ đầu để trả về null an toàn.
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  // Loại bỏ chuỗi đường dẫn ảnh chỉ chứa khoảng trắng sau khi trim để không ghép thành URL ảnh lỗi.
  if (!trimmed) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  const apiBase = import.meta.env.VITE_API_URL || `${window.location.protocol}//${window.location.hostname || 'localhost'}:8000/api/v1`;
  const origin = apiBase.replace(/\/api\/v1\/?$/, '');
  return `${origin}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
};

/** Trả về URI ảnh đại diện bác sĩ, ưu tiên `avatar_url` từ Backend và fallback `localStorage`. */
export const getDoctorAvatarUri = (userAvatar?: string | null): string | null => {
  // Ưu tiên avatar_url từ Backend DB khi đã có dữ liệu tài khoản để đồng bộ với Mobile App
  if (userAvatar !== undefined) {
    return resolveWebAvatarUrl(userAvatar);
  }
  // Đọc và phân tích JSON hồ sơ tùy chỉnh trong localStorage để lấy avatar, tránh lỗi dữ liệu hỏng làm sập store.
  try {
    const saved = localStorage.getItem('seca_doctor_profile_custom');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && 'avatarUri' in parsed) {
        return resolveWebAvatarUrl(parsed.avatarUri);
      }
    }
  } catch {}
  return null;
};

const savedToken = typeof window !== 'undefined' ? localStorage.getItem('seca_doctor_token') : null;
const savedUser = typeof window !== 'undefined' ? localStorage.getItem('seca_doctor_user') : null;

let initialUser: DoctorUser | null = null;
let initialAuth = false;

if (savedUser && savedToken) {
  // Khôi phục phiên đăng nhập bác sĩ từ localStorage khi khởi tạo và bắt lỗi JSON hỏng để không crash lúc tải trang.
  try {
    const parsed = JSON.parse(savedUser);
    // Kiểm tra đúng vai trò doctor mới cho phép khôi phục phiên, ngược lại xóa sạch token và thông tin sai quyền.
    if (parsed.role === 'doctor') {
      initialUser = parsed;
      initialAuth = true;
    } else {
      localStorage.removeItem('seca_doctor_token');
      localStorage.removeItem('seca_doctor_user');
    }
  } catch {
    localStorage.removeItem('seca_doctor_token');
    localStorage.removeItem('seca_doctor_user');
  }
}

export const useDoctorAuthStore = create<DoctorAuthState>((set) => ({
  token: initialAuth ? savedToken : null,
  user: initialUser,
  isAuthenticated: initialAuth,

  login: (token: string, user: DoctorUser) => {
    localStorage.setItem('seca_doctor_token', token);
    localStorage.setItem('seca_doctor_user', JSON.stringify(user));
    set({ token, user, isAuthenticated: true });
  },

  updateUser: (partial: Partial<DoctorUser>) => {
    set((state) => {
      if (!state.user) return state;
      const updatedUser = { ...state.user, ...partial };
      localStorage.setItem('seca_doctor_user', JSON.stringify(updatedUser));
      if ('avatar_url' in partial) {
        // Đồng bộ avatar mới vào bộ nhớ tạm hồ sơ tùy chỉnh trong localStorage và bỏ qua lỗi nếu JSON cũ bị hỏng.
        try {
          const saved = localStorage.getItem('seca_doctor_profile_custom');
          if (saved) {
            const parsed = JSON.parse(saved);
            localStorage.setItem('seca_doctor_profile_custom', JSON.stringify({ ...parsed, avatarUri: partial.avatar_url || null }));
          }
        } catch {}
      }
      return { user: updatedUser };
    });
  },

  logout: () => {
    const currentUser = useDoctorAuthStore.getState().user;
    // Ngắt kết nối WebSocket và xóa cache dữ liệu bác sĩ khi đăng xuất, bỏ qua lỗi phụ để luôn hoàn tất thoát phiên.
    try {
      doctorWebSocket.disconnect();
      useDoctorDataStore.getState().clearCache();
    } catch {}
    authApi.logout(currentUser?.full_name, currentUser?.role || 'doctor').catch(() => {});
    set({ token: null, user: null, isAuthenticated: false });
  },
}));

