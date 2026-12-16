/**
 * TỔNG QUAN FILE: CameraAiCareSettings.tsx
 * - Vai trò: Giao diện cài đặt và theo dõi các tính năng Chăm sóc AI trên camera, bao gồm:
 *   1. Nhận diện té ngã bằng mô hình tư thế YOLOv8-Pose.
 *   2. Nhận diện âm thanh bất thường (va đập, tiếng kêu cứu) bằng mô hình YAMNet.
 *   3. Bật/tắt lớp phủ khung xương AI (Skeleton Overlay) trực tiếp trên luồng video.
 *   4. Thống kê số sự cố đã phát hiện, thời điểm gần nhất, clip ghi lại và lối tắt xem danh sách video sự cố.
 * - Ai gọi / Nơi sử dụng: Được render trong màn hình chi tiết camera / livestream (khi người dùng mở tab hoặc modal Chăm sóc AI).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận toàn bộ trạng thái (`enabled`, `stats`, `audioEnabled`, `audioStats`, `connected`, `overlay`) và callback điều khiển (`onToggle`, `onToggleAudio`, `onToggleOverlay`, `onViewIncidents`) từ component cha.
 *   + Sử dụng state cục bộ `loading` và `audioLoading` để vô hiệu hóa nút bấm và hiển thị spinner trong lúc chờ API xử lý xong, tránh thao tác trùng lặp.
 */
import React, { useState } from "react";
import {
    ActivityIndicator,
    StyleSheet,
    TouchableOpacity,
    View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";
import type { AudioDetectionStatus, FallDetectionStatus } from "../../../services/camera";

/**
 * Props đầu vào cho component `CameraAiCareSettings`.
 */
interface Props {
    /** Trạng thái bật/tắt nhận diện té ngã AI (`null` khi đang tải) */
    enabled: boolean | null;
    /** Số liệu thống kê té ngã (tổng số lần, thời gian gần nhất, clip mới nhất) */
    stats: FallDetectionStatus | null;
    /** Trạng thái bật/tắt nhận diện âm thanh YAMNet (`null` khi đang tải) */
    audioEnabled?: boolean | null;
    /** Thống kê sự kiện âm thanh bất thường từ camera */
    audioStats?: AudioDetectionStatus | null;
    /** Cờ báo hiệu camera vật lý hiện có đang kết nối hay không */
    connected: boolean;
    /** Cờ bật/tắt hiển thị khung xương AI đè lên luồng video trực tiếp */
    overlay?: boolean;
    /** Callback bất đồng bộ bật/tắt tính năng nhận diện té ngã */
    onToggle: () => Promise<void>;
    /** Callback bất đồng bộ bật/tắt tính năng nhận diện âm thanh (tùy chọn) */
    onToggleAudio?: () => Promise<void>;
    /** Callback chuyển trạng thái hiển thị khung xương AI */
    onToggleOverlay?: () => void;
    /** Callback điều hướng sang danh sách video sự cố AI */
    onViewIncidents?: () => void;
}

/**
 * Component hiển thị bảng điều khiển cài đặt AI phát hiện té ngã, nhận diện âm thanh YAMNet,
 * lớp phủ khung xương trực tiếp và bảng thống kê sự cố của camera.
 */
export default function CameraAiCareSettings({
    enabled,
    stats,
    audioEnabled = null,
    audioStats = null,
    connected,
    overlay = false,
    onToggle,
    onToggleAudio,
    onToggleOverlay,
    onViewIncidents,
}: Props) {
    // Lấy bảng màu và cờ Dark Mode từ theme store dùng chung
    const { colors, isDarkMode } = useTheme();
    // Trạng thái đang gọi API bật/tắt nhận diện té ngã để khóa bấm đúp
    const [loading, setLoading] = useState(false);
    // Trạng thái đang gọi API bật/tắt nhận diện âm thanh YAMNet
    const [audioLoading, setAudioLoading] = useState(false);

    // Khóa thao tác trùng lặp khi đang gửi yêu cầu bật tắt chế độ AI Care cho camera.
    const handleToggle = async () => {
        if (loading) return;
        setLoading(true);
        // Gọi callback bật tắt AI Care và luôn tắt trạng thái loading trong finally kể cả khi lỗi.
        try {
            await onToggle();
        } finally {
            setLoading(false);
        }
    };

    // Chặn bấm liên tục và kích hoạt callback bật tắt phát hiện âm thanh bất thường trên camera.
    const handleToggleAudio = async () => {
        if (!onToggleAudio || audioLoading) return;
        setAudioLoading(true);
        // Thực thi callback bật tắt phát hiện âm thanh và đảm bảo tắt audioLoading trong khối finally.
        try {
            await onToggleAudio();
        } finally {
            setAudioLoading(false);
        }
    };

    // Chuẩn hóa cờ boolean từ prop có thể null và chọn màu nhấn cho thẻ té ngã
    const isAudioEnabled = audioEnabled === true;

    const isEnabled = enabled === true;
    const accentColor = isEnabled ? "#10B981" : "#64748B";
    const textStyle = { color: colors.textPrimary };

    /**
     * Định dạng mốc thời gian Unix (tính bằng giây) sang chuỗi `HH:mm dd/MM` theo chuẩn tiếng Việt.
     * Trả về `"Chưa có sự cố"` nếu chưa ghi nhận timestamp nào.
     */
    const formatTimestamp = (ts: number | null) => {
        if (!ts) return "Chưa có sự cố";
        const date = new Date(ts * 1000);
        return date.toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
        });
    };

    return (
        <View style={styles.container}>
            {/* 1. Thẻ trạng thái nhận diện té ngã (YOLOv8-Pose) và nút bật/tắt */}
            <View
                style={[
                    styles.card,
                    {
                        backgroundColor: colors.card,
                        borderColor: isEnabled ? "#10B981" : colors.border,
                    },
                ]}
            >
                {/* Tiêu đề thẻ kèm chấm trạng thái ĐANG TẢI / ĐANG BẬT / ĐÃ TẮT */}
                <View style={styles.cardHeader}>
                    <View
                        style={[
                            styles.iconWrapper,
                            {
                                backgroundColor: isEnabled
                                    ? isDarkMode
                                        ? "rgba(16, 185, 129, 0.2)"
                                        : "rgba(16, 185, 129, 0.1)"
                                    : colors.surfaceSubtle,
                            },
                        ]}
                    >
                        <Ionicons
                            name={isEnabled ? "shield-checkmark" : "shield-outline"}
                            size={28}
                            color={accentColor}
                        />
                    </View>
                    <View style={styles.headerInfo}>
                        <Text style={[styles.title, textStyle]}>
                            Nhận diện té ngã AI
                        </Text>
                        <View style={styles.badgeRow}>
                            <View
                                style={[
                                    styles.statusDot,
                                    { backgroundColor: isEnabled ? "#10B981" : "#94A3B8" },
                                ]}
                            />
                            <Text
                                style={[
                                    styles.statusBadge,
                                    { color: isEnabled ? "#10B981" : "#94A3B8" },
                                ]}
                            >
                                {enabled === null
                                    ? "ĐANG TẢI..."
                                    : isEnabled
                                      ? "ĐANG BẬT"
                                      : "ĐÃ TẮT"}
                            </Text>
                        </View>
                    </View>
                </View>

                <Text style={[styles.description, { color: colors.textSecondary }]}>
                    AI liên tục phân tích tư thế cơ thể người cao tuổi
                    qua camera. Khi phát hiện té ngã, camera tự động cắt video 5s và
                    phát chuông cảnh báo khẩn cấp đến điện thoại người thân.
                </Text>

                {/* Nút bấm bật/tắt nhận diện */}
                <TouchableOpacity
                    accessibilityRole="button"
                    activeOpacity={0.8}
                    style={[
                        styles.toggleButton,
                        {
                            backgroundColor: isEnabled
                                ? isDarkMode
                                    ? "rgba(239, 68, 68, 0.15)"
                                    : "rgba(239, 68, 68, 0.1)"
                                : "#10B981",
                            borderColor: isEnabled ? "#EF4444" : "#10B981",
                        },
                    ]}
                    onPress={handleToggle}
                    disabled={loading}
                >
                    {loading ? (
                        <ActivityIndicator
                            size="small"
                            color={isEnabled ? "#EF4444" : "#FFFFFF"}
                        />
                    ) : (
                        <>
                            <Ionicons
                                name={isEnabled ? "power" : "checkmark-circle"}
                                size={20}
                                color={isEnabled ? "#EF4444" : "#FFFFFF"}
                            />
                            <Text
                                style={[
                                    styles.toggleButtonText,
                                    { color: isEnabled ? "#EF4444" : "#FFFFFF" },
                                ]}
                            >
                                {isEnabled
                                    ? "Tắt tính năng nhận diện té ngã"
                                    : "Bật tính năng nhận diện té ngã"}
                            </Text>
                        </>
                    )}
                </TouchableOpacity>
            </View>

            {/* 1b. Thẻ Phân tích Âm thanh AI (YAMNet - Va đập & Kêu cứu), chỉ hiển thị khi màn hình cha hỗ trợ callback onToggleAudio */}
            {onToggleAudio && (
                <View
                    style={[
                        styles.card,
                        {
                            backgroundColor: colors.card,
                            borderColor: isAudioEnabled ? "#8B5CF6" : colors.border,
                        },
                    ]}
                >
                    {/* Tiêu đề và huy hiệu trạng thái nhận diện âm thanh */}
                    <View style={styles.cardHeader}>
                        <View
                            style={[
                                styles.iconWrapper,
                                {
                                    backgroundColor: isAudioEnabled
                                        ? isDarkMode
                                            ? "rgba(139, 92, 246, 0.2)"
                                            : "rgba(139, 92, 246, 0.1)"
                                        : colors.surfaceSubtle,
                                },
                            ]}
                        >
                            <Ionicons
                                name={isAudioEnabled ? "ear" : "ear-outline"}
                                size={26}
                                color={isAudioEnabled ? "#8B5CF6" : "#64748B"}
                            />
                        </View>
                        <View style={styles.headerInfo}>
                            <Text style={[styles.title, textStyle]}>
                                Nhận diện âm thanh bất thường
                            </Text>
                            <View style={styles.badgeRow}>
                                <View
                                    style={[
                                        styles.statusDot,
                                        { backgroundColor: isAudioEnabled ? "#8B5CF6" : "#94A3B8" },
                                    ]}
                                />
                                <Text
                                    style={[
                                        styles.statusBadge,
                                        { color: isAudioEnabled ? "#8B5CF6" : "#94A3B8" },
                                    ]}
                                >
                                    {audioEnabled === null
                                        ? "ĐANG TẢI..."
                                        : isAudioEnabled
                                          ? "ĐANG BẬT"
                                          : "ĐÃ TẮT"}
                                </Text>
                            </View>
                        </View>
                    </View>

                    <Text style={[styles.description, { color: colors.textSecondary }]}>
                        AI phân tích liên tục âm thanh từ micro camera để phát
                        hiện tiếng va đập, kêu cứu, la hét. Chỉ báo khẩn cấp khi camera
                        cũng thấy té ngã hoặc đồng hồ đo bất thường. Nghe kêu cứu mà
                        camera không thấy ai thì chỉ gửi lời nhờ bạn kiểm tra.
                    </Text>

                    {/* Báo rõ khi micro không hoạt động, tránh tưởng là vẫn đang nghe */}
                    {isAudioEnabled && connected && (audioStats?.receiving === false || audioStats?.keyword_ready === false) && (
                        <Text style={[styles.description, { color: "#DC2626" }]}>
                            {audioStats.receiving === false
                                ? "Camera không gửi âm thanh nên chưa nghe được tiếng kêu cứu. Hãy rút điện camera 10 giây rồi cắm lại."
                                : "Chưa nghe được câu \"cứu tôi\": bộ nhận giọng nói chưa được cài trên máy camera."}
                        </Text>
                    )}

                    {/* Thống kê số lần phát hiện âm thanh bất thường và phân loại mới nhất */}
                    <View style={[styles.statRow, { borderBottomColor: colors.border }]}>
                        <Text style={{ color: colors.textSecondary }}>Âm thanh bất thường:</Text>
                        <Text style={[styles.statValue, textStyle]}>
                            {audioStats?.event_count ?? 0} lần
                        </Text>
                    </View>
                    <View style={styles.statRow}>
                        <Text style={{ color: colors.textSecondary }}>Phân loại gần nhất:</Text>
                        <Text style={[styles.statValue, { color: "#8B5CF6" }]}>
                            {audioStats?.last_class
                                ? (audioStats.last_category === "IMPACT" ? "Va đập" : "Kêu cứu")
                                : "Chưa có"}
                        </Text>
                    </View>

                    {/* Nút bật/tắt nhận diện âm thanh YAMNet */}
                    <TouchableOpacity
                        accessibilityRole="button"
                        activeOpacity={0.8}
                        style={[
                            styles.toggleButton,
                            {
                                backgroundColor: isAudioEnabled
                                    ? isDarkMode
                                        ? "rgba(239, 68, 68, 0.15)"
                                        : "rgba(239, 68, 68, 0.1)"
                                    : "#8B5CF6",
                                borderColor: isAudioEnabled ? "#EF4444" : "#8B5CF6",
                            },
                        ]}
                        onPress={handleToggleAudio}
                        disabled={audioLoading}
                    >
                        {audioLoading ? (
                            <ActivityIndicator
                                size="small"
                                color={isAudioEnabled ? "#EF4444" : "#FFFFFF"}
                            />
                        ) : (
                            <>
                                <Ionicons
                                    name={isAudioEnabled ? "power" : "checkmark-circle"}
                                    size={20}
                                    color={isAudioEnabled ? "#EF4444" : "#FFFFFF"}
                                />
                                <Text
                                    style={[
                                        styles.toggleButtonText,
                                        { color: isAudioEnabled ? "#EF4444" : "#FFFFFF" },
                                    ]}
                                >
                                    {isAudioEnabled
                                        ? "Tắt nhận diện âm thanh"
                                        : "Bật nhận diện âm thanh"}
                                </Text>
                            </>
                        )}
                    </TouchableOpacity>
                </View>
            )}

            {/* 2. Thẻ Hiển thị khung xương AI (Skeleton Overlay) */}
            <View
                style={[
                    styles.card,
                    {
                        backgroundColor: colors.card,
                        borderColor: overlay ? "#0284C7" : colors.border,
                    },
                ]}
            >
                <View style={styles.cardHeader}>
                    <View
                        style={[
                            styles.iconWrapper,
                            {
                                backgroundColor: overlay
                                    ? isDarkMode
                                        ? "rgba(2, 132, 199, 0.2)"
                                        : "rgba(2, 132, 199, 0.1)"
                                    : colors.surfaceSubtle,
                            },
                        ]}
                    >
                        <Ionicons
                            name={overlay ? "body" : "body-outline"}
                            size={28}
                            color={overlay ? "#0284C7" : "#64748B"}
                        />
                    </View>
                    <View style={styles.headerInfo}>
                        <Text style={[styles.title, textStyle]}>
                            Khung xương AI trực tiếp
                        </Text>
                        <View style={styles.badgeRow}>
                            <View
                                style={[
                                    styles.statusDot,
                                    { backgroundColor: overlay ? "#0284C7" : "#94A3B8" },
                                ]}
                            />
                            <Text
                                style={[
                                    styles.statusBadge,
                                    { color: overlay ? "#0284C7" : "#94A3B8" },
                                ]}
                            >
                                {overlay ? "ĐANG HIỂN THỊ" : "ĐANG TẮT"}
                            </Text>
                        </View>
                    </View>
                </View>

                <Text style={[styles.description, { color: colors.textSecondary }]}>
                    Vẽ các khớp nối khung xương và khung nhận diện cơ thể trực tiếp
                    lên luồng video camera thời gian thực để quan sát hoạt động của AI.
                    Xanh lá là người cao tuổi, xanh dương là người thân, xám là khách;
                    viền đỏ là đang té ngã.
                </Text>

                <TouchableOpacity
                    accessibilityRole="button"
                    activeOpacity={0.8}
                    style={[
                        styles.toggleButton,
                        {
                            backgroundColor: overlay
                                ? isDarkMode
                                    ? "rgba(2, 132, 199, 0.15)"
                                    : "rgba(2, 132, 199, 0.1)"
                                : colors.surfaceSubtle,
                            borderColor: overlay ? "#0284C7" : colors.border,
                        },
                    ]}
                    onPress={onToggleOverlay}
                >
                    <Ionicons
                        name={overlay ? "eye-off-outline" : "eye-outline"}
                        size={20}
                        color={overlay ? "#0284C7" : colors.textPrimary}
                    />
                    <Text
                        style={[
                            styles.toggleButtonText,
                            { color: overlay ? "#0284C7" : colors.textPrimary },
                        ]}
                    >
                        {overlay
                            ? "Tắt hiển thị khung xương AI"
                            : "Bật hiển thị khung xương AI"}
                    </Text>
                </TouchableOpacity>
            </View>

            {/* 3. Cảnh báo nếu camera vật lý chưa kết nối */}
            {!connected && (
                <View
                    style={[
                        styles.noticeCard,
                        {
                            backgroundColor: isDarkMode
                                ? "rgba(245, 158, 11, 0.12)"
                                : "rgba(245, 158, 11, 0.08)",
                            borderColor: "rgba(245, 158, 11, 0.3)",
                        },
                    ]}
                >
                    <Ionicons name="alert-circle" size={22} color="#F59E0B" />
                    <Text
                        style={[
                            styles.noticeText,
                            { color: isDarkMode ? "#FCD34D" : "#B45309" },
                        ]}
                    >
                        Camera vật lý hiện chưa truyền hình ảnh. Bạn vẫn có thể bật trước
                        tính năng AI; hệ thống sẽ tự động giám sát ngay khi camera được kết nối.
                    </Text>
                </View>
            )}

            {/* 4. Thẻ Thống kê giám sát AI và nút mở danh sách video sự cố */}
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.sectionTitle, textStyle]}>Thống kê giám sát</Text>

                <View style={[styles.statRow, { borderBottomColor: colors.border }]}>
                    <Text style={{ color: colors.textSecondary }}>Số sự cố phát hiện:</Text>
                    <Text style={[styles.statValue, textStyle]}>
                        {stats?.fall_count ?? 0} lần
                    </Text>
                </View>

                <View style={[styles.statRow, { borderBottomColor: colors.border }]}>
                    <Text style={{ color: colors.textSecondary }}>Lần ngã gần nhất:</Text>
                    <Text style={[styles.statValue, textStyle]}>
                        {formatTimestamp(stats?.last_fall ?? null)}
                    </Text>
                </View>

                <View style={styles.statRow}>
                    <Text style={{ color: colors.textSecondary }}>Clip ghi lại:</Text>
                    <Text
                        style={[styles.statValue, { color: colors.primary }]}
                        numberOfLines={1}
                    >
                        {stats?.latest_clip ? stats.latest_clip : "Chưa có clip"}
                    </Text>
                </View>

                {/* Hiển thị nút xem danh sách video sự cố nếu màn hình cha truyền callback onViewIncidents */}
                {onViewIncidents && (
                    <TouchableOpacity
                        accessibilityRole="button"
                        style={[styles.viewIncidentsBtn, { borderColor: colors.primary }]}
                        onPress={onViewIncidents}
                    >
                        <Ionicons
                            name="videocam-outline"
                            size={18}
                            color={colors.primary}
                        />
                        <Text style={[styles.viewIncidentsText, { color: colors.primary }]}>
                            Xem danh sách video sự cố AI
                        </Text>
                    </TouchableOpacity>
                )}
            </View>
        </View>
    );
}

// StyleSheet định nghĩa bố cục các thẻ cấu hình AI, huy hiệu trạng thái và nút bật/tắt.
const styles = StyleSheet.create({
    container: {
        gap: 16,
    },
    card: {
        borderRadius: 16,
        padding: 16,
        borderWidth: 1,
        gap: 12,
    },
    cardHeader: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    iconWrapper: {
        width: 48,
        height: 48,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    headerInfo: {
        flex: 1,
        gap: 4,
    },
    title: {
        fontSize: 17,
        fontWeight: "700",
    },
    badgeRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
    statusDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusBadge: {
        fontSize: 12,
        fontWeight: "700",
        letterSpacing: 0.5,
    },
    description: {
        fontSize: 14,
        lineHeight: 20,
    },
    toggleButton: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 12,
        borderWidth: 1.5,
        marginTop: 4,
    },
    toggleButtonText: {
        fontSize: 15,
        fontWeight: "600",
    },
    noticeCard: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
    },
    noticeText: {
        flex: 1,
        fontSize: 13,
        lineHeight: 18,
    },
    sectionTitle: {
        fontSize: 15,
        fontWeight: "600",
        marginBottom: 4,
    },
    statRow: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingVertical: 8,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    statValue: {
        fontSize: 14,
        fontWeight: "600",
    },
    viewIncidentsBtn: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        marginTop: 6,
    },
    viewIncidentsText: {
        fontSize: 14,
        fontWeight: "600",
    },
});
