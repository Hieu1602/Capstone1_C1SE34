/**
 * TỔNG QUAN FILE: appointmentHelpers.ts (apps/doctor-web/src/utils)
 * - Vai trò: Tập hợp các hàm thuần túy xử lý lịch khám của bác sĩ: kiểm tra quá hạn, đếm tab trạng thái, tách thẻ ghi chú, kiểm tra trùng giờ và đề xuất slot khám trống.
 * - Ai gọi / Nơi sử dụng: `AppointmentsPage`, modal đặt/dời lịch và `navbarNotifications.ts` trên `doctor-web`.
 * - Luồng dữ liệu: Nhận danh sách `AppointmentSlotLike[]` -> tính xung đột (kèm khoảng đệm 60 phút cho khám tại nhà) hoặc chuẩn hóa sự kiện WebSocket lịch hẹn.
 */

export const CONFIRM_RECEPTION_TAG = '[ĐÃ XÁC NHẬN ĐÓN TIẾP]';

const HOME_VISIT_BUFFER_MS = 60 * 60_000;
const SLOT_STEP_MS = 30 * 60_000;

/** Cấu trúc tối thiểu của một lịch hẹn để kiểm tra trùng khung giờ. */
export interface AppointmentSlotLike {
  id?: string;
  scheduled_at: string;
  duration_minutes?: number;
  visit_type?: string | null;
  status?: string | null;
}

/** Kiểm tra trạng thái lịch khám có thuộc nhóm đang chờ xử lý (`UPCOMING` hoặc `CONFIRMED`). */
export function isUpcomingAppointmentStatus(status?: string | null): boolean {
  return status === 'UPCOMING' || status === 'CONFIRMED';
}

const OVERDUE_GRACE_MS = 30 * 60_000;

/** Kiểm tra lịch khám sắp tới đã trễ quá 30 phút ân hạn so với `nowMs` hay chưa. */
export function isAppointmentOverdue(
  scheduledAt?: string | null,
  status?: string | null,
  nowMs: number = Date.now()
): boolean {
  // Bỏ qua lịch chưa ở trạng thái sắp tới hoặc thiếu giờ hẹn để không gắn nhầm quá hạn.
  if (!isUpcomingAppointmentStatus(status) || !scheduledAt) return false;
  const t = new Date(scheduledAt).getTime();
  return !isNaN(t) && nowMs - t > OVERDUE_GRACE_MS;
}

/** Đếm số lượng lịch khám phân theo từng tab trạng thái (`UPCOMING`, `COMPLETED`, `CANCELLED`, `ALL`). */
export function getAppointmentTabCounts(appointments: ReadonlyArray<{ status?: string | null }>) {
  return {
    UPCOMING: appointments.filter((a) => isUpcomingAppointmentStatus(a.status)).length,
    COMPLETED: appointments.filter((a) => a.status === 'COMPLETED').length,
    CANCELLED: appointments.filter((a) => a.status === 'CANCELLED').length,
    ALL: appointments.length,
  };
}

/** Tách cờ xác nhận đón tiếp của gia đình và lọc sạch các thẻ tiền tố kỹ thuật khỏi `clinical_notes`. */
export function parseAppointmentNotes(clinicalNotes?: string | null): {
  isFamilyConfirmedByNote: boolean;
  cleanNotes: string;
} {
  const raw = clinicalNotes || '';
  const isFamilyConfirmedByNote = raw.includes(CONFIRM_RECEPTION_TAG);
  const cleanNotes = raw
    .replace(/\[ĐÃ XÁC NHẬN ĐÓN TIẾP\]\s*/g, '')
    .replace(/\[Yêu cầu lịch khám\]\s*/gi, '')
    .replace(/\[BS dời lịch\]\s*/g, '')
    .trim();
  return { isFamilyConfirmedByNote, cleanNotes };
}

/** Xác định nguồn đặt lịch (bác sĩ hay gia đình) và nhãn huy hiệu trạng thái xác nhận tương ứng. */
export function getAppointmentConfirmationBadge(apt: {
  status?: string | null;
  clinical_notes?: string | null;
  created_by?: string | null;
  doctor_id?: string | null;
}): {
  isFamilyRequested: boolean;
  isConfirmed: boolean;
  confirmedLabel: string;
  pendingLabel: string;
} {
  const { isFamilyConfirmedByNote } = parseAppointmentNotes(apt.clinical_notes);
  const isFamilyRequested = Boolean(apt.created_by && apt.doctor_id && String(apt.created_by) !== String(apt.doctor_id));
  const isConfirmed = isFamilyConfirmedByNote || apt.status === 'CONFIRMED';
  return {
    isFamilyRequested,
    isConfirmed,
    confirmedLabel: isFamilyRequested ? 'Bác sĩ đã xác nhận lịch' : 'Gia đình đã xác nhận đón tiếp',
    pendingLabel: isFamilyRequested ? 'Gia đình đặt — Chờ xác nhận' : 'Chờ gia đình xác nhận',
  };
}

/** Kiểm tra hình thức khám có phải khám tại nhà (`HOME_VISIT` hoặc alias `HOME`). */
export function isHomeVisitType(visitType?: string | null): boolean {
  return visitType === 'HOME_VISIT' || visitType === 'HOME';
}

/** Định dạng `Date` sang chuỗi `YYYY-MM-DDTHH:mm` theo giờ địa phương để gắn vào `<input type="datetime-local">`. */
export function formatLocalDatetimeInput(date: Date): string {
  // Đệm số 0 vào trước số có một chữ số để định dạng chuẩn ngày giờ cục bộ.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Kiểm tra khung giờ dự kiến có chồng lấn hoặc vi phạm khoảng đệm di chuyển 60 phút (nếu khám tại nhà) hay không. */
export function hasAppointmentSlotConflict(params: {
  candidateStartMs: number;
  durationMinutes?: number;
  candidateVisitType?: string | null;
  appointments: ReadonlyArray<AppointmentSlotLike>;
  excludeAppointmentId?: string | null;
}): boolean {
  const {
    candidateStartMs,
    durationMinutes = 30,
    candidateVisitType,
    appointments,
    excludeAppointmentId,
  } = params;
  const candidateEndMs = candidateStartMs + durationMinutes * 60_000;
  const candidateIsHome = isHomeVisitType(candidateVisitType);

  return appointments.some((apt) => {
    if (excludeAppointmentId && apt.id === excludeAppointmentId) return false;
    // Loại bỏ các lịch đã hoàn thành hoặc đã hủy khỏi phép kiểm tra trùng khung giờ khám.
    if (!isUpcomingAppointmentStatus(apt.status)) return false;

    const exStartMs = new Date(apt.scheduled_at).getTime();
    if (isNaN(exStartMs)) return false;

    const exEndMs = exStartMs + (apt.duration_minutes || 30) * 60_000;
    if (exStartMs < candidateEndMs && exEndMs > candidateStartMs) {
      return true;
    }

    if (candidateIsHome || isHomeVisitType(apt.visit_type)) {
      return Math.abs(candidateStartMs - exStartMs) < HOME_VISIT_BUFFER_MS;
    }

    return false;
  });
}

/** Đề xuất mốc thời gian mặc định hợp lệ và không trùng lịch (bước nhảy 30 phút) cho form đặt hoặc dời lịch khám. */
export function getInitialAppointmentDatetimeInput(params: {
  iso?: string | null;
  isReschedule: boolean;
  visitType: string;
  durationMinutes?: number;
  appointments: ReadonlyArray<AppointmentSlotLike>;
  excludeAppointmentId?: string | null;
  nowMs?: number;
}): string {
  const {
    iso,
    isReschedule,
    visitType,
    durationMinutes = 30,
    appointments,
    excludeAppointmentId,
    nowMs = Date.now(),
  } = params;

  const parsed = iso ? new Date(iso) : null;
  const hasValidIso = Boolean(parsed && !isNaN(parsed.getTime()));

  if (isReschedule && hasValidIso && parsed) {
    return formatLocalDatetimeInput(parsed);
  }

  let candidate: Date;
  if (hasValidIso && parsed) {
    candidate = new Date(parsed.getTime());
  } else {
    candidate = new Date(nowMs);
    candidate.setDate(candidate.getDate() + 1);
    candidate.setHours(9, 0, 0, 0);
  }

  if (candidate.getTime() <= nowMs) {
    const nextSlotMs = Math.floor(nowMs / SLOT_STEP_MS) * SLOT_STEP_MS + SLOT_STEP_MS;
    candidate = new Date(nextSlotMs);
  }

  for (let step = 0; step < 48; step++) {
    const cStart = candidate.getTime();
    const conflict = hasAppointmentSlotConflict({
      candidateStartMs: cStart,
      durationMinutes,
      candidateVisitType: visitType,
      appointments,
      excludeAppointmentId,
    });
    if (!conflict) break;
    candidate.setMinutes(candidate.getMinutes() + 30);
  }

  return formatLocalDatetimeInput(candidate);
}

/** Chuyển đổi payload sự kiện WebSocket về lịch khám thành cặp `{ title, body }` để hiển thị thông báo đẩy. */
export function formatAppointmentWsNotification(event: {
  alert_type?: string;
  type?: string;
  message?: string;
  data?: { message?: string };
}): { title: string; body: string } {
  const alertType = event.alert_type || event.type || '';
  const body =
    event.message ||
    event.data?.message ||
    'Thông tin lịch khám của bệnh nhân vừa được cập nhật.';

  switch (alertType) {
    case 'APPOINTMENT_SCHEDULED':
      return { title: '📅 Lịch khám mới từ gia đình', body };
    case 'APPOINTMENT_CONFIRMED':
      return { title: '✅ Gia đình đã xác nhận đón tiếp', body };
    case 'APPOINTMENT_CANCELLED':
      return { title: '❌ Gia đình đã hủy lịch khám', body };
    case 'APPOINTMENT_RESCHEDULED':
      return { title: '🔄 Gia đình đã dời lịch khám', body };
    default:
      return { title: '📅 Cập nhật lịch khám', body };
  }
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Lấy mã lịch khám từ notes của Incident: "...|APT:<uuid>" hoặc notes chỉ gồm đúng 1 uuid */
export function extractAppointmentId(notes?: string | null): string | null {
  // Trả về null ngay khi ghi chú rỗng để tránh lỗi tách biểu thức chính quy tìm mã lịch.
  if (!notes) return null;
  const tagged = notes.match(/APT:([0-9a-f-]{36})/i);
  if (tagged && UUID_RE.test(tagged[1])) return tagged[1];
  const trimmed = notes.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed) ? trimmed : null;
}

/** Link mở trang Lịch khám và tự cuộn tới đúng lịch */
export const appointmentDeepLink = (appointmentId?: string | null) =>
  appointmentId ? `/appointments?apt=${encodeURIComponent(appointmentId)}` : '/appointments';
