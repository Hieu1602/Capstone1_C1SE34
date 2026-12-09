/**
 * ============================================================================
 * TỔNG QUAN FILE: cameraDetailStyles.ts (apps/mobile/src/features/livestream/screens)
 * ============================================================================
 * - Vai trò: Định nghĩa `cameraDetailStyles` cho màn hình chi tiết Camera AI
 *   (`CameraDetailScreen`), bao gồm thanh tiêu đề, bảng điều khiển, thẻ cảnh báo
 *   AI phát hiện sự cố, nút gọi khẩn cấp SOS 115 và Bottom Sheet lưu trữ bản ghi.
 * - Ai gọi / Nơi sử dụng:
 *   + `CameraDetailScreen.tsx` (import `{ cameraDetailStyles as styles }`) — điều hướng
 *     tới từ route `CameraDetail` trên màn hình Trang chủ hoặc Thiết bị.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Tách biệt bố cục hình học (flex, padding, bo góc, kích thước vùng chạm) vào file
 *     style này; màu nền/viền/chữ sáng-tối được `CameraDetailScreen.tsx` ghép động theo
 *     `colors` từ `useTheme()`, trừ các màu cảnh báo cố định (`#DC2626` SOS, `#EF4444` badge, `#0284C7` clip).
 * ============================================================================
 */
/**
 * Định nghĩa style bố cục Camera Detail, danh sách bản ghi, modal và nút SOS.
 */
import { StyleSheet } from "react-native";
export const cameraDetailStyles = StyleSheet.create({
    // ---- 1. Khung màn hình chính & Header dạng Tab của Modal Xem lại / Tải xuống ----
    screen: { flex: 1 },
    archiveHeader: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
    archiveTab: { flex: 1, alignItems: "center", paddingVertical: 18, borderBottomWidth: 4, borderBottomColor: "transparent" },
    archiveTabText: { fontSize: 19, fontWeight: "600" },
    archiveContent: { flexGrow: 1, paddingBottom: 24 },
    downloadContent: { padding: 16, gap: 12 },
    downloadEmpty: { paddingVertical: 80, alignItems: "center", gap: 16 },

    // ---- 2. Vùng bảng điều khiển chính, nút mở Playback & thanh Header màn hình Camera ----
    controls: { flex: 1, minHeight: 0 },
    dashboard: { padding: 16, gap: 14, paddingBottom: 80 },
    feedback: { textAlign: "center", fontSize: 13, padding: 8 },
    playback: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 18,
        borderRadius: 18,
    },
    playbackText: { flex: 1, fontSize: 18, fontWeight: "600" },
    header: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        paddingVertical: 12,
    },
    title: { flex: 1, textAlign: "center", fontSize: 18, fontWeight: "700" },
    // Vùng chạm 48x48px đạt chuẩn tiếp cận dễ bấm cho người lớn tuổi
    iconButton: {
        width: 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
    },

    // ---- 3. Thẻ nội dung chung & khối danh sách Cảnh báo AI mới nhất từ Camera ----
    card: { borderRadius: 18, padding: 16, gap: 12 },
    sectionTitle: { fontSize: 17, fontWeight: "600" },
    alertCard: { padding: 16, gap: 14 },
    alertCardHeader: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    alertHeaderTitleGroup: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
    },
    alertHeaderIconBadge: {
        width: 28,
        height: 28,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
    },
    alertCountBadge: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 10,
    },
    alertCountText: {
        fontSize: 12,
        fontWeight: "700",
        color: "#EF4444",
    },
    seeAllText: {
        fontSize: 13,
        fontWeight: "600",
    },
    // Trạng thái trống khi camera chưa phát hiện cảnh báo bất thường nào
    alertEmptyState: {
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 24,
        gap: 8,
    },
    alertEmptyText: {
        fontSize: 13,
        textAlign: "center",
    },
    // Danh sách & từng thẻ cảnh báo sự cố (té ngã, chuyển động bất thường...)
    alertList: {
        gap: 10,
    },
    alertItem: {
        borderRadius: 14,
        borderWidth: 1,
        padding: 12,
        gap: 8,
    },
    alertItemTop: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
    },
    alertItemIcon: {
        width: 34,
        height: 34,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
    },
    alertItemTitleRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 6,
    },
    alertItemTitle: {
        fontSize: 14,
        fontWeight: "600",
        flex: 1,
    },
    alertBadge: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 6,
    },
    alertBadgeText: {
        fontSize: 11,
        fontWeight: "700",
    },
    alertItemTime: {
        fontSize: 12,
        color: "#94A3B8",
        marginTop: 2,
    },
    alertItemMessage: {
        fontSize: 13,
        lineHeight: 18,
    },
    // Nút mở nhanh video clip bằng chứng gắn kèm cảnh báo
    alertClipButton: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 8,
        alignSelf: "flex-start",
        marginTop: 2,
    },
    alertClipText: {
        fontSize: 12,
        fontWeight: "600",
        color: "#0284C7",
    },

    // ---- 4. Dòng sự cố & nút gọi khẩn cấp SOS 115 nổi bật ----
    incident: {
        gap: 6,
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingTop: 12,
    },
    // Nút SOS màu đỏ cảnh báo đặt lệch phải phía dưới màn hình
    sos: {
        alignSelf: "flex-end",
        flexDirection: "row",
        gap: 8,
        alignItems: "center",
        padding: 12,
        marginHorizontal: 16,
        marginBottom: 6,
        backgroundColor: "#DC2626",
        borderRadius: 24,
    },
    sosText: { color: "#FFF", fontWeight: "700" },

    // ---- 5. Bottom Sheet Modal (Xem lại lịch sử, Tải xuống, Cài đặt) & dòng danh sách ----
    overlay: {
        flex: 1,
        justifyContent: "flex-end",
        backgroundColor: "rgba(0,0,0,0.45)",
    },
    sheet: {
        height: "75%",
        maxHeight: "85%",
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        overflow: "hidden",
    },
    sheetContent: { padding: 16, paddingBottom: 40, gap: 12 },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 48,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    rowText: { flex: 1 },
    error: { color: "#DC2626" },
});
