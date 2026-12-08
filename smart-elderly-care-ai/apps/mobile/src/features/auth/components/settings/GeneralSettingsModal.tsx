/**
 * TỔNG QUAN FILE: GeneralSettingsModal.tsx (apps/mobile/src/features/auth/components/settings)
 * - Vai trò: Modal "Cài đặt chung" gom mục khu vực hiển thị, chọn ngôn ngữ (`vi`/`en`) và chế độ giao diện Sáng/Tối.
 * - Ai gọi / Nơi sử dụng: Màn hình Menu / Cá nhân (`ProfileScreen`) trong `mobile`.
 * - Luồng dữ liệu: Nhận trạng thái hiện tại -> mở modal con tương ứng thông qua `onOpenLanguage` hoặc `onOpenAppearance`.
 */

import React from "react";
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import {
    View,
    TouchableOpacity,
    StyleSheet,
    Modal,
    Pressable,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Colors } from "../../../../theme/colors";
import { SlideRightModal } from "./SlideRightModal";

/** Props của modal cài đặt chung. */
interface GeneralSettingsModalProps {
    /** Trạng thái hiển thị modal. */
    visible: boolean;
    /** Bật/tắt giao diện Dark Mode. */
    isDarkMode: boolean;
    /** Ngôn ngữ hiện tại (`vi` hoặc `en`). */
    languageMode: "vi" | "en";
    /** Chế độ giao diện hiện tại (`light` hoặc `dark`). */
    appearanceMode: "light" | "dark";
    /** Mở modal chọn ngôn ngữ. */
    onOpenLanguage: () => void;
    /** Mở modal chọn chế độ giao diện Sáng / Tối. */
    onOpenAppearance: () => void;
    /** Đóng modal cài đặt chung. */
    onClose: () => void;
}

/**
 * Modal trượt ngang tổng hợp các thiết lập chung của ứng dụng:
 * khu vực (Vietnam), ngôn ngữ hiển thị và chế độ giao diện sáng/tối.
 */
export const GeneralSettingsModal: React.FC<GeneralSettingsModalProps> = ({
    visible,
    isDarkMode,
    languageMode,
    appearanceMode,
    onOpenLanguage,
    onOpenAppearance,
    onClose,
}) => {
    return (
        <SlideRightModal visible={visible} onClose={onClose} isDarkMode={isDarkMode}>
            <Pressable
                style={[
                    styles.settingsOverlay,
                    isDarkMode && { backgroundColor: "#0B0F19" },
                ]}
                onPress={onClose}
            >
                <Pressable
                    style={[
                        styles.settingsSheet,
                        isDarkMode && { backgroundColor: "#0B0F19" },
                    ]}
                    onPress={() => {}}
                >
                    <View style={styles.settingsHeaderRow}>
                        <TouchableOpacity
                            style={[
                                styles.backButton,
                                styles.settingsBackButton,
                                isDarkMode && {
                                    backgroundColor: "#1E293B",
                                    borderColor: "#334155",
                                },
                            ]}
                            onPress={onClose}
                            activeOpacity={0.7}
                        >
                            <Ionicons
                                name="chevron-back-outline"
                                size={24}
                                color={
                                    isDarkMode ? "#F8FAFC" : Colors.textPrimary
                                }
                            />
                        </TouchableOpacity>
                        <Text
                            style={[
                                styles.settingsTitle,
                                isDarkMode && { color: "#F8FAFC" },
                            ]}
                        >
                            Cài đặt chung
                        </Text>
                    </View>

                    <View
                        style={[
                            styles.generalSettingsList,
                            isDarkMode && {
                                backgroundColor: "#1E293B",
                                borderColor: "#334155",
                                borderWidth: 1,
                                borderRadius: 18,
                                overflow: "hidden",
                            },
                        ]}
                    >
                        <View
                            style={[
                                styles.generalRow,
                                isDarkMode && { borderBottomColor: "#334155" },
                            ]}
                        >
                            <Text
                                style={[
                                    styles.generalRowLabel,
                                    isDarkMode && { color: "#F8FAFC" },
                                ]}
                            >
                                Vùng
                            </Text>
                            <Text
                                style={[
                                    styles.generalRowValue,
                                    isDarkMode && { color: "#94A3B8" },
                                ]}
                            >
                                Vietnam
                            </Text>
                        </View>

                        <TouchableOpacity
                            style={[
                                styles.generalRow,
                                isDarkMode && { borderBottomColor: "#334155" },
                            ]}
                            activeOpacity={0.8}
                            onPress={onOpenLanguage}
                        >
                            <Text
                                style={[
                                    styles.generalRowLabel,
                                    isDarkMode && { color: "#F8FAFC" },
                                ]}
                            >
                                Ngôn ngữ
                            </Text>
                            <View style={styles.generalValueWrap}>
                                <Text
                                    style={[
                                        styles.generalRowValue,
                                        {
                                            color: Colors.primary,
                                            fontWeight: "600",
                                        },
                                    ]}
                                >
                                    {languageMode === "vi"
                                        ? "Tiếng Việt"
                                        : "English"}
                                </Text>
                                <Ionicons
                                    name="chevron-forward"
                                    size={18}
                                    color={Colors.primary}
                                />
                            </View>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[
                                styles.generalRow,
                                { borderBottomWidth: 0 },
                            ]}
                            activeOpacity={0.8}
                            onPress={onOpenAppearance}
                        >
                            <Text
                                style={[
                                    styles.generalRowLabel,
                                    isDarkMode && { color: "#F8FAFC" },
                                ]}
                            >
                                Chế độ tối
                            </Text>
                            <View style={styles.generalValueWrap}>
                                <Text
                                    style={[
                                        styles.generalRowValue,
                                        {
                                            color: Colors.primary,
                                            fontWeight: "600",
                                        },
                                    ]}
                                >
                                    {appearanceMode === "light"
                                        ? "Màu sáng"
                                        : "Tối"}
                                </Text>
                                <Ionicons
                                    name="chevron-forward"
                                    size={18}
                                    color={Colors.primary}
                                />
                            </View>
                        </TouchableOpacity>
                    </View>
                </Pressable>
            </Pressable>
        </SlideRightModal>
    );
};

const styles = StyleSheet.create({
    settingsOverlay: {
        flex: 1,
        backgroundColor: "#FFFFFF",
    },
    settingsSheet: {
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 16,
    },
    settingsHeaderRow: {
        flexDirection: "row",
        alignItems: "center",
        marginBottom: 24,
    },
    backButton: {
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: "#F1F5F9",
        justifyContent: "center",
        alignItems: "center",
        marginRight: 14,
    },
    settingsBackButton: {
        marginRight: 12,
    },
    settingsTitle: {
        fontSize: 20,
        fontWeight: "700",
        color: "#0F172A",
    },
    generalSettingsList: {
        backgroundColor: "#F8FAFC",
        borderRadius: 20,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: "#E2E8F0",
    },
    generalRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingVertical: 18,
        paddingHorizontal: 18,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: "#E2E8F0",
    },
    generalRowLabel: {
        fontSize: 16,
        fontWeight: "600",
        color: "#1E293B",
    },
    generalRowValue: {
        fontSize: 15,
        color: "#64748B",
    },
    generalValueWrap: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
});

