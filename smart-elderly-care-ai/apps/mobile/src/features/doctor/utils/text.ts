/**
 * ============================================================================
 * TỔNG QUAN FILE: text.ts (apps/mobile/src/features/doctor/utils)
 * ============================================================================
 * - Vai trò: Tập hợp các hàm tiện ích xử lý chuỗi tiếng Việt dùng chung cho phân hệ Bác sĩ.
 * - Ai gọi / Nơi sử dụng: Các màn hình tìm kiếm bệnh nhân (`DoctorPatientsScreen`),
 *   hiển thị avatar/chữ viết tắt (`DoctorProfileComponents`, `notifications/notificationHelpers`).
 * - Cách hoạt động: Chuẩn hóa chuỗi Unicode dạng NFD để bỏ dấu thanh phục vụ tìm kiếm không dấu,
 *   và tách bỏ học hàm/tiền tố ("BS.", "Bác sĩ", "Dr.") để lấy chữ cái tên riêng làm avatar.
 */
// Tiện ích xử lý chuỗi dùng chung cho các màn hình Bác sĩ

/**
 * Chuẩn hóa chuỗi tiếng Việt về dạng chữ thường không dấu (đ -> d) để phục vụ tìm kiếm.
 * - `str`: Chuỗi tên/nội dung gốc có thể null hoặc undefined.
 */
export function removeVietnameseTones(str?: string | null): string {
  // Trả về chuỗi rỗng ngay nếu không có dữ liệu đầu vào để tránh lỗi gọi .normalize().
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/**
 * Lấy chữ cái viết tắt từ tên riêng của Bác sĩ (ví dụ "BS. Nguyễn Minh" -> "M").
 * Mặc định trả về 'M' nếu tên trống hoặc chỉ gồm danh xưng.
 */
export function getDoctorInitial(name?: string | null): string {
  if (!name) return 'M';
  // Loại bỏ danh xưng nghề nghiệp ở đầu chuỗi rồi lấy chữ cái đầu của từ cuối cùng (tên chính).
  const parts = name.replace(/^(bs\.|bác sĩ|dr\.)\s+/i, '').trim().split(/\s+/);
  return parts[parts.length - 1]?.[0]?.toUpperCase() || 'M';
}
