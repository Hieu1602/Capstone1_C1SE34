/**
 * ============================================================================
 * TỔNG QUAN FILE: CameraViewer.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Khung phát video trực tiếp (Live View) của camera, hỗ trợ xem đơn 1 luồng
 *   hoặc lưới 2x2 tối đa 4 camera, chọn chất lượng, đổi chế độ ngày/đêm, hiển thị FPS/REC,
 *   điều chỉnh âm lượng loa, xoay PTZ và mở chế độ xem ngang toàn màn hình.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraDetailScreen.tsx` render ở nửa trên màn hình chi tiết camera.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận `connection` (trạng thái/URL luồng chính), `intercom` (âm thanh/đàm thoại),
 *     `quality`, `onQuality`, `onSelectCamera`, `selectedCameraId` và `showVolumeControl`.
 *   + Kết nối thêm `useCameraFullscreen` (khóa xoay ngang/fullscreen) và `useCameraVideoMode`
 *     (đồng bộ chế độ ngày/đêm của camera đang chọn).
 *   + Ô camera đang chọn (`activeId`, viền cam khi bật lưới) dùng `connection` chính để gắn
 *     audio/PTZ/ghi hình/chụp ảnh; tối đa 3 ô phụ dùng `AdditionalFeed` mở kết nối riêng chỉ
 *     để phát video.
 *   + Thanh công cụ trên khung xem trước tự mờ ẩn sau 4 giây không chạm và hiện lại khi chạm.
 *   + Khi bật toàn màn hình, chuyển toàn bộ `feeds`, cụm nút hành động và bảng chọn vào `Modal`
 *     chứa `CameraLandscapeView`.
 * ============================================================================
 */
import React, { useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
    Animated,
    Modal,
    Platform,
    Pressable,
    StatusBar,
    StyleSheet,
    View,
} from "react-native";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
    cameraApi,
    CameraSource,
    VideoQuality,
} from "../../../services/camera";
import { useCameraConnection } from "../hooks/useCameraConnection";
import { useCameraIntercom } from "../hooks/useCameraIntercom";
import { useCameraVideoMode } from "../hooks/useCameraVideoMode";
import { useCameraFullscreen } from "../hooks/useCameraFullscreen";
import { useDeviceStore } from "../../../store/useDeviceStore";
import { CameraLiveView } from "./CameraLiveView";
import CameraVideoOptions from "./CameraVideoOptions";
import PanTiltControl from "./PanTiltControl";
import CameraLandscapeView from "./CameraLandscapeView";
import CameraControlIcon from "./CameraControlIcon";
import CameraVolumeSlider from "./CameraVolumeSlider";

/** Kiểu dữ liệu trả về từ hook `useCameraConnection`. */
type Connection = ReturnType<typeof useCameraConnection>;

let cachedCameraSources: CameraSource[] | null = null;

/** Props đầu vào cho khung xem video trực tiếp `CameraViewer`. */
interface Props {
    /** Phiên kết nối chính của camera đang được chọn điều khiển. */
    connection: Connection;
    /** Phiên âm thanh & đàm thoại 2 chiều gắn với camera đang chọn. */
    intercom: ReturnType<typeof useCameraIntercom>;
    /** Chất lượng luồng video hiện tại (`"1080p" | "720p" | "auto"`). */
    quality: VideoQuality;
    /** Callback cập nhật khi người dùng đổi chất lượng video. */
    onQuality: (quality: VideoQuality) => void;
    /** Callback thông báo lên màn hình cha khi người dùng chọn một ô camera khác trong lưới. */
    onSelectCamera: (id: string) => void;
    /** ID camera hiện đang được chọn từ màn hình cha (tùy chọn). */
    selectedCameraId?: string;
    /** Hiển thị thanh trượt âm lượng loa đè lên đáy khung video (thay cho toolbar mặc định). */
    showVolumeControl?: boolean;
}

/**
 * Luồng video độc lập cho một ô phụ trong lưới 2x2 (chỉ phát hình, không gán điều khiển chính).
 * @param props - ID camera phụ và chất lượng luồng cần phát.
 * @returns Component `CameraLiveView` gắn với một phiên `useCameraConnection` riêng, tự dừng khi bị gỡ hoặc mất focus.
 */
function AdditionalFeed({
    id,
    quality,
}: {
    id: string;
    quality: VideoQuality;
}) {
    const connection = useCameraConnection(id, quality);
    return <CameraLiveView connection={connection} />;
}

/**
 * Khung live view chính hỗ trợ lưới 2x2 tối đa bốn camera, bốn thao tác nhanh và thanh công cụ xem ngang.
 * @param props - Kết nối chính, intercom, chất lượng video và các callback điều hướng/chọn camera.
 * @returns Khung xem trước 16:9 ở chế độ dọc, Modal toàn màn hình ngang khi mở rộng, và các bảng tùy chọn.
 * @remarks Các ô phụ chỉ phát video; audio/PTZ/ghi hình/chụp ảnh luôn trỏ tới ô viền cam đang chọn (`activeId`).
 */
export default function CameraViewer({
    connection,
    intercom,
    quality,
    onQuality,
    onSelectCamera,
    selectedCameraId,
    showVolumeControl = false,
}: Props) {
    // Hook quản lý trạng thái toàn màn hình và khóa xoay ngang của thiết bị.
    const fullscreen = useCameraFullscreen(connection.active);
    // Hook đồng bộ và chuyển đổi chế độ hình ảnh ngày/đêm/tự động của camera hiện tại.
    const videoMode = useCameraVideoMode(connection);
    // Danh sách ID các ô camera trong lưới (tối đa 4); giữ độc lập để thu gọn lưới vẫn nhớ bố cục.
    const [slots, setSlots] = useState<string[]>([]);
    // Bật/tắt chế độ xem lưới 2x2 nhiều camera.
    const [grid, setGrid] = useState(false);
    // Bảng tùy chọn đang mở: chọn nguồn camera, chọn chất lượng hay chế độ hình ảnh.
    const [sheet, setSheet] = useState<"sources" | "quality" | "mode" | null>(
        null,
    );
    // Danh sách nguồn camera khả dụng để thêm vào các ô trống của lưới.
    const [sources, setSources] = useState<CameraSource[]>(
        () => cachedCameraSources ?? [],
    );
    // Cờ đang tải danh sách nguồn camera và chuỗi lỗi (nếu có).
    const [loading, setLoading] = useState(false);
    const [sourceError, setSourceError] = useState("");
    // Bật/tắt bảng xoay Pan/Tilt nổi khi đang ở chế độ toàn màn hình ngang.
    const [showPan, setShowPan] = useState(false);
    // Hệ số phóng to số trong chế độ toàn màn hình (1x hoặc 2x).
    const [zoom, setZoom] = useState(1);
    // Bộ đếm request giúp hủy kết quả tải danh sách nguồn cũ khi có request mới hơn.
    const sourceRequest = useRef(0);
    // ID camera đang được chọn làm luồng chính (ưu tiên prop từ cha, fallback về status của connection).
    const activeId = selectedCameraId || connection.status?.id || connection.status?.device_id;
    // Giữ tham chiếu intercom mới nhất để cleanup khi đóng toàn màn hình không bị stale closure.
    const intercomRef = useRef(intercom);
    intercomRef.current = intercom;
    // State, giá trị Animated và bộ đếm thời gian phục vụ tự ẩn thanh công cụ sau 4 giây.
    const [toolbarVisible, setToolbarVisible] = useState(true);
    const toolbarOpacity = useRef(new Animated.Value(1)).current;
    const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isVisible = useRef(true);

    // Đặt bộ đếm 4 giây để tự động làm mờ và ẩn thanh công cụ trên khung xem camera.
    const resetTimer = () => {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => {
            isVisible.current = false;
            Animated.timing(toolbarOpacity, {
                toValue: 0,
                duration: 300,
                useNativeDriver: Platform.OS !== "web",
            }).start(({ finished }) => {
                if (finished) setToolbarVisible(false);
            });
        }, 4000);
    };

    // Hiển thị thanh công cụ camera bằng hiệu ứng mờ dần rồi khởi động lại bộ đếm tự ẩn.
    const showToolbar = () => {
        if (!isVisible.current) {
            isVisible.current = true;
            setToolbarVisible(true);
            Animated.timing(toolbarOpacity, {
                toValue: 1,
                duration: 200,
                useNativeDriver: Platform.OS !== "web",
            }).start();
        }
        resetTimer();
    };

    // Giữ thanh công cụ camera luôn hiển thị khi mở bảng tùy chọn và tự đếm ẩn khi đóng lại.
    useEffect(() => {
        if (sheet) {
            if (hideTimer.current) clearTimeout(hideTimer.current);
            isVisible.current = true;
            setToolbarVisible(true);
            toolbarOpacity.setValue(1);
        } else {
            resetTimer();
        }
    }, [sheet]);

    // Khởi động bộ đếm tự ẩn thanh công cụ lúc mount và dọn dẹp timer khi component bị gỡ bỏ.
    useEffect(() => {
        resetTimer();
        return () => {
            if (hideTimer.current) clearTimeout(hideTimer.current);
        };
    }, []);
    // Tự động nhả nút giữ để nói khi rời hoặc đóng toàn màn hình tránh kẹt micro
    useEffect(
        () => () => {
            // Nhả PTT kể cả khi modal biến mất mà native không gửi onPressOut.
            intercomRef.current.endTalk();
        },
        [fullscreen.fullscreen],
    );
    // Đưa camera đang chọn vào tối đa 4 ô lưới và đặt lại mức thu phóng về 1
    useEffect(() => {
        if (activeId)
            setSlots((current) =>
                current.includes(activeId)
                    ? current
                    : [activeId, ...current].slice(0, 4),
            );
        setZoom(1);
    }, [activeId]);
    // Đóng bảng chọn và điều khiển xoay PTZ khi màn hình mất focus hoặc xuống nền
    useEffect(() => {
        if (!connection.active) {
            setSheet(null);
            setShowPan(false);
        }
    }, [connection.active]);
    // Tải danh sách nguồn camera từ backend, fallback về store nội bộ và loại bỏ kết quả của request cũ.
    const loadSources = () => {
        const request = ++sourceRequest.current;
        if (!cachedCameraSources) setLoading(true);
        setSourceError("");

        // Chuẩn bị danh sách camera cục bộ từ Zustand store làm phương án dự phòng khi backend trả rỗng hoặc lỗi.
        const iotDevices = useDeviceStore.getState().iotDevices || [];
        const localCameras = iotDevices.filter(
            (d) => d.type.toLowerCase() === "camera",
        );

        void cameraApi
            .sources()
            .then(({ data }) => {
                // Bỏ qua kết quả nếu đã có lần gọi loadSources mới hơn.
                if (sourceRequest.current !== request) return;
                // Nếu backend trả về danh sách nguồn hợp lệ thì chuẩn hóa tên; ngược lại dùng danh sách thiết bị cục bộ.
                if (Array.isArray(data) && data.length > 0) {
                    const normalized = data.map((s) => ({ ...s, name: s.name.replace(/^Camera\s+Camera\s+/i, "Camera ") }));
                    cachedCameraSources = normalized;
                    setSources(normalized);
                } else {
                    const fallback = localCameras.map((cam) => ({
                        id: cam.id,
                        name: cam.name.replace(/^Camera\s+Camera\s+/i, "Camera "),
                    }));
                    cachedCameraSources = fallback;
                    setSources(fallback);
                }
            })
            .catch(() => {
                if (sourceRequest.current !== request) return;
                // Khi gọi API nguồn thất bại, vẫn hiển thị các camera đang lưu trong store để người dùng chọn.
                const fallbackSources: CameraSource[] = localCameras.map((cam) => ({
                    id: cam.id,
                    name: cam.name.replace(/^Camera\s+Camera\s+/i, "Camera "),
                }));
                setSources(fallbackSources);
            })
            .finally(() => {
                if (sourceRequest.current === request) setLoading(false);
            });
    };

    // Gọi tải danh sách nguồn camera ngay khi component CameraViewer được gắn lần đầu
    useEffect(() => {
        loadSources();
    }, []);

    // Làm mới danh sách camera mỗi khi người dùng mở bảng chọn nguồn camera
    useEffect(() => {
        if (sheet === "sources") {
            loadSources();
        }
    }, [sheet]);

    /**
     * Bật/tắt chế độ xem lưới 2x2 và tự động điền tối đa 4 camera hợp lệ vào các ô.
     */
    const toggleGrid = () => {
        setGrid((value) => {
            const next = !value;
            // Khi chuyển sang chế độ lưới, gom activeId lên đầu cùng danh sách sources hợp lệ (tối đa 4 ô).
            if (next) {
                setSlots(() => {
                    const currentId = activeId;
                    const validIds = new Set(sources.map((s) => s.id));
                    const combined = [
                        ...(currentId ? [currentId] : []),
                        ...sources.map((s) => s.id),
                    ];
                    return Array.from(new Set(combined.filter((id) => Boolean(id) && (id === currentId || validIds.has(id))))).slice(0, 4);
                });
            }
            return next;
        });
        setZoom(1);
    };
    /**
     * Thêm một nguồn camera vào ô lưới tiếp theo rồi bật chế độ lưới và đóng sheet chọn nguồn.
     * @param id - ID nguồn camera hợp lệ có trong danh sách `sources`.
     */
    const addSource = (id: string) => {
        if (!sources.some((source) => source.id === id)) return;
        setSlots((current) =>
            current.includes(id) ? current : [...current, id].slice(0, 4),
        );
        setGrid(true);
        setSheet(null);
    };
    /**
     * Chuyển quyền điều khiển chính sang một ô camera khác trong lưới.
     * @param id - ID ô camera muốn điều khiển.
     * @remarks Dừng phiên âm thanh/đàm thoại cũ trước khi đổi camera và đặt lại mức zoom về 1.
     */
    const select = (id: string) => {
        intercom.stop();
        onSelectCamera(id);
        setZoom(1);
    };

    // Lưu thời điểm và ID lần chạm gần nhất để nhận diện cử chỉ nhấn đúp (< 350ms).
    const lastTapRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });

    /**
     * Xử lý khi chạm vào một ô trong lưới:
     * - Nhấn 1 lần vào ô khác: chọn ô đó làm camera điều khiển chính.
     * - Nhấn đúp (hoặc nhấn vào ô đã đang chọn): chọn ô đó và thoát chế độ lưới để xem phóng to 1 camera.
     * @param id - ID của ô camera vừa được chạm.
     */
    const handleTilePress = (id: string) => {
        const now = Date.now();
        const isDoubleTap =
            lastTapRef.current.id === id && now - lastTapRef.current.time < 350;
        lastTapRef.current = { id, time: now };

        if (isDoubleTap || id === activeId) {
            select(id);
            setGrid(false);
        } else {
            select(id);
        }
    };
    /**
     * Helper tạo nhanh một nút biểu tượng trên thanh công cụ phủ trên video.
     * @param icon - Tên icon Ionicons.
     * @param label - Nhãn trợ năng cho nút.
     * @param onPress - Hàm thực thi khi nhấn nút.
     * @param selected - Đánh dấu nổi bật màu cam khi tính năng đang bật.
     * @returns Phần tử `Pressable` chứa `CameraControlIcon`.
     */
    const tool = (
        icon: React.ComponentProps<typeof Ionicons>["name"],
        label: string,
        onPress: () => void,
        selected = false,
        busy = false,
    ) => (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected, busy }}
            disabled={busy}
            onPress={onPress}
            style={styles.tool}
        >
            {busy ? (
                <ActivityIndicator size="small" color="#FFF" />
            ) : (
                <CameraControlIcon
                    name={icon}
                    size={25}
                    color={selected ? "#ff7a00" : "#FFF"}
                />
            )}
        </Pressable>
    );
    // Chuẩn hóa danh sách 4 ô (chế độ lưới) hoặc mảng 1 phần tử (chế độ xem đơn).
    const displayedSlots: (string | null)[] = grid
        ? Array.from(
              { length: 4 },
              (_, index) =>
                  slots[index] || (index === 0 ? activeId || null : null),
          )
        : [activeId || null];
    // Chọn biểu tượng đại diện cho chế độ hình ảnh hiện tại (đêm / tự động / ngày).
    const modeIcon =
        videoMode.mode === "night"
            ? "moon-outline"
            : videoMode.mode === "auto"
              ? "contrast-outline"
              : "sunny-outline";
    // Khối dựng danh sách luồng video camera ở chế độ đơn hoặc lưới 2x2.
    const feeds = (
        <View style={styles.feeds}>
            {displayedSlots.map((id, index) => (
                <View
                    key={id || `empty-${index}`}
                    style={[
                        grid ? styles.tile : styles.single,
                        grid && id === activeId && styles.activeTile,
                    ]}
                >
                    {/* Ô activeId dùng luồng chính; ô có id khác mở luồng phụ; ô trống hiện nút + thêm camera */}
                    {id === activeId || (!id && index === 0 && !activeId) ? (
                        <CameraLiveView connection={connection} />
                    ) : id ? (
                        <AdditionalFeed id={id} quality={quality} />
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Thêm camera vào ô ${index + 1}`}
                            onPress={() => setSheet("sources")}
                            style={styles.empty}
                        >
                            <Ionicons
                                name="add-circle"
                                size={42}
                                color="#DDD"
                            />
                        </Pressable>
                    )}
                    {/* Khi đang ở chế độ lưới 2x2 và ô có camera: phủ lớp chọn ô, tên camera và nút gỡ ô phụ */}
                    {grid && id && (
                        <>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Nhấn để chọn, nhấn đúp để phóng to camera"
                                onPress={() => handleTilePress(id)}
                                style={StyleSheet.absoluteFill}
                            />
                            <Text
                                numberOfLines={1}
                                pointerEvents="none"
                                style={styles.feedName}
                            >
                                {(sources.find((source) => source.id === id)?.name ||
                                    (id === activeId
                                        ? connection.status?.name
                                        : `Camera ${index + 1}`) || "Camera").replace(/^Camera\s+Camera\s+/i, "Camera ")}
                            </Text>
                            {/* Chỉ cho phép gỡ các ô camera phụ, không gỡ ô đang được chọn làm luồng chính */}
                            {id !== activeId && (
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Gỡ luồng camera"
                                    style={styles.remove}
                                    onPress={() =>
                                        setSlots((current) =>
                                            current.filter(
                                                (value) => value !== id,
                                            ),
                                        )
                                    }
                                >
                                    <Ionicons
                                        name="close-circle"
                                        size={24}
                                        color="#FFF"
                                    />
                                </Pressable>
                            )}
                        </>
                    )}
                </View>
            ))}
        </View>
    );
    // Ba bảng tùy chọn dùng chung (chất lượng video, chế độ ngày/đêm, thêm luồng camera vào lưới).
    const options = (
        <>
            <CameraVideoOptions
                inline={fullscreen.fullscreen}
                visible={sheet === "quality"}
                title="Chất lượng video"
                selected={quality}
                onClose={() => setSheet(null)}
                options={[
                    { value: "1080p", label: "1080P" },
                    { value: "720p", label: "720P" },
                    { value: "auto", label: "Tự động" },
                ]}
                onSelect={(value) => {
                    onQuality(value as VideoQuality);
                    setSheet(null);
                }}
            />
            <CameraVideoOptions
                inline={fullscreen.fullscreen}
                visible={sheet === "mode"}
                title="Chế độ hình ảnh"
                selected={videoMode.mode}
                busy={videoMode.pending}
                message={
                    videoMode.error ||
                    (!connection.status?.can_control
                        ? "Bạn chỉ có quyền xem chế độ camera."
                        : undefined)
                }
                onClose={() => setSheet(null)}
                options={[
                    {
                        value: "day",
                        label: "Ban ngày",
                        icon: "sunny-outline",
                        disabled: !connection.status?.can_control,
                    },
                    {
                        value: "night",
                        label: "Ban đêm",
                        icon: "moon-outline",
                        disabled: !connection.status?.can_control,
                    },
                    {
                        value: "auto",
                        label: "Tự động",
                        disabled: !connection.status?.can_control,
                    },
                ]}
                onSelect={(value) => {
                    void videoMode.change(value as "day" | "night" | "auto");
                }}
            />
            <CameraVideoOptions
                inline={fullscreen.fullscreen}
                visible={sheet === "sources"}
                title="Thêm luồng camera"
                busy={loading}
                message={
                    sourceError ||
                    (!loading &&
                    !sources.some((source) => !slots.includes(source.id))
                        ? "Tất cả camera đã được thêm vào lưới hoặc chưa có camera khác."
                        : undefined)
                }
                onClose={() => setSheet(null)}
                options={sources.map((source) => {
                    const added = slots.includes(source.id);
                    return {
                        value: source.id,
                        label: source.name,
                        subtitle: added
                            ? "Đang hiển thị trong lưới"
                            : "Nhấn để thêm vào ô trống",
                        badge: added ? "Đang phát" : undefined,
                        icon: "videocam-outline",
                        disabled: added,
                    };
                })}
                onSelect={addSource}
            />
        </>
    );
    // Các nút công cụ dùng chung giữa thanh toolbar xem dọc và các góc thanh xem ngang toàn màn hình.
    const qualityButton = (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel="Chất lượng video"
            onPress={() => setSheet("quality")}
            style={styles.tool}
        >
            <Text style={styles.quality}>
                {quality === "auto" ? "Tự động" : quality.toUpperCase()}
            </Text>
        </Pressable>
    );
    const modeButton = tool(modeIcon, "Chế độ hình ảnh", () => setSheet("mode"));
    const gridButton = tool(
        grid ? "square-outline" : "duplicate-outline",
        grid ? "Xem một camera" : "Xem nhiều camera",
        toggleGrid,
        grid,
    );
    const speakerButton = tool(
        intercom.speakerEnabled ? "volume-high-outline" : "volume-mute",
        "Bật/tắt loa camera",
        intercom.toggleSpeaker,
        intercom.speakerEnabled,
    );
    // Nhóm nút thao tác nhanh bên cạnh phải trong chế độ toàn màn hình: chụp ảnh, ghi hình, PTZ, nói và gọi thoại.
    const actions = (
        <>
            {tool(
                "camera",
                "Chụp ảnh",
                () => {
                    void connection.captureSnapshot();
                },
                false,
                connection.isCapturing,
            )}
            {tool(
                "videocam",
                "Ghi hình",
                () => {
                    void connection.record();
                },
                connection.isRecording,
            )}
            {tool(
                "move",
                "Xoay camera",
                () => setShowPan((value) => !value),
                showPan,
            )}
            {/* Nút micro kép: ở chế độ gọi thoại thì bấm để bật/tắt mic; ở chế độ PTT thì nhấn giữ để nói */}
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                    intercom.mode === "call"
                        ? "Bật/tắt microphone"
                        : "Giữ để nói"
                }
                onPress={
                    intercom.mode === "call" ? intercom.toggleMic : undefined
                }
                onPressIn={
                    intercom.mode !== "call" ? intercom.startTalk : undefined
                }
                onPressOut={intercom.endTalk}
                style={styles.tool}
            >
                <Ionicons
                    name={
                        intercom.mode === "call" && !intercom.micEnabled
                            ? "mic-off-outline"
                            : "mic-outline"
                    }
                    size={26}
                    color={intercom.micEnabled ? "#ff7a00" : "#FFF"}
                />
            </Pressable>
            {tool(
                "call-outline",
                "Bắt đầu/kết thúc gọi thoại",
                intercom.toggleCall,
                intercom.mode === "call",
            )}
        </>
    );
    // Dừng giữ để nói, đóng các bảng phụ, đặt lại zoom và thoát chế độ toàn màn hình.
    const closeFullscreen = () => {
        intercom.endTalk();
        setSheet(null);
        setShowPan(false);
        setZoom(1);
        fullscreen.close();
    };
    // Nút Back ưu tiên đóng bảng tùy chọn hoặc bàn xoay PTZ đang mở trước khi thoát toàn màn hình.
    const handleBack = () => {
        if (sheet) setSheet(null);
        else if (showPan) setShowPan(false);
        else closeFullscreen();
    };
    // Bảng điều khiển xoay Pan/Tilt thu nhỏ nổi ở góc phải khi xem toàn màn hình ngang.
    const panPanel = showPan ? (
        <View style={styles.pan}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel="Đóng điều khiển xoay"
                onPress={() => setShowPan(false)}
                style={styles.panClose}
            >
                <Ionicons name="close" size={24} color="#FFF" />
            </Pressable>
            <View style={styles.panDial}>
                <View style={{ transform: [{ scale: 160 / 210 }] }}>
                    <PanTiltControl
                        onMove={(direction) => {
                            void connection.move(direction);
                        }}
                    />
                </View>
            </View>
        </View>
    ) : null;
    return (
        <>
            {/* Khung xem trước tỷ lệ 16:9 khi ở màn hình dọc (tạm ẩn nội dung khi mở Modal toàn màn hình) */}
            <View style={styles.preview}>
                {!fullscreen.fullscreen && (
                    <View
                        style={styles.videoArea}
                        onTouchStart={showToolbar}
                        onPointerDown={showToolbar}
                        onPointerMove={showToolbar}
                        onPointerEnter={showToolbar}
                        onStartShouldSetResponderCapture={() => {
                            showToolbar();
                            return false;
                        }}
                    >
                        {feeds}
                        {/* Huy hiệu hiển thị chỉ số FPS thực tế của luồng video ở góc trên bên trái */}
                        {connection.active &&
                            connection.status?.connected &&
                            typeof connection.status?.fps === "number" && (
                                <View style={styles.fpsBadge}>
                                    <Text style={styles.fpsText}>
                                        {`${connection.status.fps.toFixed(1)} FPS`}
                                    </Text>
                                </View>
                            )}
                        {/* Huy hiệu chấm đỏ nhấp nháy và bộ đếm giây khi đang quay video thủ công */}
                        {connection.isRecording && (
                            <View style={styles.recordingBadge}>
                                <View style={styles.recordingDot} />
                                <Text style={styles.recordingText}>
                                    {`Đang quay 00:${String(connection.recordingSeconds).padStart(2, "0")}`}
                                </Text>
                            </View>
                        )}
                        {/* Thanh công cụ đáy video (lưới, chất lượng, ngày/đêm, phóng to); tự mờ ẩn và nhường chỗ cho thanh âm lượng */}
                        {!showVolumeControl && (
                            <Animated.View
                                pointerEvents={toolbarVisible ? "auto" : "none"}
                                style={[
                                    styles.toolbar,
                                    { opacity: toolbarOpacity },
                                ]}
                            >
                                {gridButton}
                                {qualityButton}
                                {modeButton}
                                {tool(
                                    "expand-outline",
                                    "Phóng to và xoay ngang",
                                    fullscreen.open,
                                )}
                            </Animated.View>
                        )}
                        {/* Thanh trượt âm lượng loa camera hiện ở đáy khung video khi được bật từ QuickActionBar */}
                        {showVolumeControl && (
                            <CameraVolumeSlider
                                volume={intercom.speakerVolume}
                                onChange={intercom.setSpeakerVolume}
                            />
                        )}
                    </View>
                )}
            </View>
            {/* Modal xem ngang toàn màn hình (CameraLandscapeView) kèm trạng thái đàm thoại và bảng PTZ/tùy chọn inline */}
            {fullscreen.fullscreen && (
                <Modal
                    visible
                    animationType="fade"
                    presentationStyle="fullScreen"
                    hardwareAccelerated
                    statusBarTranslucent
                    navigationBarTranslucent
                    supportedOrientations={[
                        "portrait",
                        "landscape",
                        "landscape-left",
                        "landscape-right",
                    ]}
                    onRequestClose={handleBack}
                >
                    <SafeAreaView
                        style={styles.fullscreen}
                        edges={["top", "bottom", "left", "right"]}
                    >
                        <StatusBar hidden />
                        <CameraLandscapeView
                            actions={actions}
                            bottomLeft={gridButton}
                            bottomRight={
                                <>
                                    {modeButton}
                                    {qualityButton}
                                    {speakerButton}
                                </>
                            }
                            onClose={closeFullscreen}
                            zoom={zoom}
                            zoomEnabled={!grid}
                            onZoom={() =>
                                setZoom((value) => (value === 1 ? 2 : 1))
                            }
                            onHideActions={() => {
                                intercom.endTalk();
                                setShowPan(false);
                            }}
                            panel={panPanel}
                            options={options}
                            status={
                                [intercom.transcript, intercom.talkStatus].filter(Boolean).join("\n") ||
                                intercom.error ||
                                (intercom.state === "connecting"
                                    ? "Đang kết nối âm thanh…"
                                    : intercom.mode === "call"
                                      ? `Đang đàm thoại • Mic ${intercom.micEnabled ? "bật" : "tắt"}`
                                      : intercom.micEnabled
                                        ? "Đang nói…"
                                        : undefined)
                            }
                        >
                            {feeds}
                        </CameraLandscapeView>
                    </SafeAreaView>
                </Modal>
            )}
            {/* Ở chế độ dọc, render các bảng tùy chọn dạng Modal riêng bên ngoài khung video */}
            {!fullscreen.fullscreen && options}
        </>
    );
}
// Bảng style cho khung xem trước 16:9, bố cục lưới 2x2, thanh công cụ nổi, badge FPS/REC và panel xoay PTZ.
const styles = StyleSheet.create({
    preview: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#000" },
    fullscreen: { flex: 1, backgroundColor: "#000" },
    videoArea: { flex: 1, overflow: "hidden" },
    feeds: { flex: 1, flexDirection: "row", flexWrap: "wrap" },
    single: { width: "100%", height: "100%" },
    tile: {
        width: "50%",
        height: "50%",
        borderWidth: 2,
        borderColor: "transparent",
    },
    activeTile: { borderColor: "#ff7a00" },
    empty: {
        flex: 1,
        backgroundColor: "#454B4F",
        alignItems: "center",
        justifyContent: "center",
    },
    feedName: {
        position: "absolute",
        left: 4,
        top: 4,
        right: 30,
        color: "#FFF",
        fontSize: 11,
        backgroundColor: "rgba(0,0,0,0.45)",
    },
    remove: { position: "absolute", top: 2, right: 2, padding: 4, zIndex: 10 },
    toolbar: {
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        flexDirection: "row",
        justifyContent: "space-around",
        backgroundColor: "rgba(0,0,0,0.35)",
        minHeight: 44,
    },
    tool: {
        minWidth: 48,
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 8,
    },
    quality: { color: "#FFF", fontSize: 16 },
    panDial: {
        width: 160,
        height: 160,
        alignItems: "center",
        justifyContent: "center",
    },
    panClose: {
        alignSelf: "flex-end",
        minWidth: 44,
        height: 32,
        alignItems: "center",
        justifyContent: "center",
    },
    pan: {
        position: "absolute",
        bottom: 54,
        right: 8,
        backgroundColor: "rgba(0,0,0,0.75)",
        borderRadius: 20,
        padding: 8,
    },
    recordingBadge: {
        position: "absolute",
        top: 10,
        right: 10,
        zIndex: 15,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: "rgba(0, 0, 0, 0.65)",
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 12,
    },
    fpsBadge: {
        position: "absolute",
        top: 10,
        left: 10,
        zIndex: 15,
        backgroundColor: "rgba(0, 0, 0, 0.65)",
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 10,
    },
    fpsText: {
        color: "#4ADE80",
        fontSize: 11,
        fontWeight: "700",
    },
    recordingDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: "#EF4444",
    },
    recordingText: {
        color: "#FFFFFF",
        fontSize: 12,
        fontWeight: "700",
    },
});
