/**
 * TỔNG QUAN FILE: AppointmentSidebar.tsx (apps/doctor-web/src/components/clinical/appointments)
 * - Vai trò: Cột phải trong trang quản lý lịch khám của bác sĩ, hiển thị tỷ lệ hoàn thành và số lượng lịch hẹn theo trạng thái trong tuần.
 * - Ai gọi / Nơi sử dụng: Màn hình Lịch khám lâm sàng (`doctor-web`).
 * - Luồng dữ liệu: Nhận `counts` và `completionRate` đã tính sẵn từ component cha -> render bảng tóm tắt KPI.
 */
import React from 'react';
import { Sparkles } from 'lucide-react';

/** Props đầu vào cho cột thống kê `AppointmentSidebar`. */
interface AppointmentSidebarProps {
  /** Số lượng lịch hẹn phân theo từng nhóm trạng thái. */
  counts: {
    UPCOMING: number;
    COMPLETED: number;
    CANCELLED: number;
    ALL: number;
  };
  /** Tỷ lệ hoàn thành lịch hẹn (0–100%). */
  completionRate: number;
}

/**
 * Cột bên phải hiển thị tỷ lệ hoàn thành khám và thống kê số lượng lịch hẹn trong tuần.
 *
 * @param props.counts - Bộ đếm lịch hẹn theo trạng thái sắp tới, hoàn thành, đã hủy và tổng số.
 * @param props.completionRate - Phần trăm lịch hẹn đã hoàn thành.
 */
export const AppointmentSidebar: React.FC<AppointmentSidebarProps> = ({
  counts,
  completionRate,
}) => {
  const statTiles = [
    {
      label: 'Sắp tới',
      value: counts.UPCOMING,
      boxClass: 'bg-blue-50/70 border-blue-100 dark:bg-blue-950/30 dark:border-blue-900/40',
      valClass: 'text-blue-700 dark:text-blue-300',
    },
    {
      label: 'Đã khám',
      value: counts.COMPLETED,
      boxClass: 'bg-emerald-50/70 border-emerald-100 dark:bg-emerald-950/30 dark:border-emerald-900/40',
      valClass: 'text-emerald-700 dark:text-emerald-300',
    },
    {
      label: 'Đã hủy',
      value: counts.CANCELLED,
      boxClass: 'bg-rose-50/70 border-rose-100 dark:bg-rose-950/30 dark:border-rose-900/40',
      valClass: 'text-rose-700 dark:text-rose-300',
    },
  ];

  return (
    <div className="lg:col-span-4 space-y-5">
      {/* Thẻ 1: Thống kê tỷ lệ hoàn thành khám trong tuần */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs dark:border-slate-800/80 dark:bg-[#131C31]">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center space-x-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Hiệu suất Khám trong Tuần</h3>
          </div>
          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-extrabold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
            {completionRate}%
          </span>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Tỷ lệ hoàn thành lịch hẹn và tái khám định kỳ cho người cao tuổi
        </p>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800 mb-4">
          <div
            className="h-full rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-500"
            style={{ width: `${Math.min(100, Math.max(15, completionRate))}%` }}
          />
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          {statTiles.map((tile) => (
            <div key={tile.label} className={`rounded-xl p-2.5 border ${tile.boxClass}`}>
              <span className={`text-lg font-extrabold ${tile.valClass}`}>{tile.value}</span>
              <span className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                {tile.label}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
