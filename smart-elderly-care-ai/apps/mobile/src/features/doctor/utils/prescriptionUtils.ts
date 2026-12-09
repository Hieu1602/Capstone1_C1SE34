/**
 * TỔNG QUAN FILE:
 * Các hàm tiện ích xử lý đơn thuốc cho Bác sĩ: tách đơn vị/liều dùng (`extractUnitFromText`, `extractDoseNumber`),
 * tính tổng số lượng thuốc (`calculateTotalQuantity`), định dạng ngày và gom nhóm đơn (`groupPrescriptionsByOrder`).
 */
// Các hàm tiện ích xử lý đơn thuốc, liều lượng, ngày dùng và nhóm lịch uống thuốc
/** Danh sách đơn vị tính phổ biến trong đơn thuốc. */
export const PRESCRIPTION_UNITS = ['viên', 'gói', 'tuýp', 'ống', 'ml', 'chai', 'vỉ', 'hộp', 'giọt'];

const DISCRETE_UNITS = new Set(['viên', 'gói', 'ống', 'ml', 'giọt']);

/** Trích xuất đơn vị thuốc từ chuỗi liều lượng (mặc định là 'viên'). */
export function extractUnitFromText(text?: string | null): string {
  const lower = String(text || '').toLowerCase();
  for (const u of PRESCRIPTION_UNITS) {
    if (lower.includes(u)) return u;
  }
  return 'viên';
}

/** Phân tích số lượng liều dùng mỗi lần từ chuỗi mô tả (hỗ trợ phân số và số thập phân). */
export function extractDoseNumber(dosage?: string | null): number {
  const raw = String(dosage || '').trim();
  const frac = raw.match(/(\d+)\s*\/\s*(\d+)/);
  if (frac) {
    const den = parseFloat(frac[2]);
    return den > 0 ? parseFloat(frac[1]) / den : 1;
  }
  const num = raw.match(/(\d+(?:[.,]\d+)?)/);
  if (num) {
    const parsed = parseFloat(num[1].replace(',', '.'));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  }
  return 1;
}

/** Tính tổng số lượng thuốc cần cấp dựa theo số ngày, số cữ trong ngày và liều dùng. */
export function calculateTotalQuantity(
  durationDays: number | string,
  scheduleTimes: string | string[],
  dosage: string,
  unit?: string
): string {
  const days = Math.max(1, parseInt(String(durationDays || '1'), 10) || 1);
  const timesCount = Array.isArray(scheduleTimes)
    ? Math.max(1, scheduleTimes.filter(Boolean).length)
    : Math.max(1, String(scheduleTimes || '').split(',').map((s) => s.trim()).filter(Boolean).length);
  const resolvedUnit = (unit && unit.trim()) || extractUnitFromText(dosage);

  if (!DISCRETE_UNITS.has(resolvedUnit.toLowerCase())) {
    return `1 ${resolvedUnit}`;
  }
  const doseNum = extractDoseNumber(dosage);
  const total = Math.max(1, Math.round(days * timesCount * doseNum * 10) / 10);
  const totalStr = Number.isInteger(total) ? String(total) : String(total);
  return `${totalStr} ${resolvedUnit}`;
}

/** Định dạng chuỗi ngày sang dạng DD/MM/YYYY. */
export function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) {
    const m = String(dateStr).match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
  }
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/** Định dạng khoảng thời gian hiệu lực của đơn thuốc kèm tổng số ngày. */
export function formatRxDateRange(
  startDate?: string | null,
  endDate?: string | null,
  createdAt?: string | null
): string {
  const startRaw = startDate || createdAt;
  const startText = formatShortDate(startRaw);
  const endText = formatShortDate(endDate);
  if (startText && endText) {
    const s = new Date(startRaw as string).getTime();
    const e = new Date(endDate as string).getTime();
    const days = Number.isFinite(s) && Number.isFinite(e) && e >= s
      ? Math.max(1, Math.round((e - s) / 86400_000) + 1)
      : null;
    return days ? `Từ ${startText} → ${endText} (${days} ngày)` : `Từ ${startText} → ${endText}`;
  }
  if (startText) return `Bắt đầu: ${startText}`;
  return '';
}

/** Cấu trúc một nhóm đơn thuốc được gom theo chẩn đoán, bác sĩ và thời điểm tạo. */
export interface PrescriptionGroup<T> {
  key: string;
  title: string;
  generalNotes: string | null;
  doctorName: string | null;
  isFamilyAdded: boolean;
  startDate: string | null;
  endDate: string | null;
  createdAt: string | null;
  items: T[];
}

/** Gom danh sách thuốc rời rạc thành từng đơn thuốc theo chẩn đoán, bác sĩ và ngày kê. */
export function groupPrescriptionsByOrder<
  T extends {
    id?: string;
    diagnosis?: string | null;
    general_notes?: string | null;
    doctor_name?: string | null;
    start_date?: string | null;
    end_date?: string | null;
    created_at?: string | null;
    is_family_added?: boolean;
  }
>(items: T[]): PrescriptionGroup<T>[] {
  const map = new Map<string, PrescriptionGroup<T>>();
  for (const item of items || []) {
    const title = (item.diagnosis || '').trim() || 'Đơn thuốc điều trị';
    const doc = (item.doctor_name || '').trim();
    const sDay = (item.start_date || '').slice(0, 10);
    const eDay = (item.end_date || '').slice(0, 10);
    const cMin = (item.created_at || '').slice(0, 16);
    const key = `${title}|${doc}|${sDay}|${eDay}|${cMin}`;

    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
      if (!existing.generalNotes && item.general_notes) existing.generalNotes = item.general_notes;
    } else {
      map.set(key, {
        key,
        title,
        generalNotes: item.general_notes || null,
        doctorName: item.doctor_name || null,
        isFamilyAdded: Boolean(item.is_family_added),
        startDate: item.start_date || null,
        endDate: item.end_date || null,
        createdAt: item.created_at || null,
        items: [item],
      });
    }
  }
  return Array.from(map.values());
}

/** Tạo mã đơn thuốc rút gọn dạng RX-XXXXXX từ ID bản ghi đầu tiên. */
export function formatPrescriptionCode(firstItemId?: string | null): string {
  const clean = String(firstItemId || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!clean) return 'RX-000001';
  return `RX-${clean.slice(0, 6)}`;
}

/** Xác định tên buổi trong ngày (Sáng/Trưa/Chiều/Tối) từ chuỗi giờ HH:mm. */
export function getSessionName(hhmm: string): string {
  const hour = parseInt(String(hhmm || '').split(':')[0] || '8', 10);
  if (Number.isNaN(hour)) return 'Trong ngày';
  if (hour < 11) return 'Buổi sáng';
  if (hour < 14) return 'Buổi trưa';
  if (hour < 18) return 'Buổi chiều';
  return 'Buổi tối';
}

/** Định dạng nhãn giờ kèm tên buổi (ví dụ: 'Sáng 08:00'). */
export function formatSessionTimeLabel(hhmm: string): string {
  const clean = String(hhmm || '').trim();
  const hour = parseInt(clean.split(':')[0] || '8', 10);
  if (Number.isNaN(hour)) return clean;
  if (hour < 11) return `Sáng ${clean}`;
  if (hour < 14) return `Trưa ${clean}`;
  if (hour < 18) return `Chiều ${clean}`;
  return `Tối ${clean}`;
}

/** Kiểm tra đơn thuốc còn đang hiệu lực hay đã kết thúc/hủy. */
export function isPrescriptionActive(status?: string | null, endDate?: string | null): boolean {
  const st = String(status || 'ACTIVE').toUpperCase();
  if (st === 'CANCELLED' || st === 'COMPLETED' || st === 'STOPPED') return false;
  if (!endDate) return true;
  const end = new Date(endDate);
  if (Number.isNaN(end.getTime())) return true;
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  return end.getTime() >= todayStart.getTime();
}

/** Nhóm tóm tắt các thuốc cần uống theo từng khung giờ trong ngày. */
export interface DailyDoseGroup {
  time: string;
  summary: string;
}

/** Tổng hợp lịch uống thuốc hằng ngày theo từng mốc giờ tăng dần. */
export function buildDailyDoseSchedule(
  items: Array<{
    medication_name?: string;
    dosage?: string;
    schedule_times?: string[];
    instructions?: string | null;
  }>
): DailyDoseGroup[] {
  const byTime = new Map<string, string[]>();
  const notesByTime = new Map<string, Set<string>>();

  for (const item of items || []) {
    const times = item.schedule_times && item.schedule_times.length > 0 ? item.schedule_times : ['08:00'];
    const doseShort = String(item.dosage || '').replace(/\/lần/i, '').trim();
    const label = `${item.medication_name || 'Thuốc'}${doseShort ? ` ${doseShort}` : ''}`;
    const note = String(item.instructions || '').split('(Dặn dò:')[0].trim();

    for (const rawT of times) {
      const t = String(rawT || '').trim();
      if (!t) continue;
      if (!byTime.has(t)) {
        byTime.set(t, []);
        notesByTime.set(t, new Set());
      }
      byTime.get(t)!.push(label);
      if (note) notesByTime.get(t)!.add(note);
    }
  }

  return Array.from(byTime.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, medLabels]) => {
      const notes = Array.from(notesByTime.get(time) || []);
      const noteText = notes.length === 1 ? ` · ${notes[0]}` : '';
      return {
        time,
        summary: `${medLabels.join(', ')}${noteText}`,
      };
    });
}

/** Nhóm chi tiết các mục nhắc uống thuốc theo từng cữ giờ và trạng thái đã uống. */
export interface DoseSlotGroup<T> {
  key: string;
  time: string;
  sessionName: string;
  items: T[];
  taken: boolean;
  takenAt?: string;
}

/** Gom danh sách thuốc theo từng khung giờ uống và tính trạng thái hoàn thành của cả cữ. */
export function groupMedicationsByDoseSlot<
  T extends { id: string; time: string; taken?: boolean; takenAt?: string }
>(meds: T[]): DoseSlotGroup<T>[] {
  const byTime = new Map<string, T[]>();
  for (const m of meds || []) {
    const t = String(m.time || '08:00').trim();
    if (!byTime.has(t)) byTime.set(t, []);
    byTime.get(t)!.push(m);
  }
  return Array.from(byTime.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, items]) => ({
      key: `slot-${time}`,
      time,
      sessionName: getSessionName(time),
      items,
      taken: items.length > 0 && items.every((it) => Boolean(it.taken)),
      takenAt: items.find((it) => it.takenAt)?.takenAt,
    }));
}

