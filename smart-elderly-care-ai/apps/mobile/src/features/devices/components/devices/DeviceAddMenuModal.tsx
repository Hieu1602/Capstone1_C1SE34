/**
 * TỔNG QUAN FILE: DeviceAddMenuModal.tsx (features/devices/components/devices)
 * - Vai trò: Menu nổi (popover menu) hiển thị 3 tùy chọn nhanh khi bấm dấu cộng (+): Thêm thiết bị thủ công, Quét mã vạch camera và Tạo/quản lý nhóm.
 * - Nơi sử dụng: Màn hình Quản lý thiết bị (`DevicesScreen.tsx`).
 * - Luồng dữ liệu: Nhận trạng thái `visible` -> chạm ra ngoài gọi `onClose` -> chọn mục tương ứng đẩy sang `onSelectManual`, `onSelectQr` hoặc `onSelectGroup`.
 */
import React from 'react';
import { View, StyleSheet, TouchableOpacity, TouchableWithoutFeedback } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../../theme/colors';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';

/** Props đầu vào cho trình đơn nổi chọn cách thêm thiết bị hoặc tạo nhóm mới. */
interface DeviceAddMenuModalProps {
  /** Cờ bật/tắt hiển thị menu nổi. */
  visible: boolean;
  /** Callback đóng menu nổi khi chạm ra ngoài. */
  onClose: () => void;
  /** Callback mở luồng thêm thiết bị thủ công (Camera Wi-Fi, BLE, IoT Hub). */
  onSelectManual: () => void;
  /** Callback mở trình quét mã vạch / QR ở đáy camera. */
  onSelectQr: () => void;
  /** Callback mở luồng tạo nhóm thiết bị/phòng mới. */
  onSelectGroup: () => void;
  /** Cờ bật/tắt bảng màu giao diện tối. */
  isDarkMode?: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors?: any;
}

/**
 * Trình đơn nổi chọn thêm thiết bị thủ công, quét mã vạch camera hoặc quản lý nhóm phòng.
 */
export const DeviceAddMenuModal: React.FC<DeviceAddMenuModalProps> = ({
  visible,
  onClose,
  onSelectManual,
  onSelectQr,
  onSelectGroup,
  isDarkMode = false,
  colors = {},
}) => {
  // Không render lớp phủ menu tùy chọn thêm thiết bị khi trạng thái hiển thị đang tắt.
  if (!visible) return null;

  return (
    <TouchableWithoutFeedback onPress={onClose}>
      <View style={styles.menuOverlay}>
        <TouchableWithoutFeedback>
          <View
            style={[
              styles.floatingMenuCard,
              isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.menuHeaderIndicator}>
              <LocalizedText style={[styles.menuHeaderLabel, isDarkMode && { color: colors.textSecondary }]}>
                Tùy chọn thiết bị
              </LocalizedText>
            </View>

            {/* 1. Thêm thủ công */}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={onSelectManual}
              activeOpacity={0.7}
            >
              <View style={[styles.menuItemIconBox, { backgroundColor: '#FFF7ED' }]}>
                <Ionicons name="construct-outline" size={20} color="#EA580C" />
              </View>
              <View style={styles.menuItemContent}>
                <LocalizedText style={[styles.menuItemTitle, isDarkMode && { color: colors.textPrimary }]}>
                  Thêm thủ công
                </LocalizedText>
                <LocalizedText style={[styles.menuItemDesc, isDarkMode && { color: colors.textSecondary }]}>
                  Camera Wi-Fi, Đồng hồ BLE, IoT Hub
                </LocalizedText>
              </View>
              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
            </TouchableOpacity>

            <View style={[styles.menuDivider, isDarkMode && { backgroundColor: colors.border }]} />

            {/* 2. Quét mã vạch camera */}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={onSelectQr}
              activeOpacity={0.7}
            >
              <View style={[styles.menuItemIconBox, { backgroundColor: '#F0F9FF' }]}>
                <Ionicons name="barcode-outline" size={20} color="#0284C7" />
              </View>
              <View style={styles.menuItemContent}>
                <LocalizedText style={[styles.menuItemTitle, isDarkMode && { color: colors.textPrimary }]}>
                  Quét mã vạch camera
                </LocalizedText>
                <LocalizedText style={[styles.menuItemDesc, isDarkMode && { color: colors.textSecondary }]}>
                  Mã vạch S/N ở đáy camera
                </LocalizedText>
              </View>
              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
            </TouchableOpacity>

            <View style={[styles.menuDivider, isDarkMode && { backgroundColor: colors.border }]} />

            {/* 3. Nhóm */}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={onSelectGroup}
              activeOpacity={0.7}
            >
              <View style={[styles.menuItemIconBox, { backgroundColor: '#FFF7ED' }]}>
                <Ionicons name="layers-outline" size={20} color={Colors.primary} />
              </View>
              <View style={styles.menuItemContent}>
                <LocalizedText style={[styles.menuItemTitle, isDarkMode && { color: colors.textPrimary }]}>
                  Nhóm thiết bị
                </LocalizedText>
                <LocalizedText style={[styles.menuItemDesc, isDarkMode && { color: colors.textSecondary }]}>
                  Tạo & quản lý nhóm phòng, người đeo
                </LocalizedText>
              </View>
              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
            </TouchableOpacity>
          </View>
        </TouchableWithoutFeedback>
      </View>
    </TouchableWithoutFeedback>
  );
};

const styles = StyleSheet.create({
  menuOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    zIndex: 999,
  },
  floatingMenuCard: {
    position: 'absolute',
    top: 60,
    right: 16,
    width: 280,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 6,
    paddingHorizontal: 8,
    ...Shadows.lg,
  },
  menuHeaderIndicator: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  menuHeaderLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#94A3B8',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 12,
  },
  menuItemIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuItemContent: {
    flex: 1,
    marginLeft: 10,
  },
  menuItemTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  menuItemDesc: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
  },
  menuDivider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginHorizontal: 8,
  },
});
