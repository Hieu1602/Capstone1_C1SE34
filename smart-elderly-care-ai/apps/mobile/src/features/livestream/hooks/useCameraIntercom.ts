/**
 * ============================================================================
 * TỔNG QUAN FILE: useCameraIntercom.ts (apps/mobile/src/features/livestream/hooks/)
 * ============================================================================
 * - Vai trò: Custom hook điều phối toàn bộ luồng âm thanh WebRTC với camera qua backend/go2rtc,
 *   bao gồm 3 chế độ: chỉ nghe loa camera (`listen`), nhấn giữ để nói PTT (`ptt`) và
 *   đàm thoại 2 chiều liên tục (`call`). Riêng `ptt` không dùng WebRTC: thu âm khi giữ, thả ra mới
 *   gửi đi lọc nhiễu + phát loa + chuyển thành chữ, nên mic không thu lại tiếng loa camera gây hú.
 * - Ai gọi / Nơi sử dụng:
 *   + `CameraDetailScreen.tsx`: gọi `useCameraIntercom(connection, selectedCameraId)` rồi
 *     truyền xuống `CameraViewer`, `CameraControlPanel` và `QuickActionBar`.
 *   + `CameraControlPanel.tsx`: import kiểu `CameraIntercom`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Khi màn hình đang hoạt động, camera đã xác nhận tắt chế độ riêng tư (`privacy === false`)
 *     và môi trường hỗ trợ WebRTC native (`isIntercomSupported()`), hook tự mở phiên `"listen"`.
 *   + Hàm `begin(nextMode)` dọn phiên cũ, kiểm tra điều kiện sẵn sàng & quyền `can_control`,
 *     tạo `IntercomSession` mới, trao đổi SDP offer/answer qua `cameraApi.intercomOffer`,
 *     rồi bật/tắt mic, loa và đặt âm lượng theo chế độ.
 *   + Tự động gọi `stop()` ngay lập tức khi bật chế độ riêng tư, mất quyền điều khiển,
 *     đổi sang camera khác hoặc rời màn hình.
 * ============================================================================
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import {
    RecordingPresets,
    requestRecordingPermissionsAsync,
    setAudioModeAsync,
    useAudioRecorder,
} from "expo-audio";
import axios from "axios";
import { cameraApi } from "../../../services/camera";
import { useCameraConnection } from "./useCameraConnection";
import { createIntercomPlatform, isIntercomSupported } from "../services/intercomPlatform";
import { IntercomSession, IntercomState } from "../services/intercomSession";

/** Các chế độ hoạt động của phiên âm thanh intercom: chỉ nghe, nhấn giữ nói (PTT) hoặc gọi 2 chiều. */
type Mode = "listen" | "ptt" | "call";

/** Thời gian giữ ấm phiên nghe (`listen`) sau khi rời màn hình để vào lại không cần bắt tay WebRTC lại. */
const LISTEN_PARK_TTL_MS = 60000;

/** Thời lượng tối đa một lượt nói; khớp giới hạn 30 giây phía server. */
const MAX_TALK_MS = 30000;
/** Chạm ngắn hơn mức này coi là bấm nhầm, không gửi. */
const MIN_TALK_MS = 500;

/** Thu mono 16kHz đủ cho giọng nói; nguồn `voice_communication` bật khử vọng/nhiễu sẵn có của Android. */
const TALK_RECORDING = {
    ...RecordingPresets.HIGH_QUALITY,
    sampleRate: 16000,
    numberOfChannels: 1,
    bitRate: 48000,
    android: {
        ...RecordingPresets.HIGH_QUALITY.android,
        audioSource: "voice_communication" as const,
    },
};

/** Một lượt giữ để nói: `startedAt` là 0 khi còn chờ quyền/chuẩn bị mic. */
interface TalkTurn {
    released: boolean;
    startedAt: number;
    timer?: ReturnType<typeof setTimeout>;
}

interface ParkedListenSession {
    session: IntercomSession;
    state: IntercomState;
    timer: ReturnType<typeof setTimeout>;
}

const parkedListenSessions = new Map<string, ParkedListenSession>();

function closeParkedListen(cameraId?: string) {
    if (!cameraId) return;
    const parked = parkedListenSessions.get(cameraId);
    if (!parked) return;
    clearTimeout(parked.timer);
    parkedListenSessions.delete(cameraId);
    parked.session.close();
}

/**
 * Quản lý một phiên audio WebRTC gắn với camera đang được xem.
 * @param connection - Trạng thái kết nối camera, quyền điều khiển và vòng đời màn hình.
 * @param selectedCameraId - ID camera đang được chọn trên UI để tránh đàm thoại nhầm camera.
 * @returns Trạng thái kết nối audio, chế độ hiện tại, lỗi, mức âm lượng và các callback điều khiển.
 * @remarks Tác động: Xin quyền micro khi nói/gọi, trao đổi SDP với backend và tự ngắt khi rời màn hình/đổi camera/bật riêng tư.
 */
export function useCameraIntercom(
    connection: ReturnType<typeof useCameraConnection>,
    selectedCameraId?: string,
) {
    // Trạng thái signaling/kết nối audio dùng để hiển thị trong panel và thanh phản hồi.
    const [state, setState] = useState<IntercomState>("idle");
    // Phân biệt nghe (listen), nhấn giữ nói (ptt) và gọi thoại 2 chiều (call) của phiên hiện tại.
    const [mode, setMode] = useState<Mode | null>(null);
    // Lỗi quyền mic, môi trường (Expo Go) hoặc lỗi signaling để người dùng biết vì sao audio chưa mở.
    const [error, setError] = useState("");
    // Ý định truyền mic của UI; session chỉ bật track thực tế sau khi kết nối thành công.
    const [micEnabled, setMicEnabled] = useState(false);
    // Ý định nghe remote audio từ camera, đồng bộ với track và adapter phát.
    const [speakerEnabled, setSpeakerEnabled] = useState(false);
    // Âm lượng phát lại luồng âm thanh camera trên thiết bị hiện tại (0..100%).
    const [speakerVolume, setSpeakerVolumeState] = useState(80);
    // Ref giữ mức âm lượng mới nhất để áp dụng ngay khi khởi tạo IntercomSession mới.
    const speakerVolumeRef = useRef(80);
    // Ref giữ phiên IntercomSession sở hữu peer connection, track và request cần hủy khi dừng.
    const session = useRef<IntercomSession | null>(null);
    // Chế độ cập nhật đồng bộ qua ref để nhả nút PTT không phụ thuộc vào chu kỳ render tiếp theo.
    const modeRef = useRef<Mode | null>(null);
    const stateRef = useRef<IntercomState>("idle");
    stateRef.current = state;
    // Lời vừa nói đã chuyển thành chữ và tiến trình của lượt "giữ để nói" gần nhất.
    const [transcript, setTranscript] = useState("");
    const [talkStatus, setTalkStatus] = useState("");
    const recorder = useAudioRecorder(TALK_RECORDING);
    const talkRef = useRef<TalkTurn | null>(null);
    // Số thứ tự lượt nói, để kết quả về muộn của lượt cũ không ghi đè lượt mới.
    const talkSeq = useRef(0);
    const privacyRef = useRef<boolean | null>(connection.privacy);
    privacyRef.current = connection.privacy;
    // Ưu tiên ID camera đã xác thực từ status, fallback sang selectedCameraId đang chọn.
    const cameraId = connection.status?.id || selectedCameraId;
    // Chỉ cho phép mở audio khi màn hình đang active và camera đã xác nhận tắt riêng tư (`false`, không phải `null`).
    const available =
        connection.active &&
        // `null` nghĩa là chưa đọc xong trạng thái riêng tư; không gửi SDP offer trước khi xác nhận đã tắt riêng tư.
        connection.privacy === false;

    /**
     * Dừng phiên hiện tại và đưa trạng thái mic/loa về nghỉ.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Đóng peer, hủy request và giải phóng microphone qua session.
     */
    const stop = useCallback(() => {
        const talk = talkRef.current;
        if (talk) {
            // Rời màn hình/đổi camera/bật riêng tư khi đang nói: bỏ bản thu, không gửi.
            talk.released = true;
            talkRef.current = null;
            clearTimeout(talk.timer);
            setTalkStatus("");
            if (talk.startedAt) void recorder.stop().catch(() => {}).then(leaveRecordingMode);
        }
        const previous = session.current;
        session.current = null;
        previous?.close();
        modeRef.current = null;
        stateRef.current = "idle";
        setState("idle");
        setMode(null);
        setMicEnabled(false);
        setSpeakerEnabled(false);
    }, [recorder]);

    const bindSessionCallbacks = useCallback((target: IntercomSession) => {
        target.setOnState?.((nextState, failure) => {
            if (session.current !== target) {
                if (nextState === "error") closeParkedListen(cameraId);
                return;
            }
            stateRef.current = nextState;
            setState(nextState);
            if (nextState === "error") {
                session.current = null;
                modeRef.current = null;
                setMode(null);
                setMicEnabled(false);
                setSpeakerEnabled(false);
                setError(intercomError(failure));
            }
        });
    }, [cameraId]);

    /**
     * Thay phiên audio hiện tại sau khi kiểm tra camera và quyền truyền mic.
     * @param nextMode - listen chỉ nghe, ptt giữ để nói, call đàm thoại liên tục.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Tạo adapter/session, gọi signaling và cập nhật state; lỗi được giữ để UI hiển thị.
     */
    const begin = useCallback(
        (nextMode: Mode) => {
            closeParkedListen(cameraId);
            stop();
            setError("");
            // Chặn khởi tạo đàm thoại khi camera chưa sẵn sàng hoặc đang bật chế độ riêng tư
            if (!available || !cameraId) {
                setState("error");
                setError("Camera chưa sẵn sàng hoặc đang bật chế độ riêng tư.");
                return;
            }
            // Chặn truyền micro nếu người dùng không có quyền điều khiển thiết bị trên camera hiện tại
            if (nextMode !== "listen" && !connection.status?.can_control) {
                setState("error");
                setError("Bạn cần quyền quản lý thiết bị để đàm thoại.");
                return;
            }
            // Chặn mở âm thanh nếu đang chạy trên Expo Go (thiếu native WebRTC).
            if (!isIntercomSupported()) {
                setState("error");
                const msg = "Âm thanh camera & đàm thoại cần bản Development Build có WebRTC native. Expo Go không hỗ trợ.";
                setError(msg);
                Alert.alert(
                    "Chưa hỗ trợ trên Expo Go",
                    "Tính năng âm thanh & đàm thoại 2 chiều sử dụng WebRTC native, chỉ hoạt động khi cài đặt bản APK / Development Build. Trên Expo Go chỉ hỗ trợ xem hình ảnh trực tiếp.",
                    [{ text: "Đã hiểu" }]
                );
                return;
            }
            // Khởi tạo phiên WebRTC intercom, trao đổi SDP với backend và bắt lỗi quyền mic hoặc signaling.
            try {
                const platform = createIntercomPlatform();
                const next = new IntercomSession({
                    mode: nextMode === "listen" ? "listen" : "talk",
                    platform,
                    /**
                     * Gửi SDP offer audio tới backend để nhận SDP answer từ go2rtc.
                     * @param sdp - Chuỗi SDP offer đã gom đủ ICE candidate.
                     * @param signal - AbortSignal hủy request nếu người dùng dừng phiên giữa chừng.
                     * @returns Promise chứa chuỗi SDP answer trả về.
                     * @remarks Tác động: Gọi API intercom có JWT; không gửi credential Tapo từ app.
                     */
                    exchange: async (sdp, signal) =>
                        (
                            await cameraApi.intercomOffer(
                                cameraId,
                                nextMode === "listen" ? "listen" : "talk",
                                sdp,
                                signal,
                            )
                        ).data.sdp,
                    /**
                     * Nhận sự kiện đổi trạng thái từ session còn hiệu lực và cập nhật giao diện.
                     * @param nextState - Trạng thái kết nối audio mới.
                     * @param failure - Nguyên nhân thất bại nếu `nextState === "error"`.
                     * @remarks Tác động: Bỏ qua callback từ phiên đã bị thay thế; reset mic/loa khi phiên lỗi.
                     */
                    onState: (nextState, failure) => {
                        if (session.current !== next) return;
                        setState(nextState);
                        if (nextState === "error") {
                            session.current = null;
                            modeRef.current = null;
                            setMode(null);
                            setMicEnabled(false);
                            setSpeakerEnabled(false);
                            setError(intercomError(failure));
                        }
                    },
                });
                session.current = next;
                modeRef.current = nextMode;
                setMode(nextMode);
                // Ở chế độ PTT thì bật mic và tắt loa điện thoại để giảm hú/vọng âm; chỉ nghe thì tắt mic; gọi 2 chiều bật cả hai.
                const transmit = nextMode !== "listen";
                const listen = nextMode !== "ptt";
                setMicEnabled(transmit);
                setSpeakerEnabled(listen);
                next.setMicEnabled(transmit);
                next.setSpeakerEnabled(listen);
                next.setSpeakerVolume(speakerVolumeRef.current / 100);
                void next.start();
            } catch (failure) {
                setState("error");
                setError(intercomError(failure));
            }
        },
        [available, cameraId, connection.status?.can_control, stop],
    );

    /**
     * Bắt đầu thu âm khi người dùng nhấn giữ.
     * @returns Promise hoàn tất khi mic đã thu (hoặc đã báo lỗi).
     * @remarks Tác động: Dừng phiên nghe để mic không thu tiếng camera, xin quyền và mở micro.
     */
    const startTalk = async () => {
        if (talkRef.current) return;
        closeParkedListen(cameraId);
        stop();
        setError("");
        setTranscript("");
        talkSeq.current += 1;
        if (!available || !cameraId) {
            setTalkStatus("Camera chưa sẵn sàng hoặc đang bật chế độ riêng tư.");
            return;
        }
        if (!connection.status?.can_control) {
            setTalkStatus("Bạn cần quyền quản lý thiết bị để đàm thoại.");
            return;
        }
        const talk: TalkTurn = { released: false, startedAt: 0 };
        talkRef.current = talk;
        modeRef.current = "ptt";
        setMode("ptt");
        setTalkStatus("Đang mở micro…");
        try {
            const permission = await requestRecordingPermissionsAsync();
            if (!permission.granted) {
                throw new Error("permission denied");
            }
            if (talk.released) return finishTalk(talk);
            await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
            await recorder.prepareToRecordAsync();
            // Nhả nút trước khi mic sẵn sàng thì chưa có gì để gửi.
            if (talk.released) return finishTalk(talk);
            recorder.record();
            talk.startedAt = Date.now();
            talk.timer = setTimeout(() => void endTalk(), MAX_TALK_MS);
            setMicEnabled(true);
            setTalkStatus("Đang nghe bạn nói…");
        } catch (failure) {
            if (talkRef.current !== talk) return;
            finishTalk(talk);
            setTalkStatus(intercomError(failure));
        }
    };
    /** Kết thúc lượt nói trên UI; effect nghe tự mở lại tiếng camera. */
    const finishTalk = (talk: TalkTurn) => {
        if (talkRef.current !== talk) return;
        talkRef.current = null;
        void leaveRecordingMode();
        modeRef.current = null;
        setMode(null);
        setMicEnabled(false);
        setTalkStatus("");
    };
    /**
     * Nhả nút: đóng micro rồi gửi bản thu đi phát loa và chuyển thành chữ song song.
     * @returns Promise hoàn tất khi loa camera phát xong hoặc đã báo lỗi.
     * @remarks Tác động: Nhả khi mic chưa mở thì chỉ đánh dấu để startTalk tự hủy.
     */
    const endTalk = async () => {
        const talk = talkRef.current;
        if (!talk || talk.released) return;
        talk.released = true;
        if (!talk.startedAt || !cameraId) return;
        clearTimeout(talk.timer);
        const duration = Date.now() - talk.startedAt;
        const turn = talkSeq.current;
        const isCurrent = () => talkSeq.current === turn;
        try {
            await recorder.stop();
            // stop() đã hủy lượt này trong lúc đóng mic (rời màn hình, bật riêng tư).
            if (talkRef.current !== talk) return;
            const uri = recorder.uri;
            finishTalk(talk);
            if (duration < MIN_TALK_MS || !uri) {
                setTalkStatus("Hãy giữ nút lâu hơn khi nói.");
                return;
            }
            setTalkStatus("Đang gửi lời nói…");
            const recording = await talkFormData(uri);
            void cameraApi
                .transcribeTalk(recording, cameraId)
                .then(({ data }) => data.text || "Không nghe rõ lời nói")
                .catch(() => "Chưa chuyển được lời nói thành văn bản")
                .then((text) => {
                    if (isCurrent()) setTranscript(text);
                });
            await cameraApi.talk(recording, cameraId);
            if (isCurrent()) setTalkStatus("Đã phát ra loa camera");
        } catch (failure) {
            finishTalk(talk);
            if (isCurrent()) setTalkStatus(intercomError(failure));
        }
    };
    /**
     * Bắt đầu Voice Call hoặc kết thúc cuộc gọi đang có.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Tạo/đóng session và thay đổi trạng thái mic, loa.
     */
    const toggleCall = () => {
        talkSeq.current += 1;
        setTranscript("");
        setTalkStatus("");
        if (modeRef.current === "call") stop();
        else begin("call");
    };
    /**
     * Đảo trạng thái truyền mic trong phiên Voice Call.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Bật/tắt local audio track; không mở phiên mới nếu chưa gọi.
     */
    const toggleMic = () => {
        if (modeRef.current !== "call" || !session.current) return;
        setMicEnabled((enabled) => {
            session.current?.setMicEnabled(!enabled);
            return !enabled;
        });
    };
    /**
     * Bật/tắt phiên nghe hoặc tắt/bật loa trong cuộc gọi.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Tạo phiên listen nếu chưa có session; đóng phiên listen khi chạm lần nữa.
     */
    const toggleSpeaker = () => {
        if (!session.current) {
            begin("listen");
            return;
        }
        if (modeRef.current === "listen") {
            stop();
            return;
        }
        setSpeakerEnabled((enabled) => {
            session.current?.setSpeakerEnabled(!enabled);
            return !enabled;
        });
    };
    /**
     * Điều chỉnh âm lượng phát lại luồng âm thanh camera trên thiết bị hiện tại (0..100%).
     * @param volume - Phần trăm âm lượng từ 0 đến 100.
     */
    const setListenVolume = useCallback((volume: number) => {
        const clamped = Math.max(0, Math.min(100, Math.round(volume)));
        speakerVolumeRef.current = clamped;
        setSpeakerVolumeState(clamped);
        session.current?.setSpeakerVolume(clamped / 100);
    }, []);

    // Ghi nhớ cameraId của lần render trước để phát hiện chuyển camera.
    const prevCameraId = useRef(cameraId);
    const parkListenSession = useCallback(() => {
        const current = session.current;
        if (!current) return false;
        const canPark =
            Boolean(cameraId) &&
            modeRef.current === "listen" &&
            privacyRef.current !== true &&
            current.isAlive?.() !== false &&
            (stateRef.current === "connected" || stateRef.current === "connecting");
        if (!canPark || !cameraId) {
            return false;
        }
        const parkedState = stateRef.current;
        session.current = null;
        modeRef.current = null;
        stateRef.current = "idle";
        closeParkedListen(cameraId);
        current.setSpeakerEnabled(false);
        const parkedEntry: ParkedListenSession = {
            session: current,
            state: parkedState,
            timer: setTimeout(() => {
                const entry = parkedListenSessions.get(cameraId);
                if (entry?.session === current) {
                    parkedListenSessions.delete(cameraId);
                    current.close();
                }
            }, LISTEN_PARK_TTL_MS),
        };
        current.setOnState?.((nextState) => {
            parkedEntry.state = nextState;
            if (nextState === "error") {
                closeParkedListen(cameraId);
            }
        });
        parkedListenSessions.set(cameraId, parkedEntry);
        setState("idle");
        setMode(null);
        setMicEnabled(false);
        setSpeakerEnabled(false);
        return true;
    }, [cameraId]);

    // Theo dõi chế độ riêng tư, trạng thái active và quyền điều khiển để ngắt ngay phiên đàm thoại khi mất điều kiện.
    useEffect(() => {
        if (connection.privacy === true) {
            closeParkedListen(cameraId);
            stop();
            return;
        }
        if (!available) {
            if (!parkListenSession()) {
                stop();
            }
            return;
        }
        if (
            modeRef.current &&
            modeRef.current !== "listen" &&
            !connection.status?.can_control
        ) {
            stop();
        }
    }, [available, cameraId, connection.privacy, connection.status?.can_control, parkListenSession, stop]);
    // Dừng phiên audio cũ khi đổi sang camera khác; giữ ấm phiên listen (đã tắt tiếng) khi rời màn hình ngắn hạn.
    useEffect(() => {
        if (prevCameraId.current && cameraId && prevCameraId.current !== cameraId) {
            stop();
            talkSeq.current += 1;
            setTranscript("");
            setTalkStatus("");
        }
        prevCameraId.current = cameraId;
        return () => {
            if (!parkListenSession()) {
                session.current?.close();
                session.current = null;
            }
        };
    }, [cameraId, parkListenSession, stop]);
    // Tự động mở (hoặc nhận lại từ cache ấm) luồng chỉ nghe âm thanh khi camera sẵn sàng.
    useEffect(() => {
        if (
            available &&
            cameraId &&
            isIntercomSupported() &&
            !modeRef.current &&
            state === "idle"
        ) {
            const parked = parkedListenSessions.get(cameraId);
            if (
                parked &&
                parked.session.isAlive?.() !== false &&
                (parked.state === "connected" || parked.state === "connecting")
            ) {
                clearTimeout(parked.timer);
                parkedListenSessions.delete(cameraId);
                session.current = parked.session;
                modeRef.current = "listen";
                stateRef.current = parked.state;
                bindSessionCallbacks(parked.session);
                parked.session.setMicEnabled(false);
                parked.session.setSpeakerEnabled(true);
                parked.session.setSpeakerVolume(speakerVolumeRef.current / 100);
                setMode("listen");
                setMicEnabled(false);
                setSpeakerEnabled(true);
                setError("");
                setState(parked.state);
                return;
            }
            begin("listen");
        }
    }, [available, cameraId, state, mode, begin, bindSessionCallbacks]);

    return {
        state,
        mode,
        error,
        transcript,
        talkStatus,
        micEnabled,
        speakerEnabled,
        speakerVolume,
        setListenVolume,
        startTalk,
        endTalk,
        toggleCall,
        toggleMic,
        toggleSpeaker,
        setSpeakerVolume: setListenVolume,
        stop,
    };
}

/** Trả âm thanh về loa ngoài; iOS giữ loa trong khi còn ở chế độ thu. */
function leaveRecordingMode(): Promise<void> {
    return setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
}

/** Đóng gói bản thu để tải lên: web cần Blob thật, native dùng tham chiếu file. */
async function talkFormData(uri: string): Promise<FormData> {
    const form = new FormData();
    if (Platform.OS === "web") {
        form.append("file", await (await fetch(uri)).blob(), "talk.webm");
    } else {
        form.append("file", { uri, name: "talk.m4a", type: "audio/mp4" } as unknown as Blob);
    }
    return form;
}

/**
 * Chuẩn hóa lỗi signaling, backend hoặc lỗi quyền microphone thành thông báo tiếng Việt thân thiện cho UI.
 * @param error - Lỗi chưa xác định phát sinh từ adapter, WebRTC session hoặc API.
 * @returns Chuỗi thông báo phù hợp với quyền microphone, chi tiết lỗi từ server hoặc môi trường chạy.
 */
function intercomError(error: unknown): string {
    if (axios.isAxiosError(error)) {
        const detail = error.response?.data?.detail;
        return typeof detail === "string"
            ? detail
            : "Không kết nối được dịch vụ đàm thoại.";
    }
    if (error instanceof Error) {
        if (
            ["NotAllowedError", "SecurityError"].includes(error.name) ||
            /permission|denied/i.test(error.message)
        ) {
            return "Chưa có quyền microphone. Hãy cho phép microphone trong cài đặt ứng dụng/trình duyệt.";
        }
        return error.message;
    }
    return "Không mở được âm thanh camera.";
}

/** Kiểu dữ liệu trả về của hook `useCameraIntercom`, dùng để khai báo props cho các component con. */
export type CameraIntercom = ReturnType<typeof useCameraIntercom>;
