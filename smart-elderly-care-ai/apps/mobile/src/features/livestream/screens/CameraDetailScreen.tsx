/**
 * ============================================================================
 * TỔNG QUAN FILE: CameraDetailScreen.tsx (apps/mobile/src/features/livestream/screens/)
 * ============================================================================
 * - Vai trò: Màn hình chi tiết camera chính, ghép nối thanh tiêu đề, khung xem trực tiếp,
 *   thanh 4 thao tác nhanh, panel điều khiển (Talk / Call / Pan-Tilt), lưới 5 chức năng,
 *   danh sách Video sự cố, nút gọi khẩn cấp SOS 115 và các modal Xem lại & Tải xuống,
 *   Cài đặt camera, Chăm sóc AI, Cấu hình RTSP và Xác nhận xóa thiết bị.
 * - Ai gọi / Nơi sử dụng:
 *   + `AppNavigator.tsx`: đăng ký route `<Stack.Screen name="CameraDetail" component={CameraDetailScreen} />`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1) Kiểm tra quyền xem camera (`canViewCamera`); nếu bị thu hồi quyền thì báo lỗi và quay lại.
 *   2) Xác định `effectiveCameraId` theo ưu tiên `route.params` -> `useDeviceStore.camera` ->
 *      camera đầu tiên trong `iotDevices`, rồi khởi tạo `useCameraConnection` và `useCameraIntercom`.
 *   3) Đồng bộ âm lượng loa vật lý của camera với `useCameraSpeakerVolumeStore` và debounce
 *      lưu lên API (`setSpeakerVolume`) 250ms để tránh gửi quá nhiều request khi kéo thanh trượt.
 *   4) Quản lý modal `"recordings"` (gồm tab `"playback"` dùng `CameraTimeline` và tab `"download"`
 *      hiển thị ảnh chụp/clip thủ công trong 30 ngày từ AWS S3), modal `"ai_care"`, `"settings"`,
 *      modal cấu hình RTSP và modal xóa camera.
 * ============================================================================
 */
import React, { useState, useEffect, useRef, useMemo } from "react";
import {
    ActivityIndicator,
    Animated,
    Image,
    Modal,
    Platform,
    ScrollView,
    StatusBar,
    StyleSheet,
    TouchableOpacity,
    View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
    LocalizedAlert,
    LocalizedText as Text,
} from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";
import { useAlertStore } from "../../../store/useAlertStore";
import { useAuthStore } from "../../../store/useAuthStore";
import { launchEmergencyCall } from "../../../services/emergency";
import CameraViewer from "../components/CameraViewer";
import CameraTimeline, { prefetchCameraPlayback } from "../components/CameraTimeline";
import ArchivePlayer from "../components/ArchivePlayer";
import downloadVideo from "../services/downloadVideo";
import { cameraApi, type VideoQuality, type ArchivedRecording } from "../../../services/camera";
import { useCameraConnection } from "../hooks/useCameraConnection";
import { useCameraIntercom } from "../hooks/useCameraIntercom";
import CameraDetailHeader from "../components/CameraDetailHeader";
import CameraSettings from "../components/CameraSettings";
import CameraAiCareSettings from "../components/CameraAiCareSettings";
import { useDeviceStore } from "../../../store/useDeviceStore";
import {
    cameraSpeakerVolumeKey,
    useCameraSpeakerVolumeStore,
} from "../../../store/useCameraSpeakerVolumeStore";
import { devicesApi } from "../../../services/deviceService";
import { StepCameraRtspConfig } from "../../devices/components/add-device/StepCameraRtspConfig";
import { DeleteDeviceConfirmModal } from "../../devices/components/devices/DeleteDeviceConfirmModal";
import QuickActionBar from "../components/QuickActionBar";
import FunctionGrid from "../components/FunctionGrid";
import CameraControlPanel, {
    CameraPanel,
} from "../components/CameraControlPanel";
import CameraControlIcon from "../components/CameraControlIcon";
import type { CameraMoveDirection } from "../hooks/useCameraConnection";
import { getAlertConfig, formatFriendlyTime } from "../../alerts/utils/alertConfig";
import { cameraDetailStyles as styles } from "./cameraDetailStyles";

/** Props điều hướng và tham số route đầu vào cho màn hình chi tiết camera. */
interface Props {
    /** Đối tượng điều hướng dùng để quay lại hoặc chuyển sang màn hình sự cố/cảnh báo/SOS. */
    navigation: {
        goBack: () => void;
        navigate?: (screen: string, params?: any) => void;
    };
    /** Tham số truyền từ màn hình trước (ID camera, tên, phòng, streamUrl, tab hoặc panel mở sẵn). */
    route?: {
        params?: {
            cameraId?: string;
            cameraName?: string;
            room?: string;
            streamUrl?: string;
            tab?: "playback";
            initialPanel?: CameraPanel;
        };
    };
}

/** Loại modal phụ đang mở trên màn hình chi tiết camera (Cài đặt, Bản ghi, Chăm sóc AI hoặc đóng). */
type DetailSheet = "settings" | "recordings" | "ai_care" | null;

const archiveFilesCache = new Map<
    string,
    { items: ArchivedRecording[]; fetchedAt: number }
>();
const ARCHIVE_FILES_CACHE_TTL_MS = 30_000;

/**
 * Màn hình chi tiết camera: ghép các component giao diện với hook kết nối video/audio và các modal phụ.
 * @param props - Điều hướng và tham số camera được chọn.
 * @param props.navigation - Bộ điều hướng dùng cho thao tác quay lại hoặc mở màn hình liên quan.
 * @param props.route - Chứa ID, tên, phòng, URL luồng và tab/panel khởi tạo (nếu có).
 * @returns Cây giao diện màn hình chi tiết camera theo theme hiện tại.
 * @remarks Tác động: Các hook tự quản lý polling/WebRTC; thao tác SOS và mở video sự kiện có thể chuyển màn hình.
 */
export default function CameraDetailScreen({ navigation, route }: Props) {
    // Lấy vùng an toàn tai thỏ/thanh điều hướng và bảng màu theme hiện tại.
    const insets = useSafeAreaInsets();
    const { colors, isDarkMode } = useTheme();
    // Trạng thái mở modal cấu hình đường dẫn RTSP của camera.
    const [showRtspConfigModal, setShowRtspConfigModal] = useState<boolean>(false);
    // Kiểm tra vai trò và quyền hạn từ store xác thực để phân quyền xem camera và quản trị thiết bị.
    const { permissions, userRole, role } = useAuthStore();
    const isOwnerOrAdmin =
        userRole === 'admin' ||
        role === 'admin' ||
        userRole === 'owner' ||
        role === 'owner' ||
        permissions?.is_owner === true ||
        permissions?.role_in_house === 'OWNER';
    const canViewCamera = isOwnerOrAdmin || Boolean(permissions?.can_view_camera);

    // Theo dõi quyền xem camera để cảnh báo và thoát khỏi màn hình khi chủ hộ thu hồi quyền
    useEffect(() => {
        // Chặn truy cập trái phép khi không còn quyền xem camera bằng cách báo lỗi và quay lại màn trước
        if (!canViewCamera) {
            LocalizedAlert.alert(
                "Không có quyền truy cập",
                "Chủ hộ đã tắt quyền xem camera đối với tài khoản này. Vui lòng liên hệ Chủ hộ để được mở quyền."
            );
            navigation.goBack();
        }
    }, [canViewCamera]);

    // Camera viền cam là đích chung của PTZ, ghi hình, snapshot và đàm thoại.
    const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
    const removeIoTDevice = useDeviceStore((state) => state.removeIoTDevice);
    // Đóng bảng tùy chọn hiện tại và mở modal xác nhận xóa thiết bị camera đang xem
    const handleDeleteCamera = () => {
        setSheet(null);
        setShowDeleteModal(true);
    };
    // Xóa thiết bị camera khỏi danh sách IoT theo ID đang chọn rồi đóng modal và quay lại
    const handleConfirmDeleteCamera = () => {
        const targetId = selectedCameraId || route?.params?.cameraId;
        if (targetId) {
            removeIoTDevice(targetId);
        }
        setShowDeleteModal(false);
        navigation.goBack();
    };

    // Lấy thông tin camera mặc định từ store phòng trường hợp mở màn hình không có route.params đầy đủ.
    const storeCamera = useDeviceStore((state) => state.camera);
    const iotDevices = useDeviceStore((state) => state.iotDevices);
    const defaultCam = (iotDevices || []).find((d) => d.type === "camera");

    // Tính toán ID, tên, vị trí phòng và streamUrl hiệu lực theo thứ tự ưu tiên: route.params -> storeCamera -> defaultCam.
    const effectiveCameraId =
        route?.params?.cameraId ||
        storeCamera?.id ||
        defaultCam?.id ||
        undefined;
    const effectiveCameraName = (
        route?.params?.cameraName ||
        storeCamera?.name ||
        defaultCam?.name ||
        "Camera"
    ).replace(/^Camera\s+Camera\s+/i, "Camera ");
    const effectiveRoom =
        route?.params?.room ||
        storeCamera?.room ||
        defaultCam?.location ||
        "Phòng khách";
    const effectiveStreamUrl =
        route?.params?.streamUrl ||
        storeCamera?.streamUrl ||
        defaultCam?.streamUrl ||
        "";

    // ID camera đang được chọn điều khiển (có thể đổi khi người dùng bấm chọn ô khác trong lưới 2x2).
    const [selectedCameraId, setSelectedCameraId] = useState<string | undefined>(
        effectiveCameraId,
    );
    // Chất lượng video luồng trực tiếp ("1080p" | "720p" | "auto").
    const [quality, setQuality] = useState<VideoQuality>("auto");
    // Khởi tạo hook kết nối video/cài đặt và hook đàm thoại/âm thanh WebRTC cho camera đang chọn.
    const connection = useCameraConnection(selectedCameraId, quality);
    const intercom = useCameraIntercom(connection, selectedCameraId);
    // Đọc/ghi mức âm lượng loa phần cứng của camera được cache cục bộ theo cameraId.
    const cachedCameraSpeakerVolume = useCameraSpeakerVolumeStore(
        (state) => state.volumes[cameraSpeakerVolumeKey(selectedCameraId)],
    );
    const setCachedCameraSpeakerVolume = useCameraSpeakerVolumeStore((state) => state.setVolume);
    const [cameraSpeakerVolume, setCameraSpeakerVolume] = useState(cachedCameraSpeakerVolume ?? 80);
    // Danh sách sự cố từ store; lọc chỉ giữ sự cố có video clip thuộc đúng camera đang xem.
    const allIncidents = useAlertStore((state) => state.incidents);
    // Chỉ sự cố có video ghi hình của camera đang xem.
    const incidents = useMemo(
        () => allIncidents.filter((i) => i.video_clip_url && (!effectiveCameraId || !i.device_id || i.device_id === effectiveCameraId)),
        [allIncidents, effectiveCameraId],
    );
    // Đồng bộ thống kê giám sát AI từ store sự cố thật (không bị mất khi container camera khởi động lại).
    const syncedFallStats = useMemo(() => {
        const camFalls = allIncidents.filter(
            (i) =>
                (!effectiveCameraId || !i.device_id || i.device_id === effectiveCameraId) &&
                (i.alert_type === "FALL_DETECTED" || i.alert_type === "AI_FALL_DETECTED"),
        );
        const latestFallTs = camFalls[0]?.created_at
            ? Math.floor(Date.parse(camFalls[0].created_at) / 1000)
            : null;
        return {
            enabled: connection.fallStats?.enabled ?? connection.fallDetection === true,
            detected: connection.fallStats?.detected ?? false,
            fall_count: Math.max(connection.fallStats?.fall_count ?? 0, camFalls.length),
            last_fall: connection.fallStats?.last_fall ?? (Number.isFinite(latestFallTs) ? latestFallTs : null),
            latest_clip:
                connection.fallStats?.latest_clip ??
                (incidents[0]?.video_clip_url ? "Đã lưu clip sự cố" : null),
        };
    }, [allIncidents, connection.fallDetection, connection.fallStats, effectiveCameraId, incidents]);
    // Điều hướng sang màn hình IncidentDetail kèm đầy đủ thông tin và video clip của sự cố đã chọn.
    const openIncidentVideo = (item: (typeof incidents)[number]) =>
        navigation.navigate?.("IncidentDetail", {
            incidentId: item.id,
            id: item.id,
            type: item.alert_type === "FALL_DETECTED" ? "FALL" : item.alert_type,
            alert_type: item.alert_type,
            alert_level: item.alert_level || "CRITICAL",
            time: item.created_at ?? new Date().toISOString(),
            created_at: item.created_at ?? new Date().toISOString(),
            message: item.message,
            clipAvailable: true,
            thumbnail_url: item.thumbnail_url ?? null,
            video_clip_url: item.video_clip_url ?? null,
            is_acknowledged: item.is_acknowledged ?? false,
        });
    // Panel Talk/Call/Pan-Tilt đang mở; null để hiện Function Grid.
    const [panel, setPanel] = useState<CameraPanel>(null);
    // Hiện/ẩn thanh kéo âm lượng khi nhấn nút loa trên QuickActionBar.
    const [showVolumeControl, setShowVolumeControl] = useState(false);
    // Timer và dữ liệu tạm phục vụ debounce lưu âm lượng loa camera lên backend.
    const cameraSpeakerVolumeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingCameraSpeakerVolume = useRef<{ volume: number; cameraId?: string } | null>(null);
    // Modal cài đặt, Chăm sóc AI hoặc danh sách Playback đang hiển thị.
    const [sheet, setSheet] = useState<DetailSheet>(route?.params?.tab === "playback" ? "recordings" : null);
    // URI video hoặc ảnh xem trước trong tab Tải xuống của modal bản ghi.
    const [recordingUri, setRecordingUri] = useState("");
    const [previewImageUri, setPreviewImageUri] = useState("");
    // Tab hiện tại trong modal Bản ghi: "playback" (Xem lại) hoặc "download" (Tải xuống).
    const [archiveTab, setArchiveTab] = useState<"playback" | "download">("playback");
    // Danh sách tệp ảnh chụp/video thủ công đã lưu và trạng thái đang tải/tải xuống/xóa.
    const [archiveFiles, setArchiveFiles] = useState<ArchivedRecording[]>(
        () => archiveFilesCache.get(selectedCameraId || "__default__")?.items ?? [],
    );
    const [loadingArchive, setLoadingArchive] = useState(false);
    const [downloadingId, setDownloadingId] = useState<string | null>(null);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    // Bộ đếm request tránh xung đột kết quả phát/tải tệp và giá trị Animated chuyển tab bản ghi.
    const recordingRequest = useRef(0);
    const archiveFade = useRef(new Animated.Value(1)).current;
    // Ref & tọa độ Y để cuộn thẳng tới thẻ "Video sự cố" trên dashboard.
    const dashboardScrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);
    const incidentSectionYRef = useRef(0);
    // Tạo hiệu ứng mờ dần hiển thị mượt mà mỗi khi mở sheet hoặc đổi tab xem bản ghi
    useEffect(() => {
        if (sheet === "recordings") {
            archiveFade.setValue(0.35);
            Animated.timing(archiveFade, {
                toValue: 1,
                duration: 200,
                useNativeDriver: Platform.OS !== "web",
            }).start();
        }
    }, [sheet, archiveTab]);
    // Nạp trước coverage + HLS hôm nay khi camera đang online để mở Xem lại tức thì.
    useEffect(() => {
        if (connection.active && connection.status?.connected) {
            prefetchCameraPlayback(selectedCameraId);
        }
    }, [connection.active, connection.status?.connected, selectedCameraId]);
    useEffect(() => {
        if (route?.params?.tab === "playback") {
            intercom.stop();
            setSheet("recordings");
        }
    }, [route?.params]);
    // Khởi tạo panel điều khiển mặc định theo tham số initialPanel truyền từ màn hình trước
    useEffect(() => {
        if (route?.params?.initialPanel) {
            setPanel(route.params.initialPanel);
        }
    }, [route?.params?.initialPanel]);
    // Xóa URI phát lại cũ và tăng bộ đếm request để hủy kết quả cũ khi đổi camera
    useEffect(() => {
        setRecordingUri("");
        setPreviewImageUri("");
        return () => { recordingRequest.current++; };
    }, [selectedCameraId, sheet]);
    // Tải danh sách ảnh chụp và clip thủ công trong 30 ngày gần nhất của camera đang chọn
    const loadArchiveFiles = async (force = false) => {
        if (!cameraApi.timeline) return;
        const key = selectedCameraId || "__default__";
        const cached = archiveFilesCache.get(key);
        if (cached) {
            setArchiveFiles(cached.items);
            if (!force && Date.now() - cached.fetchedAt < ARCHIVE_FILES_CACHE_TTL_MS) {
                return;
            }
        }
        if (!cached) setLoadingArchive(true);
        // Gọi API timeline lấy danh sách lưu trữ 30 ngày và giữ UI ổn định nếu mất kết nối
        try {
            const now = new Date();
            const past = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
            const { data } = await cameraApi.timeline(
                past.toISOString(),
                now.toISOString(),
                selectedCameraId,
                undefined,
                "manual_snapshot,manual_clip",
            );
            const items = [...(data?.items || [])].sort(
                (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
            );
            archiveFilesCache.set(key, { items, fetchedAt: Date.now() });
            setArchiveFiles(items);
        } catch {
            // Không ngắt giao diện khi chưa tải được danh sách lưu trữ
        } finally {
            setLoadingArchive(false);
        }
    };

    // Tải lại danh sách tệp lưu trữ khi mở tab tải xuống mà không làm gián đoạn luồng live
    useEffect(() => {
        if (sheet === "recordings" && archiveTab === "download") {
            void loadArchiveFiles();
        }
    }, [sheet, archiveTab, selectedCameraId]);

    // Lấy URL playback để phát video, xem ảnh chụp nhanh hoặc tải tệp về thiết bị theo yêu cầu
    const openArchiveRecording = async (item: ArchivedRecording, download = false) => {
        const request = ++recordingRequest.current;
        if (download) setDownloadingId(item.id);
        // Gọi API playback và bắt lỗi tải tệp để báo người dùng thay vì treo trạng thái đang tải
        try {
            const result = await cameraApi.playback?.(item.id, selectedCameraId, download);
            if (result?.data?.url && request === recordingRequest.current) {
                // Phân nhánh giữa tải tệp xuống máy, xem trước ảnh chụp hoặc phát video dựa trên cờ download
                if (download) {
                    await downloadVideo(result.data.url);
                    LocalizedAlert.alert("Tải xuống", "Đang bắt đầu tải tệp xuống thiết bị.");
                } else if (item.kind === "manual_snapshot" || item.kind === "snapshot") {
                    setRecordingUri("");
                    setPreviewImageUri(result.data.url);
                } else {
                    setPreviewImageUri("");
                    setRecordingUri(result.data.url);
                }
            }
        } catch {
            // Chỉ hiện cảnh báo lỗi tải tệp nếu yêu cầu đó vẫn là lượt bấm mới nhất hiện tại
            if (request === recordingRequest.current)
                LocalizedAlert.alert(download ? "Tải xuống" : "Xem lại", "Không tải được tệp. Vui lòng thử lại.");
        } finally {
            if (download && request === recordingRequest.current) setDownloadingId(null);
        }
    };

    // Gửi yêu cầu xóa tệp lưu trữ trên camera và loại bỏ khỏi danh sách hiển thị ngay
    const deleteArchiveRecording = async (item: ArchivedRecording) => {
        if (deletingId) return;
        setDeletingId(item.id);
        // Thực thi xóa tệp lưu trữ và bắt lỗi để báo thử lại đồng thời mở khóa nút xóa
        try {
            await cameraApi.deleteArchive(item.id, selectedCameraId);
            setArchiveFiles((prev) => {
                const next = prev.filter((f) => f.id !== item.id);
                archiveFilesCache.set(selectedCameraId || "__default__", {
                    items: next,
                    fetchedAt: Date.now(),
                });
                return next;
            });
        } catch {
            LocalizedAlert.alert("Xóa tệp", "Không xóa được tệp. Vui lòng thử lại.");
        } finally {
            setDeletingId(null);
        }
    };

    // Lấy đường dẫn media bản ghi cục bộ theo tên tệp để phát trực tiếp hoặc tải về máy
    const openRecording = async (file: string, download = false) => {
        const request = ++recordingRequest.current;
        if (download) setDownloadingId(file);
        // Nạp URI video bản ghi và bắt lỗi mạng hoặc thiếu tệp để thông báo người dùng thử lại
        try {
            const uri = await cameraApi.media("recordings/" + file, selectedCameraId);
            if (request === recordingRequest.current) {
                if (download) await downloadVideo(uri);
                else setRecordingUri(uri);
            }
        } catch {
            // Chặn thông báo lỗi từ yêu cầu tải video cũ khi người dùng đã chuyển sang tệp khác
            if (request === recordingRequest.current)
                LocalizedAlert.alert(download ? "Tải xuống" : "Xem lại", "Không tải được video. Vui lòng thử lại.");
        } finally {
            if (download && request === recordingRequest.current) setDownloadingId(null);
        }
    };
    // Thông báo xác nhận lệnh PTZ trong panel.
    const [feedback, setFeedback] = useState<string | null>(null);
    // Đồng bộ âm lượng loa camera từ cache store hoặc gọi API lấy cấu hình ban đầu nếu chưa có
    useEffect(() => {
        if (typeof cachedCameraSpeakerVolume === "number") {
            setCameraSpeakerVolume(cachedCameraSpeakerVolume);
            return;
        }
        let cancelled = false;
        cameraApi.getSpeakerVolume?.(selectedCameraId)
            .then((response) => {
                const volume = response?.data?.volume;
                if (!cancelled && typeof volume === "number") {
                    const normalizedVolume = Math.max(0, Math.min(100, Math.round(volume)));
                    setCameraSpeakerVolume(normalizedVolume);
                    setCachedCameraSpeakerVolume(selectedCameraId, normalizedVolume);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [cachedCameraSpeakerVolume, selectedCameraId, setCachedCameraSpeakerVolume]);

    // Cập nhật lại state âm lượng loa camera khi giá trị lưu trong store thay đổi
    useEffect(() => {
        if (typeof cachedCameraSpeakerVolume === "number") {
            setCameraSpeakerVolume(cachedCameraSpeakerVolume);
        }
    }, [cachedCameraSpeakerVolume]);

    // Chuẩn hóa âm lượng loa trong khoảng 0 đến 100 và trì hoãn lưu API tránh spam request
    const updateCameraSpeakerVolume = (volume: number) => {
        if (!isOwnerOrAdmin) return;
        const nextVolume = Math.max(0, Math.min(100, Math.round(volume)));
        setCameraSpeakerVolume(nextVolume);
        setCachedCameraSpeakerVolume(selectedCameraId, nextVolume);
        pendingCameraSpeakerVolume.current = { volume: nextVolume, cameraId: selectedCameraId };
        if (cameraSpeakerVolumeSaveTimer.current) {
            clearTimeout(cameraSpeakerVolumeSaveTimer.current);
        }
        cameraSpeakerVolumeSaveTimer.current = setTimeout(() => {
            const pending = pendingCameraSpeakerVolume.current;
            if (!pending) return;
            pendingCameraSpeakerVolume.current = null;
            cameraSpeakerVolumeSaveTimer.current = null;
            cameraApi.setSpeakerVolume?.(pending.volume, pending.cameraId).catch(() => {
                LocalizedAlert.alert("Âm lượng loa camera", "Không lưu được âm lượng. Vui lòng thử lại.");
            });
        }, 250);
    };
    // Dọn timer debounce và gửi nốt mức âm lượng loa đang chờ lưu khi rời màn hình
    useEffect(() => () => {
        if (cameraSpeakerVolumeSaveTimer.current) {
            clearTimeout(cameraSpeakerVolumeSaveTimer.current);
        }
        const pending = pendingCameraSpeakerVolume.current;
        pendingCameraSpeakerVolume.current = null;
        if (pending) {
            cameraApi.setSpeakerVolume?.(pending.volume, pending.cameraId).catch(() => {});
        }
    }, []);
    /**
     * Lưu cấu hình nguồn RTSP mới cho camera lên backend và cập nhật store mặc định nếu được chọn.
     * @param deviceData - Thông tin cấu hình camera từ form `StepCameraRtspConfig`.
     */
    const handleApplyRtspConfig = async (deviceData: {
        name: string;
        brand: string;
        streamUrl: string;
        location: string;
        ip: string;
        isDefault: boolean;
    }) => {
        // Cập nhật cấu hình RTSP lên server, lưu camera mặc định và vẫn làm mới kết nối khi lỗi.
        try {
            setShowRtspConfigModal(false);
            if (selectedCameraId) {
                await devicesApi.updateDeviceConfig(selectedCameraId, {
                    stream_url: deviceData.streamUrl,
                });
            }
            // Nếu người dùng đánh dấu đây là camera mặc định thì lưu vào useDeviceStore.
            if (deviceData.isDefault) {
                useDeviceStore.getState().setCameraDefault({
                    id: selectedCameraId || "cam-default",
                    name: deviceData.name,
                    room: deviceData.location,
                    streamUrl: deviceData.streamUrl,
                    isOnline: true,
                });
            }
            LocalizedAlert.alert(
                "Áp dụng thành công",
                `Đã cập nhật nguồn camera: ${deviceData.streamUrl}`
            );
            connection.refresh();
        } catch {
            LocalizedAlert.alert(
                "Lưu cấu hình",
                `Đã áp dụng cấu hình camera: ${deviceData.streamUrl}`
            );
            connection.refresh();
        }
    };

    // Dừng intercom và đóng thanh âm lượng trước khi mở modal bản ghi, cài đặt hoặc chăm sóc AI.
    const openSheet = (next: DetailSheet) => {
        if (next === "recordings") {
            intercom.stop();
            setShowVolumeControl(false);
            setArchiveTab("playback");
        }
        setSheet(next);
    };
    /**
     * Chuyển panel Talk/Voice Call/Pan-Tilt hoặc đóng panel để quay về Function Grid.
     * @param next - Panel mới; `null` để đóng panel và hiển thị lại dashboard dưới video.
     */
    const changePanel = (next: CameraPanel) => {
        setPanel(next);
        setFeedback(null);
    };
    // Chuẩn hóa tên camera hiển thị (loại bỏ tiền tố "Camera Camera " nếu bị lặp) và style dùng chung.
    const name = (
        connection.status?.name ||
        effectiveCameraName ||
        "Camera"
    ).replace(/^Camera\s+Camera\s+/i, "Camera ");
    const textStyle = { color: colors.textPrimary };
    const cardStyle = { backgroundColor: colors.card };
    /**
     * Thông báo một chức năng chưa được dịch vụ camera hỗ trợ.
     * @param feature - Tên chức năng để làm tiêu đề thông báo.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Hiển thị hộp thoại thông tin.
     */
    const unsupported = (feature: string) =>
        LocalizedAlert.alert(
            feature,
            "Chức năng này chưa được dịch vụ camera hỗ trợ.",
        );
    /**
     * Chuyển thao tác Pan/Tilt sang hook và hiện phản hồi khi thành công.
     * @param direction - Hướng camera cần xoay.
     * @returns Promise hoàn tất việc gửi lệnh và cập nhật phản hồi.
     * @remarks Tác động: Hook gửi lệnh PTZ; cập nhật thông báo trong panel.
     */
    const move = async (direction: CameraMoveDirection) => {
        if (await connection.move(direction))
            setFeedback("Đã gửi lệnh xoay tới camera");
    };
    /**
     * Chuyển trực tiếp sang màn hình khẩn cấp EmergencySOS, không bật alert trình duyệt.
     */
    const sos = () => {
        // Điều hướng sang màn hình EmergencySOS nếu khả dụng hoặc fallback sang gọi khẩn cấp trực tiếp
        if (navigation?.navigate) {
            navigation.navigate("EmergencySOS");
            return;
        }
        void launchEmergencyCall().catch(() => {});
    };
    return (
        <SafeAreaView
            style={[styles.screen, { backgroundColor: colors.background }]}
            edges={["top", "bottom"]}
        >
            {/* Thanh tiêu đề trên cùng: nút quay lại, tên camera và nút cài đặt (chỉ hiện cho chủ hộ/admin) */}
            <CameraDetailHeader
                name={name}
                onBack={() => navigation.goBack()}
                onSettings={isOwnerOrAdmin ? () => openSheet("settings") : undefined}
            />
            {/* Khung xem video trực tiếp 16:9 (hỗ trợ lưới 2x2 và toàn màn hình ngang) */}
            <CameraViewer
                connection={connection}
                intercom={intercom}
                quality={quality}
                onQuality={setQuality}
                onSelectCamera={setSelectedCameraId}
                selectedCameraId={selectedCameraId}
                showVolumeControl={!panel && showVolumeControl}
            />
            {/* Thanh 4 thao tác nhanh ngay dưới video: Chụp ảnh, Ghi hình, Loa camera, Gọi thoại */}
            <QuickActionBar
                capturing={connection.isCapturing}
                recording={connection.isRecording}
                speakerEnabled={
                    showVolumeControl ||
                    (intercom.speakerEnabled && intercom.speakerVolume > 0)
                }
                speakerMuted={intercom.speakerVolume === 0}
                callSelected={panel === "call"}
                onSnapshot={() => {
                    void connection.captureSnapshot();
                }}
                onRecord={() => {
                    void connection.record();
                }}
                onSpeakerToggle={() => setShowVolumeControl((prev) => !prev)}
                onCall={() => changePanel("call")}
            />
            {/* Vùng điều khiển nửa dưới màn hình: thông báo trạng thái, panel chức năng hoặc dashboard cuộn */}
            <View style={styles.controls}>
                {/* Thông báo tiến trình đang chụp ảnh hoặc quay video thủ công khi đang ở giao diện dashboard */}
                {!panel && connection.isCapturing && (
                    <Text
                        accessibilityLiveRegion="polite"
                        style={[styles.feedback, { color: colors.primary, fontWeight: "600" }]}
                    >
                        Đang chụp ảnh và lưu lên Cloud…
                    </Text>
                )}
                {!panel && connection.isRecording && (
                    <Text
                        accessibilityLiveRegion="polite"
                        style={[styles.feedback, { color: "#EF4444", fontWeight: "600" }]}
                    >
                        {`Đang quay video camera (${connection.recordingSeconds}s)… Bấm lại nút quay để dừng và lưu.`}
                    </Text>
                )}
                {/* Chỉ hiện dòng thông báo khi có lỗi âm thanh/micro; trạng thái nghe bình thường đã thể hiện qua nút Loa */}
                {!panel && Boolean(intercom.error) && (
                    <Text
                        accessibilityLiveRegion="polite"
                        style={[
                            styles.feedback,
                            { color: colors.textSecondary },
                        ]}
                    >
                        {intercom.error}
                    </Text>
                )}
                {/* Panel điều khiển trượt (Đàm thoại / Gọi thoại / Xoay PTZ) thay thế dashboard khi được mở */}
                <CameraControlPanel
                    panel={panel}
                    onPanelChange={changePanel}
                    intercom={intercom}
                    onMove={move}
                    onSpeakerVolumeChange={intercom.setListenVolume}
                    onCameraSpeakerVolumeChange={updateCameraSpeakerVolume}
                    cameraSpeakerVolume={cameraSpeakerVolume}
                    canManageAudio={isOwnerOrAdmin}
                    feedback={feedback}
                />
                {/* Dashboard mặc định hiển thị khi không có panel nào đang mở */}
                {!panel && (
                    <ScrollView ref={dashboardScrollRef} contentContainerStyle={styles.dashboard}>
                        {/* Lưới 5 chức năng chính: Đàm thoại, Xoay camera, Còi báo động, Chế độ riêng tư, Chăm sóc AI */}
                        <FunctionGrid
                            onTalk={() => changePanel("talk")}
                            onPanTilt={() => changePanel("pan")}
                            onAlarm={() => {
                                void connection.toggleAlarm();
                            }}
                            alarmActive={connection.alarm === true}
                            onPrivacy={() => {
                                intercom.stop();
                                setShowVolumeControl(false);
                                void connection.togglePrivacy();
                            }}
                            privacyActive={connection.privacy === true}
                            onCare={() => {
                                void connection.refreshFallDetection();
                                openSheet("ai_care");
                            }}
                            careActive={connection.fallDetection === true}
                        />
                        {/* Nút dẫn vào màn hình "Xem lại & Tải xuống" lịch sử ghi hình */}
                        <TouchableOpacity
                            accessibilityRole="button"
                            onPress={() => openSheet("recordings")}
                            style={[styles.playback, cardStyle]}
                        >
                            <CameraControlIcon
                                name="play-back-circle-outline"
                                size={34}
                                color={colors.textPrimary}
                            />
                            <Text style={[styles.playbackText, textStyle]}>
                                Xem lại & Tải xuống
                            </Text>
                            <CameraControlIcon
                                name="chevron-forward"
                                size={20}
                                color={colors.textMuted}
                            />
                        </TouchableOpacity>

                        {/* Thẻ "Video sự cố" hiển thị tối đa 5 cảnh báo có video clip gần nhất của camera này */}
                        <View
                            style={[styles.card, cardStyle, styles.alertCard]}
                            onLayout={(e) => {
                                incidentSectionYRef.current = e.nativeEvent.layout.y;
                            }}
                        >
                            <View style={styles.alertCardHeader}>
                                <View style={styles.alertHeaderTitleGroup}>
                                    <View style={[styles.alertHeaderIconBadge, { backgroundColor: isDarkMode ? "rgba(239, 68, 68, 0.2)" : "#FEE2E2" }]}>
                                        <Ionicons name="videocam" size={16} color="#EF4444" />
                                    </View>
                                    <Text style={[styles.sectionTitle, textStyle]}>
                                        Video sự cố
                                    </Text>
                                    {incidents.length > 0 && (
                                        <View style={[styles.alertCountBadge, { backgroundColor: isDarkMode ? "rgba(239, 68, 68, 0.25)" : "#FEE2E2" }]}>
                                            <Text style={styles.alertCountText}>{incidents.length}</Text>
                                        </View>
                                    )}
                                </View>
                                {incidents.length > 0 && (
                                    <TouchableOpacity
                                        accessibilityRole="button"
                                        accessibilityLabel="Xem tất cả cảnh báo"
                                        onPress={() => navigation.navigate?.("Alerts")}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    >
                                        <Text style={[styles.seeAllText, { color: colors.primary }]}>
                                            Xem tất cả
                                        </Text>
                                    </TouchableOpacity>
                                )}
                            </View>

                            {incidents.length === 0 ? (
                                <View style={styles.alertEmptyState}>
                                    <Ionicons name="shield-checkmark" size={36} color="#10B981" />
                                    <Text style={[styles.alertEmptyText, { color: colors.textSecondary }]}>
                                        Chưa có video sự cố nào từ camera này.
                                    </Text>
                                </View>
                            ) : (
                                <View style={styles.alertList}>
                                    {incidents.slice(0, 5).map((incident) => {
                                        const config = getAlertConfig(
                                            incident.alert_type,
                                            (incident.notes || incident.note) ?? undefined,
                                            incident.message,
                                            incident.alert_level,
                                        );
                                        const friendlyTime = formatFriendlyTime(
                                            incident.created_at,
                                            (key, count) => count !== undefined ? key.replace("{{count}}", String(count)) : key,
                                        );
                                        const cleanMsg = incident.message?.replace(/^Cảnh báo:\s*/i, "") || "";
                                        const isCritical = config.isCritical || incident.alert_level === "CRITICAL";

                                        return (
                                            <View
                                                key={incident.id}
                                                style={[
                                                    styles.alertItem,
                                                    {
                                                        backgroundColor: isDarkMode
                                                            ? "rgba(255, 255, 255, 0.04)"
                                                            : "#F8FAFC",
                                                        borderColor: isCritical
                                                            ? isDarkMode
                                                                ? "rgba(239, 68, 68, 0.4)"
                                                                : "#FCA5A5"
                                                            : colors.border,
                                                    },
                                                ]}
                                            >
                                                <View style={styles.alertItemTop}>
                                                    <View
                                                        style={[
                                                            styles.alertItemIcon,
                                                            {
                                                                backgroundColor: isDarkMode
                                                                    ? "rgba(255, 255, 255, 0.08)"
                                                                    : config.iconBg,
                                                            },
                                                        ]}
                                                    >
                                                        <Ionicons
                                                            name={config.iconName}
                                                            size={18}
                                                            color={config.iconColor}
                                                        />
                                                    </View>
                                                    <View style={{ flex: 1 }}>
                                                        <View style={styles.alertItemTitleRow}>
                                                            <Text
                                                                style={[
                                                                    styles.alertItemTitle,
                                                                    textStyle,
                                                                ]}
                                                                numberOfLines={1}
                                                            >
                                                                {config.title}
                                                            </Text>
                                                            <View
                                                                style={[
                                                                    styles.alertBadge,
                                                                    {
                                                                        backgroundColor: isDarkMode
                                                                            ? "rgba(255, 255, 255, 0.08)"
                                                                            : config.badgeBg,
                                                                    },
                                                                ]}
                                                            >
                                                                <Text
                                                                    style={[
                                                                        styles.alertBadgeText,
                                                                        { color: config.badgeColor },
                                                                    ]}
                                                                >
                                                                    {config.badgeText}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <Text style={styles.alertItemTime}>
                                                            {friendlyTime}
                                                        </Text>
                                                    </View>
                                                </View>

                                                <Text
                                                    style={[
                                                        styles.alertItemMessage,
                                                        { color: colors.textSecondary },
                                                    ]}
                                                >
                                                    {cleanMsg}
                                                </Text>

                                                {incident.video_clip_url && (
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        style={[
                                                            styles.alertClipButton,
                                                            {
                                                                backgroundColor: isDarkMode
                                                                    ? "rgba(2, 132, 199, 0.2)"
                                                                    : "#E0F2FE",
                                                            },
                                                        ]}
                                                        onPress={() => openIncidentVideo(incident)}
                                                    >
                                                        <Ionicons
                                                            name="play-circle"
                                                            size={16}
                                                            color="#0284C7"
                                                        />
                                                        <Text style={styles.alertClipText}>
                                                            Xem video ghi hình sự kiện
                                                        </Text>
                                                    </TouchableOpacity>
                                                )}
                                            </View>
                                        );
                                    })}
                                </View>
                            )}
                        </View>
                    </ScrollView>
                )}
            </View>
            {/* Nút gọi khẩn cấp SOS 115 nổi cố định ở góc dưới màn hình */}
            <TouchableOpacity
                accessibilityRole="button"
                style={styles.sos}
                onPress={sos}
                activeOpacity={0.85}
            >
                <Ionicons name="call" size={18} color="#FFF" />
                <Text style={styles.sosText}>SOS 115</Text>
            </TouchableOpacity>
            {/* Modal đa năng: toàn màn hình cho "Xem lại & Tải xuống", hoặc bottom sheet cho "Chăm sóc AI" & "Cài đặt" */}
            <Modal
                visible={sheet !== null}
                transparent={sheet !== "recordings"}
                animationType="slide"
                supportedOrientations={
                    sheet === "recordings"
                        ? ["portrait", "landscape", "landscape-left", "landscape-right"]
                        : ["portrait"]
                }
                onRequestClose={() => setSheet(null)}
            >
                {/* Nhánh 1: Giao diện toàn màn hình chứa 2 tab "Xem lại" (Timeline) và "Tải xuống" (Kho lưu trữ S3) */}
                {sheet === "recordings" ? (
                    <View
                        style={[
                            styles.screen,
                            cardStyle,
                            {
                                paddingTop: insets.top,
                                paddingBottom: insets.bottom,
                            },
                        ]}
                    >
                        <StatusBar barStyle={isDarkMode ? "light-content" : "dark-content"} />
                        {/* Thanh đầu modal bản ghi: nút quay lại và 2 tab chuyển đổi Xem lại / Tải xuống */}
                        <View style={styles.archiveHeader}>
                            <TouchableOpacity
                                accessibilityRole="button"
                                accessibilityLabel="Đóng"
                                style={styles.iconButton}
                                onPress={() => setSheet(null)}
                                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                            >
                                <Ionicons
                                    name="chevron-back"
                                    size={28}
                                    color={colors.textPrimary}
                                />
                            </TouchableOpacity>
                                {(
                                    [
                                        { id: "playback", label: "Xem lại" },
                                        { id: "download", label: "Tải xuống" },
                                    ] as const
                                ).map((tab) => (
                                    <TouchableOpacity
                                        key={tab.id}
                                        activeOpacity={1}
                                        accessibilityRole="tab"
                                        accessibilityState={{ selected: archiveTab === tab.id }}
                                        accessibilityLabel={tab.label}
                                        style={[styles.archiveTab, archiveTab === tab.id && { borderBottomColor: colors.primary }]}
                                        onPress={() => { setRecordingUri(""); setPreviewImageUri(""); recordingRequest.current++; setArchiveTab(tab.id); }}
                                    >
                                        <Text style={[styles.archiveTabText, { color: archiveTab === tab.id ? colors.primary : colors.textSecondary }]}>
                                            {tab.label}
                                        </Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            {/* Nội dung theo tab đang chọn kèm hiệu ứng mờ dần archiveFade */}
                            <Animated.View style={[{ flex: 1 }, { opacity: archiveFade }]}>
                                <ScrollView contentContainerStyle={styles.archiveContent}>
                                    {/* Giữ CameraTimeline luôn mount trong modal Bản ghi để chuyển tab Xem lại <-> Tải xuống không tải lại HLS */}
                                    <View style={{ display: archiveTab === "playback" ? "flex" : "none" }}>
                                        <CameraTimeline key={selectedCameraId || "default"} cameraId={selectedCameraId} />
                                    </View>
                                    {archiveTab === "download" ? (
                                        <View style={styles.downloadContent}>
                                            {/* Khung xem trước ảnh chụp nhanh khi người dùng chọn mở một ảnh */}
                                            {previewImageUri ? <>
                                                <Image
                                                    source={{ uri: previewImageUri }}
                                                    style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: 12, backgroundColor: "#000" }}
                                                    resizeMode="contain"
                                                />
                                                <TouchableOpacity accessibilityRole="button" style={styles.iconButton}
                                                    accessibilityLabel="Đóng ảnh xem trước" onPress={() => setPreviewImageUri("")}>
                                                    <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
                                                </TouchableOpacity>
                                            </> : null}
                                            {/* Trình phát ArchivePlayer khi người dùng chọn xem một video clip đã lưu */}
                                            {recordingUri ? <>
                                                <ArchivePlayer key={recordingUri} uri={recordingUri}
                                                    onEnd={() => {}}
                                                    onError={() => LocalizedAlert.alert("Xem lại", "Không phát được video. Vui lòng thử lại.")} />
                                                <TouchableOpacity accessibilityRole="button" style={styles.iconButton}
                                                    accessibilityLabel="Quay lại danh sách bản ghi" onPress={() => setRecordingUri("")}>
                                                    <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
                                                </TouchableOpacity>
                                            </> : null}
                                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                                                <Text style={[styles.sectionTitle, textStyle]}>
                                                    Ảnh chụp & Video đã tải
                                                </Text>
                                                <TouchableOpacity
                                                    accessibilityRole="button"
                                                    accessibilityLabel="Làm mới danh sách bản ghi"
                                                    style={styles.iconButton}
                                                    onPress={() => {
                                                        void loadArchiveFiles(true);
                                                    }}
                                                >
                                                    <Ionicons name="refresh" size={20} color={colors.primary} />
                                                </TouchableOpacity>
                                            </View>
                                            {/* Danh sách ảnh chụp & video đã lưu trên AWS S3 */}
                                            {archiveFiles.map((item) => {
                                                const isSnap = item.kind === "manual_snapshot" || item.kind === "snapshot";
                                                const kindLabel = item.kind === "manual_snapshot"
                                                    ? "Ảnh tự chụp"
                                                    : item.kind === "manual_clip"
                                                    ? `${Math.round(item.duration)}s • Video đã quay`
                                                    : `${item.duration}s • Sự kiện AI`;
                                                return (
                                                <View
                                                    key={item.id}
                                                    style={[
                                                        styles.row,
                                                        { borderColor: colors.border },
                                                    ]}
                                                >
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`Xem lưu trữ ${item.id}`}
                                                        style={styles.iconButton}
                                                        onPress={() => { void openArchiveRecording(item); }}
                                                    >
                                                        <Ionicons
                                                            name={isSnap ? "image-outline" : "play-circle-outline"}
                                                            size={25}
                                                            color={colors.primary}
                                                        />
                                                    </TouchableOpacity>
                                                    <View style={{ flex: 1 }}>
                                                        <Text style={textStyle}>
                                                            {new Date(item.started_at).toLocaleString("vi-VN", {
                                                                day: "2-digit",
                                                                month: "2-digit",
                                                                hour: "2-digit",
                                                                minute: "2-digit",
                                                                second: "2-digit",
                                                            })}
                                                        </Text>
                                                        <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                                                            {kindLabel}
                                                        </Text>
                                                    </View>
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`Tải xuống lưu trữ ${item.id}`}
                                                        style={styles.iconButton}
                                                        disabled={deletingId === item.id}
                                                        onPress={() => { void openArchiveRecording(item, true); }}
                                                    >
                                                        <Ionicons
                                                            name="download-outline"
                                                            size={22}
                                                            color={colors.primary}
                                                        />
                                                    </TouchableOpacity>
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`Xóa lưu trữ ${item.id}`}
                                                        style={styles.iconButton}
                                                        disabled={deletingId === item.id}
                                                        onPress={() => { void deleteArchiveRecording(item); }}
                                                    >
                                                        {deletingId === item.id ? (
                                                            <ActivityIndicator size="small" color="#EF4444" />
                                                        ) : (
                                                            <Ionicons
                                                                name="trash-outline"
                                                                size={20}
                                                                color="#EF4444"
                                                            />
                                                        )}
                                                    </TouchableOpacity>
                                                </View>
                                                );
                                            })}
                                            {archiveFiles.length === 0 && !loadingArchive && (
                                                <View style={styles.downloadEmpty}>
                                                    <Ionicons name="download-outline" size={60} color={colors.textMuted} />
                                                    <Text style={[styles.sectionTitle, textStyle]}>Chưa có ảnh hoặc video đã lưu</Text>
                                                    <Text style={{ color: colors.textSecondary, textAlign: "center" }}>Ảnh chụp và video tải xuống từ Xem lại sẽ xuất hiện tại đây.</Text>
                                                </View>
                                            )}
                                        </View>
                                    ) : null}
                                </ScrollView>
                            </Animated.View>
                        </View>
                ) : (
                    /* Nhánh 2: Bottom sheet dùng chung cho cài đặt "Chăm sóc AI" và "Cài đặt camera" */
                    <View style={styles.overlay}>
                        <TouchableOpacity
                            style={StyleSheet.absoluteFill}
                            activeOpacity={1}
                            onPress={() => setSheet(null)}
                        />
                        <View style={[styles.sheet, cardStyle, { paddingBottom: Math.max(insets.bottom, 20) }]}>
                            <View style={styles.header}>
                                <View style={{ width: 44 }} />
                                <Text style={[styles.title, textStyle]}>
                                    {sheet === "ai_care"
                                        ? "Chăm sóc AI"
                                        : "Cài đặt camera"}
                                </Text>
                                <TouchableOpacity
                                    accessibilityRole="button"
                                    accessibilityLabel="Đóng"
                                    style={styles.iconButton}
                                    onPress={() => setSheet(null)}
                                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                >
                                    <Ionicons
                                        name="close"
                                        size={26}
                                        color={colors.textPrimary}
                                    />
                                </TouchableOpacity>
                            </View>
                            <Animated.View style={{ flex: 1 }}>
                                <ScrollView contentContainerStyle={styles.sheetContent}>
                                    {/* Tùy theo sheet đang chọn để render cấu hình Chăm sóc AI hoặc Cài đặt thiết bị camera */}
                                    {sheet === "ai_care" ? (
                                        <CameraAiCareSettings
                                            enabled={connection.fallDetection}
                                            stats={syncedFallStats}
                                            audioEnabled={connection.audioDetection}
                                            audioStats={connection.audioStats}
                                            connected={!!connection.status?.connected}
                                            overlay={connection.overlay}
                                            onToggle={async () => {
                                                await connection.toggleFallDetection();
                                            }}
                                            onToggleAudio={async () => {
                                                await connection.toggleAudioDetection();
                                            }}
                                            onToggleOverlay={connection.toggleOverlay}
                                            onViewIncidents={() => {
                                                setSheet(null);
                                                setPanel(null);
                                                setTimeout(() => {
                                                    dashboardScrollRef.current?.scrollTo({
                                                        y: incidentSectionYRef.current,
                                                        animated: true,
                                                    });
                                                }, 150);
                                            }}
                                        />
                                    ) : (
                                        <CameraSettings
                                            name={name}
                                            room={effectiveRoom}
                                            connected={!!connection.status?.connected}
                                            privacy={connection.privacy}
                                            motion={connection.motion}
                                            onPrivacy={() => {
                                                void connection.togglePrivacy();
                                            }}
                                            onReconnect={connection.refresh}
                                            onMotion={() => connection.toggleMotion()}
                                            onConfigureSource={isOwnerOrAdmin ? () => {
                                                setSheet(null);
                                                setShowRtspConfigModal(true);
                                            } : undefined}
                                            onDeleteDevice={isOwnerOrAdmin ? handleDeleteCamera : undefined}
                                        />
                                    )}
                                </ScrollView>
                            </Animated.View>
                        </View>
                    </View>
                )}
            </Modal>
            {/* Modal Cấu hình nguồn camera RTSP theo ảnh mẫu */}
            <Modal
                visible={showRtspConfigModal}
                animationType="slide"
                presentationStyle="pageSheet"
                onRequestClose={() => setShowRtspConfigModal(false)}
            >
                <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
                    <View style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        borderBottomWidth: 1,
                        borderBottomColor: colors.border
                    }}>
                        <Text style={{ fontSize: 16, fontWeight: "700", color: colors.textPrimary }}>
                            Cấu Hình Nguồn Camera
                        </Text>
                        <TouchableOpacity
                            onPress={() => setShowRtspConfigModal(false)}
                            style={{ padding: 6 }}
                        >
                            <Ionicons name="close" size={24} color={colors.textPrimary} />
                        </TouchableOpacity>
                    </View>
                    <StepCameraRtspConfig
                        isDarkMode={isDarkMode}
                        colors={colors}
                        initialValues={{
                            name,
                            streamUrl: effectiveStreamUrl,
                            location: effectiveRoom,
                        }}
                        onApplyCamera={handleApplyRtspConfig}
                    />
                </SafeAreaView>
            </Modal>

            {/* Modal Xác nhận xóa Camera */}
            <DeleteDeviceConfirmModal
                visible={showDeleteModal}
                device={{
                    id: selectedCameraId || route?.params?.cameraId || "camera",
                    name: connection.status?.name || route?.params?.cameraName || "Camera",
                    sub: effectiveRoom || "Camera an ninh",
                    type: "camera",
                    status: connection.status?.connected ? "Trực tuyến" : "Ngoại tuyến",
                    isOnline: !!connection.status?.connected,
                    icon: "videocam",
                    color: "#0284C7",
                }}
                onClose={() => setShowDeleteModal(false)}
                onConfirmDelete={handleConfirmDeleteCamera}
                isDarkMode={isDarkMode}
                colors={colors}
            />
        </SafeAreaView>
    );
}
