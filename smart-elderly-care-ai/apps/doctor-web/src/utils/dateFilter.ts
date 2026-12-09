/**
 * TỔNG QUAN FILE: dateFilter.ts (apps/doctor-web/src/utils)
 * - Vai trò: Bộ tiện ích chuẩn hóa, định dạng ngày giờ và tính khoảng lọc Ngày / Tuần / Tháng (`DAY`, `WEEK`, `MONTH`) cho biểu đồ sinh hiệu Bác sĩ.
 * - Ai gọi / Nơi sử dụng: Màn hình chi tiết bệnh nhân, đơn thuốc (`prescriptionHelpers.ts`), thông báo (`navbarNotifications.ts`) và bộ lọc ngày trên `doctor-web`.
 * - Luồng dữ liệu: Parse linh hoạt chuỗi ngày `YYYY-MM-DD`, ISO hoặc `DD/MM/YYYY` -> tính mốc `startDate`/`endDate`/`titleOverride` qua `computeVitalFilter` và dịch bước tới/lùi qua `stepVitalFilter`.
 */

export type VitalRangeMode = 'DAY' | 'WEEK' | 'MONTH';

/** Trạng thái bộ lọc khoảng thời gian hiển thị biểu đồ sinh hiệu. */
export interface VitalFilterState {
  mode: VitalRangeMode;
  selectedDate: string; // YYYY-MM-DD
  startDate?: string;
  endDate?: string;
  titleOverride?: string;
  days?: number;
}

/** Ngày theo giờ địa phương dạng YYYY-MM-DD; trả về '' nếu giá trị không hợp lệ */
export const toLocalYMD = (value?: Date | string | null): string => {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Trả về chuỗi ngày hôm nay theo định dạng `YYYY-MM-DD` ở múi giờ cục bộ. */
export const getTodayYMD = (): string => toLocalYMD(new Date());

/** Phân tích chuỗi ngày (`YYYY-MM-DD`, ISO 8601 hoặc `DD/MM/YYYY`) thành đối tượng `Date` hợp lệ. */
export const parseYMD = (s?: string | null): Date => {
  if (!s || typeof s !== 'string') return new Date(NaN);
  const raw = s.trim();
  if (!raw) return new Date(NaN);

  // Pure YYYY-MM-DD
  const ymdOnly = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymdOnly) {
    return new Date(Number(ymdOnly[1]), Number(ymdOnly[2]) - 1, Number(ymdOnly[3]));
  }

  // ISO 8601 (e.g. 2026-11-26T10:30:00Z or 2026-11-26T00:00:00+07:00)
  const isoPrefix = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s]/);
  if (isoPrefix) {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) return parsed;
    return new Date(Number(isoPrefix[1]), Number(isoPrefix[2]) - 1, Number(isoPrefix[3]));
  }

  // DD/MM/YYYY or DD/MM
  const dmyMatch = raw.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]) - 1;
    const year = dmyMatch[3] ? Number(dmyMatch[3]) : new Date().getFullYear();
    return new Date(year, month, day);
  }

  return new Date(raw);
};

/** Phân tích linh hoạt chuỗi ngày `YYYY-MM-DD` hoặc `DD/MM/YYYY` thành `Date` (mặc định về hôm nay nếu không hợp lệ). */
export const parseFlexibleDate = (s?: string | null, fallbackYear?: number): Date => {
  const raw = String(s || '').trim();
  const ymd = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  const dmy = raw.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/);
  if (dmy) {
    const year = dmy[3] ? Number(dmy[3]) : (fallbackYear ?? new Date().getFullYear());
    return new Date(year, Number(dmy[2]) - 1, Number(dmy[1]));
  }
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
};

/** Định dạng đối tượng `Date` thành chuỗi chuẩn `YYYY-MM-DD`. */
export const formatYMD = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/** Định dạng đối tượng `Date` thành chuỗi `DD/MM/YYYY` (hoặc `'--/--/----'` nếu không hợp lệ). */
export const formatDMY = (d: Date): string => {
  if (!d || isNaN(d.getTime())) return '--/--/----';
  const day = String(d.getDate()).padStart(2, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const y = d.getFullYear();
  return `${day}/${m}/${y}`;
};

/** Định dạng đối tượng `Date` thành ngày tháng ngắn `DD/MM` (hoặc `'--/--'`). */
export const formatDM = (d: Date): string => {
  if (!d || isNaN(d.getTime())) return '--/--';
  const day = String(d.getDate()).padStart(2, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${day}/${m}`;
};

const WEEKDAY_LABELS_FULL = [
  'Chủ Nhật',
  'Thứ Hai',
  'Thứ Ba',
  'Thứ Tư',
  'Thứ Năm',
  'Thứ Sáu',
  'Thứ Bảy',
];

const WEEKDAY_LABELS_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

/** Định dạng chuỗi ngày thành tên thứ tiếng Việt đầy đủ kèm `DD/MM/YYYY`. */
export const formatVietnameseWeekdayDMY = (ymd: string): string => {
  const d = parseFlexibleDate(ymd);
  if (isNaN(d.getTime())) return ymd || '--';
  return `${WEEKDAY_LABELS_FULL[d.getDay()]}, ${formatDMY(d)}`;
};

/** Định dạng chuỗi ngày thành tên thứ viết tắt (`T2`–`CN`) kèm `DD/MM`. */
export const formatShortWeekdayDM = (ymd: string, fallbackYear?: number): string => {
  const d = parseFlexibleDate(ymd, fallbackYear);
  if (isNaN(d.getTime())) return ymd || '--';
  return `${WEEKDAY_LABELS_SHORT[d.getDay()]} ${formatDM(d)}`;
};

/**
 * Tính khoảng ngày bắt đầu/kết thúc, số ngày và tiêu đề hiển thị cho bộ lọc sinh hiệu từ ngày neo `anchorDateStr` (chặn chọn quá hôm nay).
 */
export function computeVitalFilter(
  mode: VitalRangeMode,
  anchorDateStr: string
): VitalFilterState {
  const todayStr = getTodayYMD();
  let anchor = parseYMD(anchorDateStr);
  const today = parseYMD(todayStr);

  // Không cho chọn ngày trong tương lai
  if (anchor.getTime() > today.getTime()) {
    anchor = today;
  }
  const dateStr = formatYMD(anchor);

  if (mode === 'DAY') {
    const isToday = dateStr === todayStr;
    const titleOverride = isToday
      ? 'Xu hướng Sinh hiệu Hôm nay'
      : `Xu hướng Sinh hiệu ngày ${formatDMY(anchor)}`;
    return {
      mode: 'DAY',
      selectedDate: dateStr,
      startDate: dateStr,
      endDate: dateStr,
      days: 1,
      titleOverride,
    };
  }

  if (mode === 'WEEK') {
    // Tuần chuẩn từ Thứ 2 đến Chủ Nhật chứa anchor
    const dayOfWeek = anchor.getDay();
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const start = new Date(anchor);
    start.setDate(anchor.getDate() + mondayOffset);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const startStr = formatYMD(start);
    const endStr = formatYMD(end);
    const titleOverride = `Xu hướng Sinh hiệu tuần (${formatDMY(start)} – ${formatDMY(end)})`;
    return {
      mode: 'WEEK',
      selectedDate: dateStr,
      startDate: startStr,
      endDate: endStr,
      days: 7,
      titleOverride,
    };
  }

  // MONTH
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  const start = new Date(y, m, 1);
  const end = new Date(y, m + 1, 0); // ngày cuối cùng của tháng
  const startStr = formatYMD(start);
  const endStr = formatYMD(end);
  const titleOverride = `Xu hướng Sinh hiệu Tháng ${m + 1}/${y}`;
  return {
    mode: 'MONTH',
    selectedDate: dateStr,
    startDate: startStr,
    endDate: endStr,
    days: end.getDate(),
    titleOverride,
  };
}

/**
 * Dịch chuyển bộ lọc sinh hiệu tiến (`+1`) hoặc lùi (`-1`) một ngày, một tuần hoặc một tháng theo chế độ hiện tại.
 */
export function stepVitalFilter(
  current: VitalFilterState,
  delta: -1 | 1
): VitalFilterState {
  const anchor = parseYMD(current.selectedDate);
  if (current.mode === 'DAY') {
    anchor.setDate(anchor.getDate() + delta);
  } else if (current.mode === 'WEEK') {
    anchor.setDate(anchor.getDate() + delta * 7);
  } else {
    anchor.setMonth(anchor.getMonth() + delta, 1);
  }
  return computeVitalFilter(current.mode, formatYMD(anchor));
}
