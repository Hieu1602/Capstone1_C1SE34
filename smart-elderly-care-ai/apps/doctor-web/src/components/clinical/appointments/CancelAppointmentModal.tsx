/**
 * TỔNG QUAN FILE: CancelAppointmentModal.tsx (doctor-web/components/clinical/appointments)
 * - Vai trò: Modal cho bác sĩ xác nhận hủy một lịch hẹn khám bệnh kèm chọn nhanh lý do mẫu (pill chips) hoặc nhập lý do chi tiết.
 * - Nơi sử dụng: Trang Lịch khám và Ngăn kéo chi tiết bệnh nhân trên Web Bác sĩ.
 * - Luồng dữ liệu: Khi `isOpen` bật -> reset về lý do mặc định -> bác sĩ chọn chip hoặc nhập lý do rồi bấm xác nhận -> gọi `onConfirm(appointmentId, reason)`.
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  X,
  User,
  Clock,
  MapPin,
  Volume2,
  Loader2,
} from 'lucide-react';
import { AppointmentItem } from '../../../types';
import { useBodyScrollLock } from '../../../hooks/useBodyScrollLock';

/** Props đầu vào cho modal xác nhận hủy lịch hẹn khám. */
interface CancelAppointmentModalProps {
  /** Cờ bật/tắt hiển thị modal qua portal. */
  isOpen: boolean;
  /** Thông tin lịch hẹn đang được chọn để hủy (`null` khi đóng). */
  appointment: AppointmentItem | null;
  /** Callback đóng modal hủy lịch. */
  onClose: () => void;
  /** Callback bất đồng bộ gửi yêu cầu hủy lịch kèm lý do lên backend. */
  onConfirm: (appointmentId: string, reason: string) => Promise<void>;
}

const QUICK_REASONS = [
  'Bác sĩ có ca cấp cứu đột xuất',
  'Bệnh nhân / Gia đình xin hoãn',
  'Thay đổi lịch công tác',
  'Lý do khác',
];

/**
 * Định dạng chuỗi thời gian ISO sang chuỗi giờ và ngày Việt Nam dễ đọc (`HH:mm • DD/MM/YYYY`).
 * @param dateStr Chuỗi ngày giờ của lịch hẹn.
 */
function formatDateTime(dateStr?: string): string {
  if (!dateStr) return '--:--';
  // Chuyển chuỗi thời gian sang định dạng giờ và ngày kiểu Việt Nam, giữ nguyên nếu chuỗi không hợp lệ.
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
    // Thêm số không vào trước ngày hoặc tháng một chữ số để đảm bảo định dạng hai chữ số.
    const pad = (n: number) => String(n).padStart(2, '0');
    const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    return `${time} • ${date}`;
  } catch {
    return dateStr;
  }
}

/**
 * Hộp thoại cho phép bác sĩ chọn lý do nhanh hoặc tự nhập lý do trước khi xác nhận hủy lịch khám.
 */
export const CancelAppointmentModal: React.FC<CancelAppointmentModalProps> = ({
  isOpen,
  appointment,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState(QUICK_REASONS[0]);
  const [selectedChip, setSelectedChip] = useState(QUICK_REASONS[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Đặt lại lý do mặc định, tắt trạng thái đang gửi và xóa thông báo lỗi mỗi khi mở modal.
  useEffect(() => {
    // Khôi phục lựa chọn lý do nhanh đầu tiên và xóa lỗi cũ ngay khi hộp thoại hủy được mở.
    if (isOpen) {
      setReason(QUICK_REASONS[0]);
      setSelectedChip(QUICK_REASONS[0]);
      setIsSubmitting(false);
      setErrorMsg(null);
    }
  }, [isOpen, appointment]);

  useBodyScrollLock(isOpen);

  // Dừng render hộp thoại hủy lịch khi modal đang đóng hoặc chưa có dữ liệu cuộc hẹn được chọn.
  if (!isOpen || !appointment) return null;

  /** Cập nhật chip lý do nhanh vừa chọn và làm trống ô nhập tay nếu chọn `'Lý do khác'`. */
  const handleSelectChip = (chip: string) => {
    setSelectedChip(chip);
    setErrorMsg(null);
    if (chip === 'Lý do khác') {
      setReason('');
    } else {
      setReason(chip);
    }
  };

  /** Cập nhật nội dung lý do hủy khi bác sĩ gõ tay và tự đồng bộ lại chip tương ứng. */
  const handleTextChange = (val: string) => {
    setReason(val);
    setErrorMsg(null);
    if (QUICK_REASONS.includes(val)) {
      setSelectedChip(val);
    } else {
      setSelectedChip('');
    }
  };

  // Chặn gửi trùng khi đang xử lý, kiểm tra độ dài lý do hủy và gọi callback xác nhận.
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const finalReason = reason.trim();
    // Chặn gửi yêu cầu hủy lịch và báo lỗi nếu lý do sau khi cắt khoảng trắng dưới ba ký tự.
    if (finalReason.length < 3) {
      setErrorMsg('Vui lòng nhập lý do hủy lịch tối thiểu 3 ký tự.');
      return;
    }
    setIsSubmitting(true);
    setErrorMsg(null);
    // Gửi yêu cầu hủy cuộc hẹn, đóng modal nếu thành công hoặc hiển thị chi tiết lỗi từ server.
    try {
      await onConfirm(appointment.id, finalReason);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.detail || err?.message || 'Không thể hủy cuộc hẹn khám. Vui lòng thử lại.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const isHomeVisit = appointment.visit_type === 'HOME_VISIT' || appointment.visit_type === 'HOME';

  return createPortal(
    <div
      className="fixed inset-0 top-0 left-0 right-0 bottom-0 w-screen h-screen z-[100] !mt-0 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="relative z-[101] w-full max-w-md rounded-2xl border border-slate-100 bg-white p-6 shadow-2xl animate-in zoom-in-95 duration-150 dark:border-slate-800/80 dark:bg-[#131C31]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Nút đóng X ở góc phải */}
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        {/* 1. Header cảnh báo */}
        <div className="flex items-start space-x-3.5 mb-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Xác nhận hủy cuộc hẹn khám
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Cuộc hẹn sẽ bị hủy bỏ và gửi thông báo trực tiếp đến gia đình bệnh nhân.
            </p>
          </div>
        </div>

        {/* 2. Tóm tắt thông tin ca khám sắp hủy */}
        <div className="mb-4 rounded-xl border border-slate-200/70 bg-slate-50/80 p-3.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-[#0F172A] dark:text-slate-300 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
              <User className="h-3.5 w-3.5 text-slate-400" />
              <span>{appointment.patient_name || 'Bệnh nhân'}</span>
            </div>
            <span
              className={`rounded-md px-2 py-0.5 text-[10.5px] font-bold ${
                isHomeVisit
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300'
                  : 'bg-blue-100 text-blue-800 dark:bg-blue-950/80 dark:text-blue-300'
              }`}
            >
              {isHomeVisit ? 'Khám tại nhà' : 'Khám tại Phòng khám'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            <span>{formatDateTime(appointment.scheduled_at)}</span>
          </div>

          {appointment.location && (
            <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 truncate">
              <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="truncate">{appointment.location}</span>
            </div>
          )}
        </div>

        {/* 3. Form lý do & chọn nhanh Pill Chips */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {errorMsg && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
              {errorMsg}
            </div>
          )}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Chọn nhanh lý do hủy:
            </label>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REASONS.map((chip) => {
                const isActive = selectedChip === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleSelectChip(chip)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer ${
                      isActive
                        ? 'border border-rose-300 bg-rose-50 text-rose-700 shadow-2xs dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Chi tiết lý do gửi đến người nhà:
            </label>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => handleTextChange(e.target.value)}
              placeholder="Nhập hoặc bổ sung chi tiết lý do hủy lịch..."
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-rose-500 focus:outline-hidden dark:border-slate-800 dark:bg-slate-800 dark:text-white resize-none"
            />
            <div className="mt-1.5 flex items-start gap-1.5 text-[11px] text-cyan-700 dark:text-cyan-400 font-medium">
              <Volume2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>Thông báo hủy kèm lý do sẽ được gửi ngay tới ứng dụng Gia đình &amp; Loa Hub.</span>
            </div>
          </div>

          {/* 4. Thanh nút hành động */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 transition-colors disabled:opacity-50 cursor-pointer dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              Quay lại
            </button>

            <button
              type="submit"
              disabled={isSubmitting}
              className="flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-rose-700 transition-all disabled:opacity-50 cursor-pointer shadow-rose-600/20"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Đang hủy...</span>
                </>
              ) : (
                <span>Xác nhận hủy lịch</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
