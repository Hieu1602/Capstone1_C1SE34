/**
 * TỔNG QUAN FILE: criticalHr.ts (utils)
 * - Vai trò: Mô tả mức nhịp tim báo khẩn cấp từ ngưỡng an toàn và khoảng cách đang nhập trên form.
 * - Nơi sử dụng: `AlgoConfigScreen` (chủ nhà), `ThresholdsConfigModal` (bác sĩ).
 * - Trần 140 và sàn 40 khớp `critical_hr_limits` ở backend.
 */
export const formatCriticalHr = (low: string, high: string, marginLow: string, marginHigh: string): string => {
  const critLow = Math.max(40, Number(low) - Number(marginLow));
  const critHigh = Math.min(140, Number(high) + Number(marginHigh));
  return `< ${critLow} / > ${critHigh} bpm`;
};
