/**
 * TỔNG QUAN FILE: PatientDetailModals.tsx (features/doctor/components)
 * - Vai trò: Tập hợp các modal thao tác nghiệp vụ của bác sĩ trên màn hình chi tiết bệnh nhân (ví dụ: form kê/sửa đơn thuốc).
 * - Nơi sử dụng: DoctorPatientDetailScreen và các màn hình quản lý điều trị phía bác sĩ.
 * - Luồng dữ liệu: Nhận trạng thái mở modal, dữ liệu form đơn thuốc và callback thay đổi từ màn hình cha -> người dùng chỉnh sửa thông tin thuốc/lịch uống -> nhấn Lưu để gọi `onSave`.
 */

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
import {
  PRESCRIPTION_UNITS,
  calculateTotalQuantity,
  extractUnitFromText,
  formatShortDate,
} from '../utils/prescriptionUtils';

// Re-export các modal chỉnh sửa hồ sơ y tế và bộ chọn giờ uống thuốc để màn hình chi tiết import tập trung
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
// Re-export các modal chỉnh sửa hồ sơ y tế và bộ chọn giờ uống thuốc để màn hình chi tiết import tập trung
export { ScheduleTimesSelector } from './ScheduleTimesSelector';
export type { ScheduleTimesSelectorProps } from './ScheduleTimesSelector';

/** Props đầu vào cho modal tạo mới hoặc chỉnh sửa đơn thuốc của bệnh nhân. */
export interface PrescriptionFormModalProps {
  /** Cờ bật/tắt hiển thị modal. */
  visible: boolean;
  /** Cờ phân biệt chế độ sửa đơn cũ (`true`) hay tạo đơn mới (`false`). */
  isEditing: boolean;
  /** Chẩn đoán bệnh lý chính cho đơn thuốc. */
  diagnosis?: string;
  /** Ghi chú chung của bác sĩ cho toàn đơn thuốc. */
  generalNotes?: string;
  /** Số ngày dùng thuốc dự kiến dạng chuỗi. */
  durationDays?: string;
  /** Danh sách các dòng thuốc trong form đa thuốc. */
  medications?: MedicationFormItem[];
  /** Callback cập nhật nội dung chẩn đoán. */
  onChangeDiagnosis?: (val: string) => void;
  /** Callback cập nhật ghi chú chung của đơn thuốc. */
  onChangeGeneralNotes?: (val: string) => void;
  /** Callback cập nhật số ngày dùng thuốc. */
  onChangeDurationDays?: (val: string) => void;
  /** Callback thêm một dòng thuốc mới vào đơn. */
  onAddMedication?: () => void;
  /** Callback xóa một dòng thuốc khỏi đơn theo vị trí `index`. */
  onRemoveMedication?: (index: number) => void;
  /** Callback cập nhật một trường cụ thể của dòng thuốc tại vị trí `index`. */
  onUpdateMedication?: (index: number, field: keyof MedicationFormItem, value: string) => void;
  /** Tên thuốc (dùng cho form đơn lẻ tương thích ngược). */
  medName?: string;
  /** Số lượng thuốc dạng chuỗi. */
  quantity?: string;
  /** Liều lượng dùng mỗi lần. */
  dosage?: string;
  /** Tần suất dùng thuốc trong ngày. */
  frequency?: string;
  /** Các khung giờ nhắc uống thuốc. */
  scheduleTimes?: string;
  /** Hướng dẫn sử dụng chi tiết cho từng thuốc. */
  instructions?: string;
  /** Callback đổi tên thuốc (form đơn lẻ). */
  onChangeMedName?: (val: string) => void;
  /** Callback đổi số lượng thuốc. */
  onChangeQuantity?: (val: string) => void;
  /** Callback đổi liều lượng. */
  onChangeDosage?: (val: string) => void;
  /** Callback đổi tần suất uống. */
  onChangeFrequency?: (val: string) => void;
  /** Callback đổi khung giờ nhắc uống thuốc. */
  onChangeScheduleTimes?: (val: string) => void;
  /** Callback đổi hướng dẫn sử dụng. */
  onChangeInstructions?: (val: string) => void;
  /** Cờ bật/tắt phát nhắc nhở uống thuốc qua loa thiết bị AI/camera. */
  enableSpeaker: boolean;
  /** Callback bật/tắt tùy chọn nhắc qua loa. */
  onToggleEnableSpeaker: (val: boolean) => void;
  /** Cờ báo form đang gửi API lưu đơn thuốc (khóa nút bấm chống double-submit). */
  isSubmitting: boolean;
  /** Callback xác nhận lưu đơn thuốc. */
  onSave: () => void;
  /** Callback đóng modal và hủy chỉnh sửa. */
  onClose: () => void;
  /** Bật/tắt chế độ giao diện tối. */
  isDarkMode: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors: any;
  /** Tên bệnh nhân hiển thị trên tiêu đề modal. */
  patientName?: string;
  /** Tiêu đề tùy biến ghi đè tiêu đề mặc định của modal. */
  customTitle?: string;
  /** Nhãn nút xác nhận tùy biến thay cho nút Lưu mặc định. */
  customSubmitText?: string;
}

/**
 * Hiển thị modal cho phép bác sĩ tạo mới hoặc cập nhật đơn thuốc kèm chẩn đoán, danh sách thuốc và tùy chọn nhắc loa.
 */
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
  // Dùng chung cho hai chế độ: sửa 1 thuốc có sẵn (isEditing=true) hoặc kê đơn nhiều thuốc (isEditing=false)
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
          /* Chế độ sửa một loại thuốc đơn lẻ trong toa đã kê */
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
          /* Chế độ kê đơn mới nhiều loại thuốc: chẩn đoán, số ngày dùng, dặn dò và danh sách thuốc */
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
                      // Khi đổi đơn vị (viên, gói, ml...), tự cập nhật lại đơn vị trong liều dùng và tính lại tổng số lượng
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

                  {/* Công tắc bật/tắt tự động phát giọng nói nhắc uống thuốc qua loa Edge Hub AI */}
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
