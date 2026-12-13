/**
 * TỔNG QUAN FILE: prescriptionHelpers.ts (apps/doctor-web/src/components/clinical/prescriptions)
 * - Vai trò: Tập hợp hằng số cấu hình, kiểu dữ liệu nháp (`MedicationDraft`, `PrescriptionGroup`) và hàm thuần túy xử lý đơn thuốc cho Bác sĩ gia đình.
 * - Ai gọi / Nơi sử dụng: `PrescriptionModal`, `PrescriptionForm` và giao diện kê/hiển thị đơn thuốc trên `doctor-web`.
 * - Luồng dữ liệu: Chuẩn hóa giờ uống (`parseCustomTime`), gom đơn theo chẩn đoán/ngày (`groupPrescriptionsByOrder`) và dựng lịch liều theo ngày (`buildDailyDoseSchedule`).
 */

import { Sun, CloudSun, Sunset, Moon } from 'lucide-react';
import { parseYMD, formatYMD } from '../../../utils/dateFilter';

/** Dữ liệu một thuốc đang nhập trong biểu mẫu kê đơn hoặc chỉnh sửa đơn. */
export interface MedicationDraft {
  id: string;
  medication_name: string;
  quantity: string;
  dosage: string;
  frequency: string;
  schedule_times: string[];
  instructions: string;
}

export const PRESET_TIMES = [
  { time: '08:00', label: 'Sáng 08:00', Icon: Sun },
  { time: '12:00', label: 'Trưa 12:00', Icon: CloudSun },
  { time: '17:30', label: 'Chiều 17:30', Icon: Sunset },
  { time: '20:00', label: 'Tối 20:00', Icon: Moon },
] as const;

export const DURATION_PILLS = [
  { label: '+7 ngày', days: 7 },
  { label: '+14 ngày', days: 14 },
  { label: '+30 ngày', days: 30 },
] as const;

export const QUANTITY_OPTIONS = [
  '10 viên',
  '15 viên',
  '20 viên',
  '30 viên',
  '60 viên',
  '90 viên',
  '1 hộp',
  '1 vỉ',
  '2 vỉ',
  '1 chai',
  '1 tuýp',
] as const;

export const DOSAGE_OPTIONS = [
  '1/2 viên/lần',
  '1 viên/lần',
  '2 viên/lần',
  '1 gói/lần',
  '5 ml/lần',
  '10 ml/lần',
  '1 ống/lần',
  '1 giọt/lần',
] as const;

export const FREQUENCY_OPTIONS = [
  'Hàng ngày',
  'Sáng & Tối',
  'Sáng - Trưa - Tối',
  'Cách ngày',
  '2 ngày/lần',
  'Mỗi tuần 1 lần',
  'Khi cần',
] as const;

export const INPUT_CLS =
  'w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-blue-500 focus:outline-hidden bg-white dark:border-slate-700/60 dark:bg-[#0F172A] dark:text-slate-100 dark:placeholder-slate-500';

/**
 * Khởi tạo một bản nháp mục thuốc mới với liều lượng, tần suất và khung giờ uống mặc định.
 *
 * @returns Đối tượng `MedicationDraft` với ID ngẫu nhiên tạm thời.
 */
export const createEmptyMed = (): MedicationDraft => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  medication_name: '',
  quantity: '30 viên',
  dosage: '1 viên/lần',
  frequency: 'Hàng ngày',
  schedule_times: ['08:00'],
  instructions: 'Uống sau ăn 15 phút',
});

/**
 * Cộng thêm `days` ngày vào chuỗi ngày `YYYY-MM-DD` và trả về chuỗi ngày mới (fallback về ngày hiện tại nếu lỗi).
 *
 * @param baseDateStr - Chuỗi ngày gốc dạng `YYYY-MM-DD`.
 * @param days - Số ngày cần cộng thêm.
 */
export const addDays = (baseDateStr: string, days: number): string => {
  // Cộng thêm số ngày từ chuỗi ngày gốc và dự phòng tính từ ngày hiện tại nếu parse chuỗi ngày bị lỗi.
  try {
    const d = parseYMD(baseDateStr);
    d.setDate(d.getDate() + days);
    return formatYMD(d);
  } catch {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return formatYMD(d);
  }
};

/**
 * Kiểm tra tính hợp lệ của giờ uống thuốc người dùng nhập và chuẩn hóa về dạng `HH:mm`.
 *
 * @param raw - Chuỗi giờ thô do bác sĩ nhập (VD: `"9:30"` -> `"09:30"`).
 */
export const parseCustomTime = (
  raw: string
): { formatted: string; error?: undefined } | { formatted?: undefined; error: string } => {
  const clean = raw.trim();
  if (!/^\d{1,2}:\d{2}$/.test(clean)) {
    return { error: 'Giờ uống thuốc không hợp lệ. Vui lòng nhập theo định dạng HH:mm (VD: 09:30).' };
  }
  const [h, m] = clean.split(':').map(Number);
  if (h > 23 || m > 59) {
    return { error: 'Giờ phải từ 00:00 đến 23:59.' };
  }
  return { formatted: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
};

/** Nhóm các mục thuốc cùng một đợt kê đơn để hiển thị theo từng toa. */
export interface PrescriptionGroup<T> {
  key: string;
  title: string;
  doctorName?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  createdAt?: string | null;
  generalNotes?: string | null;
  isFamilyAdded: boolean;
  items: T[];
}

/** Chuyển đổi chuỗi ISO/ngày thành định dạng `DD/MM/YYYY` (trả về rỗng nếu không hợp lệ). */
export function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/** Định dạng khoảng thời gian hiệu lực đơn thuốc (`DD/MM/YYYY → DD/MM/YYYY` hoặc `Bắt đầu: ...`). */
export function formatRxDateRange(
  startDate?: string | null,
  endDate?: string | null,
  createdAt?: string | null
): string {
  const s = formatShortDate(startDate || createdAt);
  const e = formatShortDate(endDate);
  if (s && e) return `${s} → ${e}`;
  if (s) return `Bắt đầu: ${s}`;
  return '';
}

/** Tạo mã đơn thuốc rút gọn dạng `RX-XXXXXX` viết hoa từ ID mục thuốc đầu tiên. */
export function formatPrescriptionCode(firstItemId?: string | null): string {
  const clean = String(firstItemId || '').replace(/[^a-zA-Z0-9]/g, '');
  if (!clean) return 'RX-000001';
  return `RX-${clean.slice(0, 6).toUpperCase()}`;
}

/** Xác định tên buổi uống thuốc (`Sáng`, `Trưa`, `Chiều`, `Tối`) dựa trên giờ `HH:mm`. */
export function getSessionName(hhmm: string): string {
  const hour = parseInt((hhmm || '08:00').split(':')[0], 10);
  if (hour < 11) return 'Sáng';
  if (hour < 14) return 'Trưa';
  if (hour < 18) return 'Chiều';
  return 'Tối';
}

/** Ghép tên buổi trong ngày với mốc giờ uống thuốc (VD: `"Sáng 08:00"`). */
export function formatSessionTimeLabel(hhmm: string): string {
  return `${getSessionName(hhmm)} ${hhmm}`;
}

/** Kiểm tra đơn thuốc còn hiệu lực dựa trên trạng thái `'ACTIVE'` và hạn `endDate`. */
export function isPrescriptionActive(status?: string | null, endDate?: string | null): boolean {
  // Loại ngay đơn thuốc không còn trạng thái ACTIVE trước khi kiểm tra tiếp hạn ngày kết thúc điều trị.
  if (status && status.toUpperCase() !== 'ACTIVE') return false;
  if (endDate) {
    const end = new Date(endDate);
    if (!Number.isNaN(end.getTime())) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (end.getTime() < today.getTime()) return false;
    }
  }
  return true;
}

/** Gom danh sách thuốc rời thành từng nhóm đơn thuốc theo chẩn đoán, tên bác sĩ và thời điểm kê. */
export function groupPrescriptionsByOrder<
  T extends {
    id: string;
    diagnosis?: string | null;
    doctor_name?: string | null;
    start_date?: string | null;
    end_date?: string | null;
    created_at?: string | null;
    instructions?: string | null;
    is_family_added?: boolean;
  },
>(items: T[]): PrescriptionGroup<T>[] {
  const groups = new Map<string, PrescriptionGroup<T>>();
  for (const item of items) {
    const diag = (item.diagnosis || '').trim() || 'Đơn thuốc điều trị';
    const doc = (item.doctor_name || '').trim();
    const stamp = (item.created_at || item.start_date || '').slice(0, 16);
    const key = `${diag}||${doc}||${stamp}`;
    const noteMatch = String(item.instructions || '').match(/\(Dặn dò:\s*([^)]+)\)/i);
    const extractedNote = noteMatch?.[1]?.trim() || null;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
      if (!existing.generalNotes && extractedNote) existing.generalNotes = extractedNote;
    } else {
      groups.set(key, {
        key,
        title: diag,
        doctorName: doc || null,
        startDate: item.start_date,
        endDate: item.end_date,
        createdAt: item.created_at,
        generalNotes: extractedNote,
        isFamilyAdded: Boolean(item.is_family_added),
        items: [item],
      });
    }
  }
  return Array.from(groups.values());
}

/** Tổng hợp lịch uống thuốc hằng ngày của một khung giờ. */
export interface DailyDoseGroup {
  time: string;
  summary: string;
}

/** Gom các mục thuốc đang dùng thành lịch uống thuốc theo từng khung giờ tăng dần trong ngày. */
export function buildDailyDoseSchedule<
  T extends {
    medication_name: string;
    dosage?: string | null;
    schedule_times?: string[] | null;
    instructions?: string | null;
  },
>(items: T[]): DailyDoseGroup[] {
  const byTime = new Map<string, { meds: string[]; instructions: Set<string> }>();
  for (const med of items) {
    const doseLabel = String(med.dosage || '').replace(/\/lần$/i, '').trim();
    const medText = doseLabel ? `${med.medication_name} ${doseLabel}` : med.medication_name;
    const cleanInstr = String(med.instructions || '')
      .replace(/\(Dặn dò:[^)]*\)/gi, '')
      .trim();
    const times = med.schedule_times && med.schedule_times.length > 0 ? med.schedule_times : ['08:00'];
    for (const t of times) {
      const slot = byTime.get(t) || { meds: [], instructions: new Set<string>() };
      slot.meds.push(medText);
      if (cleanInstr) slot.instructions.add(cleanInstr);
      byTime.set(t, slot);
    }
  }
  return Array.from(byTime.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([time, slot]) => {
      const medsText = slot.meds.join(', ');
      const instrArr = Array.from(slot.instructions);
      const summary = instrArr.length === 1 ? `${medsText} - ${instrArr[0]}` : medsText;
      return { time, summary };
    });
}
