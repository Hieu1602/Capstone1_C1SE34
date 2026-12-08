/**
 * ============================================================================
 * TỔNG QUAN FILE: archiveTimeline.ts (apps/mobile/src/features/livestream/services/archiveTimeline.ts)
 * ============================================================================
 * - Vai trò: Tập hợp các hằng số và hàm thuần (pure functions) hỗ trợ xử lý mốc thời gian
 *   cho tính năng xem lại video lưu trữ (Playback / Archive Timeline).
 * - Ai gọi / Nơi sử dụng:
 *   + Component `CameraTimeline.tsx` dùng `DAY_SECONDS`, `localDayWindow`,
 *     `secondsFromLocalMidnight` và `timeAtSeconds` để vẽ thước thời gian 24h, nạp vùng phủ bản ghi
 *     và quy đổi vị trí kéo thanh tua sang giờ cụ thể.
 *   + Các luồng phát lại theo danh sách bản ghi (`ArchivedRecording`) dùng `archiveWindow` và `nextSegment`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   Nhận đối tượng `Date`, chuỗi ngày `YYYY-MM-DD`, giờ `0..23` hoặc số giây từ nửa đêm,
 *   kiểm tra tính hợp lệ (chặn ngày sai trên lịch), rồi quy đổi sang chuỗi ISO UTC hoặc `Date` cục bộ.
 * ============================================================================
 */
import type { ArchivedRecording } from "../../../services/camera";

/**
 * Tạo khoảng thời gian ISO UTC kéo dài đúng 1 giờ từ ngày (`YYYY-MM-DD`) và giờ (`0-23`).
 *
 * @param day - Chuỗi ngày theo định dạng `YYYY-MM-DD` (ví dụ: `"2026-05-12"`).
 * @param hour - Chuỗi giờ từ `"0"` đến `"23"` (hỗ trợ 1 hoặc 2 chữ số).
 * @returns Cặp `{ start, end }` dạng chuỗi ISO 8601 cách nhau 1 tiếng (`3600000ms`).
 * @throws {Error} Khi định dạng ngày/giờ sai hoặc ngày không tồn tại trên lịch (ví dụ `"2026-02-30"`).
 */
export function archiveWindow(day: string, hour: string) {
    // Kiểm tra định dạng ngày YYYY-MM-DD và giờ 0 đến 23 để chặn đầu vào sai trước khi tạo Date
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,2}$/.test(hour) || Number(hour) > 23)
        throw new Error("Ngày hoặc giờ không hợp lệ");
    // Ghép thành chuỗi ISO địa phương (padStart đảm bảo giờ có 2 chữ số như "08")
    const start = new Date(`${day}T${hour.padStart(2, "0")}:00:00`);
    // Chặn ngày không tồn tại trên lịch như 30/02 bị JS tự tràn tháng khi khởi tạo Date
    if (Number.isNaN(start.getTime()) || start.getDate() !== Number(day.slice(8)))
        throw new Error("Ngày không hợp lệ");
    // Trả về mốc bắt đầu và mốc kết thúc sau đó 1 giờ (3.600.000 mili-giây)
    return { start: start.toISOString(), end: new Date(start.getTime() + 3600000).toISOString() };
}

/**
 * Tìm đoạn video (`kind === "segment"`) kế tiếp ngay sau bản ghi đang được chọn.
 *
 * @param items - Danh sách các bản ghi lưu trữ (có thể gồm cả video segment lẫn ảnh snapshot).
 * @param selected - ID của bản ghi đang phát hoặc đang được chọn.
 * @returns Bản ghi video segment kế tiếp, hoặc `undefined` nếu không tìm thấy ID đang chọn hay đã ở cuối danh sách.
 */
export function nextSegment(items: ArchivedRecording[], selected: string) {
    const index = items.findIndex(item => item.id === selected);
    // Nếu không thấy ID đang chọn (index < 0) trả về undefined; ngược lại chỉ duyệt phần sau để lấy segment tiếp theo
    return index < 0 ? undefined : items.slice(index + 1).find(item => item.kind === "segment");
}

/**
 * Tổng số giây trong một ngày chuẩn 24 giờ (`24 * 60 * 60 = 86400` giây),
 * dùng làm chiều dài logic của thanh thước thời gian 1 ngày trên `CameraTimeline`.
 */
export const DAY_SECONDS = 24 * 60 * 60;

/**
 * Lấy mốc bắt đầu (`00:00:00`) và kết thúc (`00:00:00` ngày kế tiếp) theo giờ địa phương dưới dạng chuỗi ISO UTC.
 *
 * @param day - Đối tượng `Date` thuộc ngày cần truy vấn dữ liệu lưu trữ.
 * @returns Cặp `{ start, end }` dùng để gọi API lấy vùng phủ bản ghi trong trọn 1 ngày địa phương.
 */
export function localDayWindow(day: Date) {
    // Khởi tạo mốc 00:00:00 của ngày được chọn theo múi giờ máy người dùng
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    // Tạo mốc 00:00:00 của ngày hôm sau làm cận trên (exclusive)
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Tính số giây đã trôi qua kể từ `00:00:00` của ngày địa phương cho một thời điểm bất kỳ.
 *
 * @param value - Thời điểm `Date` cần quy đổi sang tọa độ giây trên thanh timeline (0 đến < 86400).
 * @returns Số giây tính từ nửa đêm (có thể mang phần thập phân nếu có mili-giây).
 */
export function secondsFromLocalMidnight(value: Date) {
    const midnight = new Date(value.getFullYear(), value.getMonth(), value.getDate());
    return (value.getTime() - midnight.getTime()) / 1000;
}

/**
 * Chuyển đổi số giây tính từ `00:00:00` thành đối tượng `Date` cụ thể trong ngày địa phương.
 *
 * @param day - Ngày gốc cần gắn thời gian vào.
 * @param seconds - Số giây tính từ nửa đêm; tự động kẹp trong `[0, DAY_SECONDS - 0.001]` để không tràn sang ngày mới.
 * @returns Đối tượng `Date` tương ứng với mốc giây đã giới hạn trong ngày.
 */
export function timeAtSeconds(day: Date, seconds: number) {
    const value = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    // Giới hạn tối đa ở 86399.999s (23:59:59.999) để khi kéo hết thanh timeline không bị nhảy sang 00:00 ngày hôm sau
    value.setSeconds(Math.max(0, Math.min(DAY_SECONDS - 0.001, seconds)));
    return value;
}
