/**
 * ============================================================================
 * TỔNG QUAN FILE: QuickActionBar.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Thanh thao tác nhanh 4 nút nằm ngay dưới khung video trực tiếp
 *   gồm: Chụp ảnh, Ghi hình, Loa camera và Gọi thoại.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraDetailScreen.tsx` render ngay bên dưới `CameraViewer`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận trạng thái (`recording`, `speakerEnabled`, `speakerMuted`, `callSelected`)
 *     và 4 callback (`onSnapshot`, `onRecord`, `onSpeakerToggle`, `onCall`) qua props.
 *   + Ánh xạ thành mảng `ControlAction[]` với icon và màu trạng thái bật/tắt phù hợp,
 *     rồi render từng nút bằng component dùng chung `ControlActionButton`.
 * ============================================================================
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../../../store/useThemeStore";
import ControlActionButton, { ControlAction } from "./ControlActionButton";

/** Props đầu vào cho thanh thao tác nhanh dưới khung video camera. */
interface Props {
    /** Đang chụp ảnh và lưu lên Cloud hay không. */
    capturing?: boolean;
    /** Đang quay video thủ công hay không (đổi màu nhấn đỏ cho nút Ghi hình). */
    recording: boolean;
    /** Loa/thanh âm lượng camera đang được bật hay không. */
    speakerEnabled: boolean;
    /** Âm lượng loa hiện đang ở mức 0% (tắt tiếng) hay không. */
    speakerMuted?: boolean;
    /** Tab gọi thoại 2 chiều đang được mở hay không. */
    callSelected: boolean;
    /** Callback chụp ảnh tĩnh từ luồng video hiện tại. */
    onSnapshot: () => void;
    /** Callback bắt đầu hoặc dừng ghi hình thủ công. */
    onRecord: () => void;
    /** Callback bật/ẩn thanh điều chỉnh âm lượng loa camera. */
    onSpeakerToggle: () => void;
    /** Callback mở panel gọi thoại 2 chiều. */
    onCall: () => void;
}

/**
 * Dựng thanh thao tác nhanh dưới video với trạng thái ghi hình, loa và gọi thoại.
 * @param props - Trạng thái nút và các hàm xử lý sự kiện do màn hình chi tiết truyền vào.
 * @returns Thanh ngang chứa 4 nút `ControlActionButton` theo theme hiện tại.
 */
export default function QuickActionBar(props: Props) {
    // Lấy màu nền card theo theme Sáng/Tối hiện tại.
    const { colors } = useTheme();
    // Khai báo cấu hình 4 nút thao tác nhanh; nút Loa camera đổi icon tắt tiếng khi muted hoặc chưa bật loa.
    const actions: ControlAction[] = [
        {
            label: "Chụp ảnh",
            icon: "camera",
            onPress: props.onSnapshot,
            loading: props.capturing,
        },
        {
            label: "Ghi hình",
            icon: "videocam",
            onPress: props.onRecord,
            active: props.recording,
            activeColor: "#F15B67",
        },
        {
            label: "Loa camera",
            icon:
                props.speakerEnabled && !props.speakerMuted
                    ? "volume-high-outline"
                    : "volume-mute",
            onPress: props.onSpeakerToggle,
            active: props.speakerEnabled,
        },
        {
            label: "Gọi thoại",
            icon: "call-outline",
            onPress: props.onCall,
            active: props.callSelected,
        },
    ];
    return (
        /* Thanh ngang chia đều khoảng cách cho 4 nút thao tác nhanh */
        <View style={[styles.toolbar, { backgroundColor: colors.card }]}>
            {actions.map((action) => (
                <ControlActionButton key={action.label} {...action} />
            ))}
        </View>
    );
}

// Style thanh ngang phân bố đều các nút và tạo khoảng đệm dọc.
const styles = StyleSheet.create({
    toolbar: {
        flexDirection: "row",
        justifyContent: "space-around",
        paddingVertical: 12,
    },
});
