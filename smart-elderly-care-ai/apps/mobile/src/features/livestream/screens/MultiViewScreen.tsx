/**
 * ============================================================================
 * TỔNG QUAN FILE: MultiViewScreen.tsx (apps/mobile/src/features/livestream/screens/MultiViewScreen.tsx)
 * ============================================================================
 * - Vai trò: Màn hình giám sát nhiều camera cùng lúc (Multi-View), cho phép xem danh sách
 *   toàn bộ camera IoT trong căn nhà theo chế độ lưới 2 cột (`GRID`) hoặc danh sách dọc (`LIST`).
 * - Ai gọi / Nơi sử dụng:
 *   Đăng ký thành route `"MultiView"` trong `AppNavigator.tsx`, được mở từ màn hình Trang chủ,
 *   màn hình Thiết bị hoặc nút quay lại/chuyển chế độ xem nhiều camera.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Kiểm tra quyền xem camera từ `useAuthStore` (`isOwnerOrAdmin` và `permissions?.can_view_camera`):
 *      nếu bị chủ hộ tắt quyền thì khóa màn hình và hiển thị thông báo bị khóa.
 *   2. Gọi `fetchDevicesFromBackend()` trong `useEffect` khi mở màn hình để cập nhật danh sách thiết bị từ `useDeviceStore`.
 *   3. Lọc các thiết bị có `type === "camera"` thành danh sách `cameraFeeds` (gồm tên, phòng, trạng thái online).
 *   4. Đối chiếu từng `feed.id` với `useCameraConnection()`: camera nào khớp luồng đang kết nối từ backend
 *      sẽ gắn trực tiếp `CameraLiveView`, các ô còn lại hiển thị khung chờ (placeholder).
 *   5. Chạm vào ô camera bất kỳ sẽ điều hướng sang `CameraDetailScreen` để xem toàn màn hình/điều khiển PTZ/đàm thoại.
 *   6. Thanh dưới cùng cung cấp nút quay nhanh về Trang chủ và nút kích hoạt gọi cấp cứu `SOS 115`.
 * ============================================================================
 */
import React, { useState, useEffect } from "react";
import { View, StyleSheet, TouchableOpacity, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Colors, Shadows } from "../../../theme/colors";
import { useDeviceStore } from "../../../store/useDeviceStore";
import { useCameraConnection } from "../hooks/useCameraConnection";
import { CameraLiveView } from "../components/CameraLiveView";
import { useTheme } from "../../../store/useThemeStore";
import { useAuthStore } from "../../../store/useAuthStore";
import {
    LocalizedAlert,
    LocalizedText,
} from "../../../i18n/LocalizedComponents";
import { launchEmergencyCall } from "../../../services/emergency";
import { handleHeaderBack } from "../../../navigation/navigationHelpers";
/**
 * Cấu trúc dữ liệu đại diện cho một kênh phát Camera hiển thị trong chế độ Multi-View.
 */
interface CameraFeed {
    /** Mã định danh duy nhất của thiết bị camera (dùng làm key và đối chiếu luồng backend). */
    id: string;
    /** Tên hiển thị của camera (ví dụ: "Camera Phòng khách"). */
    name: string;
    /** Vị trí / phòng lắp đặt camera (mặc định "Phòng giám sát" nếu chưa gán phòng). */
    room: string;
    /** Trạng thái kết nối trực tuyến hiện tại (`true` = Online, `false` = Offline). */
    isOnline: boolean;
}
/**
 * Props đầu vào được React Navigation truyền cho màn hình `MultiViewScreen`.
 */
interface Props {
    /** Đối tượng điều hướng dùng để quay lại hoặc chuyển sang `Main` / `CameraDetail`. */
    navigation: {
        goBack: () => void;
        canGoBack: () => boolean;
        setParams?: (params: any) => void;
        getState?: () => any;
        navigate: (
            screen: "Main" | "CameraDetail",
            params?: {
                screen?: "Home" | "Devices" | "Profile";
                cameraId?: string;
                cameraName?: string;
                room?: string;
            },
        ) => void;
    };
    /** Thông tin route chứa tham số `from` để `handleHeaderBack` biết quay về tab phù hợp. */
    route?: {
        params?: {
            from?: string;
        };
    };
}
/**
 * Màn hình `MultiViewScreen`: Dựng lưới/danh sách các camera giám sát trong nhà và gắn luồng phát trực tiếp khớp ID backend.
 *
 * @param props - Điều hướng (`navigation`) và thông tin route (`route`) của màn hình giám sát.
 * @returns Cây giao diện React gồm Header chọn bố cục, danh sách camera (hoặc màn khóa/trống) và thanh SOS ở đáy.
 * @remarks Tác động: Gọi API đồng bộ thiết bị khi mount; mở `CameraDetail` khi chọn camera; có thể kích hoạt gọi 115.
 */
export default function MultiViewScreen({ navigation, route }: Props) {
    // Lấy trạng thái giao diện Sáng/Tối hiện tại từ store theme
    const { isDarkMode } = useTheme();
    // Lấy vai trò và bảng phân quyền chi tiết của tài khoản đang đăng nhập
    const { permissions, userRole, role } = useAuthStore();
    // Quản trị viên hoặc Chủ hộ luôn có toàn quyền xem camera, không bị ảnh hưởng bởi cờ hạn chế thành viên
    const isOwnerOrAdmin =
        userRole === 'admin' ||
        role === 'admin' ||
        userRole === 'owner' ||
        role === 'owner' ||
        permissions?.is_owner === true ||
        permissions?.role_in_house === 'OWNER';
    // Chỉ khóa màn hình xem camera khi người dùng là thành viên thường và bị Chủ hộ tắt quyền `can_view_camera`
    const isCameraExplicitlyBlocked = !isOwnerOrAdmin && permissions?.can_view_camera === false;

    // Lấy thông tin căn nhà hiện tại, danh sách thiết bị IoT và hàm tải lại từ backend
    const { house, iotDevices, fetchDevicesFromBackend } = useDeviceStore();

    // Gọi tải danh sách thiết bị IoT từ backend một lần ngay khi mở màn hình xem nhiều camera
    useEffect(() => {
        fetchDevicesFromBackend?.();
    }, []);
    // Kết nối trạng thái luồng camera trực tiếp dùng chung
    const connection = useCameraConnection();
    // Bố cục hiển thị danh sách camera: `"GRID"` (lưới 2 cột) hoặc `"LIST"` (danh sách dọc từng thẻ lớn)
    const [layoutMode, setLayoutMode] = useState<"GRID" | "LIST">("GRID");
    // Lọc danh sách các thiết bị thuộc nhóm Camera từ danh sách thiết bị IoT thực tế
    const configuredCameras = (iotDevices || []).filter(
        (d) => d.type.toLowerCase() === "camera",
    );
    // Chuẩn hóa danh sách camera IoT sang mảng `CameraFeed` để hiển thị trên thẻ lưới/danh sách
    const cameraFeeds: CameraFeed[] = configuredCameras.map((dev) => ({
        id: dev.id,
        name: dev.name,
        room: dev.location || "Phòng giám sát",
        isOnline: dev.isOnline,
    }));
    /**
     * Mở màn hình `CameraDetail` với thông tin camera được người dùng chạm từ lưới hoặc danh sách.
     *
     * @param feed - Thông tin ID, tên và phòng của camera được chọn.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Điều hướng sang màn hình `CameraDetail` kèm params camera để xem chi tiết.
     */
    const handleOpenDetail = (feed: CameraFeed) => {
        navigation.navigate("CameraDetail", {
            cameraId: feed.id,
            cameraName: feed.name,
            room: feed.room,
        });
    };
    // Cờ kiểm tra đang ở chế độ lưới 2 cột hay danh sách dọc
    const isGrid = layoutMode === "GRID";
    // Bảng màu thích ứng theo chế độ Tối (Dark Mode) / Sáng (Light Mode)
    const bgMain = isDarkMode ? "#0F172A" : "#F1F5F9";
    const bgCard = isDarkMode ? "#1E293B" : "#FFFFFF";
    const borderCol = isDarkMode ? "#334155" : "#E2E8F0";
    const textTitle = isDarkMode ? "#FFF" : "#0F172A";
    const textSub = isDarkMode ? "#94A3B8" : "#64748B";
    return (
        <SafeAreaView
            style={[styles.safeArea, { backgroundColor: bgMain }]}
            edges={["top", "bottom"]}
        >
            {/* 1. Thanh tiêu đề (Header): Nút quay lại, tên màn hình + số lượng kênh, và nút chuyển bố cục GRID/LIST */}
            <View
                style={[
                    styles.headerRow,
                    {
                        backgroundColor: isDarkMode ? "#111827" : "#FFFFFF",
                        borderBottomColor: borderCol,
                    },
                ]}
            >
                {/* Cụm bên trái: Nút Back thông minh và tiêu đề màn hình */}
                <View style={styles.headerLeftGroup}>
                    <TouchableOpacity
                        style={[
                            styles.backBtn,
                            {
                                backgroundColor: isDarkMode
                                    ? "#1F2937"
                                    : "#F1F5F9",
                            },
                        ]}
                        onPress={() =>
                            handleHeaderBack(navigation, route, "Home", true)
                        }
                        activeOpacity={0.7}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                        <Ionicons
                            name="chevron-back"
                            size={24}
                            color={textTitle}
                        />
                    </TouchableOpacity>

                    <View style={{ marginLeft: 8 }}>
                        <LocalizedText
                            style={[styles.headerTitle, { color: textTitle }]}
                        >
                            Nhiều Chế Độ Xem
                        </LocalizedText>
                        <LocalizedText
                            style={[styles.headerSub, { color: textSub }]}
                        >
                            {house?.name || "Nhà của tôi"} •{" "}
                            {cameraFeeds.length} Kênh Camera
                        </LocalizedText>
                    </View>
                </View>

                {/* Cụm bên phải: 2 nút chuyển đổi bố cục Lưới 2 cột (GRID) và Danh sách dọc (LIST) */}
                <View style={styles.headerRightActions}>
                    <TouchableOpacity
                        style={[
                            styles.headerActionBtn,
                            isGrid
                                ? styles.btnActiveGrid
                                : {
                                      backgroundColor: isDarkMode
                                          ? "#1F2937"
                                          : "#F1F5F9",
                                      borderColor: borderCol,
                                  },
                        ]}
                        onPress={() => setLayoutMode("GRID")}
                        activeOpacity={0.8}
                        accessibilityLabel="Lưới 2x2"
                    >
                        <Ionicons
                            name="grid"
                            size={18}
                            color={isGrid ? "#FFF" : textSub}
                        />
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[
                            styles.headerActionBtn,
                            { marginLeft: 8 },
                            !isGrid
                                ? styles.btnActiveList
                                : {
                                      backgroundColor: isDarkMode
                                          ? "#1F2937"
                                          : "#F1F5F9",
                                      borderColor: borderCol,
                                  },
                        ]}
                        onPress={() => setLayoutMode("LIST")}
                        activeOpacity={0.8}
                        accessibilityLabel="Danh sách"
                    >
                        <Ionicons
                            name="list"
                            size={20}
                            color={!isGrid ? "#FFF" : textSub}
                        />
                    </TouchableOpacity>
                </View>
            </View>

            {/* 2. Vùng cuộn chính hiển thị một trong ba trạng thái: Bị khóa quyền / Chưa có camera / Danh sách ô camera */}
            <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={
                    isGrid ? styles.gridContainer : styles.listContainer
                }
            >
                {isCameraExplicitlyBlocked ? (
                    <View
                        style={[
                            styles.emptyContainer,
                            { backgroundColor: bgCard, borderColor: borderCol },
                        ]}
                    >
                        {/* Nhánh 1: Tài khoản thành viên bị Chủ hộ tắt quyền giám sát camera */}
                        <View style={[styles.emptyIconCircle, { backgroundColor: isDarkMode ? '#450A0A' : '#FEE2E2' }]}>
                            <Ionicons
                                name="videocam-off"
                                size={40}
                                color="#EF4444"
                            />
                        </View>
                        <LocalizedText
                            style={[styles.emptyTitle, { color: textTitle }]}
                        >
                            Camera an ninh đã bị khóa
                        </LocalizedText>
                        <LocalizedText
                            style={[styles.emptyDesc, { color: textSub }]}
                        >
                            Chủ hộ đã tắt quyền giám sát camera an ninh đối với tài khoản này. Vui lòng liên hệ Chủ hộ để được mở quyền.
                        </LocalizedText>
                    </View>
                ) : cameraFeeds.length === 0 ? (
                    <View
                        style={[
                            styles.emptyContainer,
                            { backgroundColor: bgCard, borderColor: borderCol },
                        ]}
                    >
                        {/* Nhánh 2: Nhà hiện chưa có thiết bị camera nào được cấu hình, gợi ý sang tab Thiết bị để thêm */}
                        <View style={styles.emptyIconCircle}>
                            <Ionicons
                                name="videocam-outline"
                                size={40}
                                color={isDarkMode ? "#64748B" : "#94A3B8"}
                            />
                        </View>
                        <LocalizedText
                            style={[styles.emptyTitle, { color: textTitle }]}
                        >
                            Chưa có Camera nào được kết nối
                        </LocalizedText>
                        <LocalizedText
                            style={[styles.emptyDesc, { color: textSub }]}
                        >
                            Hệ thống chưa ghi nhận luồng camera giám sát trong
                            căn nhà này. Bạn có thể thêm thiết bị mới tại tab
                            Thiết bị.
                        </LocalizedText>
                        <TouchableOpacity
                            style={styles.addDeviceBtn}
                            onPress={() =>
                                navigation.navigate("Main", {
                                    screen: "Devices",
                                })
                            }
                            activeOpacity={0.8}
                        >
                            <Ionicons name="add" size={18} color="#FFF" />
                            <LocalizedText style={styles.addDeviceBtnText}>
                                Thêm Camera Giám Sát
                            </LocalizedText>
                        </TouchableOpacity>
                    </View>
                ) : (
                    cameraFeeds.map((feed) => {
                        // Backend hiện chỉ cung cấp một luồng kết nối chính; đối chiếu ID trước khi gắn CameraLiveView vào ô.
                        const matchesConnection = [
                            connection.status?.id,
                            connection.status?.device_id,
                        ].includes(feed.id);
                        return (
                            <TouchableOpacity
                                key={feed.id}
                                style={[
                                    isGrid ? styles.gridCard : styles.listCard,
                                    {
                                        backgroundColor: bgCard,
                                        borderColor: borderCol,
                                    },
                                ]}
                                activeOpacity={0.9}
                                onPress={() => handleOpenDetail(feed)}
                            >
                                {/* Khung video tỷ lệ 4:3 (ở GRID) hoặc cao 190px (ở LIST) */}
                                <View
                                    style={[
                                        styles.videoBox,
                                        isGrid
                                            ? styles.videoBoxGrid
                                            : styles.videoBoxList,
                                    ]}
                                >
                                    {matchesConnection ? (
                                        <CameraLiveView
                                            connection={connection}
                                        />
                                    ) : (
                                        <View style={styles.placeholderBox}>
                                            <Ionicons
                                                name="videocam-outline"
                                                size={32}
                                                color="#64748B"
                                            />
                                            <LocalizedText
                                                style={[
                                                    styles.placeholderText,
                                                    { color: textSub },
                                                ]}
                                            >
                                                {feed.name}
                                            </LocalizedText>
                                        </View>
                                    )}

                                    {/* Lớp phủ góc trên hiển thị chấm trạng thái Online/Offline và tên phòng */}
                                    <View
                                        style={[
                                            styles.feedTopOverlay,
                                            { padding: isGrid ? 5 : 8 },
                                        ]}
                                    >
                                        <View style={styles.roomBadge}>
                                            <View
                                                style={[
                                                    styles.statusDot,
                                                    {
                                                        backgroundColor:
                                                            feed.isOnline
                                                                ? "#10B981"
                                                                : "#EF4444",
                                                    },
                                                ]}
                                            />
                                            <LocalizedText
                                                style={[
                                                    styles.badgeText,
                                                    {
                                                        fontSize: isGrid
                                                            ? 10
                                                            : 11,
                                                    },
                                                ]}
                                                numberOfLines={1}
                                            >
                                                {feed.room}
                                            </LocalizedText>
                                        </View>
                                    </View>
                                </View>

                                {/* Chân thẻ chứa tên đầy đủ & phòng (chỉ hiện khi đang ở chế độ LIST) */}
                                {!isGrid && (
                                    <View
                                        style={[
                                            styles.listCardFooter,
                                            {
                                                backgroundColor: isDarkMode
                                                    ? "#1E293B"
                                                    : "#F8FAFC",
                                            },
                                        ]}
                                    >
                                        <LocalizedText
                                            style={[
                                                styles.listCardTitle,
                                                { color: textTitle },
                                            ]}
                                        >
                                            {feed.name}
                                        </LocalizedText>
                                        <LocalizedText
                                            style={[
                                                styles.listCardSub,
                                                { color: textSub },
                                            ]}
                                        >
                                            {feed.room}
                                        </LocalizedText>
                                    </View>
                                )}
                            </TouchableOpacity>
                        );
                    })
                )}

                {/* Banner hướng dẫn thao tác (chỉ hiện khi nhà có ít nhất 1 camera) */}
                {cameraFeeds.length > 0 && (
                    <View
                        style={[
                            styles.noticeBox,
                            {
                                backgroundColor: isDarkMode
                                    ? "rgba(255,122,0,0.12)"
                                    : "#FFF0E0",
                                borderColor: isDarkMode
                                    ? "rgba(255,122,0,0.25)"
                                    : "#FFD5AD",
                            },
                        ]}
                    >
                        <Ionicons
                            name="information-circle-outline"
                            size={18}
                            color={isDarkMode ? "#ff7a00" : "#ff7a00"}
                        />
                        <LocalizedText
                            style={[
                                styles.noticeText,
                                { color: isDarkMode ? "#FFD5AD" : "#C45E00" },
                            ]}
                        >
                            {isGrid
                                ? "Chạm vào ô camera bất kỳ để phóng to & xem chi tiết."
                                : "Chạm vào camera để mở màn hình chi tiết."}
                        </LocalizedText>
                    </View>
                )}
            </ScrollView>

            {/* 3. Thanh điều hướng đáy (Bottom Bar): Nút quay về Trang chủ và nút kích hoạt khẩn cấp SOS 115 */}
            <View
                style={[
                    styles.bottomBar,
                    {
                        backgroundColor: isDarkMode ? "#111827" : "#FFFFFF",
                        borderTopColor: borderCol,
                    },
                ]}
            >
                {/* Nút quay nhanh về tab Trang chủ */}
                <TouchableOpacity
                    style={[
                        styles.backHomeBtn,
                        { backgroundColor: isDarkMode ? "#374151" : "#F1F5F9" },
                    ]}
                    onPress={() =>
                        navigation.navigate("Main", { screen: "Home" })
                    }
                    activeOpacity={0.8}
                >
                    <Ionicons name="home-outline" size={19} color={textTitle} />
                    <LocalizedText
                        style={[styles.backHomeBtnText, { color: textTitle }]}
                    >
                        Quay Về Trang Chủ
                    </LocalizedText>
                </TouchableOpacity>

                {/* Nút SOS 115: Hỏi xác nhận trước khi gọi trình quay số khẩn cấp để tránh bấm nhầm */}
                <TouchableOpacity
                    style={styles.sosActionBtn}
                    onPress={() => {
                        // Hiển thị hộp thoại xác nhận trước khi gọi hàm quay số khẩn cấp 115
                        LocalizedAlert.alert(
                            "🚨 KÍCH HOẠT SOS 115",
                            "Thông báo người thân và gọi cấp cứu 115 ngay bây giờ?",
                            [
                                { text: "Hủy", style: "cancel" },
                                {
                                    text: "Gọi 115",
                                    style: "destructive",
                                    onPress: () => {
                                        void launchEmergencyCall()
                                            .then(() =>
                                                LocalizedAlert.alert(
                                                    "Đã kích hoạt",
                                                    "Đang mở trình gọi khẩn cấp 115.",
                                                ),
                                            )
                                            .catch((err) =>
                                                console.warn(
                                                    "[MultiViewScreen] Emergency call error:",
                                                    err,
                                                ),
                                            );
                                    },
                                },
                            ],
                        );
                    }}
                    activeOpacity={0.8}
                >
                    <Ionicons name="call" size={18} color="#FFF" />
                    <LocalizedText style={styles.sosActionBtnText}>
                        SOS 115
                    </LocalizedText>
                </TouchableOpacity>
            </View>
        </SafeAreaView>
    );
}
// Bảng style cho MultiViewScreen: chia theo nhóm Header, Lưới/Danh sách Camera, Trạng thái trống và Thanh đáy
const styles = StyleSheet.create({
    safeArea: { flex: 1 },
    // --- Nhóm style Thanh tiêu đề (Header) ---
    headerRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    headerLeftGroup: { flexDirection: "row", alignItems: "center", flex: 1 },
    backBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: "center",
        justifyContent: "center",
    },
    headerTitle: { fontSize: 17, fontWeight: "800" },
    headerSub: { fontSize: 11, marginTop: 2 },
    headerRightActions: { flexDirection: "row", alignItems: "center" },
    headerActionBtn: {
        width: 36,
        height: 36,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
    },
    btnActiveGrid: {
        backgroundColor: "#F97316",
        borderColor: "#FB923C",
        ...Shadows.soft,
    },
    btnActiveList: {
        backgroundColor: "#ff7a00",
        borderColor: "#ff7a00",
        ...Shadows.soft,
    },
    // --- Nhóm style Lưới 2 cột (GRID) và Danh sách dọc (LIST) ---
    gridContainer: {
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        paddingTop: 8,
        paddingBottom: 10,
    },
    listContainer: { padding: 14, paddingBottom: 10 },
    gridCard: {
        width: "48.8%",
        borderRadius: 12,
        overflow: "hidden",
        marginBottom: 10,
        borderWidth: 1,
        ...Shadows.card,
    },
    listCard: {
        width: "100%",
        borderRadius: 18,
        overflow: "hidden",
        marginBottom: 16,
        borderWidth: 1,
        ...Shadows.card,
    },
    videoBox: {
        width: "100%",
        position: "relative",
        backgroundColor: "#0B0F19",
    },
    videoBoxGrid: { aspectRatio: 4 / 3 },
    videoBoxList: { height: 190 },
    placeholderBox: {
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        padding: 10,
    },
    placeholderText: {
        fontSize: 10,
        textAlign: "center",
        marginTop: 6,
        fontWeight: "600",
    },
    feedTopOverlay: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        zIndex: 2,
    },
    roomBadge: {
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: "rgba(15,23,42,0.85)",
        paddingHorizontal: 6,
        paddingVertical: 3,
        borderRadius: 6,
        maxWidth: "65%",
    },
    statusDot: { width: 5, height: 5, borderRadius: 2.5, marginRight: 4 },
    badgeText: { fontWeight: "700", color: "#FFF" },
    listCardFooter: { padding: 12 },
    listCardTitle: { fontSize: 15, fontWeight: "800" },
    listCardSub: { fontSize: 11, marginTop: 2 },
    // --- Nhóm style Banner gợi ý & Trạng thái trống / bị khóa ---
    noticeBox: {
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        borderRadius: 12,
        padding: 10,
        marginVertical: 8,
        borderWidth: 1,
    },
    noticeText: { flex: 1, marginLeft: 8, fontSize: 11.5, lineHeight: 16 },
    emptyContainer: {
        width: "100%",
        alignItems: "center",
        justifyContent: "center",
        padding: 28,
        borderRadius: 18,
        borderWidth: 1,
        marginVertical: 20,
    },
    emptyIconCircle: {
        width: 70,
        height: 70,
        borderRadius: 35,
        backgroundColor: "rgba(148,163,184,0.15)",
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 14,
    },
    emptyTitle: {
        fontSize: 16,
        fontWeight: "800",
        marginBottom: 6,
        textAlign: "center",
    },
    emptyDesc: {
        fontSize: 12,
        textAlign: "center",
        lineHeight: 18,
        marginBottom: 16,
        paddingHorizontal: 12,
    },
    addDeviceBtn: {
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: "#ff7a00",
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: 10,
        gap: 6,
    },
    addDeviceBtnText: { color: "#FFF", fontSize: 13, fontWeight: "700" },
    // --- Nhóm style Thanh điều hướng đáy & Nút SOS 115 ---
    bottomBar: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderTopWidth: 1,
        gap: 12,
    },
    backHomeBtn: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        height: 46,
        borderRadius: 14,
        gap: 8,
    },
    backHomeBtnText: { fontSize: 14, fontWeight: "700" },
    sosActionBtn: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        height: 46,
        paddingHorizontal: 20,
        backgroundColor: Colors.danger,
        borderRadius: 14,
        gap: 6,
        ...Shadows.card,
    },
    sosActionBtnText: { color: "#FFF", fontSize: 14, fontWeight: "900" },
});
