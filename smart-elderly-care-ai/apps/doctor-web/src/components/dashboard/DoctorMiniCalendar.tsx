// Hiển thị lịch thu nhỏ theo tháng trên dashboard đánh dấu trạng thái ca khám và cho phép chọn nhanh ngày.
import React, { useState } from 'react';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react';
import { MonthYearPopover } from './MonthYearPopover';
import { toLocalYMD } from '../../utils/dateFilter';

export interface MiniCalendarCell {
  day: number | null;
  dateStr?: string;
  isToday?: boolean;
  isSelected?: boolean;
  dotStatus?: 'COMPLETED' | 'UPCOMING' | 'OVERDUE' | 'CRITICAL' | null;
}

export interface DoctorMiniCalendarProps {
  calendarMonth: Date;
  onMonthChange: (date: Date) => void;
  miniCalendarCells: MiniCalendarCell[];
  selectedDate?: string;
  onSelectDate?: (dateStr: string) => void;
  onNavigateAppointments: () => void;
}

const WEEKDAYS_HEADER = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

// Lịch thu nhỏ hiển thị trạng thái lịch khám theo từng ngày trong tháng.
export const DoctorMiniCalendar: React.FC<DoctorMiniCalendarProps> = ({
  calendarMonth,
  onMonthChange,
  miniCalendarCells,
  selectedDate,
  onSelectDate,
  onNavigateAppointments,
}) => {
  const [showMonthYearPicker, setShowMonthYearPicker] = useState(false);

  return (
    <div className="relative z-10 w-full h-full rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm flex flex-col justify-between dark:border-slate-800/80 dark:bg-[#131C31]">
      <div>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <CalendarIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="font-heading text-sm font-extrabold text-slate-900 dark:text-white">
              Lịch khám trong tháng
            </h3>
          </div>
          <div className="relative z-10 flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                onMonthChange(
                  new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1)
                )
              }
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
              title="Tháng trước"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowMonthYearPicker((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-slate-800 transition cursor-pointer"
                title="Bấm để chọn nhanh Tháng / Năm"
              >
                <span>
                  Tháng {calendarMonth.getMonth() + 1}/{calendarMonth.getFullYear()}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>

              <MonthYearPopover
                isOpen={showMonthYearPicker}
                onClose={() => setShowMonthYearPicker(false)}
                selectedYear={calendarMonth.getFullYear()}
                selectedMonth={calendarMonth.getMonth()}
                onSelectMonthYear={(year, month) => {
                  onMonthChange(new Date(year, month, 1));
                }}
                onSelectCurrent={() => {
                  const now = new Date();
                  onMonthChange(new Date(now.getFullYear(), now.getMonth(), 1));
                  onSelectDate?.(toLocalYMD(now));
                }}
                currentLabel="Hôm nay / Tháng hiện tại"
                disableFuture={false}
                align="right"
              />
            </div>
            <button
              type="button"
              onClick={() =>
                onMonthChange(
                  new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1)
                )
              }
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
              title="Tháng sau"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Header thứ */}
        <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
          {WEEKDAYS_HEADER.map((d) => (
            <span key={d} className={`text-[10.5px] font-bold py-1 ${d === 'CN' ? 'text-rose-500' : 'text-slate-400 dark:text-slate-500'}`}>
              {d}
            </span>
          ))}
        </div>

        {/* Lưới ngày */}
        <div className="grid grid-cols-7 gap-1">
          {miniCalendarCells.map((cell, idx) =>
            cell.day === null ? (
              <div key={idx} className="h-8" />
            ) : (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  if (cell.dateStr && onSelectDate) {
                    onSelectDate(cell.dateStr);
                  } else {
                    onNavigateAppointments();
                  }
                }}
                title={cell.dateStr ? `Xem lịch ngày ${cell.dateStr.split('-').reverse().join('/')}` : undefined}
                className={`relative flex h-8 flex-col items-center justify-center rounded-lg text-xs transition cursor-pointer ${
                  cell.isSelected
                    ? 'bg-blue-600 text-white font-extrabold shadow-sm ring-2 ring-blue-300 dark:ring-blue-600'
                    : cell.isToday
                    ? 'border-2 border-blue-600 font-extrabold text-blue-600 dark:text-blue-400 dark:border-blue-500 bg-blue-50/50 dark:bg-blue-950/40'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 font-semibold'
                }`}
              >
                <span>{cell.day}</span>
                {cell.dotStatus && (
                  <span
                    className={`pointer-events-none absolute bottom-0.5 h-1.5 w-1.5 rounded-full ${
                      cell.isSelected
                        ? 'bg-white'
                        : cell.dotStatus === 'COMPLETED'
                        ? 'bg-emerald-500'
                        : cell.dotStatus === 'OVERDUE'
                        ? 'bg-orange-600'
                        : cell.dotStatus === 'UPCOMING'
                        ? 'bg-amber-500'
                        : 'bg-rose-500'
                    }`}
                  />
                )}
              </button>
            )
          )}
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Đã khám
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            Sắp tới
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-orange-600" />
            Quá giờ
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-500" />
            Đã hủy
          </span>
        </div>

        <button
          type="button"
          onClick={onNavigateAppointments}
          className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 text-xs font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer flex items-center justify-center gap-1.5"
        >
          <CalendarIcon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
          <span>
            Xem chi tiết lịch {selectedDate ? `ngày ${selectedDate.split('-').reverse().join('/')}` : ''}
          </span>
        </button>
      </div>
    </div>
  );
};
