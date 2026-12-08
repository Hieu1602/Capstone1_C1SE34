/**
 * TỔNG QUAN FILE: DeviceCardItem.tsx (apps/mobile/src/features/devices/components/devices/DeviceCardItem.tsx)
 * - Vai trò: Hiển thị một thẻ thiết bị IoT (Camera AI, Vòng đeo tay Smartband, Cảm biến) theo 2 biến thể giao diện:
 *   `standard` (thẻ độc lập đầy đủ) hoặc `inGroup` (dòng thu gọn nằm bên trong thẻ nhóm/phòng).
 * - Nơi sử dụng: Màn hình Quản lý Thiết bị (`DevicesScreen`) và bên trong `DeviceGroupCard.tsx` trên `apps/mobile`.
 * - Luồng dữ liệu: Nhận `device` (`IoTDeviceItem`) -> hiển thị trạng thái Online/Offline, người đeo (nếu là Smartband) -> gọi `onPress` / `onDelete`.
 */
import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../../theme/colors';
import { IoTDeviceItem } from '../../../../store/useVitalStore';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';

/** Props đầu vào cho component thẻ thiết bị DeviceCardItem. */
interface DeviceCardItemProps {
  /** Đối tượng dữ liệu thiết bị IoT cần hiển thị (tên, loại, trạng thái online, người đeo,...). */
  device: IoTDeviceItem;
  /** Callback khi người dùng bấm vào thẻ thiết bị để mở màn hình chi tiết/điều khiển. */
  onPress: (device: IoTDeviceItem) => void;
  /** Callback tùy chọn khi bấm nút xóa thiết bị (ẩn nút thùng rác nếu không truyền). */
  onDelete?: (device: IoTDeviceItem) => void;
  /** Biến thể hiển thị: `'standard'` (thẻ độc lập) hoặc `'inGroup'` (dòng trong nhóm). */
  variant?: 'standard' | 'inGroup';
  /** Cờ vẽ đường kẻ ngăn cách phía trên khi ở dạng `'inGroup'`. */
  hasDivider?: boolean;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode?: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors?: any;
}

/**
 * Thẻ hiển thị thông tin thiết bị IoT (tên, trạng thái kết nối, người đeo) và nút xóa nếu có quyền.
 *
 * @param props Dữ liệu thiết bị, biến thể giao diện và các callback nhấn/xóa.
 * @returns Thẻ thiết bị độc lập hoặc dòng thiết bị bên trong nhóm.
 */
export const DeviceCardItem: React.FC<DeviceCardItemProps> = ({
  device,
  onPress,
  onDelete,
  variant = 'standard',
  hasDivider = false,
  isDarkMode = false,
  colors = {},
}) => {
  // Biến thể hiển thị gọn bên trong danh sách nhóm theo phòng
  if (variant === 'inGroup') {
    return (
      <View
        style={[
          styles.deviceItemInGroup,
          hasDivider && styles.deviceItemInGroupDivider,
          hasDivider && isDarkMode && { borderTopColor: colors.border },
        ]}
      >
        <TouchableOpacity
          style={styles.deviceInfoTouchable}
          onPress={() => onPress(device)}
          activeOpacity={0.7}
        >
          <View style={[styles.iconBoxSmall, { backgroundColor: `${device.color}18` }]}>
            <Ionicons name={device.icon as any} size={20} color={device.color} />
          </View>

          <View style={{ flex: 1, marginLeft: 12 }}>
            <LocalizedText style={[styles.deviceNameText, isDarkMode && { color: colors.textPrimary }]}>
              {device.name}
            </LocalizedText>
            <LocalizedText
              style={[styles.deviceSubText, isDarkMode && { color: colors.textSecondary }]}
              numberOfLines={1}
            >
              {device.sub}
            </LocalizedText>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: device.isOnline ? Colors.success : Colors.danger },
                ]}
              />
              <LocalizedText style={[styles.statusText, isDarkMode && { color: colors.textSecondary }]}>
                {device.status}
              </LocalizedText>
            </View>
          </View>
        </TouchableOpacity>

        {/* Cụm nút bên phải dòng trong nhóm: xóa thiết bị (nếu có quyền) và mũi tên mở chi tiết */}
        <View style={styles.actionRow}>
          {onDelete && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Xóa thiết bị"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              onPress={() => onDelete(device)}
              style={styles.deleteButton}
              activeOpacity={0.6}
            >
              <Ionicons name="trash-outline" size={18} color="#EF4444" />
            </TouchableOpacity>
          )}

          <TouchableOpacity
            hitSlop={{ top: 12, bottom: 12, left: 6, right: 12 }}
            onPress={() => onPress(device)}
            activeOpacity={0.7}
          >
            <Ionicons
              name="chevron-forward"
              size={16}
              color={isDarkMode ? '#64748B' : '#CBD5E1'}
            />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // Biến thể thẻ chuẩn đứng độc lập, kèm badge người đeo nếu là vòng tay
  return (
    <View
      style={[
        styles.deviceCard,
        isDarkMode && { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
      ]}
    >
      <TouchableOpacity
        style={styles.deviceInfoTouchable}
        onPress={() => onPress(device)}
        activeOpacity={0.7}
      >
        <View style={[styles.iconBox, { backgroundColor: `${device.color}18` }]}>
          <Ionicons name={device.icon as any} size={24} color={device.color} />
        </View>

        <View style={{ flex: 1, marginLeft: 14 }}>
          <LocalizedText style={[styles.deviceNameText, isDarkMode && { color: colors.textPrimary }]}>
            {device.name}
          </LocalizedText>
          <LocalizedText
            style={[styles.deviceSubText, isDarkMode && { color: colors.textSecondary }]}
            numberOfLines={2}
          >
            {device.sub}
          </LocalizedText>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: device.isOnline ? Colors.success : Colors.danger },
              ]}
            />
            <LocalizedText
              style={[styles.statusText, isDarkMode && { color: colors.textSecondary }]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {device.status}
            </LocalizedText>
            {/* Nhãn người cao tuổi đang đeo chỉ hiển thị riêng cho thiết bị Smartband */}
            {(device.icon === 'watch' || device.type === 'watch' || (device as any).device_type === 'SMARTBAND') && (
              <View style={[styles.wearerPill, isDarkMode && { backgroundColor: 'rgba(5, 150, 105, 0.15)' }]}>
                <Ionicons name="person-outline" size={10} color={device.wearer_name ? '#059669' : '#64748B'} />
                <LocalizedText
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.wearerPillText, { color: device.wearer_name ? '#059669' : '#64748B' }]}
                >
                  {device.wearer_name ? `Người đeo: ${device.wearer_name}` : 'Người đeo: Chưa cập nhật'}
                </LocalizedText>
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>

      <View style={styles.actionRow}>
        {onDelete && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Xóa thiết bị"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            onPress={() => onDelete(device)}
            style={styles.deleteButton}
            activeOpacity={0.6}
          >
            <Ionicons name="trash-outline" size={20} color="#EF4444" />
          </TouchableOpacity>
        )}

        <TouchableOpacity
          hitSlop={{ top: 12, bottom: 12, left: 6, right: 12 }}
          onPress={() => onPress(device)}
          activeOpacity={0.7}
        >
          <Ionicons name="chevron-forward" size={18} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
        </TouchableOpacity>
      </View>
    </View>
  );
};

// Nhóm style cho thẻ thiết bị chuẩn và mục thiết bị trong nhóm
const styles = StyleSheet.create({
  deviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
    ...Shadows.sm,
  },
  deviceInfoTouchable: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 8,
  },
  deleteButton: {
    padding: 8,
    marginRight: 4,
  },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceNameText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  deviceSubText: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
    lineHeight: 16,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    rowGap: 4,
    columnGap: 6,
    marginTop: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginRight: 2,
  },
  statusText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '500',
    flexShrink: 1,
  },
  wearerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    maxWidth: '100%',
    flexShrink: 1,
  },
  wearerPillText: {
    fontSize: 10.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  deviceItemInGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  deviceItemInGroupDivider: {
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  iconBoxSmall: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
