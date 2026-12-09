/**
 * TỔNG QUAN FILE: CameraDetailHeader.tsx
 * - Vai trò: Thanh tiêu đề (Header) nằm ở phần trên cùng của màn hình chi tiết / xem trực tiếp camera.
 * - Ai gọi / Nơi sử dụng: Được render bởi màn hình chi tiết camera (`CameraDetailScreen` hoặc màn hình livestream tương ứng).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận tên camera (`name`), callback quay lại (`onBack`) và callback mở cài đặt tùy chọn (`onSettings`) qua props.
 *   + Đọc bảng màu hiện tại từ `useTheme()` để tự động thích ứng Light/Dark Mode.
 *   + Nếu có `onSettings`, hiển thị nút bánh răng bên phải; nếu không, đặt một `<View>` cùng kích thước 48x48 để giữ tiêu đề luôn nằm chính giữa màn hình.
 */
import React from "react";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";

/**
 * Props đầu vào cho component `CameraDetailHeader`.
 */
interface Props {
    /** Tên camera hiển thị ở chính giữa thanh tiêu đề */
    name: string;
    /** Callback quay về màn hình trước khi bấm nút mũi tên trái */
    onBack: () => void;
    /** Callback mở bảng hoặc màn hình cài đặt camera (không bắt buộc) */
    onSettings?: () => void;
}

/**
 * Dựng thanh Header của màn hình chi tiết camera gồm nút quay lại, tên camera và nút cài đặt.
 * @param props - Thông tin và callback của Header.
 * @param props.name - Tên camera hiển thị.
 * @param props.onBack - Callback quay về màn hình trước.
 * @param props.onSettings - Callback mở cài đặt camera.
 * @returns Cây giao diện React theo props và theme hiện tại.
 */
export default function CameraDetailHeader({
    name,
    onBack,
    onSettings,
}: Props) {
    // Lấy bảng màu từ theme store
    const { colors } = useTheme();
    return (
        <View style={[styles.header, { backgroundColor: colors.card }]}>
            {/* Nút quay lại màn hình trước */}
            <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Quay lại"
                style={styles.button}
                onPress={onBack}
            >
                <Ionicons
                    name="chevron-back"
                    size={28}
                    color={colors.textPrimary}
                />
            </TouchableOpacity>
            {/* Tên camera căn giữa, tự cắt dấu ... nếu tên quá dài */}
            <Text
                numberOfLines={1}
                style={[styles.title, { color: colors.textPrimary }]}
            >
                {name}
            </Text>
            {/* Hiển thị nút cài đặt nếu có callback onSettings, ngược lại chừa khoảng trống 48x48 để cân đối tiêu đề */}
            {onSettings ? (
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Cài đặt camera"
                    style={styles.button}
                    onPress={onSettings}
                >
                    <Ionicons
                        name="settings-outline"
                        size={25}
                        color={colors.textPrimary}
                    />
                </TouchableOpacity>
            ) : (
                <View style={styles.button} />
            )}
        </View>
    );
}

// StyleSheet định nghĩa hàng header, tiêu đề căn giữa và kích thước vùng bấm chuẩn 48x48.
const styles = StyleSheet.create({
    header: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        paddingVertical: 12,
    },
    title: { flex: 1, textAlign: "center", fontSize: 18, fontWeight: "700" },
    button: {
        width: 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
    },
});
