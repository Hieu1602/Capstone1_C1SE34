// Các hàm tiện ích định dạng dữ liệu hiển thị cho giao diện bác sĩ

/** Chuẩn hóa giá trị giới tính (tiếng Anh/Việt/viết tắt) sang nhãn tiếng Việt */
export const formatGender = (gender?: string | null): string => {
  const g = String(gender || '').trim().toUpperCase();
  if (g === 'MALE' || g === 'NAM' || g === 'M') return 'Nam';
  if (g === 'FEMALE' || g === 'NỮ' || g === 'NU' || g === 'F') return 'Nữ';
  return 'Chưa rõ';
};
