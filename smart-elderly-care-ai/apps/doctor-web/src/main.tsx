/**
 * TỔNG QUAN FILE: main.tsx (apps/doctor-web/src)
 * - Vai trò: Điểm khởi chạy ứng dụng React cho Cổng Bác sĩ gia đình (`doctor-web`), khôi phục giao diện tối từ `localStorage` và mount `<App />` vào `#root`.
 * - Ai gọi / Nơi sử dụng: Vite entry script được nạp từ `index.html`.
 * - Luồng dữ liệu: Đọc `@doctor_theme` đặt class `'dark'` lên `<html>` -> render `<App />` trong `React.StrictMode`.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Khởi tạo chế độ nền tối nếu đã được lưu trước đó
if (localStorage.getItem('@doctor_theme') === 'dark') {
  document.documentElement.classList.add('dark');
} else {
  document.documentElement.classList.remove('dark');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
