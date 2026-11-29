// src/components/clinical/prescriptionHelpers.ts
// Constants, types, and pure helpers for PrescriptionModal & PrescriptionForm

import { Sun, CloudSun, Sunset, Moon } from 'lucide-react';
import { parseYMD, formatYMD } from '../../utils/dateFilter';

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

export const createEmptyMed = (): MedicationDraft => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  medication_name: '',
  quantity: '30 viên',
  dosage: '1 viên/lần',
  frequency: 'Hàng ngày',
  schedule_times: ['08:00'],
  instructions: 'Uống sau ăn 15 phút',
});

export const addDays = (baseDateStr: string, days: number): string => {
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
