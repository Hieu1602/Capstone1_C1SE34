/**
 * TỔNG QUAN FILE: archivePlayback.ts (apps/mobile/src/features/livestream/services/archivePlayback.ts)
 * - Vai trò: Chứa 2 hàm tiện ích quy đổi giữa "mốc thời gian thực trong ngày" và "vị trí giây trên dãy video HLS lưu trữ 24 giờ".
 * - Nơi sử dụng: Trình phát lại lịch sử camera (`ArchivePlayer`) trên ứng dụng di động `apps/mobile`.
 * - Luồng dữ liệu: Duyệt danh sách các đoạn ghi `items` (`HlsRecording[]`) cộng dồn `duration` -> ánh xạ 2 chiều `Date <-> seconds`.
 */
import type { HlsRecording } from "../../../services/camera";

/**
 * Tìm đoạn video HLS và vị trí giây tương ứng với mốc thời gian thực `target`.
 *
 * @param items Danh sách các đoạn ghi hình HLS đã sắp xếp theo thời gian bắt đầu.
 * @param target Mốc thời gian thực cần tua tới.
 * @returns Object `{ item, seconds }` nếu tìm thấy đoạn video phủ qua mốc `target`, ngược lại `undefined`.
 */
export function playbackPosition(items: HlsRecording[], target: Date) {
    let offset = 0;
    for (const item of items) {
        const start = new Date(item.started_at).getTime();
        if (target.getTime() < start + item.duration * 1000) {
            return { item, seconds: offset + Math.max(0, (target.getTime() - start) / 1000) };
        }
        offset += item.duration;
    }
}

/**
 * Xác định đoạn video HLS và dấu thời gian thực tế (`Date`) tại vị trí giây `seconds` đang phát.
 *
 * @param items Danh sách các đoạn ghi hình HLS nối tiếp nhau.
 * @param seconds Tổng số giây tính từ đầu chuỗi phát.
 * @returns Object `{ item, time }` cho biết đang phát ở đoạn nào và tương ứng mấy giờ thực tế.
 */
export function recordingAtProgress(items: HlsRecording[], seconds: number) {
    let offset = 0;
    for (const [index, item] of items.entries()) {
        if (seconds < offset + item.duration || index === items.length - 1) {
            return { item, time: new Date(new Date(item.started_at).getTime() + Math.max(0, Math.min(item.duration, seconds - offset)) * 1000) };
        }
        offset += item.duration;
    }
}
