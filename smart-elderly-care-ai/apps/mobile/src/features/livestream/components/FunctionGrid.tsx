/**
 * ============================================================================
 * TỔNG QUAN FILE: FunctionGrid.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Hiển thị lưới 5 chức năng điều khiển camera theo bố cục 3 cột
 *   (Đàm thoại, Xoay camera, Còi báo động, Chế độ riêng tư, Chăm sóc AI).
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraDetailScreen.tsx` render trong vùng cuộn dashboard khi chưa mở panel con (`!panel`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận trạng thái đang bật/tắt của còi báo động, chế độ riêng tư, chăm sóc AI
 *     cùng các callback xử lý tương ứng từ màn hình cha.
 *   + Tạo mảng cấu hình `actions` và render từng mục qua `ControlActionButton`
 *     với prop `showLabel` để hiển thị cả biểu tượng lẫn tên chức năng bên dưới.
 * ============================================================================
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../../../store/useThemeStore";
import ControlActionButton, { ControlAction } from "./ControlActionButton";

/** Props đầu vào cho lưới 5 chức năng điều khiển camera. */
interface Props {
    /** Mở panel đàm thoại (nhấn giữ để nói / gọi thoại). */
    onTalk: () => void;
    /** Mở panel bàn xoay camera Pan/Tilt. */
    onPanTilt: () => void;
    /** Bật/tắt còi báo động trên camera. */
    onAlarm: () => void;
    /** Trạng thái còi báo động hiện tại (undefined nếu chưa xác định). */
    alarmActive?: boolean;
    /** Bật/tắt chế độ riêng tư (ngủ/che ống kính). */
    onPrivacy: () => void;
    /** Trạng thái chế độ riêng tư đang bật hay tắt. */
    privacyActive: boolean;
    /** Mở bảng cài đặt tính năng Chăm sóc AI (phát hiện té ngã, âm thanh). */
    onCare: () => void;
    /** Trạng thái tính năng Chăm sóc AI đang bật hay tắt. */
    careActive?: boolean;
}

/**
 * Ghép các nút Đàm thoại, Xoay camera, Còi báo động, Chế độ riêng tư và Chăm sóc AI vào lưới 3 cột.
 * @param props - Trạng thái riêng tư/còi/AI và callback tương ứng cho từng chức năng.
 * @returns Khối View bo góc chứa 5 nút chức năng có nhãn chữ.
 */
export default function FunctionGrid(props: Props) {
    // Lấy màu nền thẻ card theo theme Sáng/Tối hiện tại.
    const { colors } = useTheme();
    // Cấu hình danh sách 5 nút chức năng; nhãn nút Còi báo động thay đổi theo trạng thái alarmActive.
    const actions: ControlAction[] = [
        { label: "Đàm thoại", icon: "mic", onPress: props.onTalk },
        { label: "Xoay camera", icon: "move", onPress: props.onPanTilt },
        {
            // Nếu chưa đọc được trạng thái (null/undefined) hiển thị tên chung; ngược lại hiện Tắt/Bật còi.
            label:
                props.alarmActive == null
                    ? "Còi báo động"
                    : props.alarmActive
                      ? "Tắt còi"
                      : "Bật còi",
            icon: "notifications",
            onPress: props.onAlarm,
            active: props.alarmActive,
        },
        {
            label: "Chế độ riêng tư",
            icon: "eye-off-outline",
            onPress: props.onPrivacy,
            active: props.privacyActive,
        },
        {
            label: "Chăm sóc AI",
            icon: props.careActive ? "shield-checkmark" : "shield-checkmark-outline",
            onPress: props.onCare,
            active: props.careActive,
            activeColor: "#10B981",
        },
    ];
    return (
        /* Thẻ bo tròn xếp các nút theo hàng ngang tự xuống dòng (mỗi nút chiếm 1/3 chiều ngang) */
        <View style={[styles.grid, { backgroundColor: colors.card }]}>
            {actions.map((action) => (
                <ControlActionButton key={action.label} {...action} showLabel />
            ))}
        </View>
    );
}

// Style khung lưới bo góc với flexWrap để tự động chia 3 cột theo chiều rộng nút con.
const styles = StyleSheet.create({
    grid: {
        flexDirection: "row",
        flexWrap: "wrap",
        borderRadius: 18,
        paddingVertical: 16,
    },
});
