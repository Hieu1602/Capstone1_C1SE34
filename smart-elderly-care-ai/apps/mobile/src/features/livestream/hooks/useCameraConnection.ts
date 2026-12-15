/**
 * ============================================================================
 * TỔNG QUAN FILE: useCameraConnection.ts (apps/mobile/src/features/livestream/hooks/)
 * ============================================================================
 * - Vai trò: Custom hook lõi quản lý kết nối camera với backend, đồng bộ trạng thái định kỳ
 *   (polling), xin/gia hạn ticket xem luồng MJPEG, và thực thi toàn bộ các thao tác điều khiển
 *   (xoay PTZ, chụp ảnh, quay video 30s, chế độ riêng tư, chuyển động, còi, AI té ngã, âm thanh).
 * - Ai gọi / Nơi sử dụng:
 *   + `CameraDetailScreen.tsx`: tạo kết nối chính điều khiển camera đang xem.
 *   + `CameraViewer.tsx`: dùng cho các ô phụ trong lưới 2x2 (`AdditionalFeed`).
 *   + `CameraLiveView.tsx`, `MultiViewScreen.tsx`, `PanTiltControl.tsx` (dùng kiểu `CameraMoveDirection`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   1) Chỉ kích hoạt polling khi màn hình đang focus (`useIsFocused()`) và app ở foreground (`AppState`).
 *   2) Trong chu kỳ polling (`poll()`), gọi song song `setup`, `status` và xin ticket `live.mjpg`
 *      (gia hạn mỗi 4 phút qua `TICKET_RENEW_INTERVAL_MS`). Định kỳ mỗi 15 giây tải thêm các thông số
 *      phụ (`privacy`, `motion`, `recordings`, `fallDetection`, `audioDetection`, `alarm`) và đồng bộ
 *      lên `useDeviceStore`.
 *   3) Mọi lệnh điều khiển đi qua `run()` để kiểm tra camera sẵn sàng, phân quyền `can_control`,
 *      chống bấm chồng chéo (`busy`) và loại bỏ phản hồi của phiên cũ (`generation`).
 *   4) Các lệnh xoay PTZ được đưa vào hàng đợi `pendingMoves` và thực thi tuần tự qua `drainPendingMove`
 *      để không bị rớt lệnh khi người dùng bấm đổi hướng liên tục.
 *   5) Khi quay video thủ công (`record()`), `handleRecordingsUpdate` theo dõi lúc camera xuất xong file
 *      mới để tự động gọi `cameraApi.saveClip` lưu vào mục Tải xuống (Cloud).
 * ============================================================================
 */
import { useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import axios from "axios";
import {
    AudioDetectionStatus,
    cameraApi,
    CameraRecordings,
    CameraStatus,
    FallDetectionStatus,
    VideoQuality,
} from "../../../services/camera";
import { useDeviceStore } from "../../../store/useDeviceStore";
import { LocalizedAlert } from "../../../i18n/LocalizedComponents";
import { devicesApi } from "../../../services/deviceService";

/** Chu kỳ polling trạng thái kết nối camera khi đã online (5 giây). */
const POLL_INTERVAL_MS = 5000;
/** Chu kỳ đồng bộ các cài đặt phụ như riêng tư, chuyển động, AI, còi và danh sách bản ghi (15 giây). */
const SETTINGS_INTERVAL_MS = 15000;
/** Thời gian làm mới ticket URL luồng MJPEG trước khi token hết hạn (4 phút). */
const TICKET_RENEW_INTERVAL_MS = 240000;

interface CachedCameraConnection {
    liveUrl: string;
    ticketAt: number;
    status: CameraStatus | null;
    privacy: boolean | null;
    motion: boolean | null;
    alarm: boolean | null;
    fallDetection: boolean | null;
    fallStats: FallDetectionStatus | null;
    audioDetection: boolean | null;
    audioStats: AudioDetectionStatus | null;
    recordings: CameraRecordings;
    needsPairing: boolean;
}

const connectionCache = new Map<string, CachedCameraConnection>();
const prefetchInFlight = new Map<string, Promise<void>>();
const overlayPreferences = new Map<string, boolean>();
const OVERLAY_STORAGE_PREFIX = "camera_overlay:";

const overlayStorageKey = (cameraId?: string) =>
    `${OVERLAY_STORAGE_PREFIX}${cameraId || "__default__"}`;

const getPreferredOverlay = (cameraId?: string) =>
    overlayPreferences.get(cameraId || "__default__") ?? false;

const cacheKey = (
    cameraId?: string,
    quality: VideoQuality = "auto",
    overlay = false,
) => `${cameraId || "__default__"}:${quality}:${overlay ? 1 : 0}`;

const hasFreshTicket = (cached?: CachedCameraConnection) =>
    Boolean(
        cached?.liveUrl &&
            cached.ticketAt &&
            Date.now() - cached.ticketAt < TICKET_RENEW_INTERVAL_MS,
    );

const patchCache = (key: string, patch: Partial<CachedCameraConnection>) => {
    const prev = connectionCache.get(key) ?? {
        liveUrl: "",
        ticketAt: 0,
        status: null,
        privacy: null,
        motion: null,
        alarm: null,
        fallDetection: null,
        fallStats: null,
        audioDetection: null,
        audioStats: null,
        recordings: { active: null, error: null, files: [] },
        needsPairing: false,
    };
    connectionCache.set(key, { ...prev, ...patch });
};

/**
 * Nạp trước metadata và ticket MJPEG vào cache để mở màn hình camera tức thì.
 */
export function prefetchCameraConnection(
    cameraId?: string,
    quality: VideoQuality = "auto",
    overlay: boolean = getPreferredOverlay(cameraId),
) {
    const key = cacheKey(cameraId, quality, overlay);
    if (hasFreshTicket(connectionCache.get(key)) || prefetchInFlight.has(key)) {
        return;
    }
    const task = Promise.allSettled([
        cameraApi.setup(cameraId),
        cameraApi.status(cameraId),
        cameraApi.media("live.mjpg", cameraId, quality, overlay),
        cameraApi.privacy(cameraId),
    ])
        .then(([setupRes, statusRes, mediaRes, privRes]) => {
            if (
                setupRes.status === "fulfilled" &&
                !setupRes.value.data.paired
            ) {
                return;
            }
            if (statusRes.status !== "fulfilled") return;
            const data = statusRes.value.data;
            if (cameraId && ![data.id, data.device_id].includes(cameraId)) {
                return;
            }
            if (
                data.connected &&
                mediaRes.status === "fulfilled" &&
                mediaRes.value
            ) {
                const privacyEnabled =
                    privRes.status === "fulfilled"
                        ? privRes.value.data?.result?.enabled === "on"
                        : null;
                patchCache(key, {
                    liveUrl: mediaRes.value,
                    ticketAt: Date.now(),
                    status: data,
                    privacy: privacyEnabled,
                    needsPairing: false,
                });
            }
        })
        .catch(() => {})
        .finally(() => {
            prefetchInFlight.delete(key);
        });
    prefetchInFlight.set(key, task);
}

/** Bốn hướng điều khiển xoay camera Pan/Tilt từ giao diện. */
export type CameraMoveDirection = "UP" | "DOWN" | "LEFT" | "RIGHT";

/** Bảng quy đổi mỗi hướng UI sang bước tọa độ `[panX, tiltY]` gửi xuống API xoay camera. */
const MOVE_STEPS: Record<CameraMoveDirection, readonly [number, number]> = {
    UP: [0, 10],
    DOWN: [0, -10],
    LEFT: [-10, 0],
    RIGHT: [10, 0],
};
/**
 * Đồng bộ trạng thái camera khi màn hình có focus và ứng dụng ở foreground.
 * @param cameraId - ID hoặc device_id cần khớp với camera được backend cấu hình; có thể bỏ trống.
 * @param quality - Preset MJPEG; đổi preset sẽ cấp lại ticket và bỏ ảnh từ phiên cũ.
 * @returns Trạng thái video/cài đặt/bản ghi cùng các hàm thao tác camera.
 * @remarks Tác động: Gọi API định kỳ, đăng ký AppState và dọn timer; một số thao tác hiển thị thông báo.
 */
export function useCameraConnection(
    cameraId?: string,
    quality: VideoQuality = "auto",
) {
    const focused = useIsFocused();
    // Theo dõi ứng dụng ở foreground để tạm dừng polling khi xuống nền.
    const [foreground, setForeground] = useState(
        AppState.currentState == null || AppState.currentState === "active",
    );
    // Chỉ cho phép polling và thao tác khi màn hình đang focus và app đang ở foreground.
    const active = focused && foreground;
    // Hiển thị khung xương AI (skeleton overlay) đè lên luồng video camera; giữ theo cameraId.
    const overlayKey = cameraId || "__default__";
    const [overlay, setOverlayState] = useState<boolean>(() =>
        getPreferredOverlay(cameraId),
    );
    const setOverlay = (next: boolean | ((prev: boolean) => boolean)) => {
        setOverlayState((prev) => {
            const resolved = typeof next === "function" ? next(prev) : next;
            overlayPreferences.set(overlayKey, resolved);
            void AsyncStorage.setItem(
                overlayStorageKey(cameraId),
                resolved ? "1" : "0",
            ).catch(() => {});
            return resolved;
        });
    };
    useEffect(() => {
        if (overlayPreferences.has(overlayKey)) {
            setOverlayState(overlayPreferences.get(overlayKey)!);
            return;
        }
        let cancelled = false;
        void AsyncStorage.getItem(overlayStorageKey(cameraId))
            .then((saved) => {
                if (cancelled || saved == null) return;
                const enabled = saved === "1";
                overlayPreferences.set(overlayKey, enabled);
                setOverlayState(enabled);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [cameraId, overlayKey]);
    const key = cacheKey(cameraId, quality, overlay);
    const initialCached = active ? connectionCache.get(key) : undefined;
    const initialFresh = hasFreshTicket(initialCached);
    // Metadata và quyền của camera thực; null khi chưa kết nối hoặc bị lỗi.
    const [status, setStatus] = useState<CameraStatus | null>(
        initialFresh ? initialCached!.status : null,
    );
    // Trạng thái riêng tư đọc từ camera; null nghĩa là chưa biết.
    const [privacy, setPrivacy] = useState<boolean | null>(
        initialFresh ? initialCached!.privacy : null,
    );
    // Phát hiện chuyển động của Tapo, độc lập AI; null khi chưa đọc được.
    const [motion, setMotion] = useState<boolean | null>(
        initialFresh ? initialCached!.motion : null,
    );
    // Trạng thái còi báo động trên camera.
    const [alarm, setAlarm] = useState<boolean | null>(
        initialFresh ? initialCached!.alarm : null,
    );
    // Trạng thái nhận diện té ngã AI (YOLOv8-Pose); null khi chưa đọc được.
    const [fallDetection, setFallDetection] = useState<boolean | null>(
        initialFresh ? initialCached!.fallDetection : null,
    );
    // Thống kê chi tiết mô hình nhận diện té ngã AI và trạng thái phân tích âm thanh bất thường YAMNet.
    const [fallStats, setFallStats] = useState<FallDetectionStatus | null>(
        initialFresh ? initialCached!.fallStats : null,
    );
    const [audioDetection, setAudioDetection] = useState<boolean | null>(
        initialFresh ? initialCached!.audioDetection : null,
    );
    const [audioStats, setAudioStats] = useState<AudioDetectionStatus | null>(
        initialFresh ? initialCached!.audioStats : null,
    );
    // URL MJPEG có ticket ngắn hạn để img/WebView phát video.
    const [liveUrl, setLiveUrl] = useState(
        initialFresh ? initialCached!.liveUrl : "",
    );
    // Đang tải lần đầu cho vòng kết nối hiện tại.
    const [loading, setLoading] = useState(active && !initialFresh);
    // Lỗi chung ảnh hưởng kết nối video, tách khỏi lỗi thư viện bản ghi.
    const [error, setError] = useState("");
    // Yêu cầu hiện ô nhập mã khi camera chưa được liên kết.
    const [needsPairing, setNeedsPairing] = useState(
        initialFresh ? initialCached!.needsPairing : false,
    );
    // Thay đổi giá trị này để effect tạo lại vòng polling/ticket.
    const [revision, setRevision] = useState(0);
    const lastAppliedRevision = useRef(0);
    // Bản ghi đang chạy, lỗi ghi/tải thư viện và danh sách tên tệp hoàn tất trên server.
    const [recordings, setRecordings] = useState<CameraRecordings>(
        initialFresh
            ? initialCached!.recordings
            : { active: null, error: null, files: [] },
    );
    // Bộ đếm giây và cờ hiển thị giao diện đang quay video thủ công.
    const [recordingSeconds, setRecordingSeconds] = useState(0);
    const [isRecording, setIsRecording] = useState(false);
    // Cờ hiển thị trạng thái đang chụp và lưu ảnh lên Cloud.
    const [isCapturing, setIsCapturing] = useState(false);
    // Ghi nhận phiên quay thủ công 30s đang chờ hoàn tất để tự lưu vào mục Download (manual_clip).
    const pendingRecordSave = useRef<{
        startedAt: string;
        minEndAt: number;
        maxEndAt: number;
        activeFile: string | null;
        prevFiles: string[];
    } | null>(null);
    // Khóa các thao tác API để tránh gửi lệnh điều khiển chồng nhau.
    const busy = useRef(false);
    // Hàng đợi tuần tự hóa các bước PTZ để không mất thao tác đảo hướng khi lệnh trước còn chạy.
    const pendingMoves = useRef<Array<{
        generation: number;
        execute: () => Promise<boolean>;
        resolve: (succeeded: boolean) => void;
    }>>([]);
    // Cờ báo vòng lặp giải phóng hàng đợi PTZ đang chạy.
    const drainingMove = useRef(false);
    // Phân biệt các vòng kết nối; kết quả thuộc vòng cũ không được cập nhật UI.
    const generation = useRef(0);
    /**
     * Yêu cầu tạo lại vòng polling và ticket xem video.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Tăng revision, khiến effect xóa dữ liệu cũ rồi tải lại.
     */
    const refresh = () => setRevision((v) => v + 1);
    // Lắng nghe AppState để biết app đang ở foreground và tạm dừng polling khi xuống nền
    useEffect(() => {
        const subscription = AppState.addEventListener("change", (state) =>
            setForeground(state === "active"),
        );
        return () => subscription.remove();
    }, []);
    // Đếm thời gian ghi hình theo từng giây khi đang quay và đặt lại về 0 khi dừng
    useEffect(() => {
        if (!isRecording) {
            setRecordingSeconds(0);
            return;
        }
        const interval = setInterval(() => {
            setRecordingSeconds((s) => s + 1);
        }, 1000);
        return () => clearInterval(interval);
    }, [isRecording]);

    // Theo dõi bản ghi hoàn tất để tự động gọi lưu video clip lên Cloud và báo kết quả.
    const handleRecordingsUpdate = (next: CameraRecordings) => {
        setRecordings(next);
        const pending = pendingRecordSave.current;
        if (!pending) return;
        // Nếu server vẫn đang ghi file hiện tại thì ghi nhận tên activeFile và tiếp tục chờ ở vòng poll sau.
        if (next.active) {
            if (!pending.activeFile) pending.activeFile = next.active;
            return;
        }
        if (next.error) {
            pendingRecordSave.current = null;
            setIsRecording(false);
            LocalizedAlert.alert("Ghi hình", next.error);
            return;
        }
        const now = Date.now();
        // Chưa qua mốc thời gian kết thúc tối thiểu thì tiếp tục chờ.
        if (now < pending.minEndAt) {
            return;
        }
        // Xác định tên file video vừa quay xong (theo activeFile hoặc file mới xuất hiện không phải snap/fall/sd).
        const targetFile = pending.activeFile
            ? next.files.includes(pending.activeFile)
                ? pending.activeFile
                : undefined
            : next.files.find(
                  (f) =>
                      !pending.prevFiles.includes(f) &&
                      !/^(sd_|fall_|snap)/i.test(f),
              );
        // Nếu chưa thấy file trên server: tiếp tục đợi nếu chưa quá hạn maxEndAt, ngược lại báo lỗi không tìm thấy file.
        if (!targetFile) {
            if (now < pending.maxEndAt) {
                return;
            }
            pendingRecordSave.current = null;
            setIsRecording(false);
            LocalizedAlert.alert(
                "Ghi hình",
                next.error || "Không tìm thấy tệp video vừa quay trên camera.",
            );
            return;
        }
        // Đã có file hợp lệ: kết thúc trạng thái đang quay và gọi saveClip lưu vào mục Tải xuống trên Cloud.
        pendingRecordSave.current = null;
        setIsRecording(false);
        if (cameraApi.saveClip) {
            void cameraApi
                .saveClip(
                    {
                        file_name: targetFile,
                        started_at: pending.startedAt,
                        duration: Math.max(1, Math.round((now - Date.parse(pending.startedAt)) / 1000)),
                    },
                    cameraId,
                )
                .then(() => {
                    LocalizedAlert.alert(
                        "Ghi hình",
                        "Đã quay xong 30 giây và lưu video vào mục Tải xuống.",
                    );
                })
                .catch(() => {
                    LocalizedAlert.alert(
                        "Ghi hình",
                        "Đã quay xong nhưng chưa lưu được video vào mục Tải xuống.",
                    );
                });
        }
    };
    // Quản lý vòng đời polling trạng thái, ticket video và dọn state cũ khi đổi camera hoặc thoát
    useEffect(() => {
        // Bỏ kết quả cũ khi đổi camera, rời màn hình hoặc kết nối lại.
        const currentGeneration = ++generation.current;
        pendingMoves.current.splice(0).forEach(({ resolve }) => resolve(false));
        const explicitRefresh = revision !== lastAppliedRevision.current;
        if (explicitRefresh) {
            lastAppliedRevision.current = revision;
            connectionCache.delete(key);
        }
        const cached = active ? connectionCache.get(key) : undefined;
        const canReuse = !explicitRefresh && hasFreshTicket(cached);
        if (canReuse && cached) {
            setLiveUrl(cached.liveUrl);
            setLoading(false);
            setStatus(cached.status);
            setPrivacy(cached.privacy);
            setMotion(cached.motion);
            setAlarm(cached.alarm);
            setFallDetection(cached.fallDetection);
            setFallStats(cached.fallStats);
            setAudioDetection(cached.audioDetection);
            setAudioStats(cached.audioStats);
            setRecordings(cached.recordings);
            setNeedsPairing(cached.needsPairing);
            setError("");
        } else {
            setLiveUrl("");
            setLoading(active);
            setStatus(null);
            setPrivacy(null);
            setMotion(null);
            setAlarm(null);
            setFallDetection(null);
            setFallStats(null);
            setRecordings({ active: null, error: null, files: [] });
            setNeedsPairing(false);
            setError("");
        }
        setRecordingSeconds(0);
        setIsRecording(false);
        pendingRecordSave.current = null;
        if (!active) {
            return;
        }
        // Đánh dấu effect đã dọn, ngăn request cũ cập nhật state.
        let cancelled = false;
        // Lịch polling tiếp theo; được hủy khi rời màn hình.
        let timer: ReturnType<typeof setTimeout>;
        // Mốc cấp ticket gần nhất để gia hạn trước giới hạn 5 phút.
        let ticketAt = canReuse && cached ? cached.ticketAt : 0;
        // Mốc đọc cài đặt, giúp giảm tần suất gọi API Tapo.
        let settingsAt = 0;
        /**
         * Tải lần lượt trạng thái liên kết, camera, ticket, cài đặt và thư viện bản ghi.
         * @returns Promise hoàn tất một vòng đồng bộ.
         * @remarks Tác động: Cập nhật state và đặt lịch vòng tiếp theo; bỏ kết quả nếu effect đã hủy.
         */
        const poll = async () => {
            let isConnected = false;
            // Gọi song song setup, status và cấp ticket MJPEG mỗi chu kỳ, bắt lỗi mạng để reset kết nối
            try {
                const needTicket =
                    !ticketAt ||
                    Date.now() - ticketAt > TICKET_RENEW_INTERVAL_MS;
                // Tải song song setup, status và ticket video để giảm độ trễ mở luồng.
                const [setupRes, statusRes, mediaRes] = await Promise.allSettled([
                    cameraApi.setup(cameraId),
                    cameraApi.status(cameraId),
                    needTicket
                        ? overlay
                            ? cameraApi.media(
                                  "live.mjpg",
                                  cameraId,
                                  quality,
                                  overlay,
                              )
                            : cameraApi.media("live.mjpg", cameraId, quality)
                        : Promise.resolve(""),
                ]);
                if (cancelled) return;

                // Kiểm tra camera đã liên kết chưa; nếu chưa thì bật nhập mã ghép nối và xóa trạng thái luồng
                if (setupRes.status === "fulfilled") {
                    setNeedsPairing(!setupRes.value.data.paired);
                    if (!setupRes.value.data.paired) {
                        connectionCache.delete(key);
                        setLiveUrl("");
                        setStatus(null);
                        setPrivacy(null);
                        setMotion(null);
                        setRecordings({ active: null, error: null, files: [] });
                        ticketAt = 0;
                        return;
                    }
                }

                // Ném lỗi từ API status để dừng xử lý phiên polling và hiển thị thông báo mất kết nối
                if (statusRes.status !== "fulfilled") {
                    throw statusRes.reason;
                }
                const data = statusRes.value.data;
                // Chặn nhầm lẫn camera khi ID trả về không khớp với thiết bị được chọn từ giao diện
                if (cameraId && ![data.id, data.device_id].includes(cameraId)) {
                    throw new Error(
                        "Camera được chọn chưa được kết nối với dịch vụ Tapo.",
                    );
                }
                setStatus(data);
                isConnected = Boolean(data.connected);

                // Cập nhật URL luồng video ngay khi status xác nhận đã kết nối
                if (data.connected && needTicket) {
                    // Cập nhật URL ticket luồng MJPEG khi hợp lệ hoặc ném lỗi nếu cấp ticket thất bại
                    if (mediaRes.status === "fulfilled" && mediaRes.value) {
                        setLiveUrl(mediaRes.value);
                        ticketAt = Date.now();
                        patchCache(key, {
                            liveUrl: mediaRes.value,
                            ticketAt,
                            status: data,
                            needsPairing: false,
                        });
                    } else if (mediaRes.status === "rejected") {
                        throw mediaRes.reason;
                    }
                } else if (data.connected) {
                    patchCache(key, { status: data, needsPairing: false });
                } else if (!data.connected) {
                    connectionCache.delete(key);
                    setLiveUrl("");
                    ticketAt = 0;
                }

                // Tải các thông số phụ (riêng tư, chuyển động, bản ghi, AI, còi) ở nền không chặn hiển thị video.
                if (
                    !settingsAt ||
                    Date.now() - settingsAt > SETTINGS_INTERVAL_MS
                ) {
                    settingsAt = Date.now();
                    Promise.allSettled([
                        cameraApi.privacy(cameraId),
                        cameraApi.motion(cameraId),
                        cameraApi.recordings(cameraId),
                        cameraApi.fallDetection
                            ? cameraApi.fallDetection(cameraId)
                            : Promise.resolve(null),
                        cameraApi.audioDetection
                            ? cameraApi.audioDetection(cameraId)
                            : Promise.resolve(null),
                        cameraApi.alarm
                            ? cameraApi.alarm(cameraId)
                            : Promise.resolve(null),
                    ]).then(([privRes, motRes, recRes, fallRes, audioRes, alarmRes]) => {
                        if (cancelled) return;
                        // Cập nhật trạng thái chế độ riêng tư từ camera và đồng bộ cờ isSleep vào device store.
                        if (privRes.status === "fulfilled") {
                            const enabled = privRes.value.data?.result?.enabled === "on";
                            setPrivacy(enabled);
                            patchCache(key, { privacy: enabled });
                            useDeviceStore.getState().setCameraStatus?.(cameraId, { isSleep: enabled });
                        }
                        // Cập nhật trạng thái bật hoặc tắt tính năng phát hiện chuyển động của camera Tapo.
                        if (motRes.status === "fulfilled") {
                            const enabled = motRes.value.data?.result?.enabled === "on";
                            setMotion(enabled);
                            patchCache(key, { motion: enabled });
                        }
                        // Chuyển danh sách bản ghi mới nhận được sang bộ xử lý theo dõi hoàn tất lưu clip.
                        if (recRes.status === "fulfilled") {
                            handleRecordingsUpdate(recRes.value.data);
                            patchCache(key, { recordings: recRes.value.data });
                        }
                        // Cập nhật trạng thái, thống kê nhận diện té ngã AI và đồng bộ isAIProtect vào store.
                        if (fallRes.status === "fulfilled" && fallRes.value) {
                            setFallDetection(fallRes.value.data.enabled);
                            setFallStats(fallRes.value.data);
                            patchCache(key, {
                                fallDetection: fallRes.value.data.enabled,
                                fallStats: fallRes.value.data,
                            });
                            useDeviceStore.getState().setCameraStatus?.(cameraId, { isAIProtect: fallRes.value.data.enabled });
                        }
                        // Cập nhật trạng thái và thông số của tính năng phát hiện âm thanh bất thường YAMNet.
                        if (audioRes.status === "fulfilled" && audioRes.value) {
                            setAudioDetection(audioRes.value.data.enabled);
                            setAudioStats(audioRes.value.data);
                            patchCache(key, {
                                audioDetection: audioRes.value.data.enabled,
                                audioStats: audioRes.value.data,
                            });
                        }
                        // Đồng bộ trạng thái bật hay tắt của còi báo động trên camera về giao diện.
                        if (alarmRes.status === "fulfilled" && alarmRes.value) {
                            const enabled = Boolean(alarmRes.value.data?.enabled);
                            setAlarm(enabled);
                            patchCache(key, { alarm: enabled });
                        }
                    });
                } else if (pendingRecordSave.current) {
                    // Khi đang đợi clip quay 30s hoàn tất, kiểm tra thêm recordings giữa các chu kỳ settings 15s.
                    cameraApi
                        .recordings(cameraId)
                        .then((res) => {
                            if (!cancelled) handleRecordingsUpdate(res.data);
                        })
                        .catch(() => {});
                }
                setError("");
            } catch (err) {
                // Chỉ ghi nhận lỗi và xóa state kết nối khi phiên polling hiện tại chưa bị hủy bỏ
                if (!cancelled) {
                    connectionCache.delete(key);
                    setError(errorMessage(err));
                    setLiveUrl("");
                    setStatus(null);
                    setPrivacy(null);
                    setMotion(null);
                    ticketAt = 0;
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                    // Nếu chưa kết nối hoặc đang quay video, retry nhanh để cập nhật trạng thái kịp thời
                    const delay = pendingRecordSave.current
                        ? 2000
                        : isConnected
                          ? POLL_INTERVAL_MS
                          : 1000;
                    timer = setTimeout(poll, delay);
                }
            }
        };
        void poll();
        return () => {
            cancelled = true;
            if (generation.current === currentGeneration) generation.current++;
            clearTimeout(timer);
        };
    }, [active, cameraId, revision, quality, overlay]);
    /**
     * Tuần tự hóa một thao tác và kiểm tra trạng thái/quyền trước khi thực thi.
     * @param operation - Tác vụ API cần thực thi.
     * @param control - Yêu cầu quyền quản lý thiết bị khi true.
     * @param pairing - Cho phép liên kết khi chưa đọc được ID camera từ status.
     * @returns Promise<boolean>: true khi thành công trong đúng thế hệ kết nối.
     * @remarks Tác động: Khóa thao tác đang chạy và hiển thị lỗi; backend vẫn kiểm tra quyền lần cuối.
     */
    async function run(
        operation: () => Promise<unknown>,
        control = false,
        pairing = false,
    ) {
        if (busy.current) return false;
        // Chặn thao tác khi màn hình không hoạt động hoặc camera chưa khớp với thiết bị đang chọn
        if (
            !active ||
            (!pairing &&
                cameraId &&
                ![status?.id, status?.device_id].includes(cameraId))
        ) {
            LocalizedAlert.alert(
                "Camera",
                "Camera được chọn chưa sẵn sàng. Hãy kết nối lại.",
            );
            return false;
        }
        // Kiểm tra quyền quản lý thiết bị trước khi gửi lệnh điều khiển để tránh lỗi phân quyền
        if (control && !status?.can_control) {
            LocalizedAlert.alert(
                "Camera",
                "Bạn cần quyền quản lý thiết bị để điều khiển camera.",
            );
            return false;
        }
        busy.current = true;
        const operationGeneration = generation.current;
        // Thực thi lệnh điều khiển camera, cảnh báo lỗi đúng thế hệ kết nối và mở khóa hàng đợi PTZ
        try {
            await operation();
            return generation.current === operationGeneration;
        } catch (err) {
            // Chỉ hiện cảnh báo lỗi thao tác nếu người dùng vẫn đang ở đúng phiên camera ban đầu
            if (generation.current === operationGeneration)
                LocalizedAlert.alert("Camera", errorMessage(err));
            return false;
        } finally {
            busy.current = false;
            drainPendingMove();
        }
    }
    /** Gửi hướng PTZ chờ sau khi thao tác hiện tại kết thúc. */
    function drainPendingMove() {
        if (drainingMove.current || busy.current || pendingMoves.current.length === 0) return;
        const nextMove = pendingMoves.current.shift()!;
        if (nextMove.generation !== generation.current) {
            nextMove.resolve(false);
            drainPendingMove();
            return;
        }
        drainingMove.current = true;
        void nextMove.execute()
            .then(nextMove.resolve)
            .finally(() => {
                drainingMove.current = false;
                drainPendingMove();
            });
    }
    /**
     * Liên kết camera bằng mã đã loại bỏ khoảng trắng hai đầu.
     * @param code - Mã liên kết do chủ hệ thống cấu hình.
     * @returns Promise<boolean> cho biết việc liên kết có thành công hay không.
     * @remarks Tác động: Gọi API liên kết, làm mới polling và đồng bộ danh sách thiết bị.
     */
    async function pair(code: string) {
        // Chặn gửi yêu cầu ghép nối rỗng khi người dùng chưa nhập mã liên kết camera
        if (!code.trim()) {
            LocalizedAlert.alert("Camera", "Vui lòng nhập mã liên kết.");
            return false;
        }
        const paired = await run(
            async () => {
                await cameraApi.pair(code.trim());
            },
            false,
            true,
        );
        if (paired) {
            setNeedsPairing(false);
            refresh();
            void useDeviceStore.getState().fetchDevicesFromBackend();
        }
        return paired;
    }
    /**
     * Đọc trạng thái riêng tư thật rồi gửi giá trị đảo ngược.
     * @returns Promise<boolean> từ bộ thực thi thao tác.
     * @remarks Tác động: Đổi cài đặt trên camera, cập nhật state và làm mới kết nối.
     */
    async function togglePrivacy() {
        const operationGeneration = generation.current;
        return run(async () => {
            const current =
                (await cameraApi.privacy(cameraId)).data.result.enabled ===
                "on";
            if (generation.current !== operationGeneration) return;
            await cameraApi.setPrivacy(!current, cameraId);
            // Không chỉ đổi màn che vật lý: lưu cả cấu hình để Home và màn hình
            // CameraDetail khác không quay lại trạng thái cũ sau lần tải kế tiếp.
            await cameraApi.updatePrivacyConfig?.(!current, cameraId);
            if (generation.current !== operationGeneration) return;
            setPrivacy(!current);
            useDeviceStore.getState().setCameraStatus?.(cameraId, { isSleep: !current });
            refresh();
        }, true);
    }
    /**
     * Xin ticket giới hạn tài nguyên rồi mở media ngoài ứng dụng.
     * @param resource - snapshot.jpg hoặc recordings/<tên tệp> do server cung cấp.
     * @returns Promise<boolean> cho biết liên kết đã được mở trong đúng phiên hay chưa.
     * @remarks Tác động: Mở trình duyệt/trình xử lý liên kết; bỏ qua ticket trả về sau khi đổi phiên.
     */
    function open(resource: string) {
        const operationGeneration = generation.current;
        return run(async () => {
            const url = await cameraApi.media(resource, cameraId);
            if (generation.current === operationGeneration)
                await Linking.openURL(url);
        });
    }
    /**
     * Chụp ảnh hiện tại và lưu lên AWS S3 để mọi thiết bị đều xem được ở mục Download.
     */
    async function captureSnapshot() {
        if (isCapturing) return false;
        setIsCapturing(true);
        try {
            const saved = await run(async () => {
                await cameraApi.saveSnapshot(cameraId);
            });
            // Hiển thị thông báo đã chụp và lưu ảnh lên Cloud khi thao tác lưu snapshot thành công
            if (saved) {
                LocalizedAlert.alert("Chụp ảnh", "Đã chụp và lưu ảnh lên Cloud (mục Download).");
            }
            return saved;
        } finally {
            setIsCapturing(false);
        }
    }
    /**
     * Đảo trạng thái phát hiện chuyển động của Tapo.
     * @returns Promise<boolean> cho biết thao tác có thành công hay không.
     * @remarks Tác động: Đọc/ghi API motion và cập nhật state; không bật/tắt AI YOLO.
     */
    async function toggleMotion() {
        const operationGeneration = generation.current;
        return run(async () => {
            const current =
                (await cameraApi.motion(cameraId)).data.result.enabled === "on";
            if (generation.current !== operationGeneration) return;
            await cameraApi.setMotion(!current, cameraId);
            if (generation.current === operationGeneration) setMotion(!current);
        }, true);
    }
    /**
     * Bật hoặc tắt còi báo động trên camera.
     */
    async function toggleAlarm() {
        const operationGeneration = generation.current;
        const next = !(alarm === true);
        return run(async () => {
            const res = await cameraApi.setAlarm(next, cameraId);
            if (generation.current === operationGeneration) {
                setAlarm(Boolean(res?.data?.enabled ?? next));
            }
        }, true);
    }
    /**
     * Bật hoặc tắt tính năng nhận diện té ngã AI (YOLOv8-Pose).
     * Hoạt động độc lập cả khi camera vật lý chưa có luồng hình ảnh.
     */
    async function toggleFallDetection(desiredState?: boolean) {
        const previous = fallDetection;
        const next = desiredState !== undefined ? desiredState : !fallDetection;
        // Đồng bộ ngay với Home trong lúc hai API đang xử lý.
        setFallDetection(next);
        useDeviceStore.getState().setCameraStatus?.(cameraId, { isAIProtect: next });
        // Gửi bật tắt nhận diện té ngã AI, đồng bộ cấu hình thiết bị và hoàn tác state nếu lỗi
        try {
            const res = await cameraApi.setFallDetection(next, cameraId);
            const actual = res.data?.enabled ?? next;
            setFallDetection(actual);
            useDeviceStore.getState().setCameraStatus?.(cameraId, { isAIProtect: actual });
            if (cameraId) {
                await devicesApi.updateDeviceConfig(cameraId, {
                    is_ai_protect: actual,
                });
            }
            return actual;
        } catch (err) {
            setFallDetection(previous);
            useDeviceStore.getState().setCameraStatus?.(cameraId, {
                isAIProtect: previous === true,
            });
            LocalizedAlert.alert("Chăm sóc AI", errorMessage(err));
            return fallDetection;
        }
    }
    /**
     * Tải nhanh trạng thái mới nhất của tính năng nhận diện té ngã AI.
     */
    async function refreshFallDetection() {
        // Tải nhanh trạng thái nhận diện té ngã AI và trả về null nếu mất mạng để tránh vỡ UI
        try {
            const res = await cameraApi.fallDetection(cameraId);
            setFallDetection(res.data.enabled);
            setFallStats(res.data);
            useDeviceStore.getState().setCameraStatus?.(cameraId, { isAIProtect: res.data.enabled });
            return res.data;
        } catch {
            return null;
        }
    }
    /**
     * Bật hoặc tắt tính năng phân tích âm thanh YAMNet (Va đập & Kêu cứu).
     */
    async function toggleAudioDetection(desiredState?: boolean) {
        // Gọi API bật tắt phân tích âm thanh YAMNet và cảnh báo lỗi nếu không đổi được cấu hình
        try {
            const next = desiredState !== undefined ? desiredState : !audioDetection;
            const res = await cameraApi.setAudioDetection(next, cameraId);
            const actual = res.data?.enabled ?? next;
            setAudioDetection(actual);
            return actual;
        } catch (err) {
            LocalizedAlert.alert("Chăm sóc AI", errorMessage(err));
            return audioDetection;
        }
    }
    /**
     * Đổi hướng UI thành bước PTZ và gửi lệnh có kiểm tra quyền.
     * @param direction - Một trong UP, DOWN, LEFT hoặc RIGHT.
     * @returns Promise<boolean> cho biết lệnh xoay đã được xác nhận hay chưa.
     * @remarks Tác động: Tuần tự hóa lệnh xoay camera và không gửi lệnh chờ sang camera khác.
     */
    function move(direction: CameraMoveDirection): Promise<boolean> {
        const [x, y] = MOVE_STEPS[direction];
        return new Promise((resolve) => {
            pendingMoves.current.push({
                generation: generation.current,
                execute: () => run(() => cameraApi.move(x, y, cameraId), true),
                resolve,
            });
            drainPendingMove();
        });
    }
    /**
     * Bắt đầu bản ghi video hoặc dừng bản ghi đang chạy và lưu clip về mục Tải xuống.
     * @returns Promise<boolean> cho biết lệnh ghi hình / dừng ghi hình có thành công hay không.
     * @remarks Tác động: Ghi tệp trên server, lưu clip, tải lại thư viện và hiển thị thông báo; lỗi tải thư viện không phủ nhận lệnh ghi thành công.
     */
    async function record() {
        const operationGeneration = generation.current;
        // Nhánh 1: Nếu đang ghi hình thì gửi lệnh dừng quay và lưu file vừa quay được vào mục Tải xuống.
        if (isRecording || recordings.active) {
            const pending = pendingRecordSave.current;
            const elapsed = Math.max(1, recordingSeconds);
            return run(async () => {
                const stopRes = await cameraApi.stopRecord(cameraId);
                if (generation.current !== operationGeneration) return;
                pendingRecordSave.current = null;
                setIsRecording(false);
                const targetFile = stopRes?.data?.file;
                // Nếu backend trả về tên tệp vừa ghi thì gọi saveClip lưu lên Cloud; ngược lại báo lỗi cụ thể hoặc chưa có tệp.
                if (targetFile && cameraApi.saveClip) {
                    await cameraApi.saveClip(
                        {
                            file_name: targetFile,
                            started_at: pending?.startedAt || new Date().toISOString(),
                            duration: elapsed,
                        },
                        cameraId,
                    );
                    // Chỉ thông báo kết quả dừng quay và lưu video nếu vẫn đang ở đúng phiên camera hiện tại.
                    if (generation.current === operationGeneration) {
                        LocalizedAlert.alert(
                            "Ghi hình",
                            "Đã dừng quay và lưu video vào mục Tải xuống.",
                        );
                    }
                } else if (generation.current === operationGeneration) {
                    const errMsg = (stopRes?.data as { error?: string } | undefined)?.error;
                    LocalizedAlert.alert(
                        "Ghi hình",
                        errMsg || "Đã dừng quay nhưng chưa có tệp video để lưu.",
                    );
                }
                // Làm mới danh sách bản ghi sau khi dừng quay và bỏ qua lỗi để giữ thông báo thành công.
                try {
                    const result = await cameraApi.recordings(cameraId);
                    if (generation.current === operationGeneration)
                        setRecordings(result.data);
                } catch {
                    // Không ghi đè thông báo thành công khi làm mới danh sách phụ thất bại.
                }
            }, true);
        }
        // Nhánh 2: Chưa có bản ghi nào chạy -> bắt đầu quay mới và khởi tạo pendingRecordSave để theo dõi lưu tự động.
        const prevFiles = recordings.files;
        const started = await run(async () => {
            const recordRes = await cameraApi.record(cameraId);
            if (generation.current !== operationGeneration) return;
            const now = Date.now();
            pendingRecordSave.current = {
                startedAt: new Date(now).toISOString(),
                minEndAt: now + 300000,
                maxEndAt: now + 315000,
                activeFile: recordRes?.data?.file || null,
                prevFiles,
            };
            setRecordingSeconds(0);
            setIsRecording(true);
            // Tải lại danh sách bản ghi ngay sau khi bắt đầu quay và ghi nhận lỗi riêng nếu thất bại.
            try {
                const result = await cameraApi.recordings(cameraId);
                if (generation.current === operationGeneration) {
                    handleRecordingsUpdate(result.data);
                }
            } catch (err) {
                if (generation.current === operationGeneration)
                    setRecordings((previous) => ({
                        ...previous,
                        error: errorMessage(err),
                    }));
            }
        }, true);
        return started;
    }
    return {
        status,
        privacy,
        motion,
        alarm,
        liveUrl,
        loading,
        error,
        active,
        needsPairing,
        recordings,
        isRecording: isRecording || Boolean(recordings.active),
        isCapturing,
        recordingSeconds,
        refresh,
        pair,
        run,
        open,
        captureSnapshot,
        record,
        move,
        togglePrivacy,
        toggleMotion,
        toggleAlarm,
        fallDetection,
        fallStats,
        toggleFallDetection,
        refreshFallDetection,
        audioDetection,
        audioStats,
        toggleAudioDetection,
        overlay,
        setOverlay,
        toggleOverlay: () => setOverlay((prev) => !prev),
    };
}
/**
 * Chuẩn hóa lỗi API và lỗi thao tác để hiển thị cho người dùng.
 * @param error - Lỗi chưa xác định từ API hoặc trình xử lý liên kết.
 * @returns Thông báo ngắn, ưu tiên detail dạng chuỗi từ backend.
 */
function errorMessage(error: unknown): string {
    if (axios.isAxiosError(error)) {
        const detail = error.response?.data?.detail;
        return typeof detail === "string"
            ? detail
            : "Không kết nối được camera. Kiểm tra backend và mạng Wi-Fi.";
    }
    return error instanceof Error
        ? error.message
        : "Không thực hiện được thao tác camera.";
}
