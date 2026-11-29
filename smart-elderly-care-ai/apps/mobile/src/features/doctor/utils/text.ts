// Tiện ích xử lý chuỗi dùng chung cho các màn hình Bác sĩ

/** Bỏ dấu tiếng Việt, chuyển chữ thường để so khớp tìm kiếm */
export function removeVietnameseTones(str?: string | null): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/** Chữ cái viết tắt của Bác sĩ: "M" (trong "Minh") thay vì "B" (trong "BS.") */
export function getDoctorInitial(name?: string | null): string {
  if (!name) return 'M';
  const parts = name.replace(/^(bs\.|bác sĩ|dr\.)\s+/i, '').trim().split(/\s+/);
  return parts[parts.length - 1]?.[0]?.toUpperCase() || 'M';
}
