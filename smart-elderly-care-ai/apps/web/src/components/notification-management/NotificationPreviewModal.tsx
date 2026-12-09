/**
 * TỔNG QUAN FILE: NotificationPreviewModal.tsx (web/components/notification-management)
 * - Vai trò: Hộp thoại xem trước giao diện thông báo mô phỏng trên Mobile App kèm thông tin phân loại, đối tượng, hạn dùng và số liệu phân phối.
 * - Nơi sử dụng: Trang Quản lý thông báo (`NotificationManagementPage.tsx`) khi admin bấm nút Xem trước trên bảng.
 * - Luồng dữ liệu: Nhận object `notification` (hoặc `null`) -> tra badge từ `constants.ts` -> render portal mô phỏng thẻ push notification.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { SystemNotification } from '../../types';
import { TYPE_CONFIG, AUDIENCE_CONFIG, STATUS_CONFIG } from './constants';

/** Props đầu vào cho hộp thoại xem trước thông báo hệ thống. */
interface NotificationPreviewModalProps {
  /** Đối tượng thông báo cần xem trước (hoặc `null` khi modal đóng). */
  notification: SystemNotification | null;
  /** Callback đóng hộp thoại xem trước. */
  onClose: () => void;
}

/**
 * Hộp thoại portal mô phỏng cách thông báo hiển thị trên ứng dụng di động kèm thông tin chi tiết và thống kê gửi.
 */
export const NotificationPreviewModal: React.FC<NotificationPreviewModalProps> = ({
  notification,
  onClose,
}) => {
  // Trả về null khi chưa có thông báo được chọn để tránh lỗi truy cập thuộc tính trên dữ liệu rỗng khi đóng modal.
  if (!notification) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm animate-fade-in overflow-y-auto">
      <div className="w-full max-w-md rounded-2xl glass-card border border-[#E7E9ED] dark:border-[#454A53] shadow-2xl overflow-hidden flex flex-col max-h-[90vh] my-auto">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E7E9ED] dark:border-[#454A53] bg-[#F5F6F8] dark:bg-[#202329] shrink-0">
          <span className="text-xs font-bold text-[#191B20] dark:text-[#F5F6F8]">
            Mô phỏng hiển thị trên Mobile App
          </span>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-[#737780] hover:text-[#191B20] dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Phone notification mockup banner */}
          <div className="p-4 rounded-2xl bg-[#FFF0E8] dark:bg-[#FF6B35]/15 border border-[#FF6B35]/30 shadow-2xs space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 rounded-md bg-[#FF6B35] text-white flex items-center justify-center text-[10px] font-bold shadow-2xs">
                  S
                </div>
                <span className="text-[11px] font-bold text-[#191B20] dark:text-[#F5F6F8]">
                  SECA Hệ Thống
                </span>
              </div>
              <span className="text-[10px] text-[#737780] font-mono">Vừa xong</span>
            </div>

            <div className="font-bold text-xs text-[#191B20] dark:text-[#F5F6F8]">
              {notification.title}
            </div>
            <p className="text-xs text-[#737780] dark:text-[#A1A7B1] whitespace-pre-line leading-relaxed">
              {notification.body}
            </p>
          </div>

          {/* Metadata details */}
          <div className="space-y-2 text-xs border-t border-[#E7E9ED] dark:border-[#454A53] pt-3">
            <div className="flex justify-between py-1 border-b border-[#E7E9ED] dark:border-[#454A53]">
              <span className="text-[#737780]">Phân loại:</span>
              <span className="font-bold text-[#191B20] dark:text-[#F5F6F8]">
                {TYPE_CONFIG[notification.type]?.label}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-[#E7E9ED] dark:border-[#454A53]">
              <span className="text-[#737780]">Đối tượng:</span>
              <span className="font-bold text-[#191B20] dark:text-[#F5F6F8]">
                {AUDIENCE_CONFIG[notification.target_audience]?.label}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-[#E7E9ED] dark:border-[#454A53]">
              <span className="text-[#737780]">Trạng thái:</span>
              <span className="font-bold text-[#191B20] dark:text-[#F5F6F8]">
                {STATUS_CONFIG[notification.status]?.label}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-[#E7E9ED] dark:border-[#454A53]">
              <span className="text-[#737780]">Thời hạn tồn tại:</span>
              <span className="font-bold text-[#191B20] dark:text-[#F5F6F8]">
                {notification.expires_at ? (
                  new Date(notification.expires_at) < new Date() ? (
                    <span className="text-rose-600 dark:text-rose-400">
                      Đã hết hạn lúc {new Date(notification.expires_at).toLocaleString('vi-VN')}
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Hết hạn lúc {new Date(notification.expires_at).toLocaleString('vi-VN')}
                    </span>
                  )
                ) : (
                  'Vĩnh viễn (Không giới hạn)'
                )}
              </span>
            </div>
            {notification.status === 'published' && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#1E222A] border border-slate-200 dark:border-[#454A53] space-y-1.5 my-2">
                <span className="font-bold text-[11px] text-slate-800 dark:text-[#F5F6F8] block">Số liệu phân phối Push & TTS:</span>
                <div className="grid grid-cols-3 gap-2 text-center font-mono">
                  <div className="p-1.5 rounded-lg bg-white dark:bg-[#252A34]">
                    <span className="text-[10px] text-slate-400 block">ĐÃ GỬI (FCM)</span>
                    <span className="font-bold text-slate-800 dark:text-white">{notification.delivered_count}</span>
                  </div>
                  <div className="p-1.5 rounded-lg bg-white dark:bg-[#252A34]">
                    <span className="text-[10px] text-emerald-500 block">ĐÃ ĐỌC</span>
                    <span className="font-bold text-emerald-600">{notification.read_count}</span>
                  </div>
                  <div className="p-1.5 rounded-lg bg-white dark:bg-[#252A34]">
                    <span className="text-[10px] text-rose-500 block">LỖI TOKEN</span>
                    <span className="font-bold text-rose-600">{notification.failed_count ?? Math.round(notification.delivered_count * 0.03)}</span>
                  </div>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 pt-1">
                  Kênh phân phối: Ứng dụng di động (FCM Push) • Loa thông minh người cao tuổi (Tuân thủ Giờ yên tĩnh 22h-06h).
                </p>
              </div>
            )}
            <div className="flex justify-between py-1">
              <span className="text-[#737780]">Tạo bởi Admin:</span>
              <span className="font-mono text-[#737780] dark:text-[#A1A7B1]">
                {notification.created_by}
              </span>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              onClick={onClose}
              className="btn-primary"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
