/**
 * ============================================================================
 * TỔNG QUAN FILE: ControlActionButton.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Component nút bấm icon dùng chung cho các cụm điều khiển camera,
 *   hỗ trợ cả dạng nút tròn/vuông gọn (không nhãn) và dạng ô lưới 3 cột có nhãn chữ.
 * - Ai gọi / Nơi sử dụng:
 *   + `QuickActionBar.tsx`: dùng dạng nút không nhãn (`showLabel = false`).
 *   + `FunctionGrid.tsx`: dùng dạng ô lưới có nhãn (`showLabel = true`).
 *   + `CameraControlPanel.tsx`: dùng cho các nút chức năng bên trong panel điều khiển.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận thông tin nút (`ControlAction`) và cờ `showLabel`.
 *   + Theo dõi focus bằng bàn phím tách biệt với chạm/chuột qua biến `isPointerInteraction`
 *     để không hiện viền focus thừa khi bấm cảm ứng hoặc click chuột.
 *   + Tính màu nhấn (`accent`), màu nền, viền và chấm báo hoạt động dựa trên `active`,
 *     `activeColor` và theme Sáng/Tối hiện tại.
 * ============================================================================
 */
import React, { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";
import CameraControlIcon, { CameraControlIconName } from "./CameraControlIcon";

/** Cấu hình dữ liệu cho một nút điều khiển camera. */
export interface ControlAction {
    /** Nhãn mô tả nút (dùng cho trợ năng và hiển thị dưới icon khi `showLabel = true`). */
    label: string;
    /** Tên biểu tượng thuộc bộ `CameraControlIcon`. */
    icon: CameraControlIconName;
    /** Hàm xử lý khi người dùng nhấn vào nút. */
    onPress: () => void;
    /** Trạng thái nút đang được bật/chọn (nếu có). */
    active?: boolean;
    /** Màu nhấn tùy chỉnh khi `active = true` (mặc định là màu cam theo theme). */
    activeColor?: string;
    /** Hiển thị vòng quay loading và tạm khóa nút khi đang xử lý tác vụ. */
    loading?: boolean;
}

/**
 * Cờ cấp module ghi nhận tương tác hiện tại xuất phát từ chạm/chuột (pointer),
 * giúp `onFocus` bỏ qua việc bật khung viền focus khi người dùng không dùng bàn phím.
 */
let isPointerInteraction = false;

/**
 * Dựng nút icon, màu trạng thái chọn và nhãn tùy chọn.
 * @param props - Cấu hình icon và thao tác.
 * @param props.label - Nhãn hỗ trợ tiếp cận, đồng thời là chữ dưới icon nếu bật showLabel.
 * @param props.icon - Tên icon camera.
 * @param props.onPress - Callback khi người dùng chạm nút.
 * @param props.active - Đánh dấu nút đang được chọn.
 * @param props.activeColor - Màu khi active; mặc định cam theo theme.
 * @param props.showLabel - Hiện nhãn và kích thước ô của Function Grid.
 * @returns Cây giao diện React theo props và theme hiện tại.
 */
// Nút bấm điều khiển camera hiển thị icon, trạng thái chọn và nhãn tùy chọn.
export default function ControlActionButton({
    label,
    icon,
    onPress,
    active,
    activeColor,
    loading = false,
    showLabel = false,
}: ControlAction & { showLabel?: boolean }) {
    // Lấy bảng màu theo theme và hàm dịch i18n cho accessibilityLabel.
    const { colors, isDarkMode } = useTheme();
    const { t } = useTranslation();
    // State bật khung viền focus khi người dùng điều hướng bằng bàn phím/trợ năng.
    const [focused, setFocused] = useState(false);
    // Chọn màu nhấn: ưu tiên activeColor truyền vào, nếu không dùng tông cam tương phản theo theme.
    const accent = activeColor ?? (isDarkMode ? "#FFAD66" : "#B54708");
    return (
        /* Vùng bấm bao ngoài xử lý focus bàn phím, hiệu ứng nhấn thu nhỏ (scale 0.96) và trợ năng */
        <Pressable
            accessible
            focusable
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel={t(label, { defaultValue: label })}
            accessibilityState={{
                ...(active == null ? {} : { selected: active }),
                busy: loading,
            }}
            onPress={(e) => {
                // Kết thúc tương tác pointer, xóa focus và blur phần tử trên Web trước khi gọi onPress.
                isPointerInteraction = false;
                setFocused(false);
                if (typeof (e as any)?.target?.blur === "function") {
                    (e as any).target.blur();
                }
                onPress();
            }}
            onPressIn={() => {
                // Đánh dấu đây là thao tác chạm/click để onFocus không bật viền bàn phím.
                isPointerInteraction = true;
            }}
            onPressOut={() => {
                // Nhả cờ pointer khi người dùng nhấc ngón tay hoặc thả chuột.
                isPointerInteraction = false;
            }}
            onFocus={() => {
                // Chỉ bật khung viền focus khi focus đến từ bàn phím/trình đọc màn hình.
                if (!isPointerInteraction) {
                    setFocused(true);
                }
            }}
            onBlur={() => {
                // Xóa trạng thái pointer và tắt viền focus khi rời khỏi nút.
                isPointerInteraction = false;
                setFocused(false);
            }}
            style={({ pressed }) => [
                showLabel ? styles.gridAction : styles.iconAction,
                styles.interaction,
                focused && { borderColor: colors.textPrimary },
                pressed && {
                    backgroundColor: colors.surfaceSubtle,
                    transform: [{ scale: 0.96 }],
                },
            ]}
        >
            {/* Khung vuông bo góc chứa icon; ẩn khỏi cây trợ năng vì Pressable cha đã mang nhãn đầy đủ */}
            <View
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                    styles.iconSurface,
                    !isDarkMode && styles.iconSurfaceShadow,
                    {
                        // Nền và viền thay đổi tùy theo trạng thái active, có activeColor riêng hay không và Dark/Light mode.
                        backgroundColor: active
                            ? activeColor
                                ? colors.card
                                : colors.primaryLight
                            : isDarkMode
                              ? colors.surfaceSubtle
                              : "#FFFFFF",
                        borderColor: active
                            ? accent
                            : isDarkMode
                              ? "transparent"
                              : "#E2E8F0",
                        borderWidth: active ? 1.5 : 1,
                    },
                ]}
            >
                {loading ? (
                    <ActivityIndicator size="small" color={accent} />
                ) : (
                    <CameraControlIcon
                        name={icon}
                        size={26}
                        color={active ? accent : colors.textPrimary}
                    />
                )}
                {/* Chấm nhỏ góc trên phải báo hiệu tính năng đang ở trạng thái kích hoạt */}
                {active && (
                    <View
                        style={[styles.activeDot, { backgroundColor: accent }]}
                    />
                )}
            </View>
            {/* Chỉ hiển thị nhãn chữ bên dưới khi nút được dùng trong lưới FunctionGrid (showLabel = true) */}
            {showLabel && (
                <Text
                    accessible={false}
                    style={[
                        styles.label,
                        { color: colors.textPrimary },
                        active && styles.activeLabel,
                    ]}
                >
                    {label}
                </Text>
            )}
        </Pressable>
    );
}

// Style cho kích thước nút đơn vs ô lưới 3 cột, khung nền icon, đổ bóng Light mode và nhãn chữ.
const styles = StyleSheet.create({
    iconAction: {
        minWidth: 56,
        minHeight: 56,
        alignItems: "center",
        justifyContent: "center",
    },
    interaction: {
        borderWidth: 2,
        borderColor: "transparent",
        borderRadius: 20,
        outlineWidth: 0,
    },
    gridAction: {
        width: "33.333%",
        minHeight: 108,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 8,
        paddingVertical: 12,
        gap: 8,
    },
    iconSurface: {
        width: 52,
        height: 52,
        borderRadius: 18,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
    },
    iconSurfaceShadow: {
        shadowColor: "#64748B",
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
        elevation: 3,
    },
    activeDot: {
        position: "absolute",
        top: 6,
        right: 6,
        width: 5,
        height: 5,
        borderRadius: 3,
    },
    label: {
        fontSize: 14,
        lineHeight: 20,
        fontWeight: "500",
        textAlign: "center",
        alignSelf: "stretch",
    },
    activeLabel: { fontWeight: "600" },
});
