/**
 * TỔNG QUAN FILE: main.tsx (apps/web/src)
 * - Vai trò: Điểm khởi chạy ứng dụng React của cổng Web Admin, gắn component gốc `<App />` vào phần tử DOM `#root`.
 * - Ai gọi / Nơi sử dụng: Vite entry script được nạp từ `index.html`.
 * - Luồng dữ liệu: Nạp stylesheet `index.css` -> mount `<App />` trong `React.StrictMode`.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

