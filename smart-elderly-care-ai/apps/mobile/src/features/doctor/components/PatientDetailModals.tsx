// PatientDetailModals.tsx
// Tập hợp các Modal nghiệp vụ cho màn hình Chi tiết Bệnh nhân

import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  TextInput,
  Switch,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MedicationFormItem } from './types';
import {
  PRESCRIPTION_UNITS,
  calculateTotalQuantity,
  extractUnitFromText,
  formatShortDate,
} from '../utils/prescriptionUtils';

export {
  DoctorNotesModal,
  ConditionFormModal,
  AllergiesDietModal,
  ThresholdsConfigModal,
} from './MedicalRecordEditModals';
export type {
  DoctorNotesModalProps,
  ConditionFormModalProps,
  AllergiesDietModalProps,
  ThresholdsConfigModalProps,
} from './MedicalRecordEditModals';

// Wrapper dùng chung cho các Modal chi tiết bệnh nhân
const BaseModal: React.FC<{
  visible: boolean;
  title: string;
  onClose: () => void;
  isDarkMode: boolean;
  colors: any;
  children: React.ReactNode;
}> = ({ visible, title, onClose, isDarkMode, colors, children }) => (
  <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
      <View style={[styles.modalBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
        <View style={styles.modalHeader}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close" size={22} color="#94A3B8" />
          </TouchableOpacity>
        </View>
        {children}
      </View>
    </KeyboardAvoidingView>
  </Modal>
);

const SubmitBtn: React.FC<{ title: string; onPress: () => void; loading?: boolean }> = ({ title, onPress, loading }) => (
  <TouchableOpacity style={styles.modalSubmitBtn} onPress={onPress} disabled={loading} activeOpacity={0.85}>
    {loading ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Text style={styles.modalSubmitBtnText}>{title}</Text>}
  </TouchableOpacity>
);

const QUANTITY_OPTIONS = ['10 viên', '15 viên', '20 viên', '30 viên', '60 viên', '90 viên', '1 hộp', '1 vỉ', '2 vỉ', '1 chai', '1 tuýp'];
const DOSAGE_OPTIONS = ['1/2 viên/lần', '1 viên/lần', '2 viên/lần', '1 gói/lần', '5 ml/lần', '10 ml/lần', '1 ống/lần', '1 giọt/lần'];
const FREQUENCY_OPTIONS = ['Hàng ngày', 'Sáng & Tối', 'Sáng - Trưa - Tối', 'Cách ngày', '2 ngày/lần', 'Mỗi tuần 1 lần', 'Khi cần'];

const LabeledField: React.FC<{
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

const ComboField: React.FC<{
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

// =============================================================
// MODAL KÊ ĐƠN THUỐC / SỬA ĐƠN THUỐC
// =============================================================
export interface PrescriptionFormModalProps {
  visible: boolean;
  isEditing: boolean;
  diagnosis?: string;
  generalNotes?: string;
  durationDays?: string;
  medications?: MedicationFormItem[];
  onChangeDiagnosis?: (val: string) => void;
  onChangeGeneralNotes?: (val: string) => void;
  onChangeDurationDays?: (val: string) => void;
  onAddMedication?: () => void;
  onRemoveMedication?: (index: number) => void;
  onUpdateMedication?: (index: number, field: keyof MedicationFormItem, value: string) => void;
  medName?: string;
  quantity?: string;
  dosage?: string;
  frequency?: string;
  scheduleTimes?: string;
  instructions?: string;
  onChangeMedName?: (val: string) => void;
  onChangeQuantity?: (val: string) => void;
  onChangeDosage?: (val: string) => void;
  onChangeFrequency?: (val: string) => void;
  onChangeScheduleTimes?: (val: string) => void;
  onChangeInstructions?: (val: string) => void;
  enableSpeaker: boolean;
  onToggleEnableSpeaker: (val: boolean) => void;
  isSubmitting: boolean;
  onSave: () => void;
  onClose: () => void;
  isDarkMode: boolean;
  colors: any;
  patientName?: string;
  customTitle?: string;
  customSubmitText?: string;
}

export interface ScheduleTimesSelectorProps {
  value?: string;
  onChange: (val: string) => void;
  isDarkMode: boolean;
  colors: any;
  label?: string;
}

const TIME_PRESETS = [
  { label: 'Sáng', time: '08:00', icon: 'sunny-outline' },
  { label: 'Trưa', time: '12:00', icon: 'partly-sunny-outline' },
  { label: 'Chiều', time: '17:30', icon: 'cloud-outline' },
  { label: 'Tối', time: '20:00', icon: 'moon-outline' },
];

export const ScheduleTimesSelector: React.FC<ScheduleTimesSelectorProps> = ({
  value = '',
  onChange,
  isDarkMode,
  colors,
  label = 'Giờ uống thuốc',
}) => {
  const [customInput, setCustomInput] = useState('09:00');
  const [showCustomInput, setShowCustomInput] = useState(false);

  const selectedTimes: string[] = useMemo(
    () => (value ? value.split(',').map((t) => t.trim()).filter(Boolean) : []),
    [value]
  );

  const togglePreset = (timeStr: string) => {
    const next = selectedTimes.includes(timeStr)
      ? selectedTimes.filter((t) => t !== timeStr)
      : [...selectedTimes, timeStr].sort();
    onChange(next.join(', '));
  };

  const removeTime = (timeStr: string) => onChange(selectedTimes.filter((t) => t !== timeStr).join(', '));

  const parseHourMin = (t: string) => {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(t.trim());
    if (!m) return { h: 9, m: 0 };
    return { h: Math.min(23, Math.max(0, Number(m[1]))), m: Math.min(59, Math.max(0, Number(m[2]))) };
  };

  const formatHM = (h: number, m: number) => `${String((h + 24) % 24).padStart(2, '0')}:${String((m + 60) % 60).padStart(2, '0')}`;

  const addCustomTime = () => {
    const match = /^(\d{1,2}):(\d{1,2})$/.exec(customInput.trim());
    if (!match) return;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h > 23 || m > 59) return;
    const formatted = formatHM(h, m);
    if (!selectedTimes.includes(formatted)) onChange([...selectedTimes, formatted].sort().join(', '));
    setShowCustomInput(false);
  };

  return (
    <View style={{ marginVertical: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <Text style={styles.subFieldLabel}>{label}</Text>
        {selectedTimes.length > 0 && (
          <Text style={{ fontSize: 11, color: '#0284C7', fontWeight: '700' }}>Đã chọn {selectedTimes.length} cữ</Text>
        )}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        {TIME_PRESETS.map((p) => {
          const isSelected = selectedTimes.includes(p.time);
          return (
            <TouchableOpacity
              key={p.time}
              style={[
                styles.timePresetChip,
                {
                  backgroundColor: isSelected ? (isDarkMode ? '#0369A1' : '#0284C7') : isDarkMode ? '#1E293B' : '#F1F5F9',
                  borderColor: isSelected ? '#0284C7' : isDarkMode ? '#334155' : '#CBD5E1',
                },
              ]}
              onPress={() => togglePreset(p.time)}
              activeOpacity={0.7}
            >
              <Ionicons
                name={p.icon as any}
                size={13}
                color={isSelected ? '#FFFFFF' : isDarkMode ? '#94A3B8' : '#64748B'}
                style={{ marginRight: 4 }}
              />
              <Text style={[styles.timePresetChipText, { color: isSelected ? '#FFFFFF' : isDarkMode ? '#E2E8F0' : '#334155' }]}>
                {p.label} {p.time}
              </Text>
            </TouchableOpacity>
          );
        })}

        <TouchableOpacity
          style={[
            styles.timePresetChip,
            { backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderColor: '#0284C7', borderStyle: 'dashed' },
          ]}
          onPress={() => {
            if (!showCustomInput) setCustomInput('09:00');
            setShowCustomInput(!showCustomInput);
          }}
          activeOpacity={0.7}
        >
          <Ionicons name="time-outline" size={14} color="#0284C7" style={{ marginRight: 4 }} />
          <Text style={[styles.timePresetChipText, { color: '#0284C7', fontWeight: '700' }]}>Giờ khác</Text>
        </TouchableOpacity>
      </View>

      {showCustomInput && (
        <View
          style={{
            borderWidth: 1,
            borderColor: '#BAE6FD',
            backgroundColor: isDarkMode ? '#0F172A' : '#F0F9FF',
            borderRadius: 10,
            padding: 10,
            marginBottom: 8,
            gap: 8,
          }}
        >
          {Platform.OS === 'web' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {React.createElement('input', {
                type: 'time',
                value: customInput,
                onChange: (e: any) => setCustomInput(e.target.value || '09:00'),
                style: {
                  flex: 1,
                  minWidth: 110,
                  height: 38,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: `1px solid ${isDarkMode ? '#334155' : '#CBD5E1'}`,
                  backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                  color: isDarkMode ? '#F8FAFC' : '#0F172A',
                  fontSize: 13,
                  fontWeight: 600,
                },
              })}
              <TouchableOpacity
                style={{ backgroundColor: '#0284C7', paddingHorizontal: 14, height: 38, justifyContent: 'center', borderRadius: 8 }}
                onPress={addCustomTime}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Thêm giờ</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ paddingHorizontal: 10, height: 38, justifyContent: 'center', borderRadius: 8 }}
                onPress={() => setShowCustomInput(false)}
              >
                <Text style={{ color: '#64748B', fontSize: 12.5, fontWeight: '600' }}>Hủy</Text>
              </TouchableOpacity>
            </View>
          ) : (
            (() => {
              const { h, m } = parseHourMin(customInput);
              return (
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <TouchableOpacity
                        style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                        onPress={() => setCustomInput(formatHM(h - 1, m))}
                      >
                        <Text style={{ fontWeight: '700', color: colors.textPrimary }}>−</Text>
                      </TouchableOpacity>
                      <Text style={{ fontSize: 15, fontWeight: '800', minWidth: 26, textAlign: 'center', color: colors.textPrimary }}>
                        {String(h).padStart(2, '0')}
                      </Text>
                      <TouchableOpacity
                        style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                        onPress={() => setCustomInput(formatHM(h + 1, m))}
                      >
                        <Text style={{ fontWeight: '700', color: colors.textPrimary }}>+</Text>
                      </TouchableOpacity>
                      <Text style={{ fontSize: 16, fontWeight: '800', color: '#0284C7' }}>:</Text>
                      <TouchableOpacity
                        style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                        onPress={() => setCustomInput(formatHM(h, m - 5))}
                      >
                        <Text style={{ fontWeight: '700', color: colors.textPrimary }}>−</Text>
                      </TouchableOpacity>
                      <Text style={{ fontSize: 15, fontWeight: '800', minWidth: 26, textAlign: 'center', color: colors.textPrimary }}>
                        {String(m).padStart(2, '0')}
                      </Text>
                      <TouchableOpacity
                        style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                        onPress={() => setCustomInput(formatHM(h, m + 5))}
                      >
                        <Text style={{ fontWeight: '700', color: colors.textPrimary }}>+</Text>
                      </TouchableOpacity>
                    </View>
                    <TouchableOpacity
                      style={{ backgroundColor: '#0284C7', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                      onPress={addCustomTime}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Thêm</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })()
          )}
        </View>
      )}

      {selectedTimes.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
          {selectedTimes.map((t) => (
            <View
              key={t}
              style={[styles.selectedTimeBadge, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF', borderColor: '#38BDF8' }]}
            >
              <Ionicons name="alarm-outline" size={13} color="#0284C7" style={{ marginRight: 4 }} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0284C7', marginRight: 4 }}>{t}</Text>
              <TouchableOpacity onPress={() => removeTime(t)} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                <Ionicons name="close-circle" size={14} color="#EF4444" />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : (
        <Text style={{ fontSize: 11, color: '#94A3B8', fontStyle: 'italic' }}>
          * Chọn các cữ uống thuốc ở trên hoặc nhấn "+ Giờ khác"
        </Text>
      )}
    </View>
  );
};

export const PrescriptionFormModal: React.FC<PrescriptionFormModalProps> = ({
  visible,
  isEditing,
  diagnosis = '',
  generalNotes = '',
  durationDays = '5',
  medications = [],
  onChangeDiagnosis,
  onChangeGeneralNotes,
  onChangeDurationDays,
  onAddMedication,
  onRemoveMedication,
  onUpdateMedication,
  medName = '',
  quantity = '',
  dosage = '',
  frequency = '',
  scheduleTimes = '',
  instructions = '',
  onChangeMedName,
  onChangeQuantity,
  onChangeDosage,
  onChangeFrequency,
  onChangeScheduleTimes,
  onChangeInstructions,
  enableSpeaker,
  onToggleEnableSpeaker,
  isSubmitting,
  onSave,
  onClose,
  isDarkMode,
  colors,
  patientName,
  customTitle,
  customSubmitText,
}) => {
  const cardBg = isDarkMode ? '#0F172A' : '#F8FAFC';
  const borderCol = isDarkMode ? '#334155' : '#E2E8F0';

  return (
    <BaseModal
      visible={visible}
      title={customTitle || (isEditing ? 'Sửa Đơn Thuốc' : 'Kê Đơn Thuốc Mới')}
      onClose={onClose}
      isDarkMode={isDarkMode}
      colors={colors}
    >
      <ScrollView
        style={{ maxHeight: 500 }}
        contentContainerStyle={{ paddingBottom: 12 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {patientName ? (
          <>
            <Text style={styles.fieldLabel}>Bệnh nhân tiếp nhận</Text>
            <View style={[styles.patientSelector, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' }]}>
              <Text style={[styles.patientSelectorText, { color: colors.textPrimary }]}>👤 {patientName}</Text>
            </View>
          </>
        ) : null}

        {isEditing ? (
          <View style={{ marginTop: 4 }}>
            <LabeledField label="Tên thuốc (*)" value={medName} onChangeText={onChangeMedName} placeholder="VD: Amlodipine 5mg..." colors={colors} />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <ComboField label="Số lượng & Đơn vị (*)" value={quantity} options={QUANTITY_OPTIONS} onChangeText={onChangeQuantity} placeholder="VD: 30 viên" isDarkMode={isDarkMode} colors={colors} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <ComboField label="Liều dùng (*)" value={dosage} options={DOSAGE_OPTIONS} onChangeText={onChangeDosage} placeholder="VD: 1 viên/lần" isDarkMode={isDarkMode} colors={colors} />
              </View>
            </View>
            <View style={{ marginTop: 4 }}>
              <ComboField label="Tần suất" value={frequency} options={FREQUENCY_OPTIONS} onChangeText={onChangeFrequency} placeholder="VD: Hàng ngày" isDarkMode={isDarkMode} colors={colors} />
            </View>
            <ScheduleTimesSelector label="Giờ uống thuốc" value={scheduleTimes} onChange={onChangeScheduleTimes || (() => {})} isDarkMode={isDarkMode} colors={colors} />
            <LabeledField label="Dặn dò cách uống" value={instructions} onChangeText={onChangeInstructions} placeholder="VD: Uống sau ăn 15 phút..." colors={colors} />
          </View>
        ) : (
          <View style={{ marginTop: 4 }}>
            <LabeledField
              label="Chẩn đoán của Bác sĩ / Tên đơn thuốc (*)"
              value={diagnosis}
              onChangeText={onChangeDiagnosis}
              placeholder="VD: Viêm mũi họng cấp, Tăng huyết áp..."
              colors={colors}
            />
            <View style={{ marginBottom: 6 }}>
              <ComboField
                label="Thời gian sử dụng (Số ngày)"
                value={durationDays}
                options={['3', '5', '7', '10', '14', '30']}
                onChangeText={onChangeDurationDays}
                placeholder="VD: 5"
                isDarkMode={isDarkMode}
                colors={colors}
              />
              {(() => {
                const days = Math.max(1, parseInt(durationDays || '5', 10) || 5);
                const start = new Date();
                const end = new Date(start.getTime() + (days - 1) * 86400_000);
                return (
                  <Text style={{ fontSize: 11.5, color: '#0284C7', fontWeight: '600', marginTop: 2 }}>
                    📅 Từ {formatShortDate(start.toISOString())} → Kết thúc {formatShortDate(end.toISOString())} ({days} ngày)
                  </Text>
                );
              })()}
            </View>
            <LabeledField
              label="Lời dặn dò chung của Bác sĩ"
              value={generalNotes}
              onChangeText={onChangeGeneralNotes}
              placeholder="VD: Ăn nhạt, uống nhiều nước, tập thể dục nhẹ nhàng..."
              colors={colors}
            />

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, marginBottom: 6 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: colors.textPrimary }}>
                Danh mục thuốc kê đơn ({medications.length})
              </Text>
            </View>

            {medications.map((item, idx) => (
              <View key={idx} style={[styles.medItemCard, { backgroundColor: cardBg, borderColor: borderCol }]}>
                <View style={styles.medItemHeader}>
                  <View style={[styles.medIndexBadge, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' }]}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#0284C7' }}>Thuốc #{idx + 1}</Text>
                  </View>
                  {medications.length > 1 && onRemoveMedication ? (
                    <TouchableOpacity onPress={() => onRemoveMedication(idx)} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                      <Ionicons name="trash-outline" size={17} color="#EF4444" />
                    </TouchableOpacity>
                  ) : null}
                </View>

                <LabeledField
                  small
                  label="Tên thuốc (*)"
                  value={item.medication_name}
                  onChangeText={(val) => onUpdateMedication?.(idx, 'medication_name', val)}
                  placeholder="VD: Amlodipine 5mg"
                  colors={colors}
                />

                <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                  <View style={{ flex: 0.8, minWidth: 0 }}>
                    <ComboField
                      small
                      label="Đơn vị (*)"
                      value={extractUnitFromText(item.quantity || item.dosage)}
                      options={PRESCRIPTION_UNITS}
                      onChangeText={(newUnit) => {
                        const baseDose = item.dosage.replace(/(viên|gói|tuýp|ống|ml|chai|vỉ|hộp|giọt)/gi, '').trim() || '1';
                        const cleanDose = baseDose.includes('/lần')
                          ? baseDose.replace('/lần', `${newUnit}/lần`).replace(/\s+/g, ' ').trim()
                          : `${baseDose} ${newUnit}/lần`;
                        onUpdateMedication?.(idx, 'dosage', cleanDose);
                        onUpdateMedication?.(
                          idx,
                          'quantity',
                          calculateTotalQuantity(durationDays, item.schedule_times, cleanDose, newUnit)
                        );
                      }}
                      placeholder="viên, gói..."
                      isDarkMode={isDarkMode}
                      colors={colors}
                    />
                  </View>
                  <View style={{ flex: 1.2, minWidth: 0 }}>
                    <ComboField
                      small
                      label="Liều mỗi buổi (*)"
                      value={item.dosage}
                      options={DOSAGE_OPTIONS}
                      onChangeText={(val) => onUpdateMedication?.(idx, 'dosage', val)}
                      placeholder="VD: 1 viên/lần"
                      isDarkMode={isDarkMode}
                      colors={colors}
                    />
                  </View>
                </View>

                <View style={{ marginTop: 6 }}>
                  <ComboField
                    small
                    label="Tổng số lượng (*)"
                    value={item.quantity}
                    options={QUANTITY_OPTIONS}
                    onChangeText={(val) => onUpdateMedication?.(idx, 'quantity', val)}
                    placeholder="VD: 15 viên"
                    isDarkMode={isDarkMode}
                    colors={colors}
                  />
                  {(() => {
                    const days = Math.max(1, parseInt(durationDays || '5', 10) || 5);
                    const sessions = Math.max(1, item.schedule_times.split(',').filter((t) => t.trim()).length);
                    const unit = extractUnitFromText(item.quantity || item.dosage);
                    const autoQty = calculateTotalQuantity(days, item.schedule_times, item.dosage, unit);
                    const isMismatch = item.quantity.trim() && item.quantity.trim().toLowerCase() !== autoQty.toLowerCase();
                    return (
                      <View style={{ marginTop: 2 }}>
                        <Text style={{ fontSize: 10.5, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                          Tự tính: {days} ngày × {sessions} buổi/ngày × {item.dosage || '1 viên/lần'} ={' '}
                          <Text style={{ fontWeight: '700', color: '#0284C7' }}>{autoQty}</Text>
                        </Text>
                        {isMismatch ? (
                          <Text style={{ fontSize: 10.5, color: '#D97706', fontWeight: '600', marginTop: 1 }}>
                            ⚠️ Số nhập tay ({item.quantity}) khác với số tự tính ({autoQty})
                          </Text>
                        ) : null}
                      </View>
                    );
                  })()}
                </View>

                <View style={{ marginTop: 6 }}>
                  <ComboField
                    small
                    label="Tần suất"
                    value={item.frequency}
                    options={FREQUENCY_OPTIONS}
                    onChangeText={(val) => onUpdateMedication?.(idx, 'frequency', val)}
                    placeholder="VD: Hàng ngày"
                    isDarkMode={isDarkMode}
                    colors={colors}
                  />
                </View>

                <ScheduleTimesSelector
                  label="Giờ uống thuốc"
                  value={item.schedule_times}
                  onChange={(val) => onUpdateMedication?.(idx, 'schedule_times', val)}
                  isDarkMode={isDarkMode}
                  colors={colors}
                />

                <View style={{ marginTop: 6 }}>
                  <LabeledField
                    small
                    label="Dặn dò cách uống"
                    value={item.instructions}
                    onChangeText={(val) => onUpdateMedication?.(idx, 'instructions', val)}
                    placeholder="VD: Uống sau ăn no 15 phút..."
                    colors={colors}
                  />
                </View>
              </View>
            ))}

            {onAddMedication && (
              <TouchableOpacity
                style={[styles.btnAddMedRow, { backgroundColor: isDarkMode ? '#1E293B' : '#EFF6FF', borderColor: '#0284C7' }]}
                onPress={onAddMedication}
                activeOpacity={0.8}
              >
                <Ionicons name="add-circle" size={17} color="#0284C7" style={{ marginRight: 6 }} />
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#0284C7' }}>Thêm loại thuốc vào đơn</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        <View style={styles.switchRow}>
          <View style={{ flex: 1, marginRight: 8 }}>
            <Text style={[styles.switchTitle, { color: colors.textPrimary }]}>Nhắc nhở qua Loa Hub AI</Text>
            <Text style={styles.switchSub}>Tự động phát lời nhắc uống thuốc cho bệnh nhân</Text>
          </View>
          <Switch
            value={enableSpeaker}
            onValueChange={onToggleEnableSpeaker}
            trackColor={{ false: isDarkMode ? '#334155' : '#CBD5E1', true: '#2563EB' }}
            thumbColor="#FFFFFF"
            {...({ activeThumbColor: '#FFFFFF', activeTrackColor: '#2563EB' } as any)}
          />
        </View>

        <SubmitBtn
          title={
            customSubmitText ||
            (isEditing ? 'Cập Nhật Thuốc' : `Lưu Đơn Thuốc (${medications.length > 0 ? `${medications.length} loại` : ''})`)
          }
          onPress={onSave}
          loading={isSubmitting}
        />
      </ScrollView>
    </BaseModal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 16 },
  modalBox: { borderRadius: 14, padding: 18, maxHeight: '90%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { fontSize: 16, fontWeight: '800' },
  fieldLabel: { fontSize: 11.5, fontWeight: '700', color: '#64748B', marginTop: 8, marginBottom: 4 },
  inputField: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  patientSelector: { padding: 10, borderRadius: 8, marginBottom: 4 },
  patientSelectorText: { fontSize: 13, fontWeight: '600' },
  switchRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 10, paddingVertical: 6 },
  switchTitle: { fontSize: 12.5, fontWeight: '700' },
  switchSub: { fontSize: 10.5, color: '#64748B' },
  severityPickerRow: { flexDirection: 'row', gap: 6, marginTop: 4 },
  severityOptionBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 6, borderWidth: 1 },
  severityOptionText: { fontSize: 11, fontWeight: '700' },
  modalSubmitBtn: { backgroundColor: '#2563EB', paddingVertical: 10, borderRadius: 8, alignItems: 'center', marginTop: 14 },
  modalSubmitBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  medItemCard: { borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 10 },
  medItemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  medIndexBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  subFieldLabel: { fontSize: 11, fontWeight: '600', color: '#64748B', marginBottom: 3 },
  inputFieldSmall: { borderWidth: 1, borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6, fontSize: 12.5 },
  btnAddMedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1.2,
    marginTop: 4,
    marginBottom: 6,
  },
  timePresetChip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7, borderWidth: 1 },
  timePresetChipText: { fontSize: 12, fontWeight: '600' },
  selectedTimeBadge: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1 },
  comboSheet: { borderRadius: 14, borderWidth: 1, padding: 14, maxHeight: '70%' },
  comboOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: 8 },
  miniTimeBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
