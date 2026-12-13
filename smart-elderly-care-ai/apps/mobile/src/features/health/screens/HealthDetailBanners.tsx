/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthDetailBanners.tsx (apps/mobile/src/features/health/screens)
 * ============================================================================
 * - Vai trò: Tập hợp 4 component đầu trang cho màn hình Chi tiết sức khỏe (`HealthDetailScreen`):
 *   1. `HealthDetailHeaderBar`: Thanh tiêu đề gồm nút quay lại, tên/tuổi người cao tuổi và nút làm mới.
 *   2. `HealthPatientChips`: Hàng chip cuộn ngang cho phép chuyển đổi nhanh khi nhà có nhiều cụ.
 *   3. `HealthBandStatusBanner`: Cảnh báo chưa gán vòng tay BLE hoặc hiển thị trạng thái kết nối thực tế.
 *   4. `HealthRangeSelector`: Thanh pill chọn khoảng thống kê (`DAY` / `WEEK` / `MONTH`).
 * - Ai gọi / Nơi sử dụng: `HealthDetailScreen.tsx`.
 */
// Các banner và thanh điều hướng đầu màn hình Chi tiết sức khỏe
import React from 'react';
import { View, TouchableOpacity, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Colors } from '../../../theme/colors';
import { TimeRange } from '../components/health/useHealthTabConfig';
import { styles } from './HealthDetailScreen.styles';

/** Props đầu vào cho thanh tiêu đề trên màn hình Chi tiết sức khỏe. */
interface HealthDetailHeaderBarProps {
  patientDisplayName: string;
  patientAge?: number | string;
  isDarkMode: boolean;
  colors: any;
  onBack: () => void;
  onRefresh: () => void;
}

/** Thanh tiêu đề màn hình Chi tiết sức khỏe gồm nút quay lại, tên người cao tuổi và nút làm mới */
export function HealthDetailHeaderBar({
  patientDisplayName,
  patientAge,
  isDarkMode,
  colors,
  onBack,
  onRefresh,
}: HealthDetailHeaderBarProps) {
  return (
    <View style={[styles.headerBar, isDarkMode && { backgroundColor: colors.background, borderBottomColor: colors.border }]}>
      <TouchableOpacity
        style={[styles.backBtn, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
        onPress={onBack}
        activeOpacity={0.7}
        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
      >
        <Ionicons name="chevron-back" size={22} color={isDarkMode ? '#FFFFFF' : '#0F172A'} />
      </TouchableOpacity>

      <View style={styles.headerTitleContainer}>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
          {patientDisplayName}
        </Text>
        <Text style={[styles.headerSubtitle, { color: isDarkMode ? '#94A3B8' : '#64748B' }]} numberOfLines={1}>
          Chỉ số sinh tồn & Bệnh án{patientAge ? ` • ${patientAge} tuổi` : ''}
        </Text>
      </View>

      <TouchableOpacity
        style={[styles.refreshBtn, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
        onPress={onRefresh}
        activeOpacity={0.7}
      >
        <Ionicons name="refresh-outline" size={20} color={Colors.primary} />
      </TouchableOpacity>
    </View>
  );
}

/** Props đầu vào cho dải chip chọn nhanh người cao tuổi khi gia đình quản lý nhiều cụ. */
interface HealthPatientChipsProps {
  patientsList: any[];
  selectedPatientId: any;
  onSelectPatient: (id: any) => void;
  isDarkMode: boolean;
}

/** Danh sách chip cuộn ngang để chuyển đổi nhanh giữa nhiều người cao tuổi trong nhà */
export function HealthPatientChips({
  patientsList,
  selectedPatientId,
  onSelectPatient,
  isDarkMode,
}: HealthPatientChipsProps) {
  // Ẩn thanh chọn nhanh bệnh nhân khi gia đình chỉ có một hoặc chưa có hồ sơ người cao tuổi nào.
  if (!patientsList || patientsList.length <= 1) return null;

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.patientChipsRow}>
      {patientsList.map((p: any) => {
        const pId = p.id || p.elderly_id;
        const isSelected = pId == selectedPatientId;
        return (
          <TouchableOpacity
            key={pId}
            style={[
              styles.patientChip,
              isSelected
                ? styles.patientChipActive
                : [styles.patientChipInactive, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }],
            ]}
            onPress={() => onSelectPatient(pId)}
            activeOpacity={0.7}
          >
            <Ionicons name="person" size={13} color={isSelected ? '#FFFFFF' : isDarkMode ? '#94A3B8' : '#64748B'} />
            <Text
              style={[
                styles.patientChipText,
                isSelected ? styles.patientChipTextActive : { color: isDarkMode ? '#CBD5E1' : '#475569' },
              ]}
            >
              {p.full_name || p.name || 'Người cao tuổi'}
              {p.age ? ` (${p.age}t)` : ''}
            </Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

/** Props cho banner hiển thị trạng thái gán và kết nối của vòng đeo tay BLE. */
interface HealthBandStatusBannerProps {
  assignedBand: any;
  patientDisplayName: string;
  isDarkMode: boolean;
}

/** Banner thông báo trạng thái gán vòng đeo tay BLE và chế độ kết nối (tại nhà / di động / ngoại tuyến) */
export function HealthBandStatusBanner({
  assignedBand,
  patientDisplayName,
  isDarkMode,
}: HealthBandStatusBannerProps) {
  // Hiển thị hướng dẫn gán thiết bị nếu hồ sơ chưa có vòng tay liên kết
  if (!assignedBand) {
    return (
      <View style={[styles.unassignedBandBanner, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
        <Ionicons name="information-circle" size={20} color="#F59E0B" style={{ marginTop: 1 }} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.unassignedBandTitle, isDarkMode && { color: '#FBBF24' }]}>
            Chưa gán vòng đeo tay thông minh
          </Text>
          <Text style={[styles.unassignedBandText, isDarkMode && { color: '#CBD5E1' }]}>
            {patientDisplayName} chưa được liên kết với vòng tay BLE nào. Để theo dõi nhịp tim và SpO₂, hãy gán vòng tay trong mục Quản lý thiết bị hoặc chuyển người đeo ở chi tiết Smartband.
          </Text>
        </View>
      </View>
    );
  }

  // Xác định màu sắc và biểu tượng theo chế độ kết nối của vòng tay
  const isMobileMode = Boolean(assignedBand.status?.includes('Di động'));
  const statusColor = isMobileMode ? '#3B82F6' : assignedBand.isOnline ? '#10B981' : '#F59E0B';
  const statusIcon = isMobileMode
    ? 'cellular'
    : assignedBand.status?.includes('Tại nhà') || assignedBand.isOnline
    ? 'home'
    : 'cloud-offline';

  return (
    <View style={[styles.connectionModeBanner, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
      <Ionicons name={statusIcon} size={18} color={statusColor} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, marginLeft: 8 }}>
        <Text style={[styles.connectionModeTitle, isDarkMode && { color: '#F1F5F9' }]}>
          {assignedBand.name || 'Vòng tay thông minh'} •{' '}
          <Text style={{ color: statusColor, fontWeight: '700' }}>
            {assignedBand.status || (assignedBand.isOnline ? 'Trực tuyến • Tại nhà' : 'Ngoại tuyến')}
          </Text>
        </Text>
        {!assignedBand.isOnline && (
          <Text style={[styles.connectionModeSub, isDarkMode && { color: '#94A3B8' }]}>
            Cụ đang ở ngoài vùng sóng BLE • Vòng tay đang tự ghi nhớ dữ liệu đo vào bộ nhớ đệm và sẽ tự động bù vào biểu đồ khi cụ về nhà.
          </Text>
        )}
      </View>
    </View>
  );
}

/** Props cho thanh chuyển chế độ xem Theo ngày / 7 ngày qua / 30 ngày. */
interface HealthRangeSelectorProps {
  selectedRange: TimeRange;
  onSelectRange: (range: TimeRange) => void;
  isDarkMode: boolean;
  colors: any;
}

// Nhãn hiển thị tương ứng với từng khoảng thời gian thống kê
const RANGE_LABELS: Record<TimeRange, string> = {
  DAY: 'Theo ngày',
  WEEK: '7 ngày qua',
  MONTH: '30 ngày',
};

/** Thanh chọn khoảng thời gian xem biểu đồ (Theo ngày / 7 ngày qua / 30 ngày) */
export function HealthRangeSelector({
  selectedRange,
  onSelectRange,
  isDarkMode,
  colors,
}: HealthRangeSelectorProps) {
  return (
    <View style={[styles.rangeSelector, isDarkMode && { backgroundColor: colors.surfaceSubtle }]}>
      {(['DAY', 'WEEK', 'MONTH'] as const).map((range) => {
        const isActive = selectedRange === range;
        return (
          <TouchableOpacity
            key={range}
            style={[
              styles.rangePill,
              isActive && styles.rangePillActive,
              isActive && isDarkMode && { backgroundColor: colors.card },
            ]}
            onPress={() => onSelectRange(range)}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.rangePillText,
                isActive && styles.rangePillTextActive,
                isActive && { color: colors.textPrimary },
                !isActive && isDarkMode && { color: colors.textSecondary },
              ]}
            >
              {RANGE_LABELS[range]}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
