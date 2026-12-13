/**
 * ============================================================================
 * TỔNG QUAN FILE: MainLayout.tsx (apps/web/src/components/layout/)
 * ============================================================================
 * - Vai trò: Khung giao diện tổng bao bọc mọi trang của Web Admin Portal.
 * - Cấu trúc gồm: Sidebar bên trái + Navbar phía trên + vùng nội dung `<Outlet />` ở giữa.
 * - Nhiệm vụ đặc biệt: Mở kết nối WebSocket toàn cục (`adminWebSocket`) để bắt sự cố
 *   hạ tầng/bảo mật theo thời gian thực và hiện banner cảnh báo màu vàng trên đầu trang
 *   (tự lọc bỏ các cảnh báo y tế/uống thuốc vốn chỉ dành cho Bác sĩ & Người nhà).
 * ============================================================================
 */
// Dual Theme Support: Light Mode (Enterprise Source of Truth) · Dark Mode (Black Metallic + Orange)

import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { adminWebSocket } from '../../services/websocket';
import { AlertTriangle, X } from 'lucide-react';

// Biểu thức chính quy lọc loại trừ cảnh báo lâm sàng của người thân/bác sĩ khỏi banner hệ thống Admin
const NON_ADMIN_ALERT_RE = /MEDICATION|PRESCRIPTION|APPOINTMENT|REMINDER|VITAL|HEART_RATE|SPO2|FALL|SOS/i;
const NON_ADMIN_MSG_RE = /uống thuốc|đơn thuốc|tái khám|lịch hẹn|nhắc lại|nhịp tim|spo2|té ngã/i;
const ADMIN_SYSTEM_ALERT_RE = /SYSTEM|ERROR|FAIL|OFFLINE|DISCONNECT|SECURITY|LOCK|ANOMALY|SERVICE|DB_|REDIS|MQTT|CRASH|TIMEOUT/i;

/**
 * Hàm isAdminSystemAlert: Phân loại sự kiện WebSocket xem có phải lỗi hệ thống dành cho Admin hay không.
 * - Tham số `event`: payload JSON nhận từ WebSocket.
 * - Trả về `true` nếu là lỗi hạ tầng/bảo mật/hệ thống; `false` nếu là nhắc thuốc/sinh hiệu/té ngã gia đình.
 */
function isAdminSystemAlert(event: any): boolean {
  const payloadData = event?.data || {};
  const alertType = String(payloadData.alert_type || event?.alert_type || event?.type || '');
  const message = String(payloadData.message || event?.message || '');
  const level = String(payloadData.alert_level || event?.alert_level || '').toUpperCase();

  if (NON_ADMIN_ALERT_RE.test(alertType) || NON_ADMIN_MSG_RE.test(message)) {
    return false;
  }
  if (ADMIN_SYSTEM_ALERT_RE.test(alertType) || ADMIN_SYSTEM_ALERT_RE.test(message)) {
    return true;
  }
  return level === 'CRITICAL' || level === 'ERROR';
}

/**
 * Component MainLayout: Khung trang chính của Web Admin Portal.
 * - Không nhận props; tự render trang con hiện tại qua `<Outlet />` của React Router.
 */
export const MainLayout: React.FC = () => {
  const [latestAlert, setLatestAlert] = useState<{
    id?: string;
    message?: string;
    location?: string;
    time?: string;
  } | null>(null);

  // Kết nối WebSocket quản trị, lắng nghe cảnh báo hệ thống để hiện banner tức thì và hủy đăng ký khi rời trang.
  useEffect(() => {
    adminWebSocket.connect();
    const unsubscribe = adminWebSocket.subscribe((event) => {
      if ((event.type === 'ALERT_NEW' || event.alert_type || event.message) && isAdminSystemAlert(event)) {
        const payloadData = event.data || {};
        const msg = payloadData.message || event.message || 'Phát hiện sự cố bất thường từ hệ thống!';
        const loc = payloadData.location || event.location || 'Hệ thống';
        setLatestAlert({
          id: payloadData.id || event.id,
          message: msg,
          location: loc,
          time: new Date().toLocaleTimeString(),
        });
      }
    });
    return () => unsubscribe();
  }, []);

  return (
    <div className="flex min-h-screen bg-[#F5F6F8] dark:bg-[#12151C] text-[#191B20] dark:text-[#F1F3F7] font-sans selection:bg-[#F05A24]/20 selection:text-[#F05A24] transition-colors duration-200">
      {/* Sidebar Navigation */}
      <Sidebar />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#F5F6F8] dark:bg-[#12151C] relative min-h-screen transition-colors duration-200 overflow-x-hidden">
        <Navbar />

        {/* Real-time Alert Toast Banner */}
        {latestAlert && (
          <div className="mx-6 mt-4 p-3.5 rounded-2xl bg-amber-50 border border-amber-200/80 dark:bg-[#202329] dark:border-[#454A53] text-amber-900 dark:text-[#FBBF24] flex items-center justify-between shadow-sm dark:shadow-[inset_0_1px_0_rgba(119,127,139,0.2),0_4px_16px_rgba(0,0,0,0.4)] backdrop-blur-md animate-slide-up relative z-10">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded-xl bg-gradient-to-br from-[#FFF0E8] to-[#FFE2D4] dark:from-[#2F2119] dark:to-[#1F1714] text-[#E04D16] dark:text-[#FF7037] border border-[#F05A24]/40 shadow-xs">
                <AlertTriangle className="w-5 h-5 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-[10px] uppercase font-mono font-bold tracking-wider text-[#F05A24]">
                    CẢNH BÁO THỜI GIAN THỰC ({latestAlert.time})
                  </p>
                  {latestAlert.location && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                      📍 {latestAlert.location}
                    </span>
                  )}
                </div>
                <p className="text-xs font-semibold text-[#191B20] dark:text-[#F5F6F8]">
                  {latestAlert.message}
                </p>
              </div>
            </div>
            <button
              onClick={() => setLatestAlert(null)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              title="Đóng thông báo"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main Content Outlet */}
        <main className="flex-1 overflow-y-auto p-6 relative z-10">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
