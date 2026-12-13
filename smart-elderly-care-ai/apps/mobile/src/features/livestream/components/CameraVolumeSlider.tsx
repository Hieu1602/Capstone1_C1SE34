/**
 * ============================================================================
 * TỔNG QUAN FILE: CameraVolumeSlider.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Thanh kéo điều chỉnh âm lượng nghe từ camera (0% - 100%) hiển thị
 *   dưới dạng lớp phủ bán trong suốt ở cạnh đáy khung video trực tiếp.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraViewer.tsx` render khi `showVolumeControl` đang bật (sau khi nhấn
 *     nút Loa camera trên `QuickActionBar`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận giá trị `volume` (0..100) và callback `onChange` từ component cha.
 *   + Lưu `lastNonZero` để khi người dùng bấm nút loa tắt tiếng về 0% rồi bấm bật lại,
 *     thanh trượt khôi phục đúng mức âm lượng trước khi tắt.
 *   + Sử dụng `PanResponder` kết hợp bề rộng thực tế của thanh (`trackWidth` đo qua `onLayout`)
 *     để hỗ trợ cả chạm trực tiếp vào một điểm trên thanh lẫn kéo trượt liên tục.
 * ============================================================================
 */
import React, { useRef } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";

/** Props đầu vào cho thanh điều chỉnh âm lượng nghe camera. */
interface Props {
    /** Mức âm lượng hiện tại trong khoảng từ 0 đến 100. */
    volume: number;
    /** Hàm callback nhận mức âm lượng mới (0..100) mỗi khi chạm, kéo hoặc tắt/bật tiếng. */
    onChange: (volume: number) => void;
}

/**
 * Hiển thị lớp phủ tối ở đáy video với nút tắt/bật tiếng nhanh và thanh kéo âm lượng trắng.
 * @param props - Mức âm lượng hiện tại (0..100) và callback cập nhật.
 * @returns Lớp phủ ngang đặt ở đáy khung xem camera.
 */
export default function CameraVolumeSlider({ volume, onChange }: Props) {
    // Chiều rộng thực tế của thanh trượt (px), dùng để quy đổi vị trí chạm/kéo sang %.
    const trackWidth = useRef(0);
    // Giá trị % tại thời điểm bắt đầu kéo để tính độ thay đổi tương đối (dx).
    const startVal = useRef(volume);
    // Ghi nhớ mức âm lượng khác 0 gần nhất để khôi phục khi bật lại tiếng từ mức 0.
    const lastNonZero = useRef(volume > 0 ? volume : 100);
    // Luôn giữ tham chiếu onChange mới nhất cho closure bên trong PanResponder.
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    // Cập nhật mốc âm lượng khác 0 mỗi khi volume > 0.
    if (volume > 0) {
        lastNonZero.current = volume;
    }

    // Bộ nhận cử chỉ chạm và kéo ngang dọc theo thanh âm lượng.
    const responder = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: () => true,
            onPanResponderGrant: (evt) => {
                // Khi vừa chạm xuống thanh: tính ngay % tương ứng vị trí locationX trên chiều rộng thanh.
                const w = trackWidth.current;
                if (!w) return;
                const pct = Math.round(
                    Math.max(0, Math.min(1, evt.nativeEvent.locationX / w)) * 100,
                );
                startVal.current = pct;
                onChangeRef.current(pct);
            },
            onPanResponderMove: (_, gestureState) => {
                // Khi đang kéo: cộng khoảng dịch chuyển dx (quy đổi sang %) vào startVal và kẹp trong [0, 100].
                const w = trackWidth.current;
                if (!w) return;
                const deltaPct = Math.round((gestureState.dx / w) * 100);
                onChangeRef.current(
                    Math.max(0, Math.min(100, startVal.current + deltaPct)),
                );
            },
        }),
    ).current;

    // Chọn icon loa theo 3 ngưỡng: tắt tiếng (0), âm lượng nhỏ (< 50) và âm lượng lớn (>= 50).
    const iconName =
        volume === 0 ? "volume-mute" : volume < 50 ? "volume-low" : "volume-high";

    return (
        /* Lớp phủ tối đặt nổi ở cạnh đáy khung video */
        <View style={styles.overlay}>
            {/* Nút biểu tượng loa bên trái: bấm để tắt tiếng (0) hoặc khôi phục mức lastNonZero */}
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={volume === 0 ? "Bật âm lượng" : "Tắt âm lượng"}
                onPress={() => onChange(volume === 0 ? lastNonZero.current : 0)}
                hitSlop={10}
                style={styles.iconBtn}
            >
                <Ionicons name={iconName} size={22} color="#FFFFFF" />
            </Pressable>
            {/* Cột bên phải gồm dòng nhãn + giá trị % và vùng thanh trượt tương tác */}
            <View style={styles.rightCol}>
                <View style={styles.labelRow}>
                    <Text style={styles.label}>Micrô của camera</Text>
                    <Text style={styles.value}>{volume}%</Text>
                </View>
                {/* Vùng chạm rộng 26px chứa thanh track 3px và nút tròn thumb di chuyển theo % */}
                <View
                    style={styles.trackTouch}
                    onLayout={(e) => {
                        // Đo bề rộng thực tế của thanh trượt mỗi khi layout thay đổi.
                        trackWidth.current = e.nativeEvent.layout.width;
                    }}
                    {...responder.panHandlers}
                >
                    <View style={styles.track}>
                        <View style={[styles.fill, { width: `${volume}%` }]} />
                    </View>
                    <View style={[styles.thumb, { left: `${volume}%` }]} />
                </View>
            </View>
        </View>
    );
}

// Style cho lớp phủ đáy khung video, nút loa và các thành phần thanh kéo (track, fill, thumb).
const styles = StyleSheet.create({
    overlay: {
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 20,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: "rgba(0, 0, 0, 0.72)",
        paddingHorizontal: 16,
        paddingVertical: 10,
        gap: 14,
    },
    iconBtn: {
        width: 32,
        height: 32,
        alignItems: "center",
        justifyContent: "center",
    },
    rightCol: {
        flex: 1,
        gap: 2,
    },
    labelRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    label: {
        color: "#FFFFFF",
        fontSize: 13,
        fontWeight: "500",
    },
    value: {
        color: "rgba(255, 255, 255, 0.8)",
        fontSize: 12,
        fontWeight: "600",
    },
    trackTouch: {
        height: 26,
        justifyContent: "center",
    },
    track: {
        height: 3,
        borderRadius: 2,
        backgroundColor: "rgba(255, 255, 255, 0.35)",
        overflow: "hidden",
    },
    fill: {
        height: "100%",
        borderRadius: 2,
        backgroundColor: "#FFFFFF",
    },
    thumb: {
        position: "absolute",
        width: 16,
        height: 16,
        borderRadius: 8,
        marginLeft: -8,
        backgroundColor: "#FFFFFF",
    },
});
