/**
 * Adapter WebRTC native; chỉ nạp module khi bắt đầu audio để vẫn xem video bằng Expo Go.
 */
import { NativeModules } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import { setAudioModeAsync } from "expo-audio";
import type { IntercomPlatform } from "./intercomSession";

/**
 * Kiểm tra xem nền tảng hiện tại có hỗ trợ WebRTC native hay không.
 * Expo Go không đóng gói react-native-webrtc nên sẽ trả về false.
 */
export function isIntercomSupported(): boolean {
    const isExpoGo =
        Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
        (Constants as any).appOwnership === "expo";
    if (isExpoGo) return false;
    return Boolean(NativeModules.WebRTCModule);
}

/**
 * Tạo adapter WebRTC cho development/native build.
 * @returns Các hàm tạo peer, xin mic và quản lý phát audio native.
 * @remarks Tác động: Nạp module native; ném lỗi hướng dẫn nếu module không có trong bản build.
 */
export function createIntercomPlatform(): IntercomPlatform {
    // Kiểm tra hỗ trợ native WebRTC và chặn sớm với thông báo rõ nếu đang chạy trên Expo Go
    if (!isIntercomSupported()) {
        throw new Error(
            "Đàm thoại cần development build có react-native-webrtc; Expo Go không hỗ trợ.",
        );
    }
    // Nạp khi người dùng gọi; Expo Go vẫn xem video được khi thiếu module native.
    let rtc: typeof import("react-native-webrtc");
    // Nạp động module react-native-webrtc và ném lỗi hướng dẫn dùng development build nếu thiếu thư viện
    try {
        rtc = require("react-native-webrtc");
    } catch {
        throw new Error(
            "Đàm thoại cần development build có react-native-webrtc; Expo Go không hỗ trợ.",
        );
    }
    // Cấu hình chế độ âm thanh ưu tiên phát ra loa ngoài và cho phép ghi âm khi đàm thoại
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
         * Tạo peer native dùng các ICE candidate trong LAN.
         * @returns RTCPeerConnection dùng chung giao diện với session.
         */
        createPeer: () => {
            routeToSpeaker();
            return new rtc.RTCPeerConnection({
                iceServers: [],
            }) as unknown as RTCPeerConnection;
        },
        /**
         * Xin microphone và lấy audio stream native, không lấy camera điện thoại.
         * @returns Promise chứa local MediaStream.
         * @remarks Tác động: Có thể hiện hộp thoại quyền và bắt đầu thu mic; session chịu trách nhiệm dừng track.
         */
        getMicrophone: async () => {
            routeToSpeaker();
            return (await rtc.mediaDevices.getUserMedia({
                audio: true,
                video: false,
            })) as unknown as MediaStream;
        },
        /**
         * Đảm bảo audio WebRTC phát ra loa ngoài (không rơi vào loa trong/earpiece).
         */
        playRemote: () => {
            routeToSpeaker();
        },
        /**
         * Giữ giao diện adapter; session tắt/bật remote track trên native.
         * @returns Không có giá trị trả về.
         */
        mutePlayback: () => {},
        /**
         * Khôi phục chế độ audio mặc định sau khi đóng phiên đàm thoại.
         */
        closePlayback: () => {
            void setAudioModeAsync({
                allowsRecording: false,
                shouldRouteThroughEarpiece: false,
            }).catch(() => {});
        },
    };
}
