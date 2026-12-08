/**
 * TỔNG QUAN FILE: patientAvatar.ts (apps/doctor-web/src/utils)
 * - Vai trò: Chuẩn hóa URL ảnh đại diện của bệnh nhân (giữ nguyên URL tuyệt đối/data URI hoặc ghép host Backend).
 * - Ai gọi / Nơi sử dụng: Danh sách bệnh nhân và chi tiết bệnh nhân trong `apps/doctor-web`.
 * - Luồng dữ liệu: Nhận `avatarUrl` -> trả về URL ảnh hợp lệ hoặc `null` nếu trống.
 */

/** Trả về URL đầy đủ cho ảnh đại diện (giữ nguyên http/data URI, hoặc ghép với host backend cục bộ) */
export const getPatientAvatar = (avatarUrl?: string | null) => {
  if (!avatarUrl || typeof avatarUrl !== 'string' || !avatarUrl.trim()) return null;
  const clean = avatarUrl.trim();
  if (clean.startsWith('http') || clean.startsWith('data:')) return clean;
  return `http://localhost:8000${clean.startsWith('/') ? clean : `/${clean}`}`;
};
