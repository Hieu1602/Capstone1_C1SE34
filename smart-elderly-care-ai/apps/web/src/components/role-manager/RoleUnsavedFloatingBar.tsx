/**
 * TỔNG QUAN FILE: RoleUnsavedFloatingBar.tsx (apps/web/src/components/role-manager)
 * - Vai trò: Thanh công cụ nổi ở cạnh dưới màn hình nhắc quản trị viên lưu hoặc đặt lại các thay đổi phân quyền chưa lưu.
 * - Ai gọi / Nơi sử dụng: Component quản lý phân quyền `RoleManager` trong Web Admin.
 * - Luồng dữ liệu: Chỉ render khi `isVisible === true`; nhấn nút Đặt lại gọi `onReset`, nhấn Lưu thay đổi gọi `onSave`.
 */
import React from 'react';
import { AlertTriangle, Save } from 'lucide-react';

/** Props đầu vào cho thanh nổi cảnh báo thay đổi chưa lưu. */
interface RoleUnsavedFloatingBarProps {
  /** Điều kiện hiển thị thanh nổi (`true` khi bản nháp có thay đổi so với bản gốc). */
  isVisible: boolean;
  /** Callback hoàn tác toàn bộ thay đổi chưa lưu. */
  onReset: () => void;
  /** Callback lưu cấu hình vai trò mới. */
  onSave: () => void;
}

/**
 * Hiển thị thanh công cụ nổi ở cuối màn hình để đặt lại hoặc lưu các chỉnh sửa vai trò.
 *
 * @param props.isVisible - Bật/tắt hiển thị thanh nổi.
 * @param props.onReset - Hàm khôi phục dữ liệu trước khi sửa.
 * @param props.onSave - Hàm xác nhận lưu thay đổi.
 */
export const RoleUnsavedFloatingBar: React.FC<RoleUnsavedFloatingBarProps> = ({
  isVisible,
  onReset,
  onSave,
}) => {
  // Không render thanh công cụ nổi ở đáy màn hình khi vai trò đang chỉnh sửa chưa có thay đổi chưa lưu.
  if (!isVisible) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[90%] max-w-2xl animate-bounce-subtle">
      <div className="px-5 py-3.5 rounded-2xl bg-slate-950/95 dark:bg-[#101216]/95 text-white border border-slate-700/80 dark:border-[#454A53] shadow-2xl dark:shadow-[0_8px_32px_rgba(0,0,0,0.6)] backdrop-blur-xl flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="text-xs sm:text-sm font-semibold tracking-wide">
            Cẩn thận — bạn có thay đổi chưa lưu!
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 self-end sm:self-auto">
          <button
            type="button"
            onClick={onReset}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold text-slate-300 hover:text-white hover:bg-slate-800 dark:hover:bg-[#202329] transition-colors cursor-pointer"
          >
            Đặt lại
          </button>

          <button
            type="button"
            onClick={onSave}
            className="px-4 py-1.5 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 shadow-md shadow-emerald-600/30 flex items-center gap-1.5 cursor-pointer transition-all"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Lưu thay đổi</span>
          </button>
        </div>
      </div>
    </div>
  );
};

