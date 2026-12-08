/**
 * ============================================================================
 * TỔNG QUAN FILE: patientStatus.ts (apps/doctor-web/src/utils/)
 * ============================================================================
 * - Vai trò: Chứa hàm kiểm tra nhanh trạng thái rủi ro sức khỏe của 1 bệnh nhân.
 * - Ai dùng: Các trang danh sách / thống kê trên Doctor Web để đếm số bệnh nhân cần chú ý.
 * ============================================================================
 */
import type { DoctorPatientCard } from '../types';

/**
 * Hàm isAtRisk: Kiểm tra một bệnh nhân có đang trực tuyến và gặp nguy cơ sức khỏe hay không.
 * - Tham số `p`: dữ liệu thẻ tóm tắt bệnh nhân (`DoctorPatientCard`).
 * - Trả về: `true` nếu thiết bị đang online và `health_status` là `'WARNING'` hoặc `'DANGER'`.
 */
export const isAtRisk = (p: DoctorPatientCard): boolean =>
  Boolean(p.is_online) && (p.health_status === 'WARNING' || p.health_status === 'DANGER');
