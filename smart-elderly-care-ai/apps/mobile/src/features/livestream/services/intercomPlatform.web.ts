/**
 * ============================================================================
 * TỔNG QUAN FILE: intercomPlatform.web.ts (apps/mobile/src/features/livestream/services/intercomPlatform.web.ts)
 * ============================================================================
 * - Vai trò: Adapter WebRTC dành riêng cho nền tảng trình duyệt Web, triển khai interface
 *   `IntercomPlatform` bằng Web API (`RTCPeerConnection`, `navigator.mediaDevices`, HTML `<audio>`).
 * - Ai gọi / Nơi sử dụng:
 *   Hook `useCameraIntercom.ts` gọi `isIntercomSupported()` và `createIntercomPlatform()`
 *   (khi chạy bản Web, Metro/Webpack tự nạp file `.web.ts` này thay vì `intercomPlatform.ts`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   Tạo sẵn một thẻ `<audio autoplay>` để phát luồng tiếng nhận từ camera; cung cấp hàm tạo peer LAN,
 *   hàm xin mic có bật khử vọng/lọc nhiễu/tự động cân bằng mức thu (chỉ hoạt động trên HTTPS hoặc localhost),
 *   cùng các hàm tắt tiếng, chỉnh âm lượng (0..1) và dọn tài nguyên phát khi kết thúc phiên.
 * ============================================================================
 */
import type { IntercomPlatform } from "./intercomSession";

/**
 * Kiểm tra trình duyệt hiện tại có hỗ trợ API `RTCPeerConnection` (WebRTC) hay không.
 *
 * @returns `true` nếu trình duyệt có `RTCPeerConnection`, ngược lại `false`.
 */
export function isIntercomSupported(): boolean {
    return typeof RTCPeerConnection !== "undefined";
}

/**
 * Tạo adapter WebRTC dành cho trình duyệt Web để `IntercomSession` điều khiển kết nối và phát tiếng.
 *
 * @returns Đối tượng `IntercomPlatform` quản lý peer, microphone và thẻ `<audio>` phát remote track.
 * @throws {Error} Nếu trình duyệt không hỗ trợ WebRTC (`RTCPeerConnection` bị thiếu).
 */
export function createIntercomPlatform(): IntercomPlatform {
    // Kiểm tra trình duyệt có hỗ trợ RTCPeerConnection trước khi khởi tạo phần tử audio và kết nối WebRTC
    if (typeof RTCPeerConnection === "undefined") {
        throw new Error("Trình duyệt không hỗ trợ WebRTC.");
    }
    // Tạo phần tử <audio> trong bộ nhớ (không cần gắn vào DOM) để phát luồng tiếng nhận từ camera
    const audio = document.createElement("audio");
    audio.autoplay = true;
    return {
        /**
         * Tạo `RTCPeerConnection` trình duyệt dùng kết nối trực tiếp trong mạng LAN (`iceServers: []`).
         * @returns `RTCPeerConnection` mới, chưa trao đổi SDP.
         */
        createPeer: () => new RTCPeerConnection({ iceServers: [] }),
        /**
         * Xin quyền truy cập microphone của trình duyệt với các bộ lọc khử vọng, giảm nhiễu và cân bằng âm lượng.
         * @returns Promise chứa local `MediaStream` (chỉ có audio track).
         * @throws {Error} Nếu trình duyệt chặn `navigator.mediaDevices.getUserMedia` (thường do mở qua HTTP không phải localhost).
         */
        getMicrophone: () => {
            // Kiểm tra quyền truy cập mediaDevices và báo yêu cầu HTTPS hoặc localhost nếu trình duyệt chặn mic
            if (!navigator?.mediaDevices?.getUserMedia) {
                throw new Error(
                    "Trình duyệt cần HTTPS hoặc localhost để cấp quyền microphone.",
                );
            }
            return navigator.mediaDevices.getUserMedia({
                video: false,
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                },
            });
        },
        /**
         * Gắn remote audio track nhận được từ camera vào phần tử `<audio>` rồi kích hoạt phát.
         * @param track - `MediaStreamTrack` âm thanh nhận từ camera qua WebRTC.
         */
        playRemote: (track) => {
            audio.srcObject = new MediaStream([track]);
            // Nuốt lỗi promise nếu trình duyệt tạm chặn autoplay trước khi có tương tác người dùng
            void audio.play().catch(() => {});
        },
        /**
         * Tắt hoặc bật tiếng của phần tử `<audio>`; khi bật lại sẽ thử gọi `play()` phòng trường hợp trình duyệt vừa tạm dừng.
         * @param muted - `true` để tắt tiếng, `false` để nghe âm thanh camera.
         */
        mutePlayback: (muted) => {
            audio.muted = muted;
            if (!muted && audio.srcObject) void audio.play().catch(() => {});
        },
        /**
         * Điều chỉnh âm lượng phát lại của phần tử `<audio>` (chuẩn hóa trong khoảng `0..1`).
         * @param volume - Mức âm lượng chuẩn hóa từ `0` (im lặng) đến `1` (tối đa).
         */
        setPlaybackVolume: (volume) => {
            // Kẹp giá trị về [0, 1] vì thuộc tính HTMLAudioElement.volume sẽ ném RangeError nếu vượt biên
            audio.volume = Math.max(0, Math.min(1, volume));
        },
        /**
         * Dừng phát audio và xóa tham chiếu tới remote `MediaStream` để trình duyệt giải phóng bộ nhớ.
         */
        closePlayback: () => {
            audio.pause();
            audio.srcObject = null;
        },
    };
}
