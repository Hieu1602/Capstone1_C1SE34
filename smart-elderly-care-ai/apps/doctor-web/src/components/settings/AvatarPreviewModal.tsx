/**
 * TỔNG QUAN FILE: AvatarPreviewModal.tsx (apps/doctor-web/src/components/settings)
 * - Vai trò: Lightbox xem phóng to ảnh đại diện Bác sĩ kèm nút thay đổi ảnh hoặc đặt lại về chữ cái mặc định.
 * - Ai gọi / Nơi sử dụng: Trang Cài đặt / Hồ sơ bác sĩ trên `doctor-web` (render qua `createPortal` ra `document.body`).
 * - Luồng dữ liệu: Nhận `isOpen`, `docInfo`, `doctorInitial` và các callback thao tác ảnh từ màn hình Cài đặt.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { Camera, X } from 'lucide-react';
import type { DoctorProfileInfo } from '../../types';

/** Props đầu vào cho hộp thoại xem ảnh đại diện `AvatarPreviewModal`. */
interface AvatarPreviewModalProps {
  /** Trạng thái mở hoặc đóng hộp thoại. */
  isOpen: boolean;
  /** Thông tin hồ sơ bác sĩ gồm tên, học vị và URL ảnh đại diện. */
  docInfo: DoctorProfileInfo;
  /** Ký tự viết tắt hiển thị khi chưa có ảnh đại diện. */
  doctorInitial: string;
  /** Callback đóng modal. */
  onClose: () => void;
  /** Callback kích hoạt luồng tải lên ảnh đại diện mới. */
  onChangeAvatar: () => void;
  /** Callback xóa ảnh hiện tại và khôi phục avatar chữ cái mặc định. */
  onResetAvatar: () => void;
}

/**
 * Lightbox xem trước ảnh đại diện bác sĩ kèm thao tác thay đổi ảnh hoặc đặt lại mặc định.
 *
 * @param props - Trạng thái hiển thị, thông tin bác sĩ và các callback xử lý ảnh.
 */
export const AvatarPreviewModal: React.FC<AvatarPreviewModalProps> = ({
  isOpen,
  docInfo,
  doctorInitial,
  onClose,
  onChangeAvatar,
  onResetAvatar,
}) => {
  // Không render portal xem trước ảnh đại diện khi modal chưa ở trạng thái mở
  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-sm animate-in fade-in duration-200 !mt-0"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-sm sm:max-w-md rounded-3xl border border-slate-100 bg-white p-6 shadow-2xl dark:border-slate-800/80 dark:bg-[#131C31] animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
          title="Đóng (Esc)"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="text-center mb-5 px-6">
          <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Ảnh đại diện Bác sĩ</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {docInfo.name} • {docInfo.degree || 'Bác sĩ phụ trách'}
          </p>
        </div>

        <div className="mx-auto flex h-64 w-64 items-center justify-center overflow-hidden rounded-2xl border-4 border-slate-100 shadow-inner bg-slate-100 dark:border-slate-800 dark:bg-[#0F172A]">
          {docInfo.avatarUri ? (
            <img src={docInfo.avatarUri} alt={docInfo.name} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-blue-600 text-6xl font-extrabold text-white">
              {doctorInitial}
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              onClose();
              onChangeAvatar();
            }}
            className="flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700 transition cursor-pointer"
          >
            <Camera className="h-4 w-4" />
            <span>Thay đổi ảnh đại diện</span>
          </button>

          {docInfo.avatarUri && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onResetAvatar();
              }}
              className="flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-600 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-400 dark:hover:bg-rose-900/50 transition cursor-pointer"
            >
              <span>Đặt lại mặc định</span>
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
