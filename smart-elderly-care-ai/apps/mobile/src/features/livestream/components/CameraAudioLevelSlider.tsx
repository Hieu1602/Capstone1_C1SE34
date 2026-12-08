/** Thanh kéo truy cập được để chỉnh mức âm thanh trong bảng điều khiển camera. */
import React, { useRef } from "react";
import { PanResponder, StyleSheet, View } from "react-native";
import { LocalizedText as Text } from "../../../i18n/LocalizedComponents";

interface Props {
    label: string;
    value: number;
    onChange: (value: number) => void;
    disabled?: boolean;
    hint?: string;
}

// Giới hạn và làm tròn giá trị âm lượng trong khoảng từ 0 đến 100.
const clampVolume = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/** Hiển thị nhãn, phần trăm và thanh trượt âm lượng 0-100. */
export default function CameraAudioLevelSlider({
    label,
    value,
    onChange,
    disabled = false,
    hint,
}: Props) {
    const trackWidth = useRef(0);
    const startValue = useRef(value);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    const responder = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => !disabled,
            onMoveShouldSetPanResponder: () => !disabled,
            onPanResponderGrant: (event) => {
                if (!trackWidth.current || disabled) return;
                const next = clampVolume(
                    (event.nativeEvent.locationX / trackWidth.current) * 100,
                );
                startValue.current = next;
                onChangeRef.current(next);
            },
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
            <View style={styles.labelRow}>
                <Text style={styles.label}>{label}</Text>
                <Text style={styles.value}>{value}%</Text>
            </View>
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
                    if (event.nativeEvent.actionName === "increment") adjustBy(5);
                    if (event.nativeEvent.actionName === "decrement") adjustBy(-5);
                }}
                onLayout={(event) => {
                    trackWidth.current = event.nativeEvent.layout.width;
                }}
                {...responder.panHandlers}
                style={[styles.trackTouch, disabled && styles.disabled]}
            >
                <View style={styles.track}>
                    <View style={[styles.fill, { width: `${value}%` }]} />
                </View>
                <View
                    pointerEvents="none"
                    style={[
                        styles.thumb,
                        { left: `${value}%` },
                    ]}
                />
            </View>
            {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        </View>
    );
}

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