/**
 * TỔNG QUAN FILE: DeviceGroupCard.tsx (apps/mobile/src/features/devices/components/devices/DeviceGroupCard.tsx)
 * - Vai trò: Hiển thị một nhóm/khu vực thiết bị (ví dụ: Phòng khách, Phòng ngủ), kèm icon động theo thiết bị bên trong,
 *   số lượng thiết bị trực tuyến, danh sách `DeviceCardItem` con và nút gán thêm thiết bị / menu quản lý nhóm.
 * - Nơi sử dụng: Màn hình Quản lý Thiết bị (`DevicesScreen`) trên `apps/mobile`.
 * - Luồng dữ liệu: Nhận `groupName` và `devicesInGroup` -> render tiêu đề nhóm + danh sách thiết bị con (hoặc empty state).
 */
import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../../theme/colors';
import { IoTDeviceItem } from '../../../../store/useVitalStore';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';
import { DeviceCardItem } from './DeviceCardItem';

/** Props đầu vào cho thẻ nhóm thiết bị DeviceGroupCard. */
interface DeviceGroupCardProps {
  /** Tên nhóm hoặc tên phòng chứa các thiết bị. */
  groupName: string;
  /** Danh sách các thiết bị IoT hiện đang thuộc nhóm này. */
  devicesInGroup: IoTDeviceItem[];
  /** Callback khi bấm vào một thiết bị bất kỳ trong nhóm. */
  onDevicePress: (device: IoTDeviceItem) => void;
  /** Callback tùy chọn khi xóa thiết bị (nếu có quyền). */
  onDeviceDelete?: (device: IoTDeviceItem) => void;
  /** Callback mở menu tùy chọn nhóm (đổi tên hoặc xóa nhóm) khi bấm nút 3 chấm. */
  onOpenGroupActionMenu?: (groupName: string) => void;
  /** Callback mở màn hình gán thêm thiết bị vào nhóm hiện tại. */
  onAddDeviceToGroup?: (groupName: string) => void;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode?: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors?: any;
}

/**
 * Thẻ hiển thị một nhóm/phòng thiết bị IoT kèm icon động, bộ đếm thiết bị online và danh sách thiết bị con.
 *
 * @param props Tên nhóm, danh sách thiết bị trong nhóm và các callback thao tác.
 * @returns Khối thẻ nhóm thiết bị hoàn chỉnh.
 */
export const DeviceGroupCard: React.FC<DeviceGroupCardProps> = ({
  groupName,
  devicesInGroup,
  onDevicePress,
  onDeviceDelete,
  onOpenGroupActionMenu,
  onAddDeviceToGroup,
  isDarkMode = false,
  colors = {},
}) => {
  // Đếm nhanh số thiết bị đang trực tuyến để hiển thị trên phần đầu thẻ nhóm
  const onlineCount = devicesInGroup.filter((d) => d.isOnline).length;

  // Chọn biểu tượng đại diện cho nhóm: rỗng (thư mục), 1 thiết bị (icon riêng) hoặc cụm tối đa 3 icon xếp chồng
  // Icon động theo các thiết bị có trong nhóm
  const renderGroupIcon = () => {
    if (devicesInGroup.length === 0) {
      return (
        <View style={[styles.groupFolderIconBox, isDarkMode && { backgroundColor: '#334155' }]}>
          <Ionicons name="folder-open-outline" size={18} color={Colors.primary} />
        </View>
      );
    }

    if (devicesInGroup.length === 1) {
      const dev = devicesInGroup[0];
      const iconName = dev.icon || (dev.type === 'camera' ? 'videocam' : 'watch');
      const iconColor = dev.color || Colors.primary;
      return (
        <View style={[styles.groupFolderIconBox, { backgroundColor: `${iconColor}18` }]}>
          <Ionicons name={iconName as any} size={20} color={iconColor} />
        </View>
      );
    }

    // Nhiều thiết bị: hiển thị cụm icon của các thiết bị trong nhóm
    return (
      <View style={styles.groupDynamicIconsCluster}>
        {devicesInGroup.slice(0, 3).map((dev, idx) => {
          const iconName = dev.icon || (dev.type === 'camera' ? 'videocam' : 'watch');
          const iconColor = dev.color || Colors.primary;
          return (
            <View
              key={dev.id || idx}
              style={[
                styles.clusterIconBadge,
                idx > 0 && { marginLeft: -8 },
                { backgroundColor: `${iconColor}22`, borderColor: isDarkMode ? '#1E293B' : '#FFF' },
              ]}
            >
              <Ionicons name={iconName as any} size={14} color={iconColor} />
            </View>
          );
        })}
      </View>
    );
  };

  return (
    <View
      style={[
        styles.groupCardWrapper,
        isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      {/* Tiêu đề nhóm */}
      <View
        style={[
          styles.groupCardHeader,
          isDarkMode && { backgroundColor: '#1E293B', borderBottomColor: '#334155' },
        ]}
      >
        <View style={styles.groupCardHeaderLeft}>
          {renderGroupIcon()}
          <View style={{ marginLeft: 10 }}>
            <LocalizedText style={[styles.groupCardName, isDarkMode && { color: '#F8FAFC' }]}>
              {groupName}
            </LocalizedText>
            <LocalizedText style={[styles.groupCardMeta, isDarkMode && { color: '#FB923C' }]}>
              {devicesInGroup.length} thiết bị • {onlineCount} trực tuyến
            </LocalizedText>
          </View>
        </View>

        <View style={styles.groupCardHeaderRight}>
          <View
            style={[
              styles.groupCountBadge,
              isDarkMode && { backgroundColor: 'rgba(255, 107, 0, 0.2)' },
            ]}
          >
            <LocalizedText
              style={[
                styles.groupCountBadgeText,
                isDarkMode && { color: '#FB923C' },
              ]}
            >
              {devicesInGroup.length} thiết bị
            </LocalizedText>
          </View>
          {/* Nút menu 3 chấm mở tùy chọn sửa tên nhóm hoặc xóa nhóm */}
          {Boolean(onOpenGroupActionMenu) && (
            <TouchableOpacity
              style={styles.groupMoreBtn}
              onPress={() => onOpenGroupActionMenu?.(groupName)}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="ellipsis-vertical" size={18} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Thân thẻ: hiển thị danh sách thiết bị + nút gán thêm, hoặc trạng thái nhóm trống */}
      {/* Danh sách thiết bị trong nhóm */}
      {devicesInGroup.length > 0 ? (
        <>
          <View style={styles.groupDeviceList}>
            {devicesInGroup.map((dev, idx) => (
              <DeviceCardItem
                key={dev.id}
                device={dev}
                variant="inGroup"
                hasDivider={idx > 0}
                onPress={onDevicePress}
                isDarkMode={isDarkMode}
                colors={colors}
              />
            ))}
          </View>
          {onAddDeviceToGroup && (
            <View style={[styles.groupCardFooter, isDarkMode && { borderTopColor: colors.border }]}>
              <TouchableOpacity
                style={styles.groupCardFooterAddBtn}
                onPress={() => onAddDeviceToGroup(groupName)}
                activeOpacity={0.7}
              >
                <Ionicons name="add-circle-outline" size={15} color={Colors.primary} />
                <LocalizedText style={styles.groupCardFooterAddText}>
                  Gán thêm thiết bị vào nhóm
                </LocalizedText>
              </TouchableOpacity>
            </View>
          )}
        </>
      ) : (
        <View style={styles.emptyGroupContent}>
          <Ionicons name="cube-outline" size={28} color={isDarkMode ? '#64748B' : '#94A3B8'} />
          <LocalizedText
            style={[styles.emptyGroupContentText, isDarkMode && { color: colors.textSecondary }]}
          >
            Chưa có thiết bị nào trong nhóm "{groupName}"
          </LocalizedText>
          {onAddDeviceToGroup && (
            <TouchableOpacity
              style={styles.addDeviceToGroupBtn}
              onPress={() => onAddDeviceToGroup(groupName)}
              activeOpacity={0.8}
            >
              <Ionicons name="add-circle" size={16} color="#7C3AED" />
              <LocalizedText style={styles.addDeviceToGroupBtnText}>
                Thêm thiết bị vào nhóm
              </LocalizedText>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  groupCardWrapper: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#FED7AA',
    marginBottom: 16,
    overflow: 'hidden',
    ...Shadows.sm,
  },
  groupCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#FFF7ED',
    borderBottomWidth: 1,
    borderBottomColor: '#FFEDD5',
  },
  groupCardHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  groupFolderIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#FFEDD5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupDynamicIconsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  clusterIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupCardName: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  groupCardMeta: {
    fontSize: 11,
    color: '#EA580C',
    marginTop: 1,
  },
  groupCardHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  groupCountBadge: {
    backgroundColor: '#FFEDD5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    marginRight: 6,
  },
  groupCountBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#EA580C',
  },
  groupMoreBtn: {
    padding: 6,
    borderRadius: 8,
  },
  groupDeviceList: {
    paddingVertical: 4,
  },
  emptyGroupContent: {
    paddingVertical: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyGroupContentText: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 6,
  },
  addDeviceToGroupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 12,
  },
  addDeviceToGroupBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#EA580C',
  },
  groupCardFooter: {
    borderTopWidth: 1,
    borderTopColor: '#FFEDD5',
    paddingVertical: 8,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupCardFooterAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  groupCardFooterAddText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#EA580C',
  },
});

