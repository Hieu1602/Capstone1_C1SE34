/**
 * Hiển thị trạng thái camera và các thao tác riêng tư, kết nối lại, theo dõi người.
 */
import React, { useState } from "react";
import { ActivityIndicator, StyleSheet, Switch, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import { useTheme } from "../../../store/useThemeStore";

interface Props {
    name: string;
    room?: string;
    connected: boolean;
    privacy: boolean | null;
    motion: boolean | null;
    onPrivacy: () => void;
    onReconnect: () => void;
    onMotion: () => void | Promise<unknown>;
    onConfigureSource?: () => void;
    onDeleteDevice?: () => void;
}

/**
 * Đổi trạng thái tùy chọn sang nhãn hiển thị.
 * @param value - Trạng thái đọc từ camera; null khi chưa xác định.
 * @returns Bật, Tắt hoặc Chưa xác định.
 */
const stateLabel = (value: boolean | null) =>
    value === null ? "Chưa rõ" : value ? "Bật" : "Tắt";

/**
 * Dựng nội dung cài đặt từ trạng thái và callback của màn hình.
 * @param props - Tên/phòng camera, trạng thái kết nối và callback cài đặt.
 * @returns Cây giao diện React theo props và theme hiện tại.
 */
export default function CameraSettings(props: Props) {
    const { colors } = useTheme();
    const [motionLoading, setMotionLoading] = useState(false);
    const textStyle = { color: colors.textPrimary };
    const subStyle = { color: colors.textSecondary };
    const dividerColor = colors.border || "#E2E8F0";

    // Chặn bấm đúp khi đang xử lý yêu cầu bật tắt phát hiện chuyển động trên camera.
    const handleToggleMotion = async () => {
        if (motionLoading) return;
        setMotionLoading(true);
        // Gọi callback bật tắt phát hiện chuyển động và luôn giải phóng cờ motionLoading trong khối finally.
        try {
            await Promise.resolve(props.onMotion());
        } finally {
            setMotionLoading(false);
        }
    };

    return (
        <View style={styles.container}>
            <View style={[styles.headerCard, { borderColor: dividerColor }]}>
                <View style={styles.headerTop}>
                    <View style={styles.headerTitleWrap}>
                        <Ionicons name="videocam-outline" size={20} color="#0284C7" />
                        <Text style={[styles.title, textStyle]} numberOfLines={1}>
                            {props.name}
                        </Text>
                    </View>
                    <View
                        style={[
                            styles.statusPill,
                            props.connected ? styles.statusOnline : styles.statusOffline,
                        ]}
                    >
                        <View
                            style={[
                                styles.statusDot,
                                { backgroundColor: props.connected ? "#16A34A" : "#DC2626" },
                            ]}
                        />
                        <Text
                            style={[
                                styles.statusText,
                                { color: props.connected ? "#15803D" : "#B91C1C" },
                            ]}
                        >
                            {props.connected ? "Đã kết nối" : "Chưa kết nối"}
                        </Text>
                    </View>
                </View>
                <Text style={[styles.roomText, subStyle]}>
                    {props.room || "Camera giám sát"}
                </Text>
            </View>

            <View style={[styles.section, { borderColor: dividerColor }]}>
                <View style={[styles.row, { borderBottomColor: dividerColor }]}>
                    <Ionicons name="walk-outline" size={20} color="#0284C7" />
                    <View style={styles.rowBody}>
                        <Text style={[styles.rowText, textStyle]}>
                            Theo dõi chuyển động theo người
                        </Text>
                        <Text style={[styles.rowSub, subStyle]}>
                            {motionLoading
                                ? "Đang cập nhật..."
                                : "Tự động xoay camera bám theo người"}
                        </Text>
                    </View>
                    {motionLoading && (
                        <ActivityIndicator size="small" color="#0284C7" />
                    )}
                    <Switch
                        value={Boolean(props.motion)}
                        disabled={motionLoading}
                        onValueChange={() => {
                            void handleToggleMotion();
                        }}
                        trackColor={{ false: "#CBD5E1", true: "#7DD3FC" }}
                        thumbColor={props.motion ? "#0284C7" : "#F8FAFC"}
                    />
                </View>

                <TouchableOpacity
                    accessibilityRole="button"
                    style={[styles.row, { borderBottomColor: dividerColor }]}
                    onPress={props.onPrivacy}
                >
                    <Ionicons name="eye-off-outline" size={20} color={colors.textSecondary} />
                    <Text style={[styles.rowText, textStyle]}>Chế độ riêng tư</Text>
                    <View style={styles.badge}>
                        <Text style={[styles.badgeText, subStyle]}>
                            {stateLabel(props.privacy)}
                        </Text>
                    </View>
                </TouchableOpacity>

                <TouchableOpacity
                    accessibilityRole="button"
                    style={[styles.row, { borderBottomWidth: 0 }]}
                    onPress={props.onReconnect}
                >
                    <Ionicons name="refresh-outline" size={20} color={colors.textSecondary} />
                    <Text style={[styles.rowText, textStyle]}>Kết nối lại camera</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
                </TouchableOpacity>
            </View>

            {(props.onConfigureSource || props.onDeleteDevice) && (
                <View style={[styles.section, { borderColor: dividerColor }]}>
                    {props.onConfigureSource && (
                        <TouchableOpacity
                            accessibilityRole="button"
                            style={[
                                styles.row,
                                {
                                    borderBottomColor: dividerColor,
                                    borderBottomWidth: props.onDeleteDevice ? StyleSheet.hairlineWidth : 0,
                                },
                            ]}
                            onPress={props.onConfigureSource}
                        >
                            <Ionicons name="link-outline" size={20} color="#0284C7" />
                            <Text style={[styles.rowText, { color: "#0284C7", fontWeight: "600" }]}>
                                Cấu hình nguồn Camera (RTSP)
                            </Text>
                            <Ionicons name="chevron-forward" size={16} color="#0284C7" />
                        </TouchableOpacity>
                    )}
                    {props.onDeleteDevice && (
                        <TouchableOpacity
                            accessibilityRole="button"
                            style={[styles.row, { borderBottomWidth: 0 }]}
                            onPress={props.onDeleteDevice}
                        >
                            <Ionicons name="trash-outline" size={20} color="#EF4444" />
                            <Text style={[styles.rowText, { color: "#EF4444", fontWeight: "600" }]}>
                                Gỡ bỏ camera này
                            </Text>
                            <Ionicons name="chevron-forward" size={16} color="#EF4444" />
                        </TouchableOpacity>
                    )}
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: { gap: 12, paddingTop: 4 },
    headerCard: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        gap: 4,
    },
    headerTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
    },
    headerTitleWrap: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        flex: 1,
    },
    title: { fontSize: 16, fontWeight: "700", flex: 1 },
    roomText: { fontSize: 13, marginLeft: 28 },
    statusPill: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
    },
    statusOnline: { backgroundColor: "#DCFCE7" },
    statusOffline: { backgroundColor: "#FEE2E2" },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    statusText: { fontSize: 11, fontWeight: "700" },
    section: {
        borderWidth: 1,
        borderRadius: 12,
        overflow: "hidden",
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 50,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    rowBody: { flex: 1, gap: 2 },
    rowText: { flex: 1, fontSize: 14, fontWeight: "500" },
    rowSub: { fontSize: 12 },
    badge: {
        backgroundColor: "rgba(148, 163, 184, 0.18)",
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
    },
    badgeText: { fontSize: 12, fontWeight: "600" },
});
