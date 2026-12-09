/**
 * ============================================================================
 * TỔNG QUAN FILE: incidentFilter.ts (apps/doctor-web/src/utils/)
 * ============================================================================
 * - Vai trò: Tiện ích lọc danh sách cảnh báo/sự cố theo đúng 1 bệnh nhân cụ thể.
 * - Quy tắc lọc:
 *   + Cảnh báo từ vòng đeo tay (có `elderly_id`) -> chỉ giữ của đúng bệnh nhân đó.
 *   + Cảnh báo từ camera gắn theo nhà (chưa có `elderly_id`) -> ghép theo `house_id` để hiện cho bệnh nhân thuộc căn nhà đó.
 * ============================================================================
 */
import type { Incident } from '../types';

/**
 * Hàm filterIncidentsByPatient: Lọc ra các cảnh báo thuộc về 1 bệnh nhân.
 * - Tham số `incidents`: toàn bộ mảng sự cố lấy từ API.
 * - Tham số `patient`: đối tượng bệnh nhân `{ id, house_id }` (nếu null/undefined thì trả nguyên mảng gốc).
 * - Trả về: Mảng `Incident[]` thuộc về bệnh nhân hoặc căn nhà của bệnh nhân đó.
 */
export function filterIncidentsByPatient(
  incidents: Incident[],
  patient: { id: string; house_id?: string | null } | null | undefined,
): Incident[] {
  if (!patient) return incidents;
  return incidents.filter((inc) =>
    inc.elderly_id
      ? inc.elderly_id === patient.id
      : !!patient.house_id && inc.house_id === patient.house_id,
  );
}
