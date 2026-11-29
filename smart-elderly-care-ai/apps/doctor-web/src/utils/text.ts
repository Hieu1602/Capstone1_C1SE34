// src/utils/text.ts
// Tiện ích xử lý chuỗi và tìm kiếm tiếng Việt không dấu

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
