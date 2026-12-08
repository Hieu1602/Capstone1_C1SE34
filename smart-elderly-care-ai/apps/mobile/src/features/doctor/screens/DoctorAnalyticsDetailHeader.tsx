/**
 * TỔNG QUAN FILE:
 * Thanh tiêu đề màn hình phân tích sinh hiệu chi tiết cho Bác sĩ (`DoctorAnalyticsDetailHeader`),
 * hiển thị thẻ bệnh nhân đang chọn, nút đổi bệnh nhân, bộ lọc 7/14/30 ngày và bộ lọc chỉ số.
 */
// Thanh tiêu đề chi tiết phân tích sinh hiệu gồm thông tin bệnh nhân, nút đổi bệnh nhân và bộ lọc ngày, chỉ số.
import React from 'react';
import { View, ScrollView, TouchableOpacity, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { formatGenderVN } from '../../../utils/formatters';
import { PatientOption } from '../components';
import { DAYS_OPTIONS, METRIC_FILTER_OPTIONS, resolvePatientAvatarUrl } from './DoctorAnalyticsHelpers';
import { styles } from './DoctorAnalyticsReportScreen.styles';

interface DoctorAnalyticsDetailHeaderProps {
  topInset: number;
  isDarkMode: boolean;
  colors: any;
  selectedPatient: PatientOption;
  days: number;
  selectedFilteredDate: string | null;
  selectedMetricFilter: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP';
  onBack: () => void;
  onSwitchPatient: () => void;
  onReload: () => void;
  onSelectDays: (d: number) => void;
  onOpenDayFilterModal: () => void;
  onClearFilteredDate: () => void;
  onSelectMetricFilter: (m: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP') => void;
}

// Hiển thị thanh tiêu đề màn hình phân tích sinh hiệu kèm bộ lọc ngày và chỉ số
export function DoctorAnalyticsDetailHeader({
  topInset,
  isDarkMode,
  colors,
  selectedPatient,
  days,
  selectedFilteredDate,
  selectedMetricFilter,
  onBack,
  onSwitchPatient,
  onReload,
  onSelectDays,
  onOpenDayFilterModal,
  onClearFilteredDate,
  onSelectMetricFilter,
}: DoctorAnalyticsDetailHeaderProps) {
  const resolvedAvatar = resolvePatientAvatarUrl(selectedPatient.avatarUrl);

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: topInset + 8,
          backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
          borderBottomColor: colors.border,
        },
      ]}
    >
      <View style={styles.detailHeaderTopRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            style={[styles.roundBackBtn, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' }]}
            onPress={onBack}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="arrow-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' }]}
            onPress={onSwitchPatient}
          >
            <Ionicons name="people-outline" size={16} color="#2563EB" style={{ marginRight: 4 }} />
            <LocalizedText style={styles.backBtnText}>Đổi bệnh nhân</LocalizedText>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={[styles.reloadBtn, { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' }]}
          onPress={onReload}
        >
          <Ionicons name="sync-outline" size={18} color="#2563EB" />
        </TouchableOpacity>
      </View>

      {/* Thông tin bệnh nhân đang xem */}
      <View
        style={[
          styles.activePatientCard,
          { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9', borderColor: colors.border },
        ]}
      >
        {resolvedAvatar ? (
          <Image source={{ uri: resolvedAvatar }} style={styles.activeAvatarImg} />
        ) : (
          <View style={styles.activeAvatar}>
            <LocalizedText style={styles.activeAvatarText}>
              {selectedPatient.name.trim().split(/\s+/).slice(-1)[0][0]?.toUpperCase() || 'A'}
            </LocalizedText>
          </View>
        )}
        <View style={{ flex: 1, marginLeft: 10 }}>
          <LocalizedText style={[styles.activeName, { color: colors.textPrimary }]} numberOfLines={1}>
            {selectedPatient.name}
          </LocalizedText>
          <LocalizedText style={[styles.activeSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]} numberOfLines={1}>
            {selectedPatient.age ? `${selectedPatient.age} tuổi` : ''}
            {selectedPatient.gender ? ` • ${formatGenderVN(selectedPatient.gender)}` : ''}
            {selectedPatient.condition ? ` • ${selectedPatient.condition}` : ''}
          </LocalizedText>
        </View>
      </View>

      {/* Lựa chọn chu kỳ ngày & Nút Lọc Theo Ngày */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.daysRow}>
        {DAYS_OPTIONS.map((d) => {
          const active = days === d && !selectedFilteredDate;
          return (
            <TouchableOpacity
              key={d}
              onPress={() => onSelectDays(d)}
              style={[
                styles.dayChip,
                active ? { backgroundColor: '#2563EB' } : { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' },
              ]}
            >
              <LocalizedText
                style={[
                  styles.dayChipText,
                  active ? { color: '#FFFFFF', fontWeight: '700' } : { color: isDarkMode ? '#CBD5E1' : '#64748B' },
                ]}
              >
                {d} ngày qua
              </LocalizedText>
            </TouchableOpacity>
          );
        })}

        {/* Nút lọc theo từng ngày */}
        <TouchableOpacity
          onPress={onOpenDayFilterModal}
          style={[
            styles.dayChip,
            styles.dayFilterBtn,
            selectedFilteredDate
              ? { backgroundColor: '#2563EB', borderColor: '#2563EB' }
              : { backgroundColor: isDarkMode ? '#334155' : '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1 },
          ]}
        >
          <Ionicons
            name="calendar"
            size={13}
            color={selectedFilteredDate ? '#FFFFFF' : '#2563EB'}
            style={{ marginRight: 4 }}
          />
          <LocalizedText
            style={[
              styles.dayChipText,
              selectedFilteredDate
                ? { color: '#FFFFFF', fontWeight: '800' }
                : { color: '#2563EB', fontWeight: '700' },
            ]}
          >
            {selectedFilteredDate ? `Ngày ${selectedFilteredDate}` : 'Lọc theo ngày'}
          </LocalizedText>
          {selectedFilteredDate && (
            <TouchableOpacity
              onPress={(e) => {
                e.stopPropagation();
                onClearFilteredDate();
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{ marginLeft: 4 }}
            >
              <Ionicons name="close-circle" size={14} color="#FFFFFF" />
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </ScrollView>

      {/* Bộ lọc dữ liệu sinh hiệu: Tất cả, Nhịp tim, SpO2, Huyết áp, Thân nhiệt */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.metricFilterRow}>
        {METRIC_FILTER_OPTIONS.map((m) => {
          const active = selectedMetricFilter === m.key;
          const iconColor = active ? '#FFFFFF' : ('color' in m ? m.color : isDarkMode ? '#94A3B8' : '#64748B');
          return (
            <TouchableOpacity
              key={m.key}
              onPress={() => onSelectMetricFilter(m.key)}
              style={[
                styles.metricChip,
                active
                  ? { backgroundColor: '#2563EB', borderColor: '#2563EB' }
                  : {
                      backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    },
              ]}
            >
              <Ionicons name={m.icon} size={12} color={iconColor} style={{ marginRight: 4 }} />
              <LocalizedText
                style={[
                  styles.metricChipText,
                  active ? { color: '#FFFFFF', fontWeight: '700' } : { color: isDarkMode ? '#CBD5E1' : '#475569' },
                ]}
              >
                {m.label}
              </LocalizedText>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}
