/**
 * ============================================================================
 * TỔNG QUAN FILE: CameraVideoOptions.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Bảng lựa chọn (bottom sheet / popup) dùng chung cho các thiết lập video
 *   như chất lượng luồng (1080P/720P/Auto), chế độ hình ảnh (Ngày/Đêm/Tự động)
 *   và thêm nguồn camera vào lưới xem nhiều khung.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraViewer.tsx` render cho 3 sheet: `"quality"`, `"mode"` và `"sources"`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận danh sách `options: VideoOption[]`, giá trị `selected`, cờ `busy` (đang tải),
 *     thông báo `message` (cảnh báo quyền/trạng thái) và cờ `inline`.
 *   + Tính toán màu nền, màu viền, màu icon và chữ cho từng mục dựa trên 3 trạng thái
 *     (đang được chọn màu cam, bị vô hiệu hóa màu xám, hoặc mặc định).
 *   + Khi `inline = true` (đang ở trong Modal toàn màn hình ngang), render bằng `View`
 *     phủ tuyệt đối thay vì mở `Modal` thứ hai để tránh xung đột hai Modal chồng nhau trên iOS.
 * ============================================================================
 */
import React from "react";
import {
    ActivityIndicator,
    Modal,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../../store/useThemeStore";

/** Mô tả một mục lựa chọn hiển thị bên trong bảng tùy chọn video. */
export interface VideoOption {
    /** Giá trị định danh trả về qua callback `onSelect` khi người dùng chọn mục này. */
    value: string;
    /** Tiêu đề chính hiển thị trên dòng lựa chọn. */
    label: string;
    /** Dòng mô tả phụ nằm dưới tiêu đề chính (tùy chọn). */
    subtitle?: string;
    /** Nhãn thẻ ngắn bên phải, ví dụ "Đang phát" (tùy chọn). */
    badge?: string;
    /** Tên icon Ionicons hiển thị trong ô bên trái (tùy chọn). */
    icon?: React.ComponentProps<typeof Ionicons>["name"];
    /** Khóa tương tác khi mục chưa khả dụng hoặc đã được thêm sẵn. */
    disabled?: boolean;
}

/** Props đầu vào cho component `CameraVideoOptions`. */
interface Props {
    /** Tiêu đề hiển thị trên thanh đầu bảng lựa chọn. */
    title: string;
    /** Bật/tắt hiển thị bảng lựa chọn. */
    visible: boolean;
    /** Danh sách các lựa chọn cần hiển thị. */
    options: VideoOption[];
    /** Giá trị đang được chọn hiện tại (đánh dấu viền cam và dấu tích). */
    selected?: string | null;
    /** Hiển thị vòng xoay tải và tạm khóa các nút chọn khi đang gửi API. */
    busy?: boolean;
    /** Render dạng lớp phủ nội bộ (khi đặt bên trong Modal toàn màn hình ngang). */
    inline?: boolean;
    /** Thông báo hướng dẫn hoặc cảnh báo quyền hiển thị ở đầu danh sách (tùy chọn). */
    message?: string;
    /** Callback trả về `value` của tùy chọn người dùng vừa chạm. */
    onSelect: (value: string) => void;
    /** Callback đóng bảng lựa chọn khi bấm nền mờ, nút X hoặc nút Back hệ thống. */
    onClose: () => void;
}

/**
 * Hiển thị bảng chọn tùy chọn video (bottom sheet ở màn hình dọc hoặc hộp nổi bên phải ở màn hình ngang).
 * @param props - Dữ liệu lựa chọn, trạng thái tải/khóa và các callback tương tác.
 * @returns Lớp phủ `View` (khi `inline`) hoặc `Modal` trượt từ dưới lên với mục đang chọn nổi bật màu cam.
 */
export default function CameraVideoOptions(props: Props) {
    // Lấy bảng màu theme hiện tại và màu viền mảnh phù hợp với nền sáng/tối.
    const { colors, isDarkMode } = useTheme();
    const borderSubtle = isDarkMode ? colors.border : "#E2E8F0";

    // Bố cục nội dung bảng chọn dùng chung cho cả chế độ Modal dọc và inline ngang.
    const content = (
        <View style={[styles.overlay, props.inline && styles.landscapeOverlay]}>
            {/* Lớp nền mờ phủ kín vùng chứa; chạm ra ngoài vùng sheet sẽ gọi onClose */}
            <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityLabel="Đóng bảng lựa chọn"
                onPress={props.onClose}
            />
            <View
                style={[
                    styles.sheet,
                    props.inline && styles.landscapeSheet,
                    { backgroundColor: colors.card },
                ]}
            >
                {/* Thanh tay nắm ngang nhỏ trang trí ở đỉnh bottom sheet */}
                <View
                    style={[
                        styles.handle,
                        { backgroundColor: isDarkMode ? colors.border : "#CBD5E1" },
                    ]}
                />
                {/* Thanh tiêu đề gồm khoảng đệm trái, tiêu đề giữa và nút đóng bên phải */}
                <View
                    style={[
                        styles.header,
                        { borderBottomColor: borderSubtle },
                    ]}
                >
                    <View style={styles.headerSpacer} />
                    <Text style={[styles.title, { color: colors.textPrimary }]}>
                        {props.title}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Đóng"
                        onPress={props.onClose}
                        style={[
                            styles.close,
                            {
                                backgroundColor: isDarkMode
                                    ? colors.surfaceSubtle
                                    : "#F1F5F9",
                            },
                        ]}
                    >
                        <Ionicons
                            name="close"
                            size={20}
                            color={colors.textPrimary}
                        />
                    </Pressable>
                </View>
                {/* Danh sách cuộn chứa vòng xoay tải, hộp thông báo (nếu có) và các thẻ tùy chọn */}
                <ScrollView contentContainerStyle={styles.content}>
                    {/* Hiện vòng xoay chờ khi đang tải danh sách nguồn hoặc đổi chế độ camera */}
                    {props.busy && <ActivityIndicator color="#FF7A00" />}
                    {/* Hộp thông báo trạng thái/phân quyền (nếu caller truyền message) */}
                    {props.message ? (
                        <View
                            style={[
                                styles.messageBox,
                                {
                                    backgroundColor: isDarkMode
                                        ? colors.surfaceSubtle
                                        : "#F8FAFC",
                                    borderColor: borderSubtle,
                                },
                            ]}
                        >
                            <Ionicons
                                name="information-circle-outline"
                                size={18}
                                color={colors.textSecondary}
                            />
                            <Text
                                accessibilityLiveRegion="polite"
                                style={[
                                    styles.messageText,
                                    { color: colors.textSecondary },
                                ]}
                            >
                                {props.message}
                            </Text>
                        </View>
                    ) : null}
                    {props.options.map((option) => {
                        // Tính toán màu nền, viền, icon và chữ theo 3 trạng thái: đang chọn, bị khóa hoặc mặc định.
                        const selected = props.selected === option.value;
                        const disabled = Boolean(props.busy || option.disabled);
                        const cardBg = selected
                            ? isDarkMode
                                ? "rgba(255,122,0,0.16)"
                                : "#FFF7ED"
                            : option.disabled
                              ? isDarkMode
                                  ? colors.surfaceSubtle
                                  : "#F8FAFC"
                              : isDarkMode
                                ? colors.surfaceSubtle
                                : "#FFFFFF";
                        const cardBorder = selected ? "#FF7A00" : borderSubtle;
                        const iconBg = selected
                            ? isDarkMode
                                ? "rgba(255,122,0,0.22)"
                                : "#FFEDD5"
                            : option.disabled
                              ? isDarkMode
                                  ? "#1E293B"
                                  : "#E2E8F0"
                              : isDarkMode
                                ? "#082F49"
                                : "#E0F2FE";
                        const iconColor = selected
                            ? "#FF7A00"
                            : option.disabled
                              ? colors.textSecondary
                              : isDarkMode
                                ? "#38BDF8"
                                : "#0284C7";
                        const labelColor = selected
                            ? isDarkMode
                                ? "#FDBA74"
                                : "#C2410C"
                            : option.disabled
                              ? colors.textSecondary
                              : colors.textPrimary;

                        return (
                            <Pressable
                                key={option.value}
                                accessibilityRole="radio"
                                accessibilityState={{
                                    selected,
                                    disabled,
                                }}
                                disabled={disabled}
                                onPress={() => props.onSelect(option.value)}
                                style={({ pressed }) => [
                                    styles.option,
                                    !isDarkMode &&
                                        !option.disabled &&
                                        styles.optionShadow,
                                    {
                                        backgroundColor: cardBg,
                                        borderColor: cardBorder,
                                    },
                                    pressed && !disabled && { opacity: 0.85 },
                                ]}
                            >
                                {/* Khối bên trái: ô icon (nếu có) cùng tiêu đề chính và dòng mô tả phụ */}
                                <View style={styles.optionLeft}>
                                    {option.icon && (
                                        <View
                                            style={[
                                                styles.iconBox,
                                                { backgroundColor: iconBg },
                                            ]}
                                        >
                                            <Ionicons
                                                name={option.icon}
                                                size={20}
                                                color={iconColor}
                                            />
                                        </View>
                                    )}
                                    <View style={styles.optionTextWrap}>
                                        <Text
                                            numberOfLines={1}
                                            style={[
                                                styles.optionLabel,
                                                { color: labelColor },
                                            ]}
                                        >
                                            {option.label}
                                        </Text>
                                        {option.subtitle ? (
                                            <Text
                                                numberOfLines={1}
                                                style={[
                                                    styles.optionSub,
                                                    {
                                                        color: colors.textSecondary,
                                                    },
                                                ]}
                                            >
                                                {option.subtitle}
                                            </Text>
                                        ) : null}
                                    </View>
                                </View>
                                {/* Phần chỉ báo bên phải: ưu tiên badge -> dấu tích chọn -> mũi tên chuyển tiếp */}
                                {option.badge ? (
                                    <View
                                        style={[
                                            styles.badge,
                                            {
                                                backgroundColor: isDarkMode
                                                    ? "#1E293B"
                                                    : "#E2E8F0",
                                            },
                                        ]}
                                    >
                                        <Text
                                            style={[
                                                styles.badgeText,
                                                { color: colors.textSecondary },
                                            ]}
                                        >
                                            {option.badge}
                                        </Text>
                                    </View>
                                ) : selected ? (
                                    <Ionicons
                                        name="checkmark-circle"
                                        size={22}
                                        color="#FF7A00"
                                    />
                                ) : !option.disabled ? (
                                    <Ionicons
                                        name="chevron-forward"
                                        size={18}
                                        color={colors.textMuted}
                                    />
                                ) : null}
                            </Pressable>
                        );
                    })}
                </ScrollView>
            </View>
        </View>
    );
    // Khi đang ở chế độ toàn màn hình (Modal cha đã mở), render dạng View phủ tuyệt đối để tránh mở Modal thứ hai trên iOS.
    if (props.inline)
        return props.visible ? (
            <View style={styles.inline}>{content}</View>
        ) : null;
    // Ở màn hình dọc thông thường, bọc nội dung trong Modal trượt từ cạnh dưới lên.
    return (
        <Modal
            visible={props.visible}
            transparent
            animationType="slide"
            onRequestClose={props.onClose}
            supportedOrientations={["portrait", "landscape"]}
        >
            {content}
        </Modal>
    );
}
// Bảng style cho lớp phủ inline, bố cục ngang landscape, bottom sheet dọc và các thẻ lựa chọn.
const styles = StyleSheet.create({
    inline: {
        position: "absolute",
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 10,
    },
    landscapeOverlay: {
        justifyContent: "center",
        alignItems: "flex-end",
        padding: 12,
    },
    landscapeSheet: {
        width: 360,
        maxWidth: "90%",
        maxHeight: "100%",
        borderRadius: 20,
        paddingBottom: 12,
    },
    overlay: {
        flex: 1,
        justifyContent: "flex-end",
        backgroundColor: "rgba(15, 23, 42, 0.4)",
    },
    sheet: {
        maxHeight: "70%",
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        paddingBottom: 24,
    },
    handle: {
        width: 36,
        height: 4,
        borderRadius: 2,
        alignSelf: "center",
        marginTop: 10,
    },
    header: {
        height: 54,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerSpacer: {
        width: 36,
    },
    close: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    title: {
        fontSize: 17,
        fontWeight: "700",
    },
    content: {
        padding: 16,
        gap: 10,
    },
    messageBox: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 14,
        borderWidth: 1,
    },
    messageText: {
        flex: 1,
        fontSize: 13,
        lineHeight: 18,
    },
    option: {
        minHeight: 62,
        borderRadius: 16,
        borderWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
    },
    optionShadow: {
        shadowColor: "#64748B",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 6,
        elevation: 1,
    },
    optionLeft: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    iconBox: {
        width: 40,
        height: 40,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
    },
    optionTextWrap: {
        flex: 1,
    },
    optionLabel: {
        fontSize: 15,
        fontWeight: "700",
    },
    optionSub: {
        fontSize: 12,
        marginTop: 2,
    },
    badge: {
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 10,
    },
    badgeText: {
        fontSize: 11,
        fontWeight: "600",
    },
});
