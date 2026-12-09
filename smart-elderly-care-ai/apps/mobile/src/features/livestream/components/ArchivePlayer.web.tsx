/**
 * TỔNG QUAN FILE: ArchivePlayer.web.tsx
 * - Vai trò: Phiên bản dành riêng cho nền tảng Web của `ArchivePlayer`, chuyên trách phát video lưu trữ và luồng HLS (`.m3u8`).
 * - Ai gọi / Nơi sử dụng: Do quy ước đuôi `.web.tsx` của Metro/Expo bundler, khi chạy trên trình duyệt Web các màn hình import `./ArchivePlayer` sẽ tự động nạp file này thay cho `ArchivePlayer.tsx`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận `ArchivePlayerProps` từ component cha (`uri`, `startAt`, `paused`, `hls`, `seekVersion`, các callback sự kiện).
 *   + Khi `hls === true` và trình duyệt hỗ trợ Media Source Extensions (`Hls.isSupported()`), khởi tạo `hls.js` để nạp và giải mã các đoạn `.ts`/`.m3u8`.
 *   + Nếu không phải HLS hoặc trình duyệt hỗ trợ HLS gốc (như Safari), gán trực tiếp `video.src = uri`.
 *   + Quản lý đồng bộ mốc tua (`pendingSeek`) và trạng thái phát/tạm dừng, đồng thời giới hạn tần suất báo `onProgress` mỗi 250ms.
 */
import React, { useEffect, useRef } from "react";
import Hls from "hls.js";
import type { ArchivePlayerProps } from "./ArchivePlayer";

/**
 * Component phát video lưu trữ tối ưu cho nền tảng Web (hỗ trợ HLS qua `hls.js` hoặc phát trực tiếp bằng thẻ `<video>`).
 */
export default function ArchivePlayer({ uri, startAt = 0, onEnd, onError, onProgress, paused = false, hls = false, seekVersion = 0 }: ArchivePlayerProps) {
    // Ref trỏ tới thẻ <video> HTML5 trên DOM
    const player = useRef<HTMLVideoElement>(null);
    // Giữ bản mới nhất của callback/props nhằm tránh stale closure trong listener của hls.js và <video>
    const latest = useRef({ onError, startAt, paused });
    // Đánh dấu nguồn hiện tại đang dùng hls.js hay gán src trực tiếp
    const usingHlsJs = useRef(false);
    // Lưu URI đã tải xong metadata thành công để cho phép tua ngay
    const loadedUri = useRef("");
    // Mốc thời gian gửi onProgress gần nhất (ms) để throttle 250ms
    const lastProgressAt = useRef(0);
    // Mốc thời gian đang chờ tua xong (dùng để lọc bớt timeupdate sai lệch trong lúc đang seek)
    const pendingSeek = useRef<number | null>(startAt > 0 ? startAt : null);
    latest.current = { onError, startAt, paused };
    // Khởi tạo hls.js hoặc gắn trực tiếp nguồn video khi URI đổi và dọn dẹp luồng lúc unmount.
    useEffect(() => {
        const video = player.current!;
        let stream: any | undefined;
        loadedUri.current = "";
        pendingSeek.current = latest.current.startAt > 0 ? latest.current.startAt : null;
        // Rẽ nhánh 1: Luồng HLS trên trình duyệt hỗ trợ MSE -> dùng thư viện hls.js
        if (hls && Hls.isSupported()) {
            usingHlsJs.current = true;
            stream = new Hls({
                enableWorker: true,
                lowLatencyMode: false,
                backBufferLength: 15,
                maxBufferLength: 10,
                maxMaxBufferLength: 20,
                maxBufferHole: 0.5,
                highBufferWatchdogPeriod: 2,
                nudgeMaxRetry: 5,
                startPosition: latest.current.startAt,
            });
            stream.on(Hls.Events.ERROR, (_: any, data: any) => { if (data.fatal) latest.current.onError(); });
            stream.loadSource(uri);
            stream.attachMedia(video);
        // Rẽ nhánh 2: Video thường (MP4) hoặc trình duyệt hỗ trợ phát HLS tự nhiên (Safari)
        } else if (!hls || video.canPlayType("application/vnd.apple.mpegurl")) {
            usingHlsJs.current = false;
            video.src = uri;
        // Rẽ nhánh 3: Trình duyệt không hỗ trợ cả hls.js lẫn HLS gốc -> báo lỗi ra component cha
        } else {
            usingHlsJs.current = false;
            latest.current.onError();
        }
        // Hàm dọn dẹp: hủy instance hls.js, dừng phát và xả bộ đệm video khi đổi nguồn hoặc unmount
        return () => {
            stream?.destroy();
            video.pause();
            video.removeAttribute("src");
            video.load();
        };
    }, [uri, hls]);
    // Đồng bộ tua video HTML ngay khi startAt hoặc seekVersion đổi nếu metadata đã sẵn sàng trên web.
    useEffect(() => {
        const video = player.current;
        pendingSeek.current = startAt;
        if (video && video.readyState > 0 && loadedUri.current === uri && Math.abs(video.currentTime - startAt) > 0.35) {
            video.currentTime = startAt;
        } else if (video && video.readyState > 0 && Math.abs(video.currentTime - startAt) <= 0.35) {
            pendingSeek.current = null;
        }
    }, [startAt, seekVersion]);
    // Đồng bộ trạng thái phát hoặc tạm dừng của thẻ video trên web theo biến paused truyền vào.
    useEffect(() => {
        if (paused) player.current?.pause();
        else void player.current?.play().catch(() => {});
    }, [paused]);
    // Render thẻ <video> HTML5 chuẩn tỷ lệ 16:9 kèm các handler đồng bộ seek và tiến trình phát
    return <video ref={player} controls autoPlay={!paused} playsInline preload="auto" onEnded={onEnd} onError={onError}
        onLoadedMetadata={() => {
            if (!player.current) return;
            loadedUri.current = uri;
            // Nếu không dùng hls.js (đã có startPosition riêng) thì tự tua tới startAt khi metadata vừa sẵn sàng
            if (!usingHlsJs.current && latest.current.startAt > 0 && Math.abs(player.current.currentTime - latest.current.startAt) > 0.35) {
                pendingSeek.current = latest.current.startAt;
                player.current.currentTime = latest.current.startAt;
            } else {
                pendingSeek.current = null;
            }
            if (!latest.current.paused) void player.current.play().catch(() => {});
        }}
        onSeeked={() => {
            pendingSeek.current = null;
            if (!latest.current.paused) void player.current?.play().catch(() => {});
        }}
        onTimeUpdate={() => {
            const v = player.current;
            if (!v || v.seeking) return;
            // Bỏ qua các giá trị currentTime cũ khi trình phát đang trong quá trình nhảy tới mốc pendingSeek
            if (pendingSeek.current !== null) {
                if (Math.abs(v.currentTime - pendingSeek.current) > 1.5) return;
                pendingSeek.current = null;
            }
            // Giới hạn gọi onProgress tối đa 4 lần/giây (mỗi 250ms) để giảm số lần render ở màn hình cha
            const now = Date.now();
            if (now - lastProgressAt.current >= 250) {
                lastProgressAt.current = now;
                onProgress?.(v.currentTime ?? 0);
            }
        }}
        style={{ display: "block", width: "100%", aspectRatio: "16 / 9", backgroundColor: "black" }} />;
}
