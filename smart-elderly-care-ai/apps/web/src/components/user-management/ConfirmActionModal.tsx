/**
 * TỔNG QUAN FILE: ConfirmActionModal.tsx (web/components/user-management)
 * - Vai trò: Hộp thoại xác nhận đa năng dùng chung cho các hành động: lưu thay đổi, cảnh báo thay đổi chưa lưu, xóa, đổi trạng thái hoặc đặt lại mật khẩu.
 * - Nơi sử dụng: Các modal và trang quản trị trong phân hệ Quản lý người dùng & vai trò (`CreateEditUserModal`, `RoleManager`...).
 * - Luồng dữ liệu: Nhận `isOpen`, `type`, `title`, `message` và callback -> đổi màu/biểu tượng theo `type` -> hiển thị thêm nút "Không lưu" (`onDiscard`) khi `type === 'unsaved'`.
 */
import React from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, Trash2, X } from 'lucide-react';

/** Props đầu vào cho hộp thoại xác nhận hành động quản trị dùng chung. */
export interface ConfirmActionModalProps {
  /** Cờ bật/tắt hiển thị hộp thoại. */
  isOpen: boolean;
  /** Ngữ cảnh hành động để tự động phối màu & icon (`'save' | 'unsaved' | 'delete' | 'status' | 'reset-pwd'`). */
  type?: 'save' | 'unsaved' | 'delete' | 'status' | 'reset-pwd';
  /** Tiêu đề hộp thoại xác nhận. */
  title: string;
  /** Nội dung thông điệp chi tiết hỏi xác nhận. */
  message: string;
  /** Nhãn nút xác nhận chính (mặc định `'Xác nhận'`). */
  confirmLabel?: string;
  /** Nhãn nút hủy/đóng hộp thoại (mặc định `'Hủy'`). */
  cancelLabel?: string;
  /** Nhãn nút hủy bỏ thay đổi khi `type === 'unsaved'` (mặc định `'Không lưu'`). */
  discardLabel?: string;
  /** Callback thực thi khi người dùng bấm nút xác nhận chính. */
  onConfirm: () => void;
  /** Callback đóng hộp thoại và giữ nguyên trạng thái trước đó. */
  onCancel: () => void;
  /** Callback tùy chọn hủy bỏ các thay đổi chưa lưu. */
  onDiscard?: () => void;
}

/**
 * Hộp thoại xác nhận dùng chung cho các thao tác lưu, cảnh báo chưa lưu, xóa hoặc đặt lại mật khẩu.
 */
export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  isOpen,
  type = 'save',
  title,
  message,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Hủy',
  discardLabel = 'Không lưu',
  onConfirm,
  onCancel,
  onDiscard,
}) => {
  // Ngừng render hộp thoại xác nhận khi trạng thái mở modal đang tắt để tránh che lớp nền giao diện.
  if (!isOpen) return null;

  const isDelete = type === 'delete';
  const isUnsaved = type === 'unsaved';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-fade-in">
      <div className="glass-card w-full max-w-md overflow-hidden border border-[#E7E9ED] dark:border-[#454A53] shadow-2xl animate-slide-up bg-white dark:bg-[#1E2024] rounded-2xl">
        <div className="p-5 border-b border-[#E7E9ED] dark:border-[#454A53] flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shadow-2xs ${
                isDelete
                  ? 'bg-rose-50 dark:bg-rose-950/30 text-rose-600 border border-rose-200 dark:border-rose-900/40'
                  : isUnsaved
                  ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-600 border border-amber-200 dark:border-amber-900/40'
                  : 'bg-[#FFF0E8] dark:bg-[#FF6B35]/15 text-[#FF6B35] border border-[#FF6B35]/20'
              }`}
            >
              {isDelete ? (
                <Trash2 className="w-5 h-5" />
              ) : isUnsaved ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <HelpCircle className="w-5 h-5" />
              )}
            </div>
            <h3 className="font-heading font-bold text-[#191B20] dark:text-[#F5F6F8] text-sm">
              {title}
            </h3>
          </div>
          <button
            onClick={onCancel}
            className="p-1 rounded-lg text-[#737780] hover:text-[#191B20] dark:hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          <p className="text-xs text-[#525660] dark:text-[#C5CAD3] leading-relaxed">
            {message}
          </p>
        </div>

        <div className="p-4 border-t border-[#E7E9ED] dark:border-[#454A53] bg-slate-50/50 dark:bg-white/[0.02] flex items-center justify-end gap-2">
          {/* Nút hủy / tiếp tục */}
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[#737780] hover:text-[#191B20] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 transition-all cursor-pointer"
          >
            {cancelLabel}
          </button>

          {/* Nếu là Unsaved changes: thêm nút 'Không lưu (Hủy thay đổi)' */}
          {isUnsaved && onDiscard && (
            <button
              type="button"
              onClick={onDiscard}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-50 dark:bg-rose-950/30 text-rose-600 border border-rose-200 dark:border-rose-900/40 hover:bg-rose-100 dark:hover:bg-rose-900/40 transition-all cursor-pointer"
            >
              {discardLabel}
            </button>
          )}

          {/* Nút xác nhận chính */}
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-2 rounded-xl text-xs font-bold text-white transition-all shadow-xs cursor-pointer ${
              isDelete
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-[#FF6B35] hover:bg-[#F05A24]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

