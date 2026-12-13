/**
 * TỔNG QUAN FILE: RevokeNotificationModal.tsx (web/components/notification-management)
 * - Vai trò: Hộp thoại xác nhận thu hồi một thông báo hệ thống đã gửi (nhập lý do Audit Log, lưu ý giới hạn push notification trên màn hình khóa và nút tạo thông báo đính chính).
 * - Nơi sử dụng: Trang Quản lý thông báo Web Admin (`NotificationManagementPage.tsx`).
 * - Luồng dữ liệu: Nhận `notification` và `revokeReason` từ trang cha -> render qua React Portal -> gọi `onConfirm` để thu hồi hoặc `onCreateCorrection` để tạo đính chính.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw } from 'lucide-react';
import { SystemNotification } from '../../types';

/** Props đầu vào cho hộp thoại thu hồi thông báo hệ thống. */
interface RevokeNotificationModalProps {
  /** Thông báo mục tiêu cần thu hồi (`null` nếu modal đóng). */
  notification: SystemNotification | null;
  /** Chuỗi lý do thu hồi bắt buộc để ghi Audit Log. */
  revokeReason: string;
  /** Callback cập nhật lý do thu hồi khi admin nhập liệu. */
  onReasonChange: (reason: string) => void;
  /** Callback đóng hộp thoại thu hồi. */
  onClose: () => void;
  /** Callback xác nhận thực thi thu hồi thông báo. */
  onConfirm: () => void;
  /** Callback tùy chọn mở nhanh form soạn thông báo đính chính thay thế. */
  onCreateCorrection?: () => void;
}

/**
 * Modal portal xác nhận thu hồi thông báo hệ thống kèm lý do kiểm toán và lối tắt tạo đính chính.
 */
export const RevokeNotificationModal: React.FC<RevokeNotificationModalProps> = ({
  notification,
  revokeReason,
  onReasonChange,
  onClose,
  onConfirm,
  onCreateCorrection,
}) => {
  // Trả về null khi chưa chọn thông báo cần thu hồi để tránh render portal rỗng hoặc lỗi đọc tiêu đề thông báo.
  if (!notification) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm animate-fade-in overflow-y-auto">
      <div className="w-full max-w-md rounded-2xl glass-card border border-rose-300 dark:border-rose-900/60 shadow-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto my-auto">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-rose-50 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300 shrink-0 border border-rose-200">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-[#F5F6F8]">
              Thu hồi thông báo hệ thống
            </h3>
            <p className="text-xs text-slate-600 dark:text-[#A1A7B1] mt-1">
              Bạn có chắc muốn thu hồi thông báo: <br />
              <strong className="text-slate-900 dark:text-[#F5F6F8]">
                &ldquo;{notification.title}&rdquo;
              </strong>
              ?
            </p>
          </div>
        </div>

        {/* Cảnh báo bản chất kỹ thuật của việc Thu hồi */}
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed space-y-1">
          <p className="font-bold">⚠️ Giới hạn kỹ thuật của thao tác thu hồi:</p>
          <p>
            Thao tác này sẽ <b>ngay lập tức ẩn thông báo khỏi hộp thư trong App</b> và hủy lịch phát tiếp theo. Tuy nhiên, <b>các tin nhắn Push Notification đã hiển thị trên màn hình khóa điện thoại không thể bị xóa bỏ từ xa</b>.
          </p>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-800 dark:text-[#F5F6F8] mb-1">
            Lý do thu hồi (Bắt buộc phục vụ Audit Log):
          </label>
          <textarea
            rows={2}
            value={revokeReason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder="Nhập lý do thu hồi (sai lệch dữ liệu y tế, chỉ thị hết hiệu lực...)"
            className="input-glass"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E7E9ED] dark:border-[#454A53]">
          {onCreateCorrection ? (
            <button
              type="button"
              onClick={onCreateCorrection}
              className="text-xs font-bold text-[#FF6B35] hover:underline"
              title="Mở form tạo thông báo đính chính cho thông báo này"
            >
              + Tạo thông báo đính chính
            </button>
          ) : <div />}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-ghost"
            >
              Hủy bỏ
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="btn-danger"
            >
              Xác nhận thu hồi
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

