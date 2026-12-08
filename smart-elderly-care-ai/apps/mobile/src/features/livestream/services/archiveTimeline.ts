// Module cung cấp các hàm tính khung giờ ISO và điều hướng đoạn video trên dòng thời gian lưu trữ
import type { ArchivedRecording } from "../../../services/camera";

// Các hàm tính toán khung thời gian và mốc giây trên dòng thời gian video lưu trữ
/** Tạo khoảng thời gian ISO 1 giờ từ ngày (YYYY-MM-DD) và giờ (0-23). */
export function archiveWindow(day: string, hour: string) {
    // Kiểm tra định dạng ngày YYYY-MM-DD và giờ 0 đến 23 để chặn đầu vào sai trước khi tạo Date
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,2}$/.test(hour) || Number(hour) > 23)
        throw new Error("Ngày hoặc giờ không hợp lệ");
    const start = new Date(`${day}T${hour.padStart(2, "0")}:00:00`);
    // Chặn ngày không tồn tại trên lịch như 30/02 bị JS tự tràn tháng khi khởi tạo Date
    if (Number.isNaN(start.getTime()) || start.getDate() !== Number(day.slice(8)))
        throw new Error("Ngày không hợp lệ");
    return { start: start.toISOString(), end: new Date(start.getTime() + 3600000).toISOString() };
}

/** Tìm đoạn video (segment) kế tiếp sau đoạn đang được chọn. */
export function nextSegment(items: ArchivedRecording[], selected: string) {
    const index = items.findIndex(item => item.id === selected);
    return index < 0 ? undefined : items.slice(index + 1).find(item => item.kind === "segment");
}

/** Tổng số giây trong một ngày (24 giờ). */
export const DAY_SECONDS = 24 * 60 * 60;

/** Lấy mốc bắt đầu và kết thúc (theo giờ địa phương) của một ngày dưới dạng chuỗi ISO. */
export function localDayWindow(day: Date) {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start: start.toISOString(), end: end.toISOString() };
}

/** Tính số giây đã trôi qua kể từ 00:00:00 của ngày địa phương. */
export function secondsFromLocalMidnight(value: Date) {
    const midnight = new Date(value.getFullYear(), value.getMonth(), value.getDate());
    return (value.getTime() - midnight.getTime()) / 1000;
}

/** Chuyển số giây tính từ 00:00 thành đối tượng Date cụ thể trong ngày. */
export function timeAtSeconds(day: Date, seconds: number) {
    const value = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    value.setSeconds(Math.max(0, Math.min(DAY_SECONDS - 0.001, seconds)));
    return value;
}
