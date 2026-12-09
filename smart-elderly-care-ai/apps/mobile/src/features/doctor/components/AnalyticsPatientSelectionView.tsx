/**
 * TỔNG QUAN FILE: AnalyticsPatientSelectionView.tsx (apps/mobile/src/features/doctor/components/AnalyticsPatientSelectionView.tsx)
 * - Vai trò: Màn hình/View trung gian cho phép bác sĩ tìm kiếm, lọc theo mức nguy cơ (`Tất cả` / `Cần chú ý` / `Ổn định`)
 *   và chọn một bệnh nhân trước khi mở báo cáo phân tích sinh hiệu chi tiết.
 * - Nơi sử dụng: Màn hình Báo cáo & Phân tích Y khoa của phân hệ Bác sĩ trong `apps/mobile`.
 * - Luồng dữ liệu: Nhận `patients`, `filteredPatients` và các callback tìm kiếm/lọc/chọn từ màn hình cha.
 */

import React from 'react';
import { View, TouchableOpacity, ScrollView, StatusBar } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText, LocalizedTextInput } from '../../../i18n/LocalizedComponents';
import { PatientOption } from './types';
import { formatGenderVN } from '../../../utils/formatters';
import { analyticsStyles as styles } from './AnalyticsComponents.styles';

/** Props đầu vào cho màn hình chọn bệnh nhân PatientSelectionView. */
export interface PatientSelectionViewProps {
  /** Khoảng đệm vùng an toàn màn hình (tai thỏ, thanh điều hướng) từ `useSafeAreaInsets`. */
  insets: { top: number; bottom: number; left: number; right: number };
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
  /** Toàn bộ danh sách bệnh nhân bác sĩ phụ trách (dùng đếm tổng số). */
  patients: PatientOption[];
  /** Danh sách bệnh nhân sau khi đã áp dụng từ khóa tìm kiếm và bộ lọc trạng thái. */
  filteredPatients: PatientOption[];
  /** Chuỗi từ khóa tìm kiếm theo tên bệnh nhân. */
  searchQuery: string;
  /** Bộ lọc trạng thái sức khỏe đang chọn (`ALL`, `WARNING`, `NORMAL`). */
  filterStatus: 'ALL' | 'WARNING' | 'NORMAL';
  /** Số lượng bệnh nhân đang ở trạng thái Cảnh báo / Nguy cấp. */
  warningCount: number;
  /** Số lượng bệnh nhân đang Ổn định. */
  normalCount: number;
  /** Callback cập nhật từ khóa tìm kiếm. */
  onSearchChange: (val: string) => void;
  /** Callback thay đổi bộ lọc trạng thái. */
  onFilterChange: (status: 'ALL' | 'WARNING' | 'NORMAL') => void;
  /** Callback khi bác sĩ chạm chọn một bệnh nhân để xem báo cáo phân tích. */
  onSelectPatient: (patient: PatientOption) => void;
  /** Callback tải lại danh sách bệnh nhân mới nhất. */
  onReload: () => void;
  /** Callback quay lại màn hình trước (tùy chọn). */
  onBack?: () => void;
}

/**
 * Giao diện tìm kiếm, lọc theo mức nguy cơ và chọn bệnh nhân để mở báo cáo phân tích sinh hiệu.
 *
 * @param props Danh sách bệnh nhân, bộ lọc, trạng thái theme và các callback tương tác.
 * @returns Màn hình chọn bệnh nhân phân tích sinh hiệu cho bác sĩ.
 */
export const PatientSelectionView: React.FC<PatientSelectionViewProps> = ({
  insets,
  isDarkMode,
  colors,
  patients,
  filteredPatients,
  searchQuery,
  filterStatus,
  warningCount,
  normalCount,
  onSearchChange,
  onFilterChange,
  onSelectPatient,
  onReload,
  onBack,
}) => (
  <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
    <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

    {/* Thanh tiêu đề trên cùng: nút quay lại (nếu có), tiêu đề và nút tải lại danh sách */}
    <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderBottomColor: colors.border }]}>
      <View style={styles.headerTopRow}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
          {onBack && (
            <TouchableOpacity style={[styles.reloadBtn, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6', marginRight: 10 }]} onPress={onBack} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="arrow-back" size={18} color={colors.textPrimary} />
            </TouchableOpacity>
          )}
          <View style={{ flex: 1 }}>
            <LocalizedText style={[styles.headerSubtitle, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>Hồ Sơ Y Khoa Bác Sĩ Gia Đình</LocalizedText>
            <LocalizedText style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>Báo Cáo & Phân Tích Sinh Hiệu</LocalizedText>
          </View>
        </View>
        <TouchableOpacity style={[styles.reloadBtn, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' }]} onPress={onReload} activeOpacity={0.7}>
          <Ionicons name="refresh" size={17} color="#2563EB" />
        </TouchableOpacity>
      </View>

      <LocalizedText style={[styles.guideText, { color: isDarkMode ? '#CBD5E1' : '#475569' }]}>
        Chọn một bệnh nhân bên dưới để xem báo cáo lâm sàng và đồ thị diễn tiến:
      </LocalizedText>

      {/* Thanh tìm kiếm theo tên bệnh nhân và 3 chip lọc trạng thái (Tất cả / Cần chú ý / Ổn định) */}
      <View style={[styles.searchBox, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC', borderColor: colors.border }]}>
        <Ionicons name="search" size={17} color="#94A3B8" style={{ marginRight: 8 }} />
        <LocalizedTextInput
          style={[styles.searchInput, { color: colors.textPrimary }]}
          placeholder="Tìm theo tên bệnh nhân..."
          placeholderTextColor="#94A3B8"
          value={searchQuery}
          onChangeText={onSearchChange}
        />
        {searchQuery.length > 0 && (
          <TouchableOpacity onPress={() => onSearchChange('')}>
            <Ionicons name="close-circle" size={16} color="#94A3B8" />
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.filterRow}>
        {[
          { key: 'ALL', label: `Tất cả (${patients.length})` },
          { key: 'WARNING', label: `Cần chú ý (${warningCount})` },
          { key: 'NORMAL', label: `Ổn định (${normalCount})` },
        ].map((tab) => {
          const isActive = filterStatus === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              style={[styles.filterChip, isActive && styles.filterChipActive, !isActive && isDarkMode && { backgroundColor: '#334155' }]}
              onPress={() => onFilterChange(tab.key as any)}
            >
              <LocalizedText style={[styles.filterChipText, isActive && styles.filterChipTextActive, !isActive && isDarkMode && { color: '#CBD5E1' }]}>
                {tab.label}
              </LocalizedText>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>

    {/* Danh sách thẻ bệnh nhân hiển thị trạng thái nguy cơ, bệnh nền và 3 chỉ số sinh hiệu mới nhất */}
    <ScrollView contentContainerStyle={styles.listContainer} showsVerticalScrollIndicator={false}>
      {filteredPatients.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="people-outline" size={48} color="#94A3B8" />
          <LocalizedText style={[styles.emptyText, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
            {searchQuery ? 'Không tìm thấy bệnh nhân nào khớp với từ khóa.' : 'Chưa có bệnh nhân nào trong danh sách.'}
          </LocalizedText>
        </View>
      ) : (
        filteredPatients.map((pat) => {
          const isWarn = pat.healthStatus === 'WARNING';
          const isDanger = pat.healthStatus === 'DANGER';
          const patAddress = (pat as any).house_address || pat.houseName;
          return (
            <TouchableOpacity
              key={pat.id}
              style={[styles.rosterCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDanger ? '#EF4444' : isWarn ? '#F59E0B' : colors.border }]}
              activeOpacity={0.85}
              onPress={() => onSelectPatient(pat)}
            >
              <View style={styles.cardHeaderRow}>
                <View style={[styles.avatarCircle, { backgroundColor: isDanger ? '#FEE2E2' : isWarn ? '#FEF3C7' : '#E0F2FE', borderColor: isDanger ? '#EF4444' : isWarn ? '#F59E0B' : '#0284C7' }]}>
                  <LocalizedText style={[styles.avatarInitial, { color: isDanger ? '#DC2626' : isWarn ? '#B45309' : '#0284C7' }]}>
                    {pat.name.slice(0, 1).toUpperCase()}
                  </LocalizedText>
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <View style={styles.nameRow}>
                    <LocalizedText style={[styles.cardPatientName, { color: colors.textPrimary }]} numberOfLines={1}>{pat.name}</LocalizedText>
                    <View style={[styles.statusBadge, { backgroundColor: isDanger ? '#FEE2E2' : isWarn ? '#FEF3C7' : '#DCFCE7' }]}>
                      <LocalizedText style={[styles.statusBadgeText, { color: isDanger ? '#DC2626' : isWarn ? '#B45309' : '#059669' }]}>
                        {isDanger ? 'NGUY CẤP' : isWarn ? 'CẢNH BÁO' : 'ỔN ĐỊNH'}
                      </LocalizedText>
                    </View>
                  </View>
                  <LocalizedText style={[styles.cardMeta, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>{pat.age} tuổi • {formatGenderVN(pat.gender)}</LocalizedText>
                  {patAddress ? <LocalizedText style={[styles.cardAddress, { color: isDarkMode ? '#64748B' : '#94A3B8' }]} numberOfLines={1}>📍 {patAddress}</LocalizedText> : null}
                </View>
              </View>

              {pat.condition && (
                <View style={[styles.cardConditionRow, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
                  <Ionicons name="pulse" size={14} color="#DC2626" style={{ marginRight: 6 }} />
                  <LocalizedText style={[styles.cardConditionText, { color: colors.textPrimary }]} numberOfLines={1}>Bệnh lý nền: {pat.condition}</LocalizedText>
                </View>
              )}

              <View style={styles.vitalsRow}>
                {[
                  { icon: 'heart', color: '#EF4444', bg: '#FEF2F2', val: pat.heartRate ? `${pat.heartRate} bpm` : '--' },
                  { icon: 'water', color: '#0284C7', bg: '#EFF6FF', val: pat.spo2 ? `${pat.spo2}%` : '--' },
                  { icon: 'speedometer', color: '#10B981', bg: '#ECFDF5', val: pat.bloodPressure || '--' },
                ].map((v, vIdx) => (
                  <View key={vIdx} style={[styles.vitalItem, { backgroundColor: isDarkMode ? '#0F172A' : v.bg }]}>
                    <Ionicons name={v.icon as any} size={13} color={v.color} style={{ marginRight: 4 }} />
                    <LocalizedText style={[styles.vitalVal, { color: v.color }]}>{v.val}</LocalizedText>
                  </View>
                ))}
              </View>

              <View style={styles.cardFooter}>
                <LocalizedText style={styles.cardActionText}>Xem báo cáo lâm sàng & đồ thị</LocalizedText>
                <Ionicons name="chevron-forward" size={14} color="#2563EB" style={{ marginLeft: 2 }} />
              </View>
            </TouchableOpacity>
          );
        })
      )}
    </ScrollView>
  </View>
);
