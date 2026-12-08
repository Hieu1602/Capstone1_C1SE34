// Modal hiển thị danh sách chi tiết từng loại thuốc trong một cữ uống kèm hướng dẫn sử dụng từ đơn thuốc
import React from 'react';
import { Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Colors } from '../../../theme/colors';
import type { DoseSlotGroup } from '../../doctor/utils/prescriptionUtils';

/**
 * Modal hiển thị chi tiết các thuốc trong một cữ uống và cho phép xác nhận đã uống.
 */
interface DoseSlotDetailModalProps {
  visible: boolean;
  slot: DoseSlotGroup<any> | null;
  doctorPrescriptions?: any[];
  isDarkMode?: boolean;
  colors?: any;
  onClose: () => void;
  onConfirmTaken?: (slot: DoseSlotGroup<any>) => void;
}

// Modal xem chi tiết cữ uống thuốc và xác nhận đã uống
export const DoseSlotDetailModal: React.FC<DoseSlotDetailModalProps> = ({
  visible,
  slot,
  doctorPrescriptions = [],
  isDarkMode = false,
  colors = {},
  onClose,
  onConfirmTaken,
}) => {
  // Trả về null khi chưa chọn cữ uống thuốc để tránh render modal trống hoặc lỗi đọc thuộc tính rỗng
  if (!slot) return null;

  // Tìm hướng dẫn sử dụng từ bản ghi thuốc hoặc đối chiếu đơn thuốc bác sĩ kê
  const findInstructions = (med: any): string | null => {
    if (med?.instructions && String(med.instructions).trim()) {
      return String(med.instructions).trim();
    }
    const rx = doctorPrescriptions.find(
      (r: any) =>
        String(r?.medication_name || '').trim().toLowerCase() ===
        String(med?.name || '').trim().toLowerCase()
    );
    if (rx?.instructions && String(rx.instructions).trim()) {
      return String(rx.instructions).trim();
    }
    return null;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View
          style={[
            styles.card,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}
        >
          <View style={[styles.header, isDarkMode && { borderBottomColor: '#334155' }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, isDarkMode && { color: colors.textPrimary || '#F8FAFC' }]}>
                Cữ {slot.sessionName} • {slot.time}
              </Text>
              <View style={styles.metaRow}>
                <View
                  style={[
                    styles.statusBadge,
                    { backgroundColor: slot.taken ? '#DCFCE7' : '#FEF3C7' },
                  ]}
                >
                  <Text style={[styles.statusText, { color: slot.taken ? '#15803D' : '#B45309' }]}>
                    {slot.taken ? `Đã uống${slot.takenAt ? ` lúc ${slot.takenAt}` : ''}` : 'Chưa uống'}
                  </Text>
                </View>
                <Text style={[styles.countText, isDarkMode && { color: '#94A3B8' }]}>
                  {slot.items.length} thuốc trong cữ
                </Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 340 }} contentContainerStyle={{ paddingTop: 10 }}>
            {slot.items.map((med: any, idx: number) => {
              const note = findInstructions(med);
              return (
                <View
                  key={med.id || idx}
                  style={[
                    styles.medRow,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}
                >
                  <View style={styles.medTop}>
                    <Text style={[styles.medName, isDarkMode && { color: colors.textPrimary || '#F8FAFC' }]}>
                      {idx + 1}. {med.name}
                    </Text>
                    <View style={styles.doseBadge}>
                      <Text style={styles.doseText}>{med.dose}</Text>
                    </View>
                  </View>
                  {med.purpose ? (
                    <Text style={[styles.medSub, isDarkMode && { color: '#94A3B8' }]}>
                      Điều trị: {med.purpose}
                    </Text>
                  ) : null}
                  {note ? (
                    <Text style={[styles.medNote, isDarkMode && { color: '#CBD5E1' }]}>
                      📝 Chú ý uống: {note}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.footer}>
            {!slot.taken && onConfirmTaken ? (
              <TouchableOpacity
                style={styles.confirmBtn}
                activeOpacity={0.85}
                onPress={() => {
                  onConfirmTaken(slot);
                  onClose();
                }}
              >
                <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                <Text style={styles.confirmBtnText}>Xác nhận đã uống cữ này</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[styles.closeFooterBtn, isDarkMode && { backgroundColor: '#334155' }]}
              onPress={onClose}
            >
              <Text style={[styles.closeFooterText, isDarkMode && { color: '#E2E8F0' }]}>Đóng</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 18,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 5,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  countText: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  closeBtn: {
    padding: 4,
  },
  medRow: {
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  medTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  medName: {
    fontSize: 13.5,
    fontWeight: '700',
    color: Colors.textPrimary,
    flex: 1,
  },
  doseBadge: {
    backgroundColor: '#EFF6FF',
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderWidth: 0.8,
    borderColor: '#38BDF8',
  },
  doseText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0284C7',
  },
  medSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 4,
  },
  medNote: {
    fontSize: 12,
    color: '#334155',
    marginTop: 4,
    lineHeight: 17,
  },
  footer: {
    marginTop: 10,
    gap: 8,
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#16A34A',
    borderRadius: 10,
    paddingVertical: 11,
  },
  confirmBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  closeFooterBtn: {
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  closeFooterText: {
    color: '#475569',
    fontSize: 13,
    fontWeight: '700',
  },
});
