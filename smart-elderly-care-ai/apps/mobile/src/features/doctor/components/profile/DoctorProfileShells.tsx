/**
 * TỔNG QUAN FILE:
 * Hai khung modal dùng chung trong khu vực Hồ sơ Bác sĩ: `DialogShell` (hộp thoại thông tin)
 * và `FormShell` (modal bottom-sheet kèm thanh nút Hủy/Lưu).
 */
// Các khung hộp thoại modal dùng chung cho khu vực hồ sơ và cài đặt của bác sĩ.
import React from 'react';
import { View, Text, TouchableOpacity, Modal, KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../../theme/colors';
import { doctorProfileStyles as styles, ThemeProps } from './doctorProfile.styles';
import { KeyboardSafeView } from '../../../../components/KeyboardSafeView';

// Các khung modal dùng chung cho màn hình hồ sơ bác sĩ
/** Khung hộp thoại tổng quát có tiêu đề, biểu tượng và nút đóng. */
export const DialogShell: React.FC<
  ThemeProps & {
    visible: boolean;
    onClose: () => void;
    icon?: any;
    iconBg?: string;
    title?: string;
    maxHeight?: any;
    center?: boolean;
    children: React.ReactNode;
  }
> = ({ visible, onClose, icon, iconBg, title, maxHeight, center, isDarkMode, colors, children }) => (
  <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={styles.modalOverlay}>
      <View
        style={[
          styles.dialogCard,
          { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border },
          maxHeight && { maxHeight },
          center && { alignItems: 'center' },
        ]}
      >
        {title && (
          <View style={styles.dialogHeader}>
            <View style={[styles.rowCenter, { gap: 10 }]}>
              <View style={[styles.settingsIconCircle, { backgroundColor: iconBg, marginRight: 0 }]}>
                <Ionicons name={icon} size={18} color="#FFFFFF" />
              </View>
              <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            </TouchableOpacity>
          </View>
        )}
        {children}
      </View>
    </View>
  </Modal>
);

/** Khung modal nhập liệu dạng bottom-sheet kèm thanh nút Hủy / Lưu. */
export const FormShell: React.FC<
  ThemeProps & {
    visible: boolean;
    onClose: () => void;
    onSave: () => void;
    icon: any;
    iconColor: string;
    title: string;
    saveLabel: string;
    saveBg?: string;
    disabled?: boolean;
    children: React.ReactNode;
  }
> = ({ visible, onClose, onSave, icon, iconColor, title, saveLabel, saveBg = Colors.primary, disabled, isDarkMode, colors, children }) => (
  <Modal visible={visible} animationType="slide" transparent statusBarTranslucent onRequestClose={onClose}>
    <KeyboardSafeView mode="modal" style={styles.modalOverlay}>
      <View style={[styles.formModalBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
        <View style={styles.formModalHeader}>
          <View style={styles.rowCenter}>
            <Ionicons name={icon} size={21} color={iconColor} style={{ marginRight: 6 }} />
            <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
          </View>
          <TouchableOpacity onPress={onClose} hitSlop={8}>
            <Ionicons name="close" size={24} color="#94A3B8" />
          </TouchableOpacity>
        </View>
        {children}
        <View style={styles.modalBtnRow}>
          <TouchableOpacity style={[styles.btnCancel, { borderColor: colors.border }]} onPress={onClose} disabled={disabled}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B' }}>Hủy</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btnSave, { backgroundColor: saveBg, opacity: disabled ? 0.7 : 1 }]} onPress={onSave} disabled={disabled}>
            <Text style={styles.btnWhite13}>{saveLabel}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardSafeView>
  </Modal>
);
