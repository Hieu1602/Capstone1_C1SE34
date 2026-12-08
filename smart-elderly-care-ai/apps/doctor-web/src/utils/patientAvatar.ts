// Hàm tiện ích chuẩn hóa URL ảnh đại diện của bệnh nhân

/** Trả về URL đầy đủ cho ảnh đại diện (giữ nguyên http/data URI, hoặc ghép với host backend cục bộ) */
export const getPatientAvatar = (avatarUrl?: string | null) => {
  if (!avatarUrl || typeof avatarUrl !== 'string' || !avatarUrl.trim()) return null;
  const clean = avatarUrl.trim();
  if (clean.startsWith('http') || clean.startsWith('data:')) return clean;
  return `http://localhost:8000${clean.startsWith('/') ? clean : `/${clean}`}`;
};
