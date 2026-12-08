/**
 * TỔNG QUAN FILE: formatters.ts (apps/doctor-web/src/utils)
 * - Vai trò: Tập hợp các hàm tiện ích định dạng dữ liệu hiển thị cho giao diện Bác sĩ (`doctor-web`).
 * - Ai gọi / Nơi sử dụng: `DoctorProfileColumn.tsx` và các màn hình hồ sơ/bệnh nhân.
 * - Luồng dữ liệu: Chuẩn hóa chuỗi giới tính (Anh/Việt/viết tắt) thành `'Nam'`, `'Nữ'` hoặc `'Chưa rõ'`.
 */

/** Chuẩn hóa giá trị giới tính (tiếng Anh/Việt/viết tắt) sang nhãn tiếng Việt */
export const formatGender = (gender?: string | null): string => {
  const g = String(gender || '').trim().toUpperCase();
  if (g === 'MALE' || g === 'NAM' || g === 'M') return 'Nam';
  if (g === 'FEMALE' || g === 'NỮ' || g === 'NU' || g === 'F') return 'Nữ';
  return 'Chưa rõ';
};
