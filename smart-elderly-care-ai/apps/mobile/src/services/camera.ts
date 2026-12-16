/**
 * TỔNG QUAN FILE: Lớp API client chuyên trách cho Camera AI, PTZ, lưu trữ video (Archive/HLS) và Intercom.
 * - Vai trò: Tập trung toàn bộ endpoint `/camera/*` giúp điều khiển camera TP-Link Tapo/RTSP, dò quét LAN,
 *   lấy timeline/coverage/HLS, chụp ảnh/cắt clip sự cố, bật tắt AI té ngã/âm thanh và thương lượng WebRTC loa-mic.
 * - Ai gọi / Nơi sử dụng: CameraDetailScreen, HomeScreen, DevicesScreen, IncidentDetailScreen, các store cảnh báo.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `sourceConfig(cameraId)` gắn query `camera_id` vào mọi request mà không lộ mật khẩu camera.
 *   2. `cameraApi.media` và `resolveIncidentMediaUrl` đổi đường dẫn nội bộ sang ticket/presigned URL an toàn
 *      để WebView, `<Image>` và `<Video>` phát trực tiếp không cần đính kèm JWT.
 */
/**
 * Định nghĩa API camera qua backend: liên kết, PTZ, cài đặt, bản ghi và signaling WebRTC.
 */
import api, { BASE_URL } from "./api";

/** Độ phân giải luồng video camera hỗ trợ chọn thủ công hoặc tự động. */
export type VideoQuality = "1080p" | "720p" | "auto";
/** Chế độ hình ảnh ngày / đêm (hồng ngoại) của camera. */
export type VideoMode = "day" | "night" | "auto";
/** Định danh tối giản của một nguồn camera đã đăng ký trong hệ thống. */
export interface CameraSource {
    id: string;
    name: string;
}
/** @param cameraId ID nguồn đã đăng ký trên backend. @returns Query định tuyến, không chứa credential. */
const sourceConfig = (cameraId?: string) => ({
    params: cameraId ? { camera_id: cameraId } : {},
});

/** Trạng thái kết nối live, tốc độ khung hình và quyền điều khiển PTZ của camera. */
export interface CameraStatus {
    id: string;
    device_id: string;
    name: string;
    connected: boolean;
    fps?: number | null;
    can_control: boolean;
}
/** Danh sách file ghi hình đang chạy và đã lưu trên thư mục cục bộ camera. */
export interface CameraRecordings {
    active: string | null;
    error: string | null;
    files: string[];
}

/** Bản ghi lưu trữ dài hạn (phân đoạn 24/7, sự cố AI, ảnh chụp hoặc clip thủ công). */
export interface ArchivedRecording {
    id: string;
    device_id: string;
    kind: "segment" | "incident" | "snapshot" | "manual_snapshot" | "manual_clip";
    started_at: string;
    duration: number;
    incident_id: string | null;
}
/** Trạng thái bộ suy luận AI phát hiện té ngã gắn với nguồn camera. */
export interface FallDetectionStatus {
    enabled: boolean;
    detected: boolean;
    last_fall: number | null;
    fall_count: number;
    latest_clip: string | null;
}
/** Trạng thái bộ phân tích âm thanh bất thường (va đập mạnh hoặc tiếng kêu cứu). */
export interface AudioDetectionStatus {
    enabled: boolean;
    model_loaded: boolean;
    /** false khi camera có hình nhưng không gửi tiếng */
    receiving?: boolean;
    /** false khi bộ nghe câu "cứu tôi" chưa được cài trên máy camera */
    keyword_ready?: boolean;
    detected: boolean;
    last_event: number | null;
    event_count: number;
    last_class: string | null;
    last_category: "IMPACT" | "DISTRESS" | null;
    last_confidence: number | null;
}
/** Con trỏ phân trang keyset cho API truy vấn lịch sử bản ghi archive. */
export interface ArchiveCursor { after_time: string; after_id: string }
/** Khoảng thời gian có dữ liệu ghi hình liên tục để tô thanh timeline phát lại. */
export interface ArchiveCoverage { start: string; end: string }
/** Một đoạn video nằm trong phiên phát HLS archive. */
export interface HlsRecording { id: string; started_at: string; duration: number }
/** Phiên phát HLS gộp kèm đường dẫn playlist đã chuẩn hóa và thời điểm hết hạn. */
export interface HlsSession { url: string; expires_at: number; items: HlsRecording[] }
/** Bộ hàm gọi REST API điều khiển camera, archive video, AI sự cố và loa đàm thoại hai chiều. */
export const cameraApi = {
    /** Tạo phiên phát HLS cho một khoảng thời gian lưu trữ và ghép `BASE_URL` vào đường dẫn playlist. */
    hls: async (start: string, end: string, cameraId?: string): Promise<HlsSession> => {
        const { data } = await api.get<{ path: string; expires_at: number; items: HlsRecording[] }>("/camera/archive/hls", {
            params: { camera_id: cameraId, start, end },
            timeout: 35000,
        });
        return { ...data, url: BASE_URL.replace(/\/$/, "") + data.path };
    },
    /** Truy vấn danh sách bản ghi archive theo khoảng thời gian, hỗ trợ phân trang con trỏ và lọc loại `kinds`. */
    timeline: (start: string, end: string, cameraId?: string, cursor?: ArchiveCursor, kinds?: string) =>
        api.get<{ items: ArchivedRecording[]; next: ArchiveCursor | null }>("/camera/archive", {
            params: { camera_id: cameraId, start, end, ...cursor, ...(kinds ? { kinds } : {}) },
        }),
    /** Lấy các dải thời gian đã phủ sóng ghi hình để vẽ thanh timeline playback. */
    coverage: (start: string, end: string, cameraId?: string) =>
        api.get<{ items: ArchiveCoverage[] }>("/camera/archive/coverage", {
            params: { camera_id: cameraId, start, end },
            timeout: 35000,
        }),
    /** Xin URL phát lại hoặc tải xuống cho một bản ghi archive cụ thể. */
    playback: (id: string, cameraId?: string, download = false) =>
        api.get<{ url: string; expires_in: number }>(`/camera/archive/${id}/playback`, {
            params: { ...sourceConfig(cameraId).params, download },
        }),
    /** Xóa một bản ghi archive khỏi kho lưu trữ theo ID. */
    deleteArchive: (id: string, cameraId?: string) =>
        api.delete<{ deleted: string }>(`/camera/archive/${id}`, sourceConfig(cameraId)),
    /** Chụp ngay một khung hình ảnh tĩnh từ luồng camera và lưu vào archive. */
    saveSnapshot: (cameraId?: string) =>
        api.post<{ id: string; kind: string; started_at: string; url: string }>(
            "/camera/archive/snapshot",
            {},
            { ...sourceConfig(cameraId), timeout: 20000 },
        ),
    /** Trích xuất và lưu một đoạn clip thủ công từ tệp hoặc mốc thời gian ghi hình. */
    saveClip: (
        payload: { file_name?: string; recording_id?: string; started_at?: string; duration?: number },
        cameraId?: string,
    ) =>
        api.post<{ id: string; kind: string; started_at: string; url: string }>(
            "/camera/archive/clip",
            payload,
            { ...sourceConfig(cameraId), timeout: 45000 },
        ),
    /**
     * Kiểm tra camera đã được liên kết trong hệ thống hay chưa.
     * @returns Promise chứa cờ paired từ backend.
     */
    setup: (cameraId?: string) =>
        api.get<{ paired: boolean }>("/camera/setup", sourceConfig(cameraId)),
    /** @returns Các nguồn camera đã cấu hình mà người dùng được phép xem. */
    sources: () => api.get<CameraSource[]>("/camera/sources"),
    /** Dò quét camera RTSP/ONVIF trong mạng nội bộ */
    discover: () =>
        api.get<{
            found: Array<{
                ip: string;
                name: string;
                brand: string;
                port: number;
                status: string;
                rtsp_url?: string;
            }>;
        }>("/camera/discover"),
    /** Kiểm tra kết nối RTSP của camera trực tiếp qua cổng mạng */
    probe: (streamUrl: string) =>
        api.post<{
            success: boolean;
            reachable: boolean;
            message: string;
            brand?: string;
        }>("/camera/probe", { stream_url: streamUrl }),
    /** @param cameraId Nguồn cần đọc. @returns Chế độ ngày/đêm thực tế. */
    videoMode: (cameraId?: string) =>
        api.get<{ mode: VideoMode }>(
            "/camera/video-mode",
            sourceConfig(cameraId),
        ),
    /** @param mode Chế độ ngày/đêm. @param cameraId Nguồn cần đổi. @returns Chế độ camera xác nhận; gửi lệnh tới Tapo. */
    setVideoMode: (mode: VideoMode, cameraId?: string) =>
        api.post<{ mode: VideoMode }>(
            "/camera/video-mode",
            { mode },
            sourceConfig(cameraId),
        ),
    /**
     * Gửi mã liên kết camera cho tài khoản đang đăng nhập.
     * @param code - Mã liên kết được cấu hình trên server.
     * @returns Promise phản hồi liên kết từ backend.
     * @remarks Tác động: Có thể tạo thiết bị và gắn camera vào nhà của chủ tài khoản.
     */
    pair: (code: string) => api.post("/camera/pair", { code }),
    /**
     * Đọc metadata, trạng thái kết nối và quyền camera.
     * @returns Promise chứa trạng thái và quyền của camera.
     */
    status: (cameraId?: string) =>
        api.get<CameraStatus>("/camera", sourceConfig(cameraId)),
    /**
     * Gửi bước quay ngang/dọc của camera.
     * @param x - Bước quay ngang trong giới hạn backend.
     * @param y - Bước quay dọc trong giới hạn backend.
     * @returns Promise phản hồi PTZ.
     * @remarks Tác động: Xoay camera; backend yêu cầu quyền quản lý thiết bị.
     */
    move: (x: number, y: number, cameraId?: string) =>
        api.post("/camera/ptz", { x, y }, sourceConfig(cameraId)),
    /**
     * Đọc cài đặt che ống kính của Tapo.
     * @returns Promise chứa enabled dạng on/off.
     */
    privacy: (cameraId?: string) =>
        api.get<{ result: { enabled: string } }>(
            "/camera/privacy",
            sourceConfig(cameraId),
        ),
    /**
     * Đặt trạng thái riêng tư của camera.
     * @param enabled - true để che ống kính, false để bật lại hình.
     * @returns Promise phản hồi thay đổi cài đặt.
     * @remarks Tác động: Thay đổi cài đặt trên camera sau khi backend kiểm tra quyền.
     */
    setPrivacy: (enabled: boolean, cameraId?: string) =>
        api.post("/camera/privacy", { enabled }, sourceConfig(cameraId)),
    /** Đồng bộ cờ privacy vào cấu hình thiết bị để Home và CameraDetail dùng chung trạng thái. */
    updatePrivacyConfig: (enabled: boolean, cameraId?: string) =>
        cameraId
            ? api.patch(`/devices/${cameraId}/config`, { is_sleep: enabled })
            : Promise.resolve(),
    /**
     * Đọc cài đặt phát hiện chuyển động Tapo.
     * @returns Promise chứa enabled dạng on/off.
     */
    motion: (cameraId?: string) =>
        api.get<{ result: { enabled: string } }>(
            "/camera/motion",
            sourceConfig(cameraId),
        ),
    /**
     * Bật/tắt phát hiện chuyển động Tapo, độc lập AI YOLO.
     * @param enabled - Trạng thái phát hiện chuyển động mong muốn.
     * @returns Promise phản hồi thay đổi cài đặt.
     * @remarks Tác động: Ghi cấu hình camera có kiểm tra quyền quản lý.
     */
    setMotion: (enabled: boolean, cameraId?: string) =>
        api.post("/camera/motion", { enabled }, sourceConfig(cameraId)),
    /** Kiểm tra trạng thái còi hú cảnh báo tích hợp trên camera. */
    alarm: (cameraId?: string) =>
        api.get<{ enabled: boolean }>("/camera/alarm", sourceConfig(cameraId)),
    /** Bật hoặc tắt còi báo động vật lý trên camera. */
    setAlarm: (enabled: boolean, cameraId?: string) =>
        api.post<{ enabled: boolean }>("/camera/alarm", { enabled }, sourceConfig(cameraId)),
    /** Đọc trạng thái và thống kê gần nhất của AI phát hiện té ngã. */
    fallDetection: (cameraId?: string) =>
        api.get<FallDetectionStatus>(
            "/camera/fall-detection",
            sourceConfig(cameraId),
        ),
    /** Bật hoặc tắt mô hình AI phát hiện té ngã trên camera tương ứng. */
    setFallDetection: (enabled: boolean, cameraId?: string) =>
        api.post<{ enabled: boolean }>(
            "/camera/fall-detection",
            { enabled },
            sourceConfig(cameraId),
        ),
    /** Đọc trạng thái và sự kiện gần nhất của bộ nhận diện âm thanh bất thường. */
    audioDetection: (cameraId?: string) =>
        api.get<AudioDetectionStatus>(
            "/camera/audio-detection",
            sourceConfig(cameraId),
        ),
    /** Bật hoặc tắt bộ nhận diện âm thanh khẩn cấp qua micro camera. */
    setAudioDetection: (enabled: boolean, cameraId?: string) =>
        api.post<{ enabled: boolean }>(
            "/camera/audio-detection",
            { enabled },
            sourceConfig(cameraId),
        ),
    /**
     * Lấy bản ghi đang chạy, lỗi và danh sách tệp hoàn tất trên server.
     * @returns Promise chứa CameraRecordings.
     */
    recordings: (cameraId?: string) =>
        api.get<CameraRecordings>("/camera/recordings", sourceConfig(cameraId)),
    /**
     * Yêu cầu dịch vụ camera ghi video RTSP trong 30 giây.
     * @returns Promise phản hồi bắt đầu ghi hình.
     * @remarks Tác động: Server chạy FFmpeg và tạo tệp MP4.
     */
    record: (cameraId?: string) =>
        api.post<{ file?: string; status?: string }>("/camera/recordings", { seconds: 300 }, sourceConfig(cameraId)),
    /** Dừng sớm tác vụ ghi hình thủ công đang chạy trên server. */
    stopRecord: (cameraId?: string) =>
        api.post<{ file?: string; status?: string }>("/camera/recordings/stop", {}, sourceConfig(cameraId)),
    /**
     * Trao đổi SDP audio qua backend đã xác thực.
     * @param cameraId - ID camera phải khớp camera được cấu hình.
     * @param mode - listen chỉ nhận âm thanh; talk cho phép truyền mic.
     * @param sdp - Offer audio chứa ICE candidate.
     * @param signal - Tín hiệu hủy request khi đóng phiên.
     * @returns Promise chứa SDP answer từ go2rtc.
     * @remarks Tác động: Mở thương lượng WebRTC; backend kiểm tra quyền nghe/nói và riêng tư.
     */
    intercomOffer: (
        cameraId: string,
        mode: "listen" | "talk",
        sdp: string,
        signal?: AbortSignal,
    ) =>
        api.post<{ type: "answer"; sdp: string }>(
            "/camera/intercom/offer",
            {
                camera_id: cameraId,
                mode,
                sdp,
            },
            { ...sourceConfig(cameraId), signal, timeout: 25000 },
        ),
    /**
     * Phát câu nhắc nhở giọng nói tiếng Việt qua loa camera.
     */
    speak: (text: string, cameraId?: string, force: boolean = true, volume?: number) =>
        api.post<{ ok: boolean; dst?: string; bytes?: number }>(
            "/camera/speaker/speak",
            { text, force, ...(volume !== undefined ? { volume } : {}) },
            { ...sourceConfig(cameraId), timeout: 25000 },
        ),
    /** Phát bản thu "giữ để nói" ra loa camera sau khi server lọc nhiễu; trả về khi loa đã phát xong. */
    talk: (recording: FormData, cameraId?: string) =>
        api.post<{ ok: boolean }>("/camera/speaker/talk", recording, {
            ...sourceConfig(cameraId),
            headers: { "Content-Type": "multipart/form-data" },
            timeout: 60000,
        }),
    /** Chuyển bản thu "giữ để nói" thành văn bản tiếng Việt. */
    transcribeTalk: (recording: FormData, cameraId?: string) =>
        api.post<{ text: string }>("/camera/speaker/transcribe", recording, {
            ...sourceConfig(cameraId),
            headers: { "Content-Type": "multipart/form-data" },
            timeout: 25000,
        }),
    /** Đọc cấu hình âm lượng và trạng thái bật/tắt loa của camera. */
    getSpeakerVolume: (cameraId?: string) =>
        api.get<{ volume: number; enabled?: boolean }>("/camera/speaker/volume", sourceConfig(cameraId)),
    /** Cập nhật mức âm lượng hoặc trạng thái loa camera. */
    setSpeakerVolume: (volume: number, cameraId?: string, enabled?: boolean) =>
        api.put<{ volume: number; enabled?: boolean }>(
            "/camera/speaker/volume",
            { volume, ...(enabled !== undefined ? { enabled } : {}) },
            sourceConfig(cameraId),
        ),
    // WebView/trình duyệt không giữ mật khẩu camera hoặc JWT đăng nhập.
    /**
     * Xin ticket ngắn hạn cho một tài nguyên và ghép URL để trình phát mở.
     * @param resource - live.mjpg, snapshot.jpg hoặc recordings/<tệp hợp lệ>.
     * @returns Promise chứa URL media có ticket giới hạn tài nguyên.
     * @remarks Tác động: Gọi API cấp ticket; URL không chứa credential Tapo hoặc JWT đăng nhập.
     */
    media: async (
        resource: string,
        cameraId?: string,
        quality: VideoQuality = "auto",
        overlay: boolean = false,
    ) => {
        const { data } = await api.post<{ path: string }>(
            "/camera/ticket",
            {
                resource,
                quality,
                overlay,
            },
            sourceConfig(cameraId),
        );
        return BASE_URL.replace(/\/$/, "") + data.path;
    },
};

/**
 * Chuyển đổi đường dẫn media sự cố (`/recordings/...`, `/api/v1/.../playback`, hoặc URL đầy đủ)
 * thành URL trực tiếp (presigned S3 hoặc ticket camera) để `<Image>` / `<Video>` phát được.
 */
export async function resolveIncidentMediaUrl(
    rawUrl?: string | null,
    cameraId?: string,
): Promise<string | null> {
    // Trả về null ngay khi đường dẫn media sự cố rỗng hoặc toàn khoảng trắng để tránh render URL lỗi.
    if (!rawUrl || !rawUrl.trim()) return null;
    const clean = rawUrl.trim();
    // Trường hợp đã là URL hoàn chỉnh (S3 presigned, http/https, data URI hoặc file cục bộ) thì dùng thẳng
    if (/^(https?:|data:|file:)/i.test(clean)) return clean;

    // Nhận diện đường dẫn archive playback theo UUID để xin link phát lại có chữ ký từ API
    const archiveMatch = clean.match(/\/camera\/archive\/([0-9a-fA-F-]{36})\/playback/);
    if (archiveMatch) {
        // Xin presigned URL phát lại video archive từ API camera, bỏ qua lỗi mạng để fallback sang ghép URL gốc.
        try {
            const { data } = await cameraApi.playback(archiveMatch[1], cameraId);
            if (data?.url) return data.url;
        } catch {
            // Fallback xuống ghép URL gốc nếu không lấy được presigned URL
        }
    }

    if (clean.startsWith("/recordings/")) {
        // Xin vé truy cập media có chữ ký từ API và fallback ghép URL gốc khi lỗi
        try {
            return await cameraApi.media(clean.slice(1), cameraId);
        } catch {
            // Fallback xuống ghép URL gốc nếu không xin được ticket
        }
    }

    // Ghép origin backend với đường dẫn tương đối làm phương án dự phòng cuối cùng
    const origin = (BASE_URL || "").replace(/\/api\/v1\/?$/, "");
    return `${origin}${clean.startsWith("/") ? "" : "/"}${clean}`;
}
