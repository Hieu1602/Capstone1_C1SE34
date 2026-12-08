/**
 * ============================================================================
 * TỔNG QUAN FILE: PanTiltControl.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Hiển thị bàn điều hướng tròn 4 hướng (lên, xuống, trái, phải) để xoay camera Pan/Tilt.
 * - Ai gọi / Nơi sử dụng:
 *   + `CameraControlPanel.tsx`: hiển thị trong tab điều khiển xoay (pan) ở màn hình chi tiết dọc.
 *   + `CameraViewer.tsx`: hiển thị trong bảng xoay nổi khi xem toàn màn hình ngang.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận callback `onMove(direction)` từ component cha.
 *   + Duyệt mảng hằng `DIRECTIONS` để render 4 nút mũi tên tại 4 cạnh vòng tròn.
 *   + Khi người dùng chạm nút nào, gọi `onMove` với hướng tương ứng (`UP`, `DOWN`, `LEFT`, `RIGHT`)
 *     để tầng hook (`useCameraConnection`) tuần tự hóa và gửi lệnh PTZ xuống API backend.
 * ============================================================================
 */
import React from "react";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../../store/useThemeStore";
import type { CameraMoveDirection } from "../hooks/useCameraConnection";

/** Kiểu hướng xoay Pan/Tilt hợp lệ của camera, tái sử dụng từ hook kết nối. */
export type PanTiltDirection = CameraMoveDirection;

/**
 * Danh sách 4 hướng xoay cố định:
 * - `direction`: mã hướng gửi về callback `onMove`.
 * - `icon`: tên icon mũi tên Ionicons.
 * - `label`: nhãn trợ năng (accessibility) tiếng Việt cho trình đọc màn hình.
 * - `position`: tọa độ tuyệt đối đặt nút lên 4 cạnh của vòng tròn 210x210.
 */
const DIRECTIONS = [
    {
        direction: "UP",
        icon: "caret-up",
        label: "Xoay lên",
        position: { top: 0, left: 80 },
    },
    {
        direction: "DOWN",
        icon: "caret-down",
        label: "Xoay xuống",
        position: { bottom: 0, left: 80 },
    },
    {
        direction: "LEFT",
        icon: "caret-back",
        label: "Xoay trái",
        position: { left: 0, top: 80 },
    },
    {
        direction: "RIGHT",
        icon: "caret-forward",
        label: "Xoay phải",
        position: { right: 0, top: 80 },
    },
] as const;

/**
 * Dựng bàn phím bốn hướng xoay camera Pan/Tilt; vòng tròn ở tâm chỉ mang tính trang trí.
 * @param props - Đối tượng props chứa callback điều khiển.
 * @param props.onMove - Hàm nhận hướng người dùng vừa chạm; việc gọi API PTZ do hook kết nối đảm nhiệm.
 * @returns Khối View hình tròn chứa 4 nút điều hướng.
 */
export default function PanTiltControl({
    onMove,
}: {
    onMove: (direction: PanTiltDirection) => void;
}) {
    // Lấy bộ màu theo theme Sáng/Tối để vẽ đường viền đồng bộ giao diện.
    const { colors } = useTheme();
    return (
        <View style={[styles.dial, { borderColor: colors.border }]}>
            {/* Vòng tròn trang trí ở chính giữa; tắt pointerEvents để không chặn thao tác chạm nút hướng */}
            <View
                pointerEvents="none"
                style={[styles.center, { borderColor: colors.border }]}
            />
            {/* Render lần lượt 4 nút mũi tên tương ứng với 4 hướng trong DIRECTIONS */}
            {DIRECTIONS.map((item) => (
                <TouchableOpacity
                    key={item.direction}
                    accessibilityRole="button"
                    accessibilityLabel={item.label}
                    onPress={() => onMove(item.direction)}
                    style={[styles.direction, item.position]}
                >
                    <Ionicons name={item.icon} size={28} color="#ff7a00" />
                </TouchableOpacity>
            ))}
        </View>
    );
}

// Style cho vòng xoay đường kính 210, vòng tâm trang trí 64x64 và vùng chạm nút hướng 48x48.
const styles = StyleSheet.create({
    dial: {
        width: 210,
        height: 210,
        borderRadius: 105,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
    },
    center: { width: 64, height: 64, borderWidth: 7, borderRadius: 32 },
    direction: {
        position: "absolute",
        width: 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
    },
});
