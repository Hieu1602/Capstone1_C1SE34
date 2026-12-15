/**
 * TỔNG QUAN FILE: CameraControlPanel.tsx
 * - Vai trò: Hiển thị bảng điều khiển mở rộng nằm phía dưới khung video trực tiếp, gồm 3 chế độ chính: Đàm thoại một chiều (`talk` / Push-to-Talk), Gọi thoại hai chiều (`call`) và Điều khiển xoay camera (`pan` / Pan-Tilt).
 * - Ai gọi / Nơi sử dụng: Được render trong màn hình xem camera trực tiếp khi người dùng nhấn mở một trong các chức năng đàm thoại, gọi thoại hoặc xoay camera.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận tab đang chọn (`panel`), trạng thái & hàm điều khiển âm thanh (`intercom` từ `useCameraIntercom`), callback xoay góc (`onMove`) và mức âm lượng từ component cha.
 *   + Lưu lại `audioTab` gần nhất (`"talk"` hoặc `"call"`) để thanh tab luôn giữ đúng chế độ âm thanh khi người dùng chuyển qua lại với tab `"pan"`.
 *   + Sử dụng `Animated` để chạy hiệu ứng trượt mở panel và chuyển tab mượt mà, hỗ trợ bật/tắt bảng chỉnh âm lượng loa/micro (`CameraAudioLevelSlider`).
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";
import type { CameraIntercom } from "../hooks/useCameraIntercom";
import CameraControlIcon from "./CameraControlIcon";
import PanTiltControl, { PanTiltDirection } from "./PanTiltControl";
import ControlActionButton, { ControlAction } from "./ControlActionButton";
import CameraAudioLevelSlider from "./CameraAudioLevelSlider";

/** Kiểu định danh các panel điều khiển có thể mở bên dưới video trực tiếp (`null` khi đóng). */
export type CameraPanel = "talk" | "call" | "pan" | null;
/**
 * Props đầu vào cho component `CameraControlPanel`.
 */
interface Props {
    /** Panel hiện đang mở (`talk`, `call`, `pan` hoặc `null` nếu đóng) */
    panel: CameraPanel;
    /** Callback chuyển sang panel khác hoặc đóng panel (`null`) */
    onPanelChange: (panel: CameraPanel) => void;
    /** Đối tượng trạng thái và hàm điều khiển âm thanh hai chiều từ hook `useCameraIntercom` */
    intercom: CameraIntercom;
    /** Callback gửi lệnh xoay camera theo hướng Pan/Tilt */
    onMove: (direction: PanTiltDirection) => void;
    /** Thông báo phản hồi thao tác gần nhất (ví dụ kết quả xoay camera) */
    feedback: string | null;
    /** Callback chỉnh âm lượng nghe từ micro của camera trên điện thoại */
    onSpeakerVolumeChange: (volume: number) => void;
    /** Callback chỉnh âm lượng phát ra loa vật lý của camera */
    onCameraSpeakerVolumeChange: (volume: number) => void;
    /** Giá trị âm lượng hiện tại của loa camera (0-100) */
    cameraSpeakerVolume: number;
    /** Cờ xác định tài khoản hiện tại có quyền chỉnh loa camera hay không */
    canManageAudio: boolean;
}
/** Màu cam nhấn chủ đạo cho các tab đang chọn và nút hành động chính. */
const ACCENT = "#ff7a00";

/**
 * Ghép các tab điều khiển (`Đàm thoại` / `Gọi thoại` / `Xoay camera`) và trạng thái audio vào panel đang được chọn.
 * @param props - Tab hiện tại, trạng thái intercom và callback điều khiển.
 * @returns Giao diện panel có hiệu ứng động; `null` khi panel đang đóng.
 * @remarks Tác động: Nhớ tab audio gần nhất; thao tác người dùng gọi callback từ màn hình.
 */
export default function CameraControlPanel(props: Props) {
    const { colors } = useTheme();
    // Nhớ Talk/Voice Call gần nhất khi chuyển sang tab Pan/Tilt.
    const [audioTab, setAudioTab] = useState<"talk" | "call">("talk");
    // Bật/tắt thẻ thanh trượt chỉnh âm lượng loa & micro camera
    const [showAudioSettings, setShowAudioSettings] = useState(false);
    // Các giá trị Animated điều khiển hiệu ứng hiện/trượt panel và chuyển nội dung tab
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const slideAnim = useRef(new Animated.Value(24)).current;
    const contentAnim = useRef(new Animated.Value(1)).current;

    // Chạy hiệu ứng mờ dần và trượt lên khi mở bảng điều khiển chức năng của camera.
    useEffect(() => {
        if (props.panel) {
            fadeAnim.setValue(0);
            slideAnim.setValue(24);
            Animated.parallel([
                Animated.timing(fadeAnim, {
                    toValue: 1,
                    duration: 220,
                    useNativeDriver: Platform.OS !== "web",
                }),
                Animated.spring(slideAnim, {
                    toValue: 0,
                    friction: 9,
                    tension: 65,
                    useNativeDriver: Platform.OS !== "web",
                }),
            ]).start();
        }
    }, [props.panel !== null]);

    // Tạo hiệu ứng phóng nhẹ nội dung bên trong mỗi khi chuyển đổi tab trên bảng điều khiển camera.
    useEffect(() => {
        if (props.panel) {
            contentAnim.setValue(0.35);
            Animated.timing(contentAnim, {
                toValue: 1,
                duration: 180,
                useNativeDriver: Platform.OS !== "web",
            }).start();
        }
    }, [props.panel]);

    // Đồng bộ tab âm thanh giữa chế độ nói một chiều và gọi thoại khi panel được chọn.
    useEffect(() => {
        if (props.panel === "talk" || props.panel === "call")
            setAudioTab(props.panel);
    }, [props.panel]);
    // Không render bảng điều khiển nếu chưa có mục panel nào được người dùng chọn mở.
    if (!props.panel) return null;
    // Khai báo style động theo theme sáng/tối và danh sách 2 tab trên thanh đầu panel
    const surface = { backgroundColor: colors.card };
    const textColor = { color: colors.textPrimary };
    /**
     * Tạo nút điều khiển dùng chung trong panel.
     * @param item - Nhãn, icon, trạng thái chọn và callback của nút.
     * @returns Cây giao diện React theo props và theme hiện tại.
     */
    const action = (item: ControlAction) => (
        <ControlActionButton key={item.label} {...item} />
    );
    // Danh sách 2 tab điều hướng ở header: tab âm thanh (theo audioTab nhớ gần nhất) và tab Xoay camera
    const tabs = [
        { id: audioTab, label: audioTab === "call" ? "Gọi thoại" : "Đàm thoại" },
        { id: "pan", label: "Xoay camera" },
    ] as const;
    return (
        <Animated.View
            style={[
                styles.panel,
                surface,
                {
                    opacity: fadeAnim,
                    transform: [{ translateY: slideAnim }],
                },
            ]}
        >
            {/* Thanh tiêu đề panel: nút đóng (trái), các tab chuyển chế độ (giữa) và nút mở chỉnh âm lượng (phải) */}
            <View style={styles.panelHeader}>
                {action({
                    label: "Đóng điều khiển",
                    icon: "close",
                    onPress: () => props.onPanelChange(null),
                })}
                {/* Nhóm tab chọn chế độ Đàm thoại/Gọi thoại hoặc Xoay camera */}
                <View style={styles.tabs}>
                    {tabs.map((tab) => (
                        <TouchableOpacity
                            key={tab.id}
                            accessibilityRole="tab"
                            accessibilityState={{
                                selected: props.panel === tab.id,
                            }}
                            onPress={() => props.onPanelChange(tab.id)}
                            style={[
                                styles.tab,
                                props.panel === tab.id && styles.selectedTab,
                            ]}
                        >
                            <Text
                                style={[
                                    styles.tabText,
                                    textColor,
                                    props.panel === tab.id && {
                                        color: ACCENT,
                                    },
                                ]}
                            >
                                {tab.label}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>
                {/* Nút biểu tượng thanh trượt mở/ẩn thẻ điều chỉnh âm lượng loa & micro camera */}
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={showAudioSettings ? "Ẩn cài đặt âm thanh" : "Điều chỉnh âm thanh camera"}
                    accessibilityState={{ expanded: showAudioSettings }}
                    onPress={() => setShowAudioSettings((visible) => !visible)}
                    style={styles.audioSettingsButton}
                >
                    <View style={styles.optionsIcon}>
                        <View style={styles.optionsLine}>
                            <View style={styles.optionsKnobLeft} />
                        </View>
                        <View style={styles.optionsLine}>
                            <View style={styles.optionsKnobRight} />
                        </View>
                        <View style={styles.optionsLine}>
                            <View style={styles.optionsKnobCenter} />
                        </View>
                    </View>
                </TouchableOpacity>
            </View>
            {/* Thẻ điều chỉnh âm lượng loa và micro camera (chỉ hiện khi bật showAudioSettings) */}
            {showAudioSettings && (
                <View
                    style={[
                        styles.audioSettingsCard,
                        { backgroundColor: colors.card },
                    ]}
                >
                    <CameraAudioLevelSlider
                        label="Loa của Camera"
                        value={props.cameraSpeakerVolume}
                        onChange={props.onCameraSpeakerVolumeChange}
                        disabled={!props.canManageAudio}
                        hint={!props.canManageAudio ? "Chỉ tài khoản quản lý được điều chỉnh loa camera" : undefined}
                    />
                    <CameraAudioLevelSlider
                        label="Micrô của Camera (âm lượng nghe)"
                        value={props.intercom.speakerVolume}
                        onChange={props.onSpeakerVolumeChange}
                    />
                </View>
            )}
            {/* Khối nội dung chính chuyển đổi theo tab kèm hiệu ứng fade */}
            <Animated.View style={{ flex: 1, opacity: contentAnim }}>
            <ScrollView contentContainerStyle={styles.panelBody}>
                {/* Rẽ nhánh giao diện theo tab: Pan/Tilt | Gọi thoại 2 chiều | Đàm thoại Push-to-Talk */}
                {props.panel === "pan" ? (
                    <PanTiltControl onMove={props.onMove} />
                ) : props.panel === "call" ? (
                    // Giao diện Gọi thoại: 2 nút bật/tắt Micro và Loa riêng biệt
                    <View style={styles.callControls}>
                        {(
                            [
                                {
                                    label: "Micro",
                                    icon: props.intercom.micEnabled
                                        ? "mic"
                                        : "mic-off",
                                    enabled: props.intercom.micEnabled,
                                    onPress: props.intercom.toggleMic,
                                },
                                {
                                    label: "Loa",
                                    icon: props.intercom.speakerEnabled
                                        ? "volume-high-outline"
                                        : "volume-mute",
                                    enabled: props.intercom.speakerEnabled,
                                    onPress: props.intercom.toggleSpeaker,
                                },
                            ] as const
                        ).map((item) => (
                            <View key={item.label} style={styles.callControl}>
                                {action({
                                    label: item.label,
                                    icon: item.icon,
                                    onPress: item.onPress,
                                    active: item.enabled,
                                })}
                                <Text style={[styles.label, textColor]}>
                                    {item.label}
                                </Text>
                                <Text style={{ color: colors.textMuted }}>
                                    {item.enabled ? "Bật" : "Tắt"}
                                </Text>
                            </View>
                        ))}
                    </View>
                ) : (
                    // Giao diện Đàm thoại: hiển thị vòng tròn icon minh họa chờ giữ nút nói
                    <View style={styles.talkIllustration}>
                        <CameraControlIcon
                            name="chatbubble-ellipses"
                            size={86}
                            color={ACCENT}
                        />
                    </View>
                )}
                {/* Lời vừa nói đã chuyển thành chữ */}
                {props.panel === "talk" && Boolean(props.intercom.transcript) && (
                    <Text
                        accessibilityLiveRegion="polite"
                        style={[styles.transcript, textColor]}
                    >
                        {props.intercom.transcript}
                    </Text>
                )}
                {/* Dòng trạng thái kết nối intercom hoặc thông báo lỗi âm thanh (ẩn ở tab xoay camera) */}
                {props.panel !== "pan" && (
                    <Text
                        style={[
                            styles.feedback,
                            { color: colors.textSecondary },
                        ]}
                    >
                        {props.panel === "talk" && props.intercom.talkStatus
                            ? props.intercom.talkStatus
                            : props.intercom.state === "connecting"
                              ? "Đang kết nối âm thanh…"
                              : props.intercom.state === "connected"
                                ? "Đã kết nối âm thanh"
                                : props.intercom.error ||
                                "Giữ nút để nói hoặc bắt đầu gọi thoại."}
                    </Text>
                )}
                {/* Thông báo phản hồi thao tác từ màn hình cha (hỗ trợ live region cho accessibility) */}
                {props.feedback && (
                    <Text
                        accessibilityLiveRegion="polite"
                        style={[
                            styles.feedback,
                            { color: colors.textSecondary },
                        ]}
                    >
                        {props.feedback}
                    </Text>
                )}
            </ScrollView>
            {/* Nút hành động chính ở đáy panel: bấm để gọi/dừng (Call) hoặc nhấn giữ để nói (Talk) */}
            {props.panel !== "pan" && (
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={
                        props.panel === "call" ? "Gọi thoại" : "Đàm thoại"
                    }
                    onPress={
                        props.panel === "call"
                            ? props.intercom.toggleCall
                            : undefined
                    }
                    onPressIn={
                        props.panel === "talk"
                            ? props.intercom.startTalk
                            : undefined
                    }
                    onPressOut={
                        props.panel === "talk"
                            ? props.intercom.endTalk
                            : undefined
                    }
                    style={[
                        styles.primaryButton,
                        props.intercom.mode !== "listen" &&
                            props.intercom.mode !== null && {
                                backgroundColor: "#DC4444",
                            },
                    ]}
                >
                    <CameraControlIcon
                        name={props.panel === "call" ? "call" : "mic"}
                        size={25}
                        color="#FFF"
                    />
                    <Text style={styles.buttonText}>
                        {props.panel === "call"
                            ? props.intercom.mode === "call"
                                ? "Kết thúc gọi"
                                : "Nhấn để gọi"
                            : props.intercom.mode === "ptt"
                              ? "Thả ra để gửi"
                              : "Giữ để nói"}
                    </Text>
                </TouchableOpacity>
            )}
            </Animated.View>
        </Animated.View>
    );
}
// StyleSheet định nghĩa bố cục panel điều khiển, thanh tab, nút chỉnh âm lượng và nút hành động chính.
const styles = StyleSheet.create({
    label: { fontSize: 14, textAlign: "center" },
    panel: {
        flex: 1,
        marginTop: 14,
        borderTopLeftRadius: 22,
        borderTopRightRadius: 22,
        paddingBottom: 18,
    },
    panelHeader: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 4,
    },
    audioSettingsButton: {
        width: 52,
        height: 52,
        marginHorizontal: 2,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 18,
    },
    optionsIcon: { width: 26, gap: 5 },
    optionsLine: {
        height: 2,
        borderRadius: 1,
        backgroundColor: "#ff7a00",
        justifyContent: "center",
    },
    optionsKnobLeft: {
        width: 5,
        height: 5,
        marginLeft: 6,
        borderRadius: 3,
        borderWidth: 1.5,
        borderColor: "#ff7a00",
        backgroundColor: "#FFFFFF",
    },
    optionsKnobRight: {
        width: 5,
        height: 5,
        marginLeft: 16,
        borderRadius: 3,
        borderWidth: 1.5,
        borderColor: "#ff7a00",
        backgroundColor: "#FFFFFF",
    },
    optionsKnobCenter: {
        width: 5,
        height: 5,
        marginLeft: 11,
        borderRadius: 3,
        borderWidth: 1.5,
        borderColor: "#ff7a00",
        backgroundColor: "#FFFFFF",
    },
    audioSettingsCard: {
        marginHorizontal: 10,
        marginTop: 2,
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 8,
        borderRadius: 16,
        shadowColor: "#64748B",
        shadowOffset: { width: 0, height: 5 },
        shadowOpacity: 0.1,
        shadowRadius: 14,
        elevation: 4,
    },
    tabs: { flex: 1, flexDirection: "row", justifyContent: "center" },
    tab: {
        paddingHorizontal: 12,
        paddingVertical: 16,
        borderBottomWidth: 2,
        borderBottomColor: "transparent",
    },
    selectedTab: { borderBottomColor: ACCENT },
    tabText: { fontSize: 17 },
    panelBody: {
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        gap: 16,
    },
    callControls: {
        flexDirection: "row",
        width: "100%",
        justifyContent: "space-evenly",
    },
    callControl: { alignItems: "center", gap: 8 },
    talkIllustration: {
        width: 140,
        height: 140,
        borderRadius: 70,
        backgroundColor: "#FFF0E0",
        alignItems: "center",
        justifyContent: "center",
    },
    primaryButton: {
        marginHorizontal: 16,
        backgroundColor: ACCENT,
        borderRadius: 18,
        minHeight: 54,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
    },
    buttonText: { color: "#FFF", fontSize: 20 },
    feedback: { textAlign: "center", fontSize: 13 },
    transcript: { textAlign: "center", fontSize: 18, lineHeight: 26, fontWeight: "600" },
});
