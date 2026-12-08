/**
 * Adapter WebRTC trình duyệt: xin mic và phát remote audio qua phần tử audio.
 */
import type { IntercomPlatform } from "./intercomSession";

/**
 * Kiểm tra xem nền tảng hiện tại có hỗ trợ WebRTC hay không.
 */
export function isIntercomSupported(): boolean {
    return typeof RTCPeerConnection !== "undefined";
}

/**
 * Tạo adapter web khi trình duyệt hỗ trợ WebRTC.
 * @returns Các hàm tạo peer, lấy mic và điều khiển phần tử audio.
 */
export function createIntercomPlatform(): IntercomPlatform {
    // Kiểm tra trình duyệt có hỗ trợ RTCPeerConnection trước khi khởi tạo phần tử audio và kết nối WebRTC
    if (typeof RTCPeerConnection === "undefined") {
        throw new Error("Trình duyệt không hỗ trợ WebRTC.");
    }
    const audio = document.createElement("audio");
    audio.autoplay = true;
    return {
        /**
         * Tạo peer trình duyệt cho kết nối WebRTC trong LAN.
         * @returns RTCPeerConnection mới, chưa trao đổi SDP.
         */
        createPeer: () => new RTCPeerConnection({ iceServers: [] }),
        /**
         * Lấy mic với khử vọng, giảm nhiễu và tự điều chỉnh mức thu.
         * @returns Promise chứa local MediaStream.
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
         * Gắn remote track vào phần tử audio rồi thử phát.
         * @param track - Audio track nhận từ camera.
         */
        playRemote: (track) => {
            audio.srcObject = new MediaStream([track]);
            void audio.play().catch(() => {});
        },
        /**
         * Tắt/bật tiếng của phần tử audio, thử phát lại khi bật.
         * @param muted - true để tắt tiếng, false để nghe.
         */
        mutePlayback: (muted) => {
            audio.muted = muted;
            if (!muted && audio.srcObject) void audio.play().catch(() => {});
        },
        /**
         * Điều chỉnh âm lượng phát lại của phần tử audio (0..1).
         * @param volume - Mức âm lượng chuẩn hóa từ 0 đến 1.
         */
        setPlaybackVolume: (volume) => {
            audio.volume = Math.max(0, Math.min(1, volume));
        },
        /**
         * Dừng phát và bỏ tham chiếu tới remote stream.
         */
        closePlayback: () => {
            audio.pause();
            audio.srcObject = null;
        },
    };
}
