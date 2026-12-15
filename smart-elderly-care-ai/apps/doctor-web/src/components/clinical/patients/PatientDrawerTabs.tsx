/**
 * TỔNG QUAN FILE: PatientDrawerTabs.tsx (apps/doctor-web/src/components/clinical/patients/PatientDrawerTabs.tsx)
 * - Vai trò: Chứa thanh chuyển tab và toàn bộ nội dung các tab chi tiết trong ngăn kéo hồ sơ bệnh nhân:
 *   tab Sinh hiệu (lọc ngày/chỉ số + cài ngưỡng cảnh báo), tab Đơn thuốc (gom nhóm theo toa), tab Lịch khám.
 * - Nơi sử dụng: Ngăn kéo chi tiết bệnh nhân (Patient Detail Drawer) trên cổng Bác sĩ (apps/doctor-web).
 * - Luồng dữ liệu: Nhận `analytics`, `prescriptions`, `appointments` từ component cha -> render biểu đồ, bộ lọc và danh sách tương ứng.
 */
import React, { useMemo, useRef, useState, useEffect } from 'react';
import {
  Activity,
  FileText,
  Pill,
  Calendar,
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  SlidersHorizontal,
  Check,
  LucideIcon,
} from 'lucide-react';
import { PrescriptionItem, AppointmentItem, AnalyticsData } from '../../../types';
import { doctorApi } from '../../../services/api';
import { getAppointmentConfirmationBadge, parseAppointmentNotes } from '../../../utils/appointmentHelpers';
import { VitalsTrendChart, VitalMetricKey } from './VitalsTrendChart';
import { PatientAlertsChart } from './PatientAlertsChart';
import { AppointmentHistory } from '../appointments/AppointmentHistory';
import { PrescriptionOrderInlineBody } from '../prescriptions/PrescriptionOrderInlineBody';
import {
  formatPrescriptionCode,
  formatRxDateRange,
  groupPrescriptionsByOrder,
  isPrescriptionActive,
} from '../prescriptions/prescriptionHelpers';
import {
  VitalFilterState,
  VitalRangeMode,
  computeVitalFilter,
  formatDMY,
  formatVietnameseWeekdayDMY,
  formatYMD,
  getTodayYMD,
  parseYMD,
  stepVitalFilter,
} from '../../../utils/dateFilter';

export type DrawerTabKey = 'RECORD' | 'VITALS' | 'PRESCRIPTIONS' | 'APPOINTMENTS';

/** Props đầu vào cho thanh chuyển tab PatientDrawerTabBar. */
interface PatientDrawerTabBarProps {
  /** Tab hiện đang được kích hoạt (`RECORD`, `VITALS`, `PRESCRIPTIONS`, `APPOINTMENTS`). */
  activeTab: DrawerTabKey;
  /** Tổng số đơn thuốc để hiển thị huy hiệu đếm trên tab Đơn thuốc. */
  prescriptionsCount: number;
  /** Tổng số lịch khám để hiển thị huy hiệu đếm trên tab Lịch khám. */
  appointmentsCount: number;
  /** Callback cập nhật tab đang chọn khi người dùng bấm chuyển tab. */
  onSelectTab: (tab: DrawerTabKey) => void;
}

/**
 * Thanh chuyển đổi qua lại giữa các tab trong ngăn kéo hồ sơ bệnh nhân.
 *
 * @param props Tab đang mở, số lượng đơn thuốc/lịch khám và hàm chọn tab.
 * @returns Thanh điều hướng tab có gắn số đếm.
 */
export const PatientDrawerTabBar: React.FC<PatientDrawerTabBarProps> = ({
  activeTab,
  prescriptionsCount,
  appointmentsCount,
  onSelectTab,
}) => {
  const drawerTabs: { key: DrawerTabKey; label: string; icon: LucideIcon; count?: number }[] = [
    { key: 'RECORD', label: 'Hồ sơ Bệnh án', icon: FileText },
    { key: 'VITALS', label: 'Đồ thị Sinh hiệu', icon: Activity },
    { key: 'PRESCRIPTIONS', label: 'Đơn thuốc', icon: Pill, count: prescriptionsCount },
    { key: 'APPOINTMENTS', label: 'Lịch khám', icon: Calendar, count: appointmentsCount },
  ];

  return (
    <div className="border-b border-slate-100 dark:border-slate-800/80 bg-white dark:bg-[#131C31] px-6 py-2.5">
      <div className="grid grid-cols-4 gap-1 rounded-2xl bg-slate-100/80 p-1 border border-slate-200/50 dark:bg-[#0F172A] dark:border-slate-800">
        {drawerTabs.map((t) => {
          const Icon = t.icon;
          const isActive = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onSelectTab(t.key)}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-2 px-2 text-xs font-bold transition-all cursor-pointer ${
                isActive
                  ? 'bg-white dark:bg-blue-600 text-blue-600 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-white/50 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800/60'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-blue-600 dark:text-white' : 'text-slate-400'}`} />
              <span className="truncate">{t.label}</span>
              {t.count !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-extrabold ${
                    isActive
                      ? 'bg-blue-100 dark:bg-blue-500 text-blue-700 dark:text-white'
                      : 'bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

/** Props đầu vào cho tab Sinh hiệu và cài đặt ngưỡng cảnh báo. */
interface PatientDrawerVitalsTabProps {
  /** ID bệnh nhân dùng khi lưu cấu hình ngưỡng nhịp tim/SpO2 mới lên máy chủ. */
  patientId?: string;
  /** Ngưỡng nhịp tim cao ban đầu từ hồ sơ bệnh nhân (mặc định 120 bpm). */
  initialHrHigh?: number;
  /** Ngưỡng nhịp tim thấp ban đầu từ hồ sơ bệnh nhân (mặc định 50 bpm). */
  initialHrLow?: number;
  /** Cao hơn ngưỡng cao bao nhiêu bpm thì khẩn cấp (mặc định 20). */
  initialMarginHigh?: number;
  /** Thấp hơn ngưỡng thấp bao nhiêu bpm thì khẩn cấp (mặc định 5). */
  initialMarginLow?: number;
  /** Ngưỡng SpO2 thấp ban đầu từ hồ sơ bệnh nhân (mặc định 90%). */
  initialSpo2Low?: number;
  /** Callback báo cho component cha tải lại dữ liệu sau khi lưu ngưỡng thành công. */
  onThresholdsSaved?: () => void;
  /** Dữ liệu phân tích biểu đồ sinh hiệu và cảnh báo trả về từ API. */
  analytics: AnalyticsData | null;
  /** Cờ báo đang tải dữ liệu phân tích sinh hiệu. */
  isLoading: boolean;
  /** Trạng thái bộ lọc thời gian (Ngày/Tuần/Tháng) truyền từ ngoài (tùy chọn). */
  vitalFilter?: VitalFilterState;
  /** Callback cập nhật bộ lọc thời gian khi bác sĩ đổi mốc xem biểu đồ. */
  onVitalFilterChange?: (next: VitalFilterState) => void;
}

// 3 cấu hình ngưỡng gợi ý nhanh cho người cao tuổi tiêu chuẩn, tim mạch và COPD
const THRESHOLD_PRESETS = [
  { label: 'Người cao tuổi tiêu chuẩn', hrHigh: 120, hrLow: 50, spo2Low: 90 },
  { label: 'Bệnh nhân Tim mạch', hrHigh: 95, hrLow: 55, spo2Low: 95 },
  { label: 'Bệnh nhân Hô hấp (COPD)', hrHigh: 105, hrLow: 60, spo2Low: 90 },
];

const METRIC_OPTIONS: { key: VitalMetricKey; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'HR', label: 'Nhịp tim (bpm)' },
  { key: 'SPO2', label: 'SpO₂ (%)' },
];

/**
 * Tab hiển thị đồ thị xu hướng sinh hiệu, bộ lọc thời gian và form cài đặt ngưỡng cảnh báo cho bác sĩ.
 *
 * @param props Dữ liệu phân tích sinh hiệu, giá trị ngưỡng khởi tạo và các callback bộ lọc/lưu ngưỡng.
 * @returns Giao diện phân tích sinh hiệu chi tiết trong ngăn kéo bệnh nhân.
 */
export const PatientDrawerVitalsTab: React.FC<PatientDrawerVitalsTabProps> = ({
  patientId,
  initialHrHigh = 120,
  initialHrLow = 50,
  initialMarginHigh = 20,
  initialMarginLow = 5,
  initialSpo2Low = 90,
  onThresholdsSaved,
  analytics,
  isLoading,
  vitalFilter,
  onVitalFilterChange,
}) => {
  const [localFilter, setLocalFilter] = useState<VitalFilterState>(() =>
    computeVitalFilter('WEEK', getTodayYMD())
  );
  const activeFilter = vitalFilter || localFilter;
  // Cập nhật bộ lọc sinh hiệu cục bộ và đồng bộ lên component cha khi người dùng đổi khoảng thời gian.
  const applyFilter = (next: VitalFilterState) => {
    setLocalFilter(next);
    onVitalFilterChange?.(next);
  };

  const [selectedMetric, setSelectedMetric] = useState<VitalMetricKey>('ALL');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'DAY' | 'MONTH_YEAR'>('DAY');
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const [hrHigh, setHrHigh] = useState<number>(initialHrHigh);
  const [hrLow, setHrLow] = useState<number>(initialHrLow);
  const [marginHigh, setMarginHigh] = useState<number>(initialMarginHigh);
  const [marginLow, setMarginLow] = useState<number>(initialMarginLow);
  const [spo2Low, setSpo2Low] = useState<number>(initialSpo2Low);
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [thresholdMsg, setThresholdMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Đồng bộ lại ngưỡng nhịp tim và SpO₂ trong form khi đổi bệnh nhân hoặc ngưỡng ban đầu thay đổi.
  useEffect(() => {
    setHrHigh(initialHrHigh);
    setHrLow(initialHrLow);
    setMarginHigh(initialMarginHigh);
    setMarginLow(initialMarginLow);
    setSpo2Low(initialSpo2Low);
  }, [patientId, initialHrHigh, initialHrLow, initialMarginHigh, initialMarginLow, initialSpo2Low]);

  // Kiểm tra khoảng an toàn của ngưỡng nhịp tim, SpO₂ và gọi API lưu cấu hình cảnh báo cho bệnh nhân.
  const handleSaveThresholds = async () => {
    if (!patientId) return;
    // Kiểm tra biên an toàn khớp với ràng buộc backend (HR thấp 40-80, HR cao 90-160 và thấp < cao, SpO₂ 85-98)
    if (hrLow < 40 || hrLow > 80) {
      setThresholdMsg({ ok: false, text: 'Nhịp tim tối thiểu phải nằm trong khoảng 40 - 80 bpm.' });
      return;
    }
    if (hrHigh < 90 || hrHigh > 160 || hrLow >= hrHigh) {
      setThresholdMsg({ ok: false, text: 'Nhịp tim tối đa phải nằm trong khoảng 90 - 160 bpm và lớn hơn nhịp tim tối thiểu.' });
      return;
    }
    if (spo2Low < 85 || spo2Low > 98) {
      setThresholdMsg({ ok: false, text: 'SpO₂ tối thiểu phải nằm trong khoảng 85% - 98%.' });
      return;
    }
    setSavingThreshold(true);
    setThresholdMsg(null);
    // Gọi API cập nhật ngưỡng y tế và bắt lỗi mạng hoặc server trả về để hiển thị thông báo tương ứng.
    try {
      await doctorApi.updateThresholds(patientId, {
        hr_threshold_high: hrHigh,
        hr_threshold_low: hrLow,
        spo2_threshold_low: spo2Low,
        hr_critical_margin_high: marginHigh,
        hr_critical_margin_low: marginLow,
      });
      onThresholdsSaved?.();
      setThresholdMsg({ ok: true, text: 'Đã lưu ngưỡng y tế & gửi thông báo cho bác sĩ, chủ nhà và người liên quan.' });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setThresholdMsg({
        ok: false,
        text: typeof detail === 'string' ? detail : 'Không thể lưu cấu hình ngưỡng. Vui lòng thử lại.',
      });
    } finally {
      setSavingThreshold(false);
    }
  };
  const [viewMonthDate, setViewMonthDate] = useState<Date>(() =>
    parseYMD(activeFilter.selectedDate)
  );
  const popoverRef = useRef<HTMLDivElement>(null);

  // Lắng nghe sự kiện nhấn chuột ngoài popover lịch khi đang mở để tự động đóng và gỡ listener khi unmount.
  useEffect(() => {
    // Đóng popover chọn ngày hoặc tháng khi người dùng click ra ngoài vùng tham chiếu của bộ lọc lịch.
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setCalendarOpen(false);
      }
    };
    if (calendarOpen) {
      document.addEventListener('mousedown', onOutside);
    }
    return () => document.removeEventListener('mousedown', onOutside);
  }, [calendarOpen]);

  const todayYMD = getTodayYMD();

  // Kiểm tra khả năng tiến tới kỳ tiếp theo dựa trên ngày/tuần giới hạn hiện tại
  const canStepForward = useMemo(() => {
    const stepped = stepVitalFilter(activeFilter, 1);
    return (
      stepped.selectedDate !== activeFilter.selectedDate ||
      stepped.startDate !== activeFilter.startDate
    );
  }, [activeFilter]);

  // Định dạng nhãn khoảng thời gian hiển thị (Ngày / Tuần / Tháng) trên nút lịch
  const displayRangeLabel = useMemo(() => {
    if (activeFilter.mode === 'DAY') {
      return formatVietnameseWeekdayDMY(activeFilter.selectedDate);
    }
    if (activeFilter.mode === 'WEEK') {
      const start = activeFilter.startDate
        ? formatDMY(parseYMD(activeFilter.startDate))
        : '';
      const end = activeFilter.endDate
        ? formatDMY(parseYMD(activeFilter.endDate))
        : '';
      return `${start} – ${end}`;
    }
    const d = parseYMD(activeFilter.selectedDate);
    return `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`;
  }, [activeFilter]);

  // Tính toán danh sách ô ngày trong tháng đang mở trên popover chọn ngày sinh hiệu
  const calendarCells = useMemo(() => {
    const y = viewMonthDate.getFullYear();
    const m = viewMonthDate.getMonth();
    const firstRaw = new Date(y, m, 1).getDay();
    const firstOffset = firstRaw === 0 ? 6 : firstRaw - 1;
    const totalDays = new Date(y, m + 1, 0).getDate();
    return Array.from({ length: firstOffset + totalDays }, (_, idx) => {
      const isCurrentMonth = idx >= firstOffset;
      const dayNum = idx - firstOffset + 1;
      const d = new Date(y, m, dayNum);
      const ymd = formatYMD(d);
      const isFuture = ymd > todayYMD;
      const isSelected =
        isCurrentMonth &&
        (activeFilter.mode === 'WEEK' && activeFilter.startDate && activeFilter.endDate
          ? ymd >= activeFilter.startDate && ymd <= activeFilter.endDate
          : ymd === activeFilter.selectedDate);
      return { isCurrentMonth, dayNum, ymd, isFuture, isSelected };
    });
  }, [viewMonthDate, todayYMD, activeFilter]);

  return (
    <div className="space-y-4">
      {/* Thanh công cụ lọc thời gian & chỉ số sinh hiệu */}
      <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3 space-y-3 dark:border-slate-800 dark:bg-[#0F172A]">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Segmented Control: Theo ngày | Theo tuần | Theo tháng */}
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 dark:bg-slate-800">
            {(
              [
                { key: 'DAY' as VitalRangeMode, label: 'Theo ngày' },
                { key: 'WEEK' as VitalRangeMode, label: 'Theo tuần' },
                { key: 'MONTH' as VitalRangeMode, label: 'Theo tháng' },
              ]
            ).map((opt) => {
              const active = activeFilter.mode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() =>
                    applyFilter(computeVitalFilter(opt.key, activeFilter.selectedDate))
                  }
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                    active
                      ? 'bg-white text-blue-600 shadow-2xs dark:bg-blue-600 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Bộ điều hướng & Custom Calendar Popover */}
          <div className="relative flex items-center gap-1.5" ref={popoverRef}>
            <button
              type="button"
              onClick={() => applyFilter(stepVitalFilter(activeFilter, -1))}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer"
              title="Lùi mốc thời gian"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setViewMonthDate(parseYMD(activeFilter.selectedDate));
                setPickerMode(activeFilter.mode === 'MONTH' ? 'MONTH_YEAR' : 'DAY');
                setCalendarOpen((prev) => !prev);
              }}
              className="flex h-8 items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3 text-xs font-bold text-slate-800 hover:border-blue-400 dark:border-slate-700 dark:bg-slate-800 dark:text-white cursor-pointer"
            >
              <Calendar className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>{displayRangeLabel}</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              disabled={!canStepForward}
              onClick={() => applyFilter(stepVitalFilter(activeFilter, 1))}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer"
              title="Tiến mốc thời gian"
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            {calendarOpen && (
              <div className="absolute right-0 top-10 z-30 w-72 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl dark:border-slate-700 dark:bg-[#1E293B]">
                <div className="mb-3 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() =>
                      setPickerMode((m) => (m === 'DAY' ? 'MONTH_YEAR' : 'DAY'))
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-extrabold text-blue-600 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 cursor-pointer"
                  >
                    <span>
                      Tháng {viewMonthDate.getMonth() + 1}/{viewMonthDate.getFullYear()}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${
                        pickerMode === 'MONTH_YEAR' ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setViewMonthDate(
                          new Date(
                            viewMonthDate.getFullYear(),
                            viewMonthDate.getMonth() - (pickerMode === 'MONTH_YEAR' ? 12 : 1),
                            1
                          )
                        )
                      }
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setViewMonthDate(
                          new Date(
                            viewMonthDate.getFullYear(),
                            viewMonthDate.getMonth() + (pickerMode === 'MONTH_YEAR' ? 12 : 1),
                            1
                          )
                        )
                      }
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {pickerMode === 'MONTH_YEAR' ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-center gap-1.5">
                      {[2024, 2025, 2026, 2027].map((yr) => {
                        const activeYr = viewMonthDate.getFullYear() === yr;
                        return (
                          <button
                            key={yr}
                            type="button"
                            onClick={() =>
                              setViewMonthDate(new Date(yr, viewMonthDate.getMonth(), 1))
                            }
                            className={`rounded-lg px-2.5 py-1 text-xs font-bold cursor-pointer ${
                              activeYr
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {yr}
                          </button>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {Array.from({ length: 12 }, (_, mIdx) => {
                        const activeM = viewMonthDate.getMonth() === mIdx;
                        return (
                          <button
                            key={mIdx}
                            type="button"
                            onClick={() => {
                              const picked = new Date(viewMonthDate.getFullYear(), mIdx, 1);
                              setViewMonthDate(picked);
                              if (activeFilter.mode === 'MONTH') {
                                applyFilter(computeVitalFilter('MONTH', formatYMD(picked)));
                                setCalendarOpen(false);
                              } else {
                                setPickerMode('DAY');
                              }
                            }}
                            className={`rounded-lg py-1.5 text-xs font-bold cursor-pointer ${
                              activeM
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-50 text-slate-700 hover:bg-blue-50 dark:bg-slate-800 dark:text-slate-200'
                            }`}
                          >
                            T{mIdx + 1}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-bold text-slate-400">
                      {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((d) => (
                        <span key={d}>{d}</span>
                      ))}
                    </div>
                    <div className="grid grid-cols-7 gap-0.5 text-center">
                      {calendarCells.map((cell, idx) => (
                        <button
                          key={idx}
                          type="button"
                          disabled={!cell.isCurrentMonth || cell.isFuture}
                          onClick={() => {
                            applyFilter(
                              computeVitalFilter(activeFilter.mode, cell.ymd)
                            );
                            setCalendarOpen(false);
                          }}
                          className={`h-8 w-8 rounded-full text-xs font-semibold transition cursor-pointer ${
                            !cell.isCurrentMonth
                              ? 'invisible'
                              : cell.isFuture
                                ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                                : cell.isSelected
                                  ? 'bg-blue-600 font-bold text-white'
                                  : 'text-slate-700 hover:bg-blue-50 dark:text-slate-200 dark:hover:bg-slate-700'
                          }`}
                        >
                          {cell.isCurrentMonth ? cell.dayNum : ''}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Thanh chọn chỉ số sinh hiệu + Nút cấu hình ngưỡng */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {METRIC_OPTIONS.map((m) => {
              const active = selectedMetric === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setSelectedMetric(m.key)}
                  className={`rounded-xl px-2.5 py-1 text-[11px] font-bold transition cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {patientId && (
            <button
              type="button"
              onClick={() => {
                setThresholdOpen((v) => !v);
                setThresholdMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-[11px] font-bold transition cursor-pointer ${
                thresholdOpen
                  ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Cấu hình ngưỡng ({hrLow}–{hrHigh} bpm • SpO₂ ≥{spo2Low}%)</span>
            </button>
          )}
        </div>
      </div>

      {/* Khung cấu hình ngưỡng cảnh báo mở rộng: chọn preset hoặc điều chỉnh từng thông số */}
      {thresholdOpen && patientId && (
        <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-4 space-y-3.5 dark:border-blue-900/60 dark:bg-slate-900/70">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                Cấu hình ngưỡng cảnh báo Nhịp tim & SpO₂
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Đồng bộ trực tiếp xuống thiết bị và gửi thông báo cho bác sĩ, chủ nhà & người thân.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {THRESHOLD_PRESETS.map((p) => {
                const active = hrHigh === p.hrHigh && hrLow === p.hrLow && spo2Low === p.spo2Low;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setHrHigh(p.hrHigh);
                      setHrLow(p.hrLow);
                      setSpo2Low(p.spo2Low);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      active
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-blue-200 bg-white text-blue-700 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-800 dark:text-blue-300'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { label: 'Nhịp tim tối đa (bpm)', val: hrHigh, set: setHrHigh, min: 90, max: 160, step: 5, ref: 'An toàn: 90 – 160' },
              { label: 'Nhịp tim tối thiểu (bpm)', val: hrLow, set: setHrLow, min: 40, max: 80, step: 5, ref: 'An toàn: 40 – 80' },
              { label: 'Khẩn cấp phía cao (+ bpm)', val: marginHigh, set: setMarginHigh, min: 5, max: 40, step: 5, ref: 'Cao hơn mức tối đa: 5 – 40' },
              { label: 'Khẩn cấp phía thấp (− bpm)', val: marginLow, set: setMarginLow, min: 5, max: 40, step: 5, ref: 'Thấp hơn mức tối thiểu: 5 – 40' },
              { label: 'SpO₂ tối thiểu (%)', val: spo2Low, set: setSpo2Low, min: 85, max: 98, step: 1, ref: 'An toàn: 85 – 98' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800/80">
                <p className="text-[11px] font-bold text-slate-800 dark:text-slate-100">{item.label}</p>
                <p className="text-[10px] text-slate-400 mb-2">{item.ref}</p>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => item.set(Math.max(item.min, item.val - item.step))}
                    className="h-7 w-7 rounded-lg border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={item.min}
                    max={item.max}
                    value={item.val}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (!Number.isNaN(n)) item.set(Math.max(item.min, Math.min(item.max, n)));
                    }}
                    className="w-16 text-center text-sm font-extrabold text-blue-600 bg-transparent focus:outline-none dark:text-blue-400"
                  />
                  <button
                    type="button"
                    onClick={() => item.set(Math.min(item.max, item.val + item.step))}
                    className="h-7 w-7 rounded-lg border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200"
                  >
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Trần 140 và sàn 40 khớp `critical_hr_limits` ở backend */}
          <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
            Nhịp tim báo khẩn cấp: dưới {Math.max(40, hrLow - marginLow)} hoặc trên {Math.min(140, hrHigh + marginHigh)} bpm
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px]">
              {thresholdMsg && (
                <span className={thresholdMsg.ok ? 'font-semibold text-emerald-600 dark:text-emerald-400' : 'font-semibold text-rose-600'}>
                  {thresholdMsg.text}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={savingThreshold}
              onClick={handleSaveThresholds}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60 transition cursor-pointer"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{savingThreshold ? 'Đang lưu...' : 'Lưu cấu hình'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Biểu đồ xu hướng sinh hiệu kèm khung skeleton khi đang tải và biểu đồ cảnh báo bên dưới */}
      {isLoading && !analytics ? (
        <div className="space-y-4 animate-pulse">
          <div className="h-6 w-48 rounded-lg bg-slate-200 dark:bg-slate-800" />
          <div className="h-64 w-full rounded-2xl bg-slate-100 dark:bg-[#0F172A] border border-slate-200/70 dark:border-slate-800" />
        </div>
      ) : (
        <VitalsTrendChart
          data={analytics?.daily_trends || []}
          days={activeFilter.days || 7}
          titleOverride={activeFilter.titleOverride}
          isSingleDay={activeFilter.mode === 'DAY'}
          mode={activeFilter.mode}
          selectedMetric={selectedMetric}
          selectedDate={activeFilter.selectedDate}
          startDate={activeFilter.startDate}
          endDate={activeFilter.endDate}
        />
      )}

      {patientId && (
        <div className="mt-6">
          <PatientAlertsChart patientId={patientId} />
        </div>
      )}
    </div>
  );
};

/** Props dùng chung cho khung danh sách TabListSection. */
interface TabListSectionProps {
  /** Tiêu đề chính của mục danh sách. */
  title: string;
  /** Mô tả ngắn hiển thị ngay dưới tiêu đề. */
  subtitle: string;
  /** Nhãn chữ trên nút hành động (ví dụ: Kê đơn mới, Đặt lịch mới). */
  actionLabel: string;
  /** Hàm gọi khi người dùng bấm vào nút hành động ở góc phải. */
  onAction: () => void;
  /** Cờ báo đang tải dữ liệu lần đầu để hiển thị skeleton loading. */
  isLoading: boolean;
  /** Cờ báo danh sách hiện tại đang rỗng. */
  isEmpty: boolean;
  /** Class CSS chiều cao cho mỗi khối skeleton khi đang tải. */
  skeletonHeightClass: string;
  /** Nội dung thông báo hiển thị khi chưa có dữ liệu. */
  emptyText: string;
  /** Nội dung danh sách các phần tử thực tế khi đã có dữ liệu. */
  children: React.ReactNode;
}

/**
 * Khung danh sách dùng chung xử lý thống nhất trạng thái đang tải, trạng thái rỗng và nút tạo mới.
 *
 * @param props Cấu hình tiêu đề, nút thao tác, trạng thái tải/rỗng và nội dung con.
 * @returns Khối giao diện danh sách chuẩn hóa cho các tab trong drawer.
 */
const TabListSection: React.FC<TabListSectionProps> = ({
  title,
  subtitle,
  actionLabel,
  onAction,
  isLoading,
  isEmpty,
  skeletonHeightClass,
  emptyText,
  children,
}) => (
  <div className="space-y-4">
    <div className="flex items-center justify-between">
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-white">
          {title}
        </h4>
        <p className="text-[11px] text-slate-400 mt-0.5">{subtitle}</p>
      </div>
      <button
        type="button"
        onClick={onAction}
        className="flex items-center space-x-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 transition-colors cursor-pointer"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>{actionLabel}</span>
      </button>
    </div>

    {isLoading && isEmpty ? (
      <div className="space-y-2.5 animate-pulse">
        {[1, 2].map((i) => (
          <div
            key={i}
            className={`${skeletonHeightClass} rounded-2xl bg-slate-100 dark:bg-[#0F172A] border border-slate-200/70 dark:border-slate-800`}
          />
        ))}
      </div>
    ) : isEmpty ? (
      <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700/80 p-8 text-center text-xs text-slate-400 bg-slate-50/50 dark:bg-[#0F172A]/50">
        {emptyText}
      </div>
    ) : (
      <div className="space-y-2.5">{children}</div>
    )}
  </div>
);

/** Props đầu vào cho tab Đơn thuốc của bệnh nhân. */
interface PatientDrawerPrescriptionsTabProps {
  /** ID bệnh nhân dùng khi thao tác sửa/xóa bên trong từng đơn thuốc. */
  patientId?: string;
  /** Danh sách các mục thuốc rời rạc trước khi được gom nhóm theo toa. */
  prescriptions: PrescriptionItem[];
  /** Cờ báo đang tải danh sách đơn thuốc. */
  isLoading: boolean;
  /** Callback mở modal kê thêm đơn thuốc mới. */
  onOpenPrescriptionModal: () => void;
  /** Callback tải lại danh sách đơn thuốc sau khi chỉnh sửa. */
  onRefresh?: () => void;
}

/**
 * Tab hiển thị danh sách đơn thuốc đã gom nhóm theo toa và cho phép bấm mở rộng xem từng thuốc.
 *
 * @param props Danh sách thuốc, trạng thái tải và các callback kê đơn/làm mới.
 * @returns Khối giao diện danh sách toa thuốc dạng accordion.
 */
export const PatientDrawerPrescriptionsTab: React.FC<PatientDrawerPrescriptionsTabProps> = ({
  patientId,
  prescriptions,
  isLoading,
  onOpenPrescriptionModal,
  onRefresh,
}) => {
  // Dùng useMemo để gom nhóm đơn lẻ thành từng toa thuốc trước khi render accordion
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const groupedPrescriptions = useMemo(() => groupPrescriptionsByOrder(prescriptions), [prescriptions]);

  return (
    <TabListSection
      title={`Đơn thuốc điều trị (${groupedPrescriptions.length})`}
      subtitle="Bấm vào từng đơn thuốc để xổ xuống xem chi tiết & chỉnh sửa"
      actionLabel="Kê đơn thuốc mới"
      onAction={onOpenPrescriptionModal}
      isLoading={isLoading}
      isEmpty={groupedPrescriptions.length === 0}
      skeletonHeightClass="h-24"
      emptyText="Chưa có đơn thuốc nào. Bấm nút Kê đơn thuốc mới ở trên để thêm."
    >
      {groupedPrescriptions.map((group) => {
        const rxCode = formatPrescriptionCode(group.items[0]?.id);
        const dateRangeText = formatRxDateRange(group.startDate, group.endDate, group.createdAt);
        const isActive = isPrescriptionActive(undefined, group.endDate);
        const speakerOnCount = group.items.filter((m) => m.enable_speaker_reminder).length;
        const isExpanded = expandedGroupKey === group.key;

        return (
          <div
            key={group.key}
            className={`rounded-2xl border bg-white dark:bg-[#0F172A] shadow-xs transition-colors overflow-hidden ${
              isExpanded
                ? 'border-blue-300 dark:border-blue-800/80'
                : 'border-slate-200/80 dark:border-slate-800/80 hover:border-blue-300 dark:hover:border-blue-800'
            }`}
          >
            <button
              type="button"
              onClick={() => setExpandedGroupKey(isExpanded ? null : group.key)}
              className="w-full text-left flex items-center justify-between gap-3 p-4 cursor-pointer"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10.5px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300 shrink-0">
                    {rxCode}
                  </span>
                  <span className="font-extrabold text-sky-600 dark:text-sky-400 text-sm truncate">
                    {group.title}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold border shrink-0 ${
                      isActive
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60'
                        : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {isActive ? 'Đang dùng' : 'Đã hoàn thành'}
                  </span>
                  {group.isFamilyAdded && (
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                      Người nhà tự thêm
                    </span>
                  )}
                </div>

                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                  {group.items.length} thuốc •{' '}
                  {group.doctorName || 'Bác sĩ phụ trách'}
                  {dateRangeText ? ` • ${dateRangeText}` : ''}
                  {speakerOnCount > 0 ? ` • Loa nhắc: ${speakerOnCount}/${group.items.length}` : ''}
                </p>
              </div>
              {isExpanded ? (
                <ChevronDown className="h-4 w-4 text-blue-500 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
              )}
            </button>

            {isExpanded && (
              <PrescriptionOrderInlineBody
                patientId={patientId}
                group={group}
                onRefresh={onRefresh}
                onGroupDeleted={() => setExpandedGroupKey(null)}
              />
            )}
          </div>
        );
      })}
    </TabListSection>
  );
};

// Bản đồ style huy hiệu theo trạng thái lịch khám (đã khám, đã hủy, đã xác nhận, mặc định sắp tới)
const APPOINTMENT_STATUS_BADGE: Record<string, { label: string; className: string }> = {
  COMPLETED: {
    label: 'Đã khám xong',
    className:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-900/60',
  },
  CANCELLED: {
    label: 'Đã hủy',
    className:
      'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-900/60',
  },
  CONFIRMED: {
    label: 'Đã xác nhận',
    className:
      'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-900/60',
  },
};

const DEFAULT_APPOINTMENT_BADGE = {
  label: 'Sắp tới',
  className:
    'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-900/60',
};

/** Props đầu vào cho tab Lịch khám của bệnh nhân. */
interface PatientDrawerAppointmentsTabProps {
  /** Danh sách các lịch khám và tái khám của bệnh nhân. */
  appointments: AppointmentItem[];
  /** Cờ báo đang tải danh sách lịch khám. */
  isLoading: boolean;
  /** Callback mở modal tạo lịch khám mới cho bệnh nhân. */
  onOpenAppointmentModal: () => void;
}

/**
 * Tab hiển thị danh sách lịch khám của bệnh nhân kèm huy hiệu trạng thái và nút tạo lịch mới.
 *
 * @param props Danh sách lịch khám, trạng thái tải và callback tạo lịch hẹn.
 * @returns Giao diện danh sách lịch khám trong ngăn kéo hồ sơ bệnh nhân.
 */
export const PatientDrawerAppointmentsTab: React.FC<PatientDrawerAppointmentsTabProps> = ({
  appointments,
  isLoading,
  onOpenAppointmentModal,
}) => (
  <TabListSection
    title="Lịch khám của bệnh nhân"
    subtitle="Lịch thăm khám định kỳ và tái khám tại nhà"
    actionLabel="Hẹn lịch khám mới"
    onAction={onOpenAppointmentModal}
    isLoading={isLoading}
    isEmpty={appointments.length === 0}
    skeletonHeightClass="h-20"
    emptyText="Chưa có lịch khám nào với bệnh nhân này."
  >
    {/* Sắp xếp lịch khám tăng dần theo thời gian hẹn và gắn huy hiệu xác nhận từ gia đình */}
    {[...appointments]
      .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      .map((apt) => {
        const badge = APPOINTMENT_STATUS_BADGE[apt.status] ?? DEFAULT_APPOINTMENT_BADGE;
        const { cleanNotes } = parseAppointmentNotes(apt.clinical_notes);
        const { isConfirmed: isFamilyConfirmed, confirmedLabel, pendingLabel } = getAppointmentConfirmationBadge(apt);
        return (
          <div
            key={apt.id}
            className="rounded-2xl border border-slate-200/80 bg-white dark:bg-[#0F172A] dark:border-slate-800/80 p-4 shadow-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-extrabold text-slate-900 dark:text-white text-xs">
                {cleanNotes || 'Khám sức khỏe'}
              </span>
              <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold border ${badge.className}`}>
                {badge.label}
              </span>
            </div>
            {isFamilyConfirmed ? (
              <span className="mt-1 inline-block rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800/60 dark:text-emerald-300">
                {confirmedLabel}
              </span>
            ) : apt.status === 'UPCOMING' ? (
              <span className="mt-1 inline-block rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-300">
                {pendingLabel}
              </span>
            ) : null}
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {new Date(apt.scheduled_at).toLocaleString('vi-VN')} • {apt.location}
            </p>
            {apt.status === 'CANCELLED' && apt.cancellation_reason && (
              <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">
                Lý do hủy: {apt.cancellation_reason}
              </p>
            )}
            <AppointmentHistory apt={apt} />
          </div>
        );
      })}
  </TabListSection>
);
