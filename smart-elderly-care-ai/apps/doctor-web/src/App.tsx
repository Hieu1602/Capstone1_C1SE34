/**
 * TỔNG QUAN FILE: App.tsx (apps/doctor-web/src)
 * - Vai trò: Thành phần gốc cấu hình định tuyến (`BrowserRouter`) và bảo vệ route cho cổng Bác sĩ gia đình (`DoctorProtectedRoute`).
 * - Ai gọi / Nơi sử dụng: Được mount từ `apps/doctor-web/src/main.tsx`.
 * - Luồng dữ liệu: Kiểm tra trạng thái đăng nhập & vai trò `'doctor'` từ `useDoctorAuthStore` trước khi cho phép truy cập `DoctorLayout` và 5 trang nghiệp vụ.
 */

import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { DoctorLayout } from './components/layout/DoctorLayout';
import { LoginPage } from './pages/LoginPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { PatientsPage } from './pages/PatientsPage';
import { AppointmentsPage } from './pages/AppointmentsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { SettingsPage } from './pages/SettingsPage';
import { useDoctorAuthStore } from './store/useDoctorAuthStore';

/** Guard chặn truy cập trái phép: chỉ cho phép tài khoản đã đăng nhập với vai trò `'doctor'` đi tiếp, ngược lại chuyển về `/login`. */
const DoctorProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, user } = useDoctorAuthStore();

  if (!isAuthenticated || !user || user.role !== 'doctor') {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

/** Thành phần định tuyến chính của Cổng Bác sĩ gồm các route công khai (`/login`, `/forgot-password`) và khu vực nghiệp vụ được bảo vệ. */
export const App: React.FC = () => {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        {/* Route công khai: Đăng nhập & Khôi phục mật khẩu Bác sĩ */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />

        {/* Các Route được bảo vệ trong Cổng Y Tế Bác sĩ */}
        <Route
          path="/"
          element={
            <DoctorProtectedRoute>
              <DoctorLayout />
            </DoctorProtectedRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="appointments" element={<AppointmentsPage />} />
          <Route path="patients" element={<PatientsPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>

        {/* Catch-all fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};

export default App;

