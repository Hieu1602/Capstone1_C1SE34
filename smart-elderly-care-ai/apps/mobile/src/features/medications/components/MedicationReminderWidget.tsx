/**
 * ============================================================================
 * TỔNG QUAN FILE: MedicationReminderWidget.tsx (apps/mobile/src/features/medications/components/MedicationReminderWidget.tsx)
 * ============================================================================
 * - TÁC GIẢ: Phan Nguyễn Giáng My
 * - Vai trò: Widget tóm tắt cữ uống thuốc kế tiếp trong ngày ngay trên màn hình Trang chủ,
 *   tích hợp nút phát lại lời nhắc giọng nói qua Loa Edge Hub và hộp thoại xác nhận đã uống nhanh.
 * - Ai gọi / Nơi sử dụng:
 *   Được render bên trong `HomeScreen.tsx` khi có `nextMedication?.name`; đồng bộ trạng thái
 *   hoàn thành cữ thuốc 2 chiều với `usePatientStore`, màn hình Thông báo và `MedicationReminderScreen`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Nếu `nextMedication` rỗng hoặc thiếu `name` thì trả về `null` (ẩn widget).
 *   2. Chạm toàn bộ thẻ sẽ điều hướng sang màn hình chi tiết `MedicationReminder`.
 *   3. Bấm nút `Phát lại` gọi `e?.stopPropagation?.()` để không nhảy trang, sau đó bật trạng thái
 *      đang phát và thông báo lời nhắc mẫu từ Loa Hub.
 *   4. Bấm `Xác nhận đã uống`: nếu đã uống (`isMedDone`) thì hiện thông báo giờ đã ghi nhận;
 *      nếu chưa uống thì mở Modal xác nhận nội bộ (`confirmModalVisible`), khi xác nhận sẽ ghi lại
 *      giờ hiện tại (`HH:MM`), cập nhật UI qua `setNextMedTaken` và gọi `onConfirmTaken`.
 * ============================================================================
 */

import React, { useState } from 'react';
import { View, StyleSheet, TouchableOpacity, Modal } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedAlert as Alert, LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Colors } from '../../../theme/colors';

/**
 * Props đầu vào cho component `MedicationReminderWidget`.
 */
interface MedicationReminderWidgetProps {
  /** Thông tin cữ thuốc gần nhất cần nhắc trong ngày (giờ, tên thuốc, liều lượng, giờ đã uống...). */
  nextMedication: {
    id?: string;
    time: string;
    name: string;
    dose?: string;
    purpose?: string;
    taken?: boolean;
    takenAt?: string;
    [key: string]: any;
  };
  /** Cờ cho biết cữ thuốc tiếp theo này đã được xác nhận uống xong hay chưa. */
  isMedDone: boolean;
  /** Callback tùy chọn cập nhật nhanh state cục bộ ở Trang chủ ngay khi xác nhận xong. */
  setNextMedTaken?: (val: boolean) => void;
  /** Callback báo lên component cha để lưu trạng thái đã uống vào store/backend kèm mã thuốc và giờ uống. */
  onConfirmTaken?: (medId: string, timeStr: string) => void;
  /** Cờ giao diện nền tối (`true`) hoặc nền sáng (`false`). */
  isDarkMode: boolean;
  /** Bảng màu theme truyền từ `HomeScreen`. */
  colors: any;
  /** Đối tượng điều hướng React Navigation dùng để mở màn hình `MedicationReminder`. */
  navigation: any;
}

/**
 * Widget nhắc nhở liều thuốc tiếp theo trên Trang chủ, kèm nút phát lại loa Hub và Modal xác nhận đã uống.
 *
 * @param props - Thông tin cữ thuốc tiếp theo, trạng thái hoàn thành, hàm callback xác nhận và navigation.
 * @returns Thẻ widget nhắc thuốc kèm Modal xác nhận, hoặc `null` nếu chưa có tên thuốc.
 */
export const MedicationReminderWidget: React.FC<MedicationReminderWidgetProps> = ({
  nextMedication,
  isMedDone,
  setNextMedTaken,
  onConfirmTaken,
  isDarkMode,
  colors,
  navigation,
}) => {
  // Trạng thái đóng/mở Modal xác nhận đã uống thuốc nhanh
  const [confirmModalVisible, setConfirmModalVisible] = useState(false);
  // Trạng thái đang phát lời nhắc giọng nói trên Loa Hub (tạm thời 400ms để đổi màu nút phản hồi)
  const [isPlayingSpeaker, setIsPlayingSpeaker] = useState(false);

  // Ẩn widget nhắc thuốc khi không có dữ liệu cữ thuốc kế tiếp hoặc thiếu tên thuốc
  if (!nextMedication || !nextMedication.name) {
    return null;
  }

  /**
   * Lấy thời gian hiện tại của thiết bị theo định dạng `HH:MM` (có đệm số 0 ở đầu).
   * @returns Chuỗi giờ:phút hiện tại, ví dụ `"08:05"`.
   */
  const getCurrentTimeHM = () => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  };

  /**
   * 1. Xử lý bấm nút "Phát lại" để phát lời nhắc uống thuốc qua Loa Hub.
   * Gọi `stopPropagation()` nhằm ngăn chạm lan sang thẻ cha (vốn điều hướng sang màn `MedicationReminder`).
   */
  const handleReplaySpeaker = (e?: any) => {
    e?.stopPropagation?.();
    setIsPlayingSpeaker(true);
    setTimeout(() => {
      setIsPlayingSpeaker(false);
      Alert.alert(
        'Loa Hub đã phát lời nhắc',
        `📢 "Đã đến giờ uống thuốc: ${nextMedication.name}. Cụ nhớ uống thuốc cùng một cốc nước ấm nhé!"`
      );
    }, 400);
  };

  /**
   * 2. Xử lý bấm nút hành động bên phải:
   * - Nếu đã hoàn thành (`isMedDone`): hiện thông báo thời điểm đã uống.
   * - Nếu chưa hoàn thành: mở Modal xác nhận ngắn gọn để tránh bấm nhầm.
   */
  const handlePressActionButton = (e?: any) => {
    e?.stopPropagation?.();
    // Hiển thị thông báo giờ đã uống nếu cữ thuốc hoàn thành, ngược lại mở modal xác nhận
    if (isMedDone) {
      Alert.alert(
        'Đã hoàn thành',
        `Cữ thuốc "${nextMedication.name}" đã được xác nhận hoàn thành ${nextMedication.takenAt ? `lúc ${nextMedication.takenAt}` : ''}.`
      );
    } else {
      setConfirmModalVisible(true);
    }
  };

  /**
   * 3. Xác nhận đã uống thuốc từ trong Modal:
   * Ghi nhận giờ hiện tại, đóng Modal, cập nhật UI và đồng bộ với store qua `onConfirmTaken`.
   */
  const handleConfirmTaken = () => {
    const timeStr = getCurrentTimeHM();
    setConfirmModalVisible(false);
    setNextMedTaken?.(true);
    onConfirmTaken?.(nextMedication.id || nextMedication.name, timeStr);
    Alert.alert(
      'Xác nhận thành công',
      `Đã ghi nhận uống thuốc "${nextMedication.name}" lúc ${timeStr}. Dữ liệu đã được đồng bộ toàn hệ thống.`
    );
  };

  return (
    /* Thẻ Widget tổng: chạm vào thẻ sẽ mở màn hình đầy đủ MedicationReminder */
    <TouchableOpacity
      style={[
        styles.reminderWidgetCard,
        isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
        isMedDone && styles.reminderWidgetCardDone,
      ]}
      activeOpacity={0.85}
      onPress={() => navigation.navigate('MedicationReminder')}
    >
      {/* Hàng trên: Tiêu đề widget bên trái + nút "Phát lại" loa và mũi tên điều hướng bên phải */}
      <View style={styles.reminderWidgetHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
          <View
            style={[
              styles.reminderIconCircle,
              { backgroundColor: isMedDone ? '#DCFCE7' : isDarkMode ? '#432005' : '#FFF7ED' },
            ]}
          >
            <Ionicons
              name={isMedDone ? 'checkmark-circle' : 'medical'}
              size={15}
              color={isMedDone ? '#10B981' : Colors.primary}
            />
          </View>
          <Text style={[styles.reminderWidgetTitle, isDarkMode && { color: colors.textPrimary }]} numberOfLines={1}>
            Lịch nhắc nhở tiếp theo
          </Text>
        </View>

        <View style={styles.reminderRightHeader}>
          <TouchableOpacity
            style={[styles.replaySpeakerBtn, isPlayingSpeaker && styles.replaySpeakerBtnActive]}
            onPress={handleReplaySpeaker}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons
              name={isPlayingSpeaker ? 'volume-high' : 'volume-medium'}
              size={13}
              color={isPlayingSpeaker ? '#FFFFFF' : '#0284C7'}
            />
            <Text style={[styles.replaySpeakerText, isPlayingSpeaker && { color: '#FFFFFF' }]}>
              {isPlayingSpeaker ? 'Đang phát...' : 'Phát lại'}
            </Text>
          </TouchableOpacity>
          <Ionicons name="chevron-forward" size={14} color={isDarkMode ? colors.textSecondary : '#94A3B8'} />
        </View>
      </View>

      {/* Hàng dưới: Khối giờ + Tên thuốc bên trái, Nút "Xác nhận đã uống" / "Đã hoàn thành" (hoặc "+ Thêm lịch") bên phải */}
      <View style={styles.reminderBottomRow}>
        {nextMedication?.name ? (
          <View style={styles.reminderContentRow}>
            <View style={[styles.reminderClockBox, isMedDone && { backgroundColor: '#DCFCE7' }]}>
              <Ionicons name="time" size={13} color={isMedDone ? '#15803D' : '#0EA5E9'} />
              <Text style={[styles.reminderClockText, isMedDone && { color: '#15803D' }]}>
                {nextMedication.time}
              </Text>
            </View>
            <Text
              style={[
                styles.reminderMedText,
                isDarkMode && { color: colors.textPrimary },
                isMedDone && styles.reminderMedTextDone,
              ]}
              numberOfLines={1}
            >
              {nextMedication.name}
            </Text>
          </View>
        ) : (
          <View style={styles.reminderContentRow}>
            <Text style={[styles.reminderMedText, { color: isDarkMode ? colors.textSecondary : '#94A3B8' }]}>
              Chưa có lịch uống thuốc trong ngày
            </Text>
          </View>
        )}

        {nextMedication?.name ? (
          <TouchableOpacity
            style={[
              styles.actionBtn,
              isMedDone ? styles.actionBtnDone : styles.actionBtnPending,
              isDarkMode && !isMedDone && { backgroundColor: '#1E293B', borderColor: '#FF6B00' },
            ]}
            onPress={handlePressActionButton}
            activeOpacity={0.75}
          >
            <Ionicons
              name={isMedDone ? 'checkmark-circle' : 'checkmark'}
              size={15}
              color={isMedDone ? '#10B981' : '#FFFFFF'}
            />
            <Text
              style={[
                styles.actionBtnText,
                { color: isMedDone ? '#10B981' : '#FFFFFF' },
              ]}
            >
              {isMedDone ? 'Đã hoàn thành' : 'Xác nhận đã uống'}
            </Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[
              styles.actionBtn,
              { backgroundColor: isDarkMode ? colors.card : '#F8FAFC', borderWidth: 1, borderColor: isDarkMode ? colors.border : '#E2E8F0' },
            ]}
            onPress={() => navigation.navigate('MedicationReminder')}
            activeOpacity={0.75}
          >
            <Ionicons name="add-circle-outline" size={15} color={Colors.primary} />
            <Text style={[styles.actionBtnText, { color: Colors.primary }]}>
              + Thêm lịch
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Modal hộp thoại xác nhận đã uống thuốc ngắn gọn: hiển thị tên thuốc, liều lượng và giờ ghi nhận */}
      <Modal
        visible={confirmModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setConfirmModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalContentCard, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.modalIconBox}>
              <Ionicons name="medkit" size={28} color="#FF6B00" />
            </View>

            <Text style={[styles.modalTitle, isDarkMode && { color: colors.textPrimary }]}>
              Xác nhận đã uống thuốc
            </Text>

            <Text style={[styles.modalSub, isDarkMode && { color: colors.textSecondary }]}>
              Bạn có chắc chắn muốn xác nhận cụ đã uống cữ thuốc này?
            </Text>

            {/* Khung tóm tắt tên thuốc, liều lượng (nếu có) và mốc giờ ghi nhận thực tế */}
            <View style={[styles.medInfoBox, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
              <View style={styles.medInfoRow}>
                <Ionicons name="medical" size={16} color="#FF6B00" style={{ marginRight: 6 }} />
                <Text style={[styles.medInfoName, isDarkMode && { color: colors.textPrimary }]} numberOfLines={2}>
                  {nextMedication.name}
                </Text>
              </View>
              {Boolean(nextMedication.dose) && (
                <Text style={[styles.medInfoDose, isDarkMode && { color: colors.textSecondary }]}>
                  Liều lượng: {nextMedication.dose}
                </Text>
              )}
              <View style={styles.recordTimeBadge}>
                <Ionicons name="time-outline" size={13} color="#0284C7" style={{ marginRight: 4 }} />
                <Text style={styles.recordTimeText}>
                  Thời gian ghi nhận: lúc {getCurrentTimeHM()} (Hôm nay)
                </Text>
              </View>
            </View>

            {/* Hàng 2 nút Hủy / Xác nhận trong Modal */}
            <View style={styles.modalActionRow}>
              <TouchableOpacity
                style={[styles.modalCancelBtn, isDarkMode && { borderColor: colors.border }]}
                onPress={() => setConfirmModalVisible(false)}
                activeOpacity={0.7}
              >
                <Text style={[styles.modalCancelText, isDarkMode && { color: colors.textSecondary }]}>Hủy</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalConfirmBtn}
                onPress={handleConfirmTaken}
                activeOpacity={0.8}
              >
                <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                <Text style={styles.modalConfirmText}>Xác nhận</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </TouchableOpacity>
  );
};

// Bảng style cho thẻ widget nhắc thuốc trên Trang chủ và Modal xác nhận
const styles = StyleSheet.create({
  // --- Nhóm style Thẻ Widget ---
  reminderWidgetCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginTop: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  reminderWidgetCardDone: {
    borderColor: '#86EFAC',
    backgroundColor: '#F0FDF4',
  },
  reminderBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  reminderWidgetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  reminderIconCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reminderWidgetTitle: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  reminderRightHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  replaySpeakerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#E0F2FE',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  replaySpeakerBtnActive: {
    backgroundColor: '#0284C7',
    borderColor: '#0284C7',
  },
  replaySpeakerText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0284C7',
  },
  reminderContentRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reminderClockBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  reminderClockText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#0284C7',
  },
  reminderMedText: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  reminderMedTextDone: {
    color: '#15803D',
    fontWeight: '700',
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  actionBtnPending: {
    backgroundColor: '#FF6B00',
    borderWidth: 1,
    borderColor: '#EA580C',
  },
  actionBtnDone: {
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#10B981',
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },

  // --- Nhóm style Modal xác nhận đã uống thuốc ---
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContentCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  modalIconBox: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#FFF7ED',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 6,
    textAlign: 'center',
  },
  modalSub: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    marginBottom: 16,
    lineHeight: 18,
  },
  medInfoBox: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 18,
  },
  medInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  medInfoName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
    flex: 1,
  },
  medInfoDose: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 8,
    marginLeft: 22,
  },
  recordTimeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  recordTimeText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#0284C7',
  },
  modalActionRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  modalCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#64748B',
  },
  modalConfirmBtn: {
    flex: 1.4,
    backgroundColor: '#FF6B00',
    paddingVertical: 12,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalConfirmText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});

export default MedicationReminderWidget;
