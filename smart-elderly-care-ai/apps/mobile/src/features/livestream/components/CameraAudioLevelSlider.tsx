/**
 * TỔNG QUAN FILE: CameraAudioLevelSlider.tsx
 * - Vai trò: Component thanh kéo (slider) tùy chỉnh để điều chỉnh mức âm lượng loa hoặc micro của camera trong khoảng 0-100%.
 * - Ai gọi / Nơi sử dụng: Được render trong bảng cài đặt âm thanh của `CameraControlPanel.tsx`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Đo chiều rộng thực tế của thanh trượt qua sự kiện `onLayout` và lưu vào `trackWidth`.
 *   + Sử dụng `PanResponder` để xử lý cả chạm trực tiếp (`onPanResponderGrant` -> nhảy ngay tới vị trí chạm) lẫn kéo ngang (`onPanResponderMove` -> cộng thêm độ lệch `gesture.dx`).
 *   + Dùng `onChangeRef` để `PanResponder` (chỉ tạo một lần trong `useRef`) luôn gọi đúng callback `onChange` mới nhất từ component cha.
 *   + Tích hợp chuẩn Accessibility (`accessibilityRole="adjustable"`, `increment`/`decrement` từng bước 5%) cho người dùng sử dụng trình đọc màn hình.
 */
import React, { useRef } from "react";
import { PanResponder, StyleSheet, View } from "react-native";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";

/**
 * Props đầu vào của thanh trượt âm lượng `CameraAudioLevelSlider`.
 */
interface Props {
    /** Nhãn hiển thị bên trái phía trên thanh trượt (ví dụ: "Loa của Camera") */
    label: string;
    /** Giá trị âm lượng hiện tại (0 - 100) */
    value: number;
    /** Callback trả về giá trị âm lượng mới sau khi người dùng chạm hoặc kéo */
    onChange: (value: number) => void;
    /** Khóa tương tác khi tài khoản không có quyền chỉnh âm lượng camera */
    disabled?: boolean;
    /** Dòng chú thích nhỏ phía dưới thanh trượt (ví dụ thông báo lý do bị khóa) */
    hint?: string;
}

/**
 * Giới hạn và làm tròn giá trị âm lượng về số nguyên trong khoảng an toàn `[0, 100]`.
 */
const clampVolume = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/**
 * Component thanh trượt điều chỉnh mức âm lượng 0-100% kèm hỗ trợ Accessibility.
 */
export default function CameraAudioLevelSlider({
    label,
    value,
    onChange,
    disabled = false,
    hint,
}: Props) {
    // Chiều rộng thực tế (px) của vùng kéo, cập nhật tự động qua onLayout
    const trackWidth = useRef(0);
    // Giá trị âm lượng tại thời điểm bắt đầu chạm để tính độ lệch khi kéo ngang
    const startValue = useRef(value);
    // Lưu ref của onChange để PanResponder không bị stale closure nếu prop onChange thay đổi
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    // Bộ xử lý cử chỉ chạm và kéo ngang trên thanh âm lượng
    const responder = useRef(
        PanResponder.create({
            // Chỉ nhận quyền điều khiển cử chỉ khi thanh trượt không bị khóa (disabled === false)
            onStartShouldSetPanResponder: () => !disabled,
            onMoveShouldSetPanResponder: () => !disabled,
            // Khi người dùng mới chạm tay xuống: tính % vị trí chạm theo chiều rộng thanh trượt
            onPanResponderGrant: (event) => {
                if (!trackWidth.current || disabled) return;
                const next = clampVolume(
                    (event.nativeEvent.locationX / trackWidth.current) * 100,
                );
                startValue.current = next;
                onChangeRef.current(next);
            },
            // Khi người dùng kéo ngón tay ngang: quy đổi khoảng dịch chuyển dx sang % và cộng vào startValue
            onPanResponderMove: (_, gesture) => {
                if (!trackWidth.current || disabled) return;
                const delta = (gesture.dx / trackWidth.current) * 100;
                onChangeRef.current(clampVolume(startValue.current + delta));
            },
        }),
    ).current;

    // Tăng giảm âm lượng theo bước nhảy và giới hạn giá trị trong ngưỡng an toàn khi không bị khóa.
    const adjustBy = (delta: number) => {
        if (!disabled) onChange(clampVolume(value + delta));
    };

    return (
        <View style={styles.container}>
            {/* Hàng trên cùng: hiển thị tên thanh trượt bên trái và phần trăm âm lượng bên phải */}
            <View style={styles.labelRow}>
                <Text style={styles.label}>{label}</Text>
                <Text style={styles.value}>{value}%</Text>
            </View>
            {/* Vùng nhận cảm ứng và hỗ trợ Accessibility cho thanh trượt */}
            <View
                accessible
                accessibilityRole="adjustable"
                accessibilityLabel={label}
                accessibilityState={{ disabled }}
                accessibilityValue={{ min: 0, max: 100, now: value }}
                accessibilityActions={[
                    { name: "increment", label: "Tăng âm lượng" },
                    { name: "decrement", label: "Giảm âm lượng" },
                ]}
                onAccessibilityAction={(event) => {
                    // Hỗ trợ tăng/giảm 5% khi dùng VoiceOver hoặc TalkBack
                    if (event.nativeEvent.actionName === "increment") adjustBy(5);
                    if (event.nativeEvent.actionName === "decrement") adjustBy(-5);
                }}
                onLayout={(event) => {
                    trackWidth.current = event.nativeEvent.layout.width;
                }}
                {...responder.panHandlers}
                style={[styles.trackTouch, disabled && styles.disabled]}
            >
                {/* Thanh rãnh nền và phần tô màu cam thể hiện mức % hiện tại */}
                <View style={styles.track}>
                    <View style={[styles.fill, { width: `${value}%` }]} />
                </View>
                {/* Núm kéo (thumb) định vị tuyệt đối theo phần trăm, tắt bắt chạm để không cản trở gesture */}
                <View
                    pointerEvents="none"
                    style={[
                        styles.thumb,
                        { left: `${value}%` },
                    ]}
                />
            </View>
            {/* Dòng chú thích bổ sung (chỉ hiện khi có prop hint) */}
            {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        </View>
    );
}

// StyleSheet định nghĩa bố cục nhãn, rãnh thanh trượt, núm kéo đổ bóng và trạng thái mờ khi bị khóa.
const styles = StyleSheet.create({
    container: { width: "100%", gap: 5 },
    labelRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
    },
    label: { color: "#303846", fontSize: 14, fontWeight: "400" },
    value: { color: "#64748B", fontSize: 13, fontWeight: "600" },
    trackTouch: { height: 30, justifyContent: "center", marginHorizontal: 2 },
    track: {
        height: 6,
        borderRadius: 4,
        backgroundColor: "#E5E7EB",
        overflow: "hidden",
    },
    fill: { height: "100%", borderRadius: 4, backgroundColor: "#ff7a00" },
    thumb: {
        position: "absolute",
        width: 34,
        height: 24,
        marginLeft: -12,
        borderRadius: 16,
        backgroundColor: "#FFFFFF",
        shadowColor: "#64748B",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 5,
        elevation: 3,
    },
    disabled: { opacity: 0.5 },
    hint: { color: "#94A3B8", fontSize: 12 },
});