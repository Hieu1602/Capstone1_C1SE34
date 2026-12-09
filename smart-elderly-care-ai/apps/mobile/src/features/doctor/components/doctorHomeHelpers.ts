/**
 * TỔNG QUAN FILE:
 * Bộ hàm tiện ích hỗ trợ Trang chủ Bác sĩ: bọc timeout API (`withTimeout`), kiểm tra bệnh nhân
 * trực tuyến (`isPatientOnline`), định dạng giờ/địa chỉ và tính điểm an toàn sức khỏe (`getSafetyScore`).
 */
// Tập hợp hàm tiện ích cho trang chủ bác sĩ gồm timeout API, kiểm tra trực tuyến và tính điểm an toàn.
import { PatientCardData } from './types';

// Các hàm tiện ích hỗ trợ màn hình chính của bác sĩ
const STALE_THRESHOLD_MS = 45 * 1000;

/** Bọc promise với thời gian chờ tối đa (mặc định 5 giây) để tránh treo API. */
export const withTimeout = <T,>(promise: Promise<T>, ms = 5000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('API Timeout')), ms)),
  ]);

/** Kiểm tra bệnh nhân có đang trực tuyến hay không dựa trên cờ is_online và ngưỡng dữ liệu cũ. */
export const isPatientOnline = (p: PatientCardData | null | undefined, nowMs: number): boolean => {
  if (!p) return false;
  if (p.is_online === false) return false;
  const tsRaw = (p as any).last_updated || (p as any).recorded_at || (p as any).last_seen;
  if (tsRaw) {
    const ts = new Date(tsRaw).getTime();
    if (!isNaN(ts) && nowMs - ts > STALE_THRESHOLD_MS) return false;
  }
  return Boolean(p.is_online);
};

/** Định dạng giờ hẹn khám theo chuẩn HH:mm (24h). */
export const formatAptTime = (dateStr?: string) => {
  if (!dateStr) return '--:--';
  // Bắt lỗi phân tích chuỗi ngày hẹn không hợp lệ khi định dạng giờ khám và trả về chuỗi dự phòng.
  try {
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? '--:--' : d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '--:--';
  }
};

/** Lấy chữ cái đầu tên bệnh nhân (bỏ qua danh xưng cụ, bác, ông, bà). */
export const getPatientInitial = (name: string) => {
  if (!name) return 'B';
  const parts = name.replace(/^(cụ|bác|ông|bà)\s+/i, '').trim().split(/\s+/);
  return parts[parts.length - 1]?.[0]?.toUpperCase() || 'B';
};

/** Lấy địa chỉ hiển thị của bệnh nhân với giá trị dự phòng hợp lý. */
export const getPatientAddress = (p: PatientCardData) =>
  p.house_address?.trim() || (p.house_name?.trim() && p.house_name !== 'Nhà của tôi' ? p.house_name.trim() : 'Nhà riêng bệnh nhân');

/** Tính điểm an toàn sức khỏe (0-100) từ nhịp tim, SpO2, nhiệt độ da và trạng thái cảnh báo. */
export const getSafetyScore = (p: PatientCardData | null, activeOnline = true): string | number => {
  if (!p || !activeOnline || (p.heart_rate == null && p.spo2 == null)) return '--';
  let score = 100;
  if (p.heart_rate != null) {
    if (p.heart_rate < 50 || p.heart_rate > 120) score -= 35;
    else if (p.heart_rate < 55 || p.heart_rate > 100) score -= 15;
    else if (p.heart_rate < 60 || p.heart_rate > 95) score -= 5;
  }
  if (p.spo2 != null) {
    if (p.spo2 < 90) score -= 40;
    else if (p.spo2 < 95) score -= 20;
    else if (p.spo2 < 97) score -= 5;
  }
  if (p.skin_temp_max != null) {
    if (p.skin_temp_max >= 38.0 || p.skin_temp_max <= 35.0) score -= 20;
    else if (p.skin_temp_max >= 37.5) score -= 8;
  }
  // Giới hạn trần điểm an toàn tối đa 48 với trạng thái DANGER, 74 với WARNING và kẹp trong khoảng 0-100.
  if (p.health_status === 'DANGER') score = Math.min(score, 48);
  else if (p.health_status === 'WARNING') score = Math.min(score, 74);
  return Math.max(0, Math.min(100, score));
};
