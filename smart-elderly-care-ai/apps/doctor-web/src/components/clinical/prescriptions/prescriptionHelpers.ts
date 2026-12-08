// src/components/clinical/prescriptionHelpers.ts
// Constants, types, and pure helpers for PrescriptionModal & PrescriptionForm

import { Sun, CloudSun, Sunset, Moon } from 'lucide-react';
import { parseYMD, formatYMD } from '../../../utils/dateFilter';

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

// Hàm khởi tạo một bản nháp thuốc mới với liều lượng, tần suất và giờ uống mặc định.
export const createEmptyMed = (): MedicationDraft => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  medication_name: '',
  quantity: '30 viên',
  dosage: '1 viên/lần',
  frequency: 'Hàng ngày',
  schedule_times: ['08:00'],
  instructions: 'Uống sau ăn 15 phút',
});

// Hàm cộng thêm số ngày vào chuỗi ngày YYYY-MM-DD và trả về định dạng tương ứng.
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

// Hàm kiểm tra và chuẩn hóa chuỗi giờ uống thuốc theo định dạng HH:mm hợp lệ.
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

// Chuyển đổi chuỗi ngày thành định dạng DD/MM/YYYY hoặc rỗng khi không hợp lệ.
export function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

// Định dạng khoảng thời gian hiệu lực đơn thuốc từ ngày bắt đầu đến kết thúc.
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

// Tạo mã đơn thuốc dạng RX-XXXXXX viết hoa từ ID mục thuốc đầu tiên.
export function formatPrescriptionCode(firstItemId?: string | null): string {
  const clean = String(firstItemId || '').replace(/[^a-zA-Z0-9]/g, '');
  if (!clean) return 'RX-000001';
  return `RX-${clean.slice(0, 6).toUpperCase()}`;
}

// Xác định tên buổi uống thuốc Sáng, Trưa, Chiều hoặc Tối theo giờ HH:mm.
export function getSessionName(hhmm: string): string {
  const hour = parseInt((hhmm || '08:00').split(':')[0], 10);
  if (hour < 11) return 'Sáng';
  if (hour < 14) return 'Trưa';
  if (hour < 18) return 'Chiều';
  return 'Tối';
}

// Ghép tên buổi trong ngày với giờ uống thuốc dạng HH:mm.
export function formatSessionTimeLabel(hhmm: string): string {
  return `${getSessionName(hhmm)} ${hhmm}`;
}

// Kiểm tra đơn thuốc còn hiệu lực dựa trên trạng thái ACTIVE và ngày kết thúc.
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

// Gom nhóm các mục thuốc thành từng đơn thuốc theo chẩn đoán, bác sĩ và thời điểm.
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

export interface DailyDoseGroup {
  time: string;
  summary: string;
}

// Tổng hợp lịch uống thuốc hằng ngày gom theo từng khung giờ tăng dần.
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
