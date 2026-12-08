/**
 * TỔNG QUAN FILE: PrescriptionModal.tsx (doctor-web/components/clinical/prescriptions)
 * - Vai trò: Hộp thoại bọc biểu mẫu kê đơn thuốc mới (`PrescriptionForm`) kèm thông báo tự động phát loa nhắc nhở trên Edge Hub Orange Pi.
 * - Nơi sử dụng: Mở từ ngăn kéo chi tiết bệnh nhân (`PatientDetailDrawer`) khi bác sĩ nhấn "Kê đơn mới".
 * - Luồng dữ liệu: Nhận `patientId` và `patientName` -> render qua `document.body` portal -> hứng lỗi từ `PrescriptionForm` và kích hoạt `onRefresh` + `onClose` khi lưu xong.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { PrescriptionItem } from '../../../types';
import { Pill, Volume2, X, AlertCircle } from 'lucide-react';
import { useBodyScrollLock } from '../../../hooks/useBodyScrollLock';
import { PrescriptionForm } from './PrescriptionForm';

/** Props đầu vào cho hộp thoại kê đơn thuốc mới trên Web Bác sĩ. */
interface PrescriptionModalProps {
  /** ID bệnh nhân được kê đơn. */
  patientId: string;
  /** Họ tên bệnh nhân hiển thị trên phần đầu hộp thoại. */
  patientName: string;
  /** Danh sách đơn thuốc hiện tại (giữ lại cho tương thích props mở rộng). */
  prescriptions?: PrescriptionItem[];
  /** Callback đóng hộp thoại. */
  onClose: () => void;
  /** Callback tải lại danh sách đơn thuốc sau khi kê đơn thành công. */
  onRefresh: () => void;
}

/**
 * Hộp thoại portal chứa biểu mẫu kê đơn thuốc mới cho bệnh nhân được chọn.
 */
export const PrescriptionModal: React.FC<PrescriptionModalProps> = ({
  patientId,
  patientName,
  onClose,
  onRefresh,
}) => {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useBodyScrollLock();

  return createPortal(
    <div className="fixed inset-0 top-0 left-0 right-0 bottom-0 w-screen h-screen z-[100] !mt-0 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative z-[101] flex max-h-[90vh] w-full max-w-2xl flex-col rounded-3xl bg-white dark:bg-[#131C31] shadow-2xl border border-slate-100 dark:border-slate-800/80 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 px-6 py-4 bg-slate-50/50 dark:bg-[#131C31]">
          <div className="flex items-center space-x-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400">
              <Pill className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Kê Đơn Thuốc Mới</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Bệnh nhân: <span className="font-semibold text-slate-700 dark:text-slate-200">{patientName}</span>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {errorMsg && (
            <div className="flex items-center space-x-2 rounded-xl bg-rose-50 p-3 text-xs text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:border-rose-900 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-start space-x-3 rounded-2xl border border-blue-100 bg-blue-50/60 dark:border-blue-900/50 dark:bg-blue-950/30 p-4">
            <Volume2 className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <strong className="text-blue-900 dark:text-blue-300">Tự động phát loa Hub tiếng Việt:</strong> Mọi thuốc được bật nhắc nhở sẽ tự động được đồng bộ xuống loa thông minh Orange Pi tại nhà bệnh nhân để đọc to tên thuốc và liều dùng vào đúng giờ hẹn.
            </div>
          </div>

          <PrescriptionForm
            patientId={patientId}
            onCancel={onClose}
            onError={setErrorMsg}
            onSuccess={() => {
              onRefresh();
              onClose();
            }}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
