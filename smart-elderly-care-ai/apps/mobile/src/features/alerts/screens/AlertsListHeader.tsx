/**
 * TỔNG QUAN FILE: AlertsListHeader.tsx (features/alerts/screens)
 * - Vai trò: Phần đầu trang danh sách thông báo & sự kiện gồm tiêu đề, bộ đếm chưa đọc, nút đánh dấu đã đọc tất cả, nút mở camera và dải tab lọc danh mục ngang.
 * - Nơi sử dụng: Màn hình Danh sách cảnh báo (`AlertsListScreen.tsx`).
 * - Luồng dữ liệu: Nhận các bộ đếm (`unreadCount`, `totalAllCount`, `pendingMedCount`) và `filterType` hiện tại -> render thanh lọc (`ALL`, `MEDICATION`, `CRITICAL`, `APPOINTMENT`) và đẩy callback tương tác.
 */

import React from 'react';
import { View, TouchableOpacity, ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { styles } from './AlertsListScreen.styles';
import { FilterType } from './AlertsListScreen.helpers';

/** Props đầu vào cho phần đầu trang và dải tab lọc của màn hình Thông báo & Sự kiện. */
interface AlertsListHeaderProps {
  /** Tổng số thông báo/cảnh báo chưa đọc hiển thị trên phụ đề. */
  unreadCount: number;
  /** Số lượng sự cố chưa xác nhận (dùng điều khiển hiển thị nút "Đọc tất cả"). */
  unreadIncidentsCount: number;
  /** Tổng số mục trong tab "Tất cả". */
  totalAllCount: number;
  /** Số cữ uống thuốc sắp đến giờ hoặc chưa hoàn tất. */
  pendingMedCount: number;
  /** Cờ cho biết tài khoản hiện chưa thuộc hộ gia đình nào. */
  isUnassignedAccount: boolean;
  /** Danh mục lọc đang được chọn (`ALL` | `MEDICATION` | `CRITICAL` | `APPOINTMENT`). */
  filterType: FilterType;
  /** Cờ bật/tắt bảng màu giao diện tối. */
  isDarkMode: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors: any;
  /** Callback đánh dấu đã xử lý/đọc tất cả cảnh báo. */
  onMarkAllRead: () => void;
  /** Callback mở nhanh màn hình camera giám sát. */
  onPressCamera: () => void;
  /** Callback đổi tab lọc danh mục thông báo. */
  onSelectFilter: (filter: FilterType) => void;
}

/**
 * Component header của màn hình Thông báo & Sự kiện, gồm bộ đếm chưa đọc, thao tác đọc hết và dải chip lọc danh mục.
 */
export const AlertsListHeader: React.FC<AlertsListHeaderProps> = ({
  unreadCount,
  unreadIncidentsCount,
  totalAllCount,
  pendingMedCount,
  isUnassignedAccount,
  filterType,
  isDarkMode,
  colors,
  onMarkAllRead,
  onPressCamera,
  onSelectFilter,
}) => {
  const { t } = useTranslation();

  const filterTabs = [
    {
      key: 'ALL' as FilterType,
      label: t('Tất cả ({{count}})', { count: totalAllCount }),
      activePill: styles.filterPillActive,
      darkBg: 'rgba(255, 107, 0, 0.15)',
      darkBorder: '#FF6B00',
      activeColor: undefined,
    },
    {
      key: 'MEDICATION' as FilterType,
      label: `💊 ${t('Uống thuốc')}${pendingMedCount > 0 ? ` (${pendingMedCount})` : ''}`,
      activePill: styles.filterPillActiveMed,
      darkBg: 'rgba(16, 185, 129, 0.15)',
      darkBorder: '#10B981',
      activeColor: '#059669',
    },
    {
      key: 'CRITICAL' as FilterType,
      label: `🚨 ${t('Nguy kịch')}`,
      activePill: styles.filterPillActive,
      darkBg: 'rgba(255, 107, 0, 0.15)',
      darkBorder: '#FF6B00',
      activeColor: undefined,
    },
    {
      key: 'APPOINTMENT' as FilterType,
      label: `🗓️ ${t('Lịch khám')}`,
      activePill: styles.filterPillActive,
      darkBg: 'rgba(217, 119, 6, 0.15)',
      darkBorder: '#D97706',
      activeColor: '#D97706',
    },
  ];

  return (
    <>
      {/* 1. Header */}
      <View
        style={[
          styles.topHeader,
          isDarkMode && { backgroundColor: colors.background, borderBottomColor: colors.border },
        ]}
      >
        <View style={styles.headerLeftRow}>
          <View style={styles.headerTitleCol}>
            <Text
              style={[styles.headerTitle, isDarkMode && { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              Thông Báo &amp; Sự Kiện
            </Text>
            <Text style={[styles.headerSubtitle, isDarkMode && { color: colors.textSecondary }]} numberOfLines={1}>
              {unreadCount > 0
                ? t('{{count}} thông báo mới chưa đọc', { count: unreadCount })
                : isUnassignedAccount
                ? 'Chưa liên kết ngôi nhà'
                : 'Tất cả đã được xử lý'}
            </Text>
          </View>
        </View>

        <View style={styles.headerRightActions}>
          <TouchableOpacity
            style={[styles.markAllReadBtn, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={onMarkAllRead}
            activeOpacity={0.7}
          >
            <Ionicons name="checkmark-done" size={15} color={unreadIncidentsCount > 0 ? '#EA580C' : '#94A3B8'} />
            <Text style={[styles.markAllReadText, unreadIncidentsCount === 0 && { color: '#94A3B8' }]}>Đã đọc</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.cameraQuickBtn} onPress={onPressCamera} activeOpacity={0.7}>
            <Ionicons name="videocam" size={15} color="#FFF" />
            <Text style={styles.cameraQuickText}>Camera</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 2. Thanh bộ lọc phân loại */}
      {!isUnassignedAccount && (
        <View
          style={[
            styles.filterBarContainer,
            isDarkMode && { backgroundColor: colors.background, borderBottomColor: colors.border },
          ]}
        >
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterBarScroll}>
            {filterTabs.map((tab) => {
              const isActive = filterType === tab.key;
              return (
                <TouchableOpacity
                  key={tab.key}
                  style={[
                    styles.filterPill,
                    isDarkMode && !isActive && { backgroundColor: colors.card, borderColor: colors.border },
                    isActive && tab.activePill,
                    isActive && isDarkMode && { backgroundColor: tab.darkBg, borderColor: tab.darkBorder },
                  ]}
                  onPress={() => onSelectFilter(tab.key)}
                  activeOpacity={0.8}
                >
                  <Text
                    style={[
                      styles.filterText,
                      isDarkMode && !isActive && { color: colors.textSecondary },
                      isActive &&
                        (tab.activeColor ? { color: tab.activeColor, fontWeight: '700' } : styles.filterTextActive),
                    ]}
                  >
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}
    </>
  );
};
