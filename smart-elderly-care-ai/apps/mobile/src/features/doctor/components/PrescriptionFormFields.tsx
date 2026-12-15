/**
 * TỔNG QUAN FILE:
 * Các thành phần form và khung modal dùng chung khi Bác sĩ kê đơn thuốc (`BaseModal`,
 * `SubmitBtn`, `LabeledField`, `ComboField`) cùng danh sách gợi ý liều lượng và tần suất uống.
 */
// PrescriptionFormFields.tsx
// Các thành phần form và modal dùng chung cho kê đơn thuốc

import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { patientDetailModalStyles as styles } from './PatientDetailModals.styles';
import { KeyboardSafeView } from '../../../components/KeyboardSafeView';

export const QUANTITY_OPTIONS = ['10 viên', '15 viên', '20 viên', '30 viên', '60 viên', '90 viên', '1 hộp', '1 vỉ', '2 vỉ', '1 chai', '1 tuýp'];
export const DOSAGE_OPTIONS = ['1/2 viên/lần', '1 viên/lần', '2 viên/lần', '1 gói/lần', '5 ml/lần', '10 ml/lần', '1 ống/lần', '1 giọt/lần'];
export const FREQUENCY_OPTIONS = ['Hàng ngày', 'Sáng & Tối', 'Sáng - Trưa - Tối', 'Cách ngày', '2 ngày/lần', 'Mỗi tuần 1 lần', 'Khi cần'];

// Component khung modal dùng chung hỗ trợ bàn phím và giao diện sáng tối
export const BaseModal: React.FC<{
  visible: boolean;
  title: string;
  onClose: () => void;
  isDarkMode: boolean;
  colors: any;
  children: React.ReactNode;
}> = ({ visible, title, onClose, isDarkMode, colors, children }) => (
  <Modal visible={visible} animationType="slide" transparent statusBarTranslucent onRequestClose={onClose}>
    <KeyboardSafeView mode="modal" style={styles.modalOverlay}>
      <View style={[styles.modalBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
        <View style={styles.modalHeader}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close" size={22} color="#94A3B8" />
          </TouchableOpacity>
        </View>
        {children}
      </View>
    </KeyboardSafeView>
  </Modal>
);

// Component nút xác nhận biểu mẫu có trạng thái loading khi đang gửi
export const SubmitBtn: React.FC<{ title: string; onPress: () => void; loading?: boolean }> = ({ title, onPress, loading }) => (
  <TouchableOpacity style={styles.modalSubmitBtn} onPress={onPress} disabled={loading} activeOpacity={0.85}>
    {loading ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Text style={styles.modalSubmitBtnText}>{title}</Text>}
  </TouchableOpacity>
);

// Component ô nhập liệu kèm nhãn, hỗ trợ nhập nhiều dòng và cỡ nhỏ
export const LabeledField: React.FC<{
  label: string;
  value: string;
  onChangeText?: (val: string) => void;
  placeholder?: string;
  colors: any;
  multilineHeight?: number;
  small?: boolean;
}> = ({ label, value, onChangeText, placeholder, colors, multilineHeight, small }) => (
  <>
    <Text style={small ? styles.subFieldLabel : styles.fieldLabel}>{label}</Text>
    <TextInput
      style={[
        small ? styles.inputFieldSmall : styles.inputField,
        multilineHeight ? { height: multilineHeight, textAlignVertical: 'top' } : null,
        { color: colors.textPrimary, borderColor: colors.border },
      ]}
      multiline={Boolean(multilineHeight)}
      placeholder={placeholder}
      placeholderTextColor="#94A3B8"
      value={value}
      onChangeText={onChangeText}
    />
  </>
);

// Component ô nhập văn bản kết hợp danh sách tùy chọn thả xuống
export const ComboField: React.FC<{
  label: string;
  value: string;
  options: readonly string[];
  onChangeText?: (val: string) => void;
  placeholder?: string;
  isDarkMode: boolean;
  colors: any;
  small?: boolean;
}> = ({ label, value, options, onChangeText, placeholder, isDarkMode, colors, small }) => {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ minWidth: 0 }}>
      <Text style={small ? styles.subFieldLabel : styles.fieldLabel}>{label}</Text>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: 1,
          borderRadius: small ? 8 : 9,
          borderColor: colors.border,
          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
          minHeight: small ? 38 : 42,
          overflow: 'hidden',
        }}
      >
        <TextInput
          style={{
            flex: 1,
            minWidth: 0,
            width: '100%',
            fontSize: small ? 12.5 : 13,
            color: colors.textPrimary,
            paddingHorizontal: 10,
            paddingVertical: small ? 6 : 8,
          }}
          placeholder={placeholder}
          placeholderTextColor="#94A3B8"
          value={value}
          onChangeText={onChangeText}
        />
        <TouchableOpacity
          onPress={() => setOpen(true)}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          style={{
            flexShrink: 0,
            width: 34,
            minHeight: small ? 36 : 40,
            alignItems: 'center',
            justifyContent: 'center',
            borderLeftWidth: StyleSheet.hairlineWidth,
            borderLeftColor: colors.border,
            backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
          }}
        >
          <Ionicons name="chevron-down" size={16} color="#64748B" />
        </TouchableOpacity>
      </View>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setOpen(false)}>
          <View
            style={[styles.comboSheet, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { fontSize: 14, color: colors.textPrimary }]}>{label.replace(' (*)', '')}</Text>
              <TouchableOpacity onPress={() => setOpen(false)}>
                <Ionicons name="close" size={20} color="#94A3B8" />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 280 }}>
              {options.map((opt) => {
                const selected = value.trim() === opt;
                return (
                  <TouchableOpacity
                    key={opt}
                    style={[
                      styles.comboOption,
                      { borderColor: colors.border },
                      selected && { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' },
                    ]}
                    onPress={() => {
                      onChangeText?.(opt);
                      setOpen(false);
                    }}
                  >
                    <Text style={{ fontSize: 13.5, fontWeight: selected ? '700' : '500', color: selected ? '#0284C7' : colors.textPrimary }}>
                      {opt}
                    </Text>
                    {selected && <Ionicons name="checkmark" size={16} color="#0284C7" />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};
