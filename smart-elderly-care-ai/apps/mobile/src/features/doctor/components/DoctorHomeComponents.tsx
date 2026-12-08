/**
 * TỔNG QUAN FILE:
 * Tập hợp các component giao diện chính trên Trang chủ Bác sĩ: thẻ lời mời vào nhà (`DoctorInviteCard`),
 * khu vực cảnh báo lâm sàng (`ClinicalWarningsSection`) và tái xuất các hàm tiện ích Trang chủ.
 */
// Tập hợp các component giao diện chính trên Trang chủ Bác sĩ (lời mời, cảnh báo lâm sàng, chọn bệnh nhân và thẻ Hero sinh hiệu)
import React from 'react';
import { View, Text, ScrollView, TouchableOpacity, Image, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { PatientCardData, getPatientAvatarUrl } from './types';
import {
  isPatientOnline,
  getPatientInitial,
  getPatientAddress,
  getSafetyScore,
} from './doctorHomeHelpers';
import { doctorHomeStyles as styles } from './DoctorHomeComponents.styles';

export {
  withTimeout,
  isPatientOnline,
  formatAptTime,
  getPatientInitial,
  getPatientAddress,
  getSafetyScore,
} from './doctorHomeHelpers';
export { TodayScheduleBanner } from './DoctorHomeScheduleBanner';
export type { TodayScheduleBannerProps } from './DoctorHomeScheduleBanner';

interface DoctorInviteCardProps {
  invite: any;
  isDarkMode: boolean;
  colors: any;
  responding: boolean;
  onRespond: (invite: any, action: 'accept' | 'reject') => void;
}

/** Thẻ hiển thị lời mời tham gia căn nhà với vai trò Bác sĩ gia đình kèm nút Chấp nhận / Từ chối */
export const DoctorInviteCard: React.FC<DoctorInviteCardProps> = ({
  invite,
  isDarkMode,
  colors,
  responding,
  onRespond,
}) => (
  <View style={[styles.inviteCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: '#F59E0B' }]}>
    <View style={styles.inviteCardHeader}>
      <View style={[styles.inviteIconCircle, { backgroundColor: '#FEF3C7' }]}>
        <Ionicons name="home" size={20} color="#D97706" />
      </View>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <LocalizedText style={[styles.inviteCardTitle, { color: colors.textPrimary }]}>Lời mời Bác sĩ gia đình</LocalizedText>
          <View style={styles.pendingBadge}>
            <LocalizedText style={styles.pendingBadgeText}>Chờ xác nhận</LocalizedText>
          </View>
        </View>
        <LocalizedText style={[styles.inviteCardMessage, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
          {invite.message || 'Chủ hộ đã gửi lời mời bạn tham gia căn nhà với vai trò Bác sĩ gia đình.'}
        </LocalizedText>
      </View>
    </View>

    <View style={styles.inviteBtnRow}>
      <TouchableOpacity
        style={[styles.inviteRejectBtn, { borderColor: '#FECACA', backgroundColor: isDarkMode ? '#450A0A' : '#FEF2F2' }]}
        onPress={() => onRespond(invite, 'reject')}
        activeOpacity={0.7}
        disabled={responding}
      >
        <Ionicons name="close-circle-outline" size={15} color="#DC2626" />
        <LocalizedText style={styles.inviteRejectBtnText}>Từ chối</LocalizedText>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.inviteAcceptBtn, { backgroundColor: '#16A34A' }]}
        onPress={() => onRespond(invite, 'accept')}
        activeOpacity={0.8}
        disabled={responding}
      >
        {responding ? (
          <ActivityIndicator size="small" color="#FFFFFF" />
        ) : (
          <>
            <Ionicons name="checkmark-circle-outline" size={15} color="#FFFFFF" />
            <LocalizedText style={styles.inviteAcceptBtnText}>Đồng ý vào nhà</LocalizedText>
          </>
        )}
      </TouchableOpacity>
    </View>
  </View>
);

interface ClinicalWarningsSectionProps {
  warningPatients: PatientCardData[];
  isDarkMode: boolean;
  colors: any;
  onSeeAll: () => void;
  onViewPatient: (patientId: string) => void;
  onBookAppointment: () => void;
}

/** Khu vực hiển thị tối đa 2 bệnh nhân có cảnh báo sinh hiệu lâm sàng (DANGER/WARNING) */
export const ClinicalWarningsSection: React.FC<ClinicalWarningsSectionProps> = ({
  warningPatients,
  isDarkMode,
  colors,
  onSeeAll,
  onViewPatient,
  onBookAppointment,
}) => {
  // Ẩn hoàn toàn khu vực cảnh báo bệnh nhân khẩn cấp khi danh sách bệnh nhân cảnh báo trống.
  if (warningPatients.length === 0) return null;

  return (
    <View style={[styles.sectionArea, { marginTop: 14 }]}>
      <View style={styles.sectionHeaderRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="alert-circle" size={18} color="#EF4444" />
          <LocalizedText style={[styles.sectionTitle, { color: colors.textPrimary }]}>
            Cần lưu ý lâm sàng ({warningPatients.length})
          </LocalizedText>
        </View>
        <TouchableOpacity onPress={onSeeAll}>
          <LocalizedText style={styles.seeAllText}>Xem tất cả</LocalizedText>
        </TouchableOpacity>
      </View>

      {warningPatients.slice(0, 2).map((p) => {
        const isDanger = p.health_status === 'DANGER';
        return (
          <View
            key={p.id}
            style={[
              styles.warningAlertCard,
              {
                backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                borderColor: isDanger ? '#FCA5A5' : '#FCD34D',
              },
            ]}
          >
            <View style={styles.warningAlertTop}>
              <View style={[styles.warningIconSquare, { backgroundColor: isDanger ? '#FEE2E2' : '#FEF3C7' }]}>
                <Ionicons
                  name={isDanger ? 'warning' : 'pulse'}
                  size={18}
                  color={isDanger ? '#DC2626' : '#D97706'}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.warningPatientName, { color: colors.textPrimary }]}>
                  {p.name} ({p.age ? `${p.age} tuổi` : 'Cao tuổi'})
                </Text>
                <Text style={styles.warningVitalText}>
                  Nhịp tim:{' '}
                  <Text style={{ fontWeight: '700', color: '#DC2626' }}>
                    {p.is_online && p.heart_rate != null ? `${p.heart_rate} bpm` : '-- bpm'}
                  </Text>{' '}
                  • SpO2:{' '}
                  <Text style={{ fontWeight: '700', color: '#059669' }}>
                    {p.is_online && p.spo2 != null ? `${p.spo2}%` : '--%'}
                  </Text>
                </Text>
              </View>
            </View>

            <View style={styles.warningActionRow}>
              <TouchableOpacity
                style={[styles.btnOutlineRecord, { borderColor: isDarkMode ? '#334155' : '#DBEAFE' }]}
                onPress={() => onViewPatient(p.id)}
              >
                <Text style={styles.btnOutlineRecordText}>Xem bệnh án</Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.btnPrimaryAppt} onPress={onBookAppointment}>
                <Ionicons name="calendar-outline" size={13} color="#FFFFFF" style={{ marginRight: 4 }} />
                <Text style={styles.btnPrimaryApptText}>Đặt lịch ngay</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </View>
  );
};

interface PatientQuickStripProps {
  patients: PatientCardData[];
  activePatientId?: string;
  nowMs: number;
  isDarkMode: boolean;
  colors: any;
  onSeeAll: () => void;
  onSelectPatient: (patientId: string) => void;
}

/** Dải avatar cuộn ngang cho phép bác sĩ chuyển nhanh bệnh nhân đang theo dõi */
export const PatientQuickStrip: React.FC<PatientQuickStripProps> = ({
  patients,
  activePatientId,
  nowMs,
  isDarkMode,
  colors,
  onSeeAll,
  onSelectPatient,
}) => {
  // Ẩn thanh chọn bệnh nhân đang theo dõi khi bác sĩ chưa quản lý bệnh nhân nào.
  if (patients.length === 0) return null;

  return (
    <View style={[styles.patientSelectorSection, { marginTop: 14 }]}>
      <View style={styles.sectionHeaderCompact}>
        <LocalizedText style={[styles.selectorHeading, { color: colors.textPrimary }]}>
          Bệnh nhân đang theo dõi
        </LocalizedText>
        <TouchableOpacity onPress={onSeeAll}>
          <LocalizedText style={styles.seeAllText}>Tất cả ({patients.length})</LocalizedText>
        </TouchableOpacity>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.patientAvatarStrip}>
        {patients.map((p) => {
          const isSelected = p.id === activePatientId;
          const online = isPatientOnline(p, nowMs);
          // Màu viền avatar phản ánh trạng thái trực tuyến và mức độ sinh hiệu
          const ringColor = !online ? '#CBD5E1' : p.health_status === 'DANGER' ? '#EF4444' : p.health_status === 'WARNING' ? '#F59E0B' : '#10B981';

          return (
            <TouchableOpacity
              key={p.id}
              onPress={() => onSelectPatient(p.id)}
              style={[
                styles.avatarPillItem,
                isSelected && {
                  backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                  borderColor: '#2563EB',
                  borderWidth: 1.5,
                },
              ]}
              activeOpacity={0.8}
            >
              <View style={[styles.stripAvatarRing, { borderColor: ringColor }]}>
                {p.avatar_url ? (
                  <Image source={{ uri: getPatientAvatarUrl(p.avatar_url)! }} style={styles.stripAvatarImg} />
                ) : (
                  <View style={[styles.stripAvatarPlaceholder, { backgroundColor: ringColor }]}>
                    <Text style={styles.stripAvatarLetter}>{getPatientInitial(p.name)}</Text>
                  </View>
                )}
              </View>
              <Text
                style={[
                  styles.stripPatientName,
                  { color: isSelected ? '#2563EB' : colors.textPrimary },
                  isSelected && { fontWeight: '700' },
                ]}
                numberOfLines={1}
              >
                {p.name.replace(/^(cụ|bác|ông|bà)\s+/i, '')}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
};

interface HeroHealthCardProps {
  patient: PatientCardData | null;
  nowMs: number;
  onPress: (patientId: string) => void;
}

/** Thẻ Hero tổng quan sức khỏe bệnh nhân gồm điểm an toàn (/100), nhịp tim, SpO2 và thiết bị Smartband */
export const HeroHealthCard: React.FC<HeroHealthCardProps> = ({ patient, nowMs, onPress }) => {
  // Trả về null để tránh lỗi render thẻ tổng quan khi chưa chọn bệnh nhân cụ thể.
  if (!patient) return null;
  // Tính điểm an toàn và nhãn trạng thái dựa trên tín hiệu trực tuyến
  const activeOnline = isPatientOnline(patient, nowMs);
  const safetyScore = getSafetyScore(patient, activeOnline);
  const statusColor = !activeOnline
    ? '#94A3B8'
    : patient.health_status === 'DANGER'
      ? '#EF4444'
      : patient.health_status === 'WARNING'
        ? '#F59E0B'
        : '#34D399';
  const statusLabel = !activeOnline
    ? 'Chờ tín hiệu'
    : patient.health_status === 'DANGER'
      ? 'Nguy cấp'
      : patient.health_status === 'WARNING'
        ? 'Cần chú ý'
        : 'Sinh hiệu ổn định';

  return (
    <TouchableOpacity style={styles.heroHealthCard} activeOpacity={0.92} onPress={() => onPress(patient.id)}>
      <View style={styles.heroCardTop}>
        <View style={[styles.heroScoreCircle, { borderColor: statusColor }]}>
          <Text style={styles.heroScoreVal}>{safetyScore}</Text>
          <Text style={styles.heroScoreMax}>/100</Text>
        </View>

        <View style={styles.heroPatientMeta}>
          <View style={styles.heroStatusBadge}>
            <View style={[styles.heroStatusDot, { backgroundColor: statusColor }]} />
            <Text style={styles.heroStatusText}>{statusLabel}</Text>
          </View>

          <Text style={styles.heroPatientName} numberOfLines={1}>
            {patient.name} • {patient.age ? `${patient.age} tuổi` : 'Cao tuổi'}
          </Text>
          <Text style={styles.heroAddressText} numberOfLines={1}>
            {getPatientAddress(patient)}
          </Text>
        </View>

        <View style={styles.heroChevronWrap}>
          <Ionicons name="chevron-forward" size={18} color="#FFFFFF" />
        </View>
      </View>

      <View style={styles.glassPillsRow}>
        {[
          {
            icon: 'heart',
            color: activeOnline ? '#F87171' : '#E2E8F0',
            label: 'Nhịp tim',
            val: activeOnline && patient.heart_rate ? `${patient.heart_rate} bpm` : '-- bpm',
            flex: 0.95,
          },
          {
            icon: 'water',
            color: activeOnline ? '#67E8F9' : '#E2E8F0',
            label: 'SpO2',
            val: activeOnline && patient.spo2 ? `${patient.spo2}%` : '--%',
            flex: 0.75,
          },
          {
            icon: 'watch-outline',
            color: activeOnline ? '#6EE7B7' : '#E2E8F0',
            label: 'Smartband',
            val: activeOnline ? (patient.device_name || patient.device_id || 'Smartband') : 'Chờ tín hiệu',
            flex: 1.55,
            isDevice: true,
          },
        ].map((pill) => (
          <View key={pill.label} style={[styles.glassPill, { flex: pill.flex }]}>
            <View style={styles.pillIconRow}>
              <Ionicons name={pill.icon as any} size={14} color={pill.color} />
              <Text style={styles.glassPillLabel} numberOfLines={1}>
                {pill.label}
              </Text>
            </View>
            <Text
              style={[
                styles.glassPillVal,
                pill.isDevice && styles.glassPillValCompact,
                !activeOnline && { color: '#CBD5E1' },
              ]}
              numberOfLines={pill.isDevice ? 2 : 1}
            >
              {pill.val}
            </Text>
          </View>
        ))}
      </View>
    </TouchableOpacity>
  );
};
