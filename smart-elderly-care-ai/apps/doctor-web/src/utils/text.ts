/**
 * TỔNG QUAN FILE: text.ts (apps/doctor-web/src/utils)
 * - Vai trò: Tiện ích chuẩn hóa chuỗi tiếng Việt không dấu phục vụ tìm kiếm (`removeVietnameseTones`) và trích xuất chữ cái viết tắt tên bác sĩ (`getDoctorInitial`).
 * - Ai gọi / Nơi sử dụng: `AppointmentsPage.tsx`, `SettingsPage.tsx`, `PatientsPage.tsx` trên `doctor-web`.
 * - Luồng dữ liệu: Hàm thuần túy chuyển chuỗi tiếng Việt sang không dấu chữ thường hoặc lấy ký tự đầu của tên riêng.
 */

/** Chuẩn hóa chuỗi tiếng Việt về dạng không dấu, chữ thường để hỗ trợ tìm kiếm gần đúng. */
export function removeVietnameseTones(str?: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/** Chữ cái viết tắt của Bác sĩ: "M" (trong "Minh") thay vì "B" (trong "BS.") */
export function getDoctorInitial(name?: string): string {
  if (!name) return 'M';
  const parts = name.replace(/^(bs\.|bác sĩ|dr\.)\s+/i, '').trim().split(/\s+/);
  return parts[parts.length - 1]?.[0]?.toUpperCase() || 'M';
}
