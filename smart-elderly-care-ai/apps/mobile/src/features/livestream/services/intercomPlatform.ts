/**
 * ============================================================================
 * TỔNG QUAN FILE: intercomPlatform.ts (apps/mobile/src/features/livestream/services/intercomPlatform.ts)
 * ============================================================================
 * - Vai trò: Adapter WebRTC dành riêng cho nền tảng di động Native (Android / iOS),
 *   triển khai interface `IntercomPlatform` để kết nối microphone và phát âm thanh từ camera.
 * - Ai gọi / Nơi sử dụng:
 *   Hook `useCameraIntercom.ts` gọi `isIntercomSupported()` để kiểm tra khả năng đàm thoại của bản build
 *   và gọi `createIntercomPlatform()` để truyền adapter vào `IntercomSession`.
 *   (Trên nền tảng Web, bundler sẽ tự thay thế bằng file `intercomPlatform.web.ts`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Kiểm tra xem ứng dụng có đang chạy trong Expo Go hay không (Expo Go thiếu module native `react-native-webrtc`).
 *   + Chỉ `require("react-native-webrtc")` khi người dùng thực sự bấm nghe/nói (nạp lười),
 *     nhờ vậy màn hình xem video trực tiếp vẫn hoạt động bình thường trên Expo Go mà không bị crash.
 *   + Sử dụng `setAudioModeAsync` của `expo-audio` để ép âm thanh phát ra loa ngoài thay vì loa trong (earpiece),
 *     và khôi phục cấu hình audio khi đóng phiên.
 * ============================================================================
 */
import { NativeModules } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import { setAudioModeAsync } from "expo-audio";
import type { IntercomPlatform } from "./intercomSession";

/**
 * Kiểm tra xem bản build Native hiện tại có hỗ trợ đàm thoại WebRTC hay không.
 *
 * @returns `true` nếu đang chạy ở development/production build có `NativeModules.WebRTCModule`;
 *          `false` nếu đang chạy trên Expo Go hoặc thiếu module WebRTC native.
 */
export function isIntercomSupported(): boolean {
    // Expo Go (StoreClient / appOwnership === "expo") không đóng gói sẵn thư viện native react-native-webrtc
    const isExpoGo =
        Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
        (Constants as any).appOwnership === "expo";
    if (isExpoGo) return false;
    // Chỉ hỗ trợ khi native bridge đã đăng ký WebRTCModule
    return Boolean(NativeModules.WebRTCModule);
}

/**
 * Tạo adapter WebRTC cho bản build Native / Development Build để truyền vào `IntercomSession`.
 *
 * @returns Đối tượng tuân theo interface `IntercomPlatform` gồm các hàm tạo peer, xin mic và điều khiển phát audio.
 * @throws {Error} Nếu đang chạy trên Expo Go hoặc bản build không tích hợp `react-native-webrtc`.
 * @remarks Tác động: Nạp module native khi gọi; cấu hình lại chế độ âm thanh iOS/Android qua `expo-audio`.
 */
export function createIntercomPlatform(): IntercomPlatform {
    // Kiểm tra hỗ trợ native WebRTC và chặn sớm với thông báo rõ nếu đang chạy trên Expo Go
    if (!isIntercomSupported()) {
        throw new Error(
            "Đàm thoại cần development build có react-native-webrtc; Expo Go không hỗ trợ.",
        );
    }
    // Nạp lười (lazy require) khi người dùng gọi; nhờ vậy Expo Go vẫn xem video được khi thiếu module native.
    let rtc: typeof import("react-native-webrtc");
    // Nạp động module react-native-webrtc và ném lỗi hướng dẫn dùng development build nếu thiếu thư viện
    try {
        rtc = require("react-native-webrtc");
    } catch {
        throw new Error(
            "Đàm thoại cần development build có react-native-webrtc; Expo Go không hỗ trợ.",
        );
    }
    /**
     * Cấu hình hệ thống audio của điện thoại ưu tiên phát ra loa ngoài,
     * cho phép phát kể cả khi iPhone gạt nút im lặng và cho phép thu âm từ microphone.
     */
    const routeToSpeaker = () => {
        void setAudioModeAsync({
            playsInSilentMode: true,
            allowsRecording: true,
            shouldRouteThroughEarpiece: false,
            interruptionMode: "doNotMix",
        }).catch(() => {});
    };

    return {
        /**
         * Tạo peer WebRTC native mới (dùng `iceServers: []` cho kết nối mạng LAN trực tiếp với camera/go2rtc).
         * @returns `RTCPeerConnection` chuẩn hóa kiểu dùng chung với `IntercomSession`.
         */
        createPeer: () => {
            routeToSpeaker();
            return new rtc.RTCPeerConnection({
                iceServers: [],
            }) as unknown as RTCPeerConnection;
        },
        /**
         * Xin quyền microphone và thu luồng audio native (chỉ thu âm, tắt video từ camera điện thoại).
         * @returns Promise chứa local `MediaStream`; `IntercomSession` sẽ dừng toàn bộ track khi đóng.
         * @remarks Tác động: Có thể bật hộp thoại xin quyền microphone của hệ điều hành ở lần gọi đầu tiên.
         */
        getMicrophone: async () => {
            routeToSpeaker();
            return (await rtc.mediaDevices.getUserMedia({
                audio: true,
                video: false,
            })) as unknown as MediaStream;
        },
        /**
         * Đảm bảo audio WebRTC nhận từ camera phát ra loa ngoài (tránh bị hệ điều hành đẩy vào loa thoại).
         */
        playRemote: () => {
            routeToSpeaker();
        },
        /**
         * Giữ đủ phương thức theo interface `IntercomPlatform`;
         * trên Native việc tắt/bật loa được `IntercomSession` điều khiển trực tiếp qua `track.enabled`.
         * @returns Không có giá trị trả về.
         */
        mutePlayback: () => {},
        /**
         * Khôi phục chế độ audio mặc định (tắt cờ `allowsRecording`) sau khi kết thúc phiên đàm thoại.
         */
        closePlayback: () => {
            void setAudioModeAsync({
                allowsRecording: false,
                shouldRouteThroughEarpiece: false,
            }).catch(() => {});
        },
    };
}
