/**
 * TỔNG QUAN FILE: IncidentConfirmModal.tsx (features/alerts/components)
 * - Vai trò: Modal xác nhận hai chiều cho sự cố khẩn cấp: đánh dấu người cao tuổi đã an toàn (ACK) hoặc kích hoạt mở lại cảnh báo còi hú (REOPEN).
 * - Nơi sử dụng: Màn hình Chi tiết sự cố (`IncidentDetailScreen.tsx`).
 * - Luồng dữ liệu: Nhận trạng thái `confirmModal` (`'ACK' | 'REOPEN' | null`) -> đổi icon/nội dung cảnh báo tương ứng -> gọi `onClose()` rồi kích hoạt `onConfirmAck` hoặc `onConfirmReopen`.
 */
import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Modal, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/** Props đầu vào cho modal xác nhận xử lý hoặc mở lại cảnh báo khẩn cấp. */
interface IncidentConfirmModalProps {
  /** Chế độ xác nhận hiện tại (`'ACK'` xác nhận an toàn, `'REOPEN'` mở lại báo động, hoặc `null` khi đóng). */
  confirmModal: 'ACK' | 'REOPEN' | null;
  /** Cờ bật/tắt bảng màu giao diện tối. */
  isDarkMode: boolean;
  /** Callback đóng hộp thoại. */
  onClose: () => void;
  /** Callback thực thi xác nhận người cao tuổi đã an toàn. */
  onConfirmAck: () => void;
  /** Callback thực thi kích hoạt lại trạng thái báo động khẩn cấp. */
  onConfirmReopen: () => void;
}

/**
 * Modal xác nhận đánh dấu an toàn (tắt còi) hoặc mở lại trạng thái báo động khẩn cấp của sự cố.
 */
export const IncidentConfirmModal: React.FC<IncidentConfirmModalProps> = ({
  confirmModal,
  isDarkMode,
  onClose,
  onConfirmAck,
  onConfirmReopen,
}) => {
  const isReopen = confirmModal === 'REOPEN';

  return (
    <Modal transparent visible={confirmModal !== null} animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalOverlay} onPress={onClose}>
        <Pressable
          style={[styles.modalCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
          onPress={() => {}}
        >
          <View
            style={[
              styles.modalIconWrap,
              {
                backgroundColor: isReopen
                  ? isDarkMode ? '#7C2D1240' : '#FFF7ED'
                  : isDarkMode ? '#064E3B40' : '#ECFDF5',
              },
            ]}
          >
            <Ionicons
              name={isReopen ? 'warning' : 'shield-checkmark'}
              size={30}
              color={isReopen ? '#EA580C' : '#16A34A'}
            />
          </View>

          <Text style={[styles.modalTitle, { color: isDarkMode ? '#F8FAFC' : '#0F172A' }]}>
            {isReopen ? 'Mở lại cảnh báo khẩn cấp?' : 'Xác nhận an toàn?'}
          </Text>

          <Text style={[styles.modalBody, { color: isDarkMode ? '#94A3B8' : '#475569' }]}>
            {isReopen
              ? 'Hệ thống sẽ kích hoạt lại còi báo động tại nhà và gửi thông báo ứng cứu cho gia đình.'
              : 'Xác nhận người cao tuổi đã an toàn, tắt còi báo động và lưu trạng thái xử lý.'}
          </Text>

          <View style={styles.modalActions}>
            <TouchableOpacity
              style={[styles.modalCancelBtn, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }]}
              onPress={onClose}
              activeOpacity={0.8}
            >
              <Text style={[styles.modalCancelText, { color: isDarkMode ? '#E2E8F0' : '#475569' }]}>Hủy</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.modalConfirmBtn, { backgroundColor: isReopen ? '#DC2626' : '#16A34A' }]}
              onPress={() => {
                // Đóng modal trước khi thực thi callback xác nhận tương ứng
                onClose();
                if (isReopen) onConfirmReopen();
                else if (confirmModal === 'ACK') onConfirmAck();
              }}
              activeOpacity={0.8}
            >
              <Text style={styles.modalConfirmText}>
                {isReopen ? 'Xác nhận mở lại' : 'Xác nhận an toàn'}
              </Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'center', alignItems: 'center', padding: 24 },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 10,
  },
  modalIconWrap: { width: 60, height: 60, borderRadius: 30, justifyContent: 'center', alignItems: 'center', marginBottom: 16 },
  modalTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center', marginBottom: 8 },
  modalBody: { fontSize: 14, lineHeight: 20, textAlign: 'center', marginBottom: 22 },
  modalActions: { flexDirection: 'row', gap: 12, width: '100%' },
  modalCancelBtn: { flex: 1, paddingVertical: 13, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  modalCancelText: { fontSize: 15, fontWeight: '600' },
  modalConfirmBtn: { flex: 1.2, paddingVertical: 13, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  modalConfirmText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
