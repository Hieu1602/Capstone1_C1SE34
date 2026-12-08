// Các hàm tiện ích định dạng dữ liệu hiển thị chung
/** Chuẩn hóa mã giới tính sang nhãn tiếng Việt ('Nam', 'Nữ', 'Chưa rõ'). */
export const formatGender = (gender?: string | null): string => {
  const g = String(gender || '').trim().toUpperCase();
  if (g === 'MALE' || g === 'NAM' || g === 'M') return 'Nam';
  if (g === 'FEMALE' || g === 'NỮ' || g === 'NU' || g === 'F') return 'Nữ';
  return 'Chưa rõ';
};

/** Định dạng giới tính sang tiếng Việt kèm chuỗi dự phòng tùy chỉnh khi rỗng. */
export function formatGenderVN(raw?: string | null, fallback = 'Chưa rõ'): string {
  const g = String(raw || '').trim();
  if (!g) return fallback;
  return formatGender(g);
}
