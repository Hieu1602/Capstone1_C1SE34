import type { HlsRecording } from "../../../services/camera";

// Các hàm tính toán vị trí phát lại trên chuỗi đoạn video HLS lưu trữ
/** Tìm đoạn video HLS và vị trí giây tương ứng với mốc thời gian mục tiêu. */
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

/** Xác định đoạn video và dấu thời gian thực tế tại một vị trí giây đang phát. */
export function recordingAtProgress(items: HlsRecording[], seconds: number) {
    let offset = 0;
    for (const [index, item] of items.entries()) {
        if (seconds < offset + item.duration || index === items.length - 1) {
            return { item, time: new Date(new Date(item.started_at).getTime() + Math.max(0, Math.min(item.duration, seconds - offset)) * 1000) };
        }
        offset += item.duration;
    }
}
