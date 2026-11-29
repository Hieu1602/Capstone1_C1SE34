// PatientDetailModals.tsx
// Tập hợp các Modal nghiệp vụ cho màn hình Chi tiết Bệnh nhân

import React from 'react';
import { View, Text, TouchableOpacity, Switch, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MedicationFormItem } from './types';
import { patientDetailModalStyles as styles } from './PatientDetailModals.styles';
import {
  BaseModal,
  SubmitBtn,
  LabeledField,
  ComboField,
  QUANTITY_OPTIONS,
  DOSAGE_OPTIONS,
  FREQUENCY_OPTIONS,
} from './PrescriptionFormFields';
import { ScheduleTimesSelector } from './ScheduleTimesSelector';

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
export { ScheduleTimesSelector } from './ScheduleTimesSelector';
export type { ScheduleTimesSelectorProps } from './ScheduleTimesSelector';

// =============================================================
// MODAL KÊ ĐƠN THUỐC / SỬA ĐƠN THUỐC
// =============================================================
export interface PrescriptionFormModalProps {
  visible: boolean;
  isEditing: boolean;
  diagnosis?: string;
  generalNotes?: string;
  medications?: MedicationFormItem[];
  onChangeDiagnosis?: (val: string) => void;
  onChangeGeneralNotes?: (val: string) => void;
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

export const PrescriptionFormModal: React.FC<PrescriptionFormModalProps> = ({
  visible,
  isEditing,
  diagnosis = '',
  generalNotes = '',
  medications = [],
  onChangeDiagnosis,
  onChangeGeneralNotes,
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
              label="Chẩn đoán / Tên đợt khám"
              value={diagnosis}
              onChangeText={onChangeDiagnosis}
              placeholder="VD: Đơn thuốc điều trị Tăng huyết áp & Tim mạch..."
              colors={colors}
            />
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
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <ComboField
                      small
                      label="Số lượng (*)"
                      value={item.quantity}
                      options={QUANTITY_OPTIONS}
                      onChangeText={(val) => onUpdateMedication?.(idx, 'quantity', val)}
                      placeholder="VD: 30 viên"
                      isDarkMode={isDarkMode}
                      colors={colors}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <ComboField
                      small
                      label="Liều dùng (*)"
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
