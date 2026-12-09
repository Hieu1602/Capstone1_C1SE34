/**
 * ============================================================================
 * TỔNG QUAN FILE: AppointmentCard.tsx (apps/mobile/src/features/doctor/components/appointments/)
 * ============================================================================
 * - Vai trò: Vẽ 1 thẻ lịch khám trên dòng thời gian (Timeline) trong app Bác sĩ.
 * - Cấu trúc thẻ:
 *   + Cột trái: Giờ khám, ngày/tháng và đường nối chấm tròn timeline.
 *   + Khối phải: Tên loại khám, nhãn trạng thái, thông tin bệnh nhân, dặn dò/lý do hủy,
 *     trạng thái xác nhận từ gia đình và các nút thao tác (Xác nhận / Hồ sơ / Đã khám / Dời / Hủy / Xóa).
 * - Ai dùng: Màn hình Lịch khám Bác sĩ (DoctorAppointmentsScreen).
 * ============================================================================
 */
import React from 'react';
import { View, TouchableOpacity, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';
import { AppointmentItem, getPatientAvatarUrl } from '../types';
import { AppointmentHistoryLine } from '../AppointmentHistoryLine';
import {
  getCleanAppointmentTitle,
  isAppointmentFamilyConfirmed,
  stripDoctorAppointmentTags,
} from '../../utils/dateUtils';
import { appointmentComponentStyles as styles } from './appointmentComponents.styles';

const RECURRENCE_LABELS: Record<string, string> = {
  WEEKLY: 'Hàng tuần',
  MONTHLY: 'Hàng tháng',
  QUARTERLY: 'Hàng quý',
};

/**
 * Hàm getStatusPillConfig: Tính màu nền, màu chữ và nhãn tiếng Việt cho huy hiệu trạng thái lịch hẹn.
 * - Tham số: `status` (UPCOMING/CONFIRMED/COMPLETED/CANCELLED), các cờ `isUpcoming`/`isCompleted`/`isOverdue`, và `isDarkMode`.
 * - Trả về: Object `{ bg, color, label }` để gắn style lên badge.
 */
const getStatusPillConfig = (
  status: string | undefined,
  isUpcoming: boolean,
  isCompleted: boolean,
  isOverdue: boolean,
  isDarkMode: boolean
) => {
  if (isUpcoming) {
    if (isOverdue) {
      return {
        bg: isDarkMode ? '#7C2D1266' : '#FFF7ED',
        color: isDarkMode ? '#FDBA74' : '#C2410C',
        label: 'QUÁ GIỜ',
      };
    }
    // Trả về cấu hình màu xanh lá và nhãn ĐÃ XÁC NHẬN cho thẻ lịch hẹn sắp tới đã được xác nhận.
    if (status === 'CONFIRMED') {
      return {
        bg: isDarkMode ? '#064E3B66' : '#D1FAE5',
        color: isDarkMode ? '#34D399' : '#059669',
        label: 'ĐÃ XÁC NHẬN',
      };
    }
    return {
      bg: isDarkMode ? '#78350F55' : '#FEF3C7',
      color: isDarkMode ? '#FBBF24' : '#D97706',
      label: 'SẮP TỚI',
    };
  }
  if (isCompleted) {
    return {
      bg: isDarkMode ? '#064E3B66' : '#D1FAE5',
      color: isDarkMode ? '#34D399' : '#059669',
      label: 'ĐÃ KHÁM XONG',
    };
  }
  return {
    bg: isDarkMode ? '#7F1D1D55' : '#FEE2E2',
    color: isDarkMode ? '#FCA5A5' : '#DC2626',
    label: 'ĐÃ HỦY',
  };
};

/**
 * Hàm formatTimelineTime: Tách chuỗi ISO thời gian hẹn thành giờ (HH:mm) và ngày (dd/MM) hiển thị ở trục trái.
 * - Tham số: `scheduledAt` (chuỗi ngày giờ ISO).
 * - Trả về: `{ time, dateStr }` (nếu chuỗi lỗi hoặc trống thì trả về `'--:--'`).
 */
const formatTimelineTime = (scheduledAt?: string) => {
  if (!scheduledAt) return { time: '--:--', dateStr: '--' };
  // Chống văng lỗi khi parse chuỗi thời gian lịch hẹn sai định dạng và trả về chuỗi giờ ngày dự phòng.
  try {
    const d = new Date(scheduledAt);
    if (isNaN(d.getTime())) return { time: scheduledAt, dateStr: '--' };
    return {
      time: d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false }),
      dateStr: d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' }),
    };
  } catch {
    return { time: '--:--', dateStr: '--' };
  }
};

/** Đầu vào (Props) truyền vào thẻ lịch khám AppointmentCard */
export interface AppointmentCardProps {
  /** Dữ liệu chi tiết 1 lịch hẹn */
  appointment: AppointmentItem;
  /** True nếu là thẻ đầu tiên -> ẩn nửa đường kẻ timeline phía trên */
  isFirst?: boolean;
  /** True nếu là thẻ cuối cùng -> ẩn nửa đường kẻ timeline phía dưới */
  isLast?: boolean;
  /** True nếu lịch này đang diễn ra hoặc sắp tới ngay -> hiện nhãn "BÂY GIỜ" */
  isCurrentOrNext?: boolean;
  /** True nếu đã quá giờ hẹn mà chưa hoàn tất -> hiện màu cam "QUÁ GIỜ" */
  isOverdue?: boolean;
  /** Mở màn hình hồ sơ chi tiết của bệnh nhân theo `patientId` */
  onViewPatient: (patientId: string) => void;
  /** Bác sĩ xác nhận lịch hẹn do gia đình yêu cầu */
  onConfirm?: (aptId: string) => void;
  /** Đánh dấu lịch hẹn đã khám xong */
  onMarkCompleted: (aptId: string) => void;
  /** Mở form dời/chỉnh sửa lịch hẹn */
  onEdit: (apt: AppointmentItem) => void;
  /** Mở hộp thoại hủy lịch hẹn */
  onCancel?: (apt: AppointmentItem) => void;
  /** Xóa vĩnh viễn lịch đã hoàn tất/đã hủy */
  onDelete: (aptId: string, examType: string) => void;
  /** Bật/tắt giao diện nền tối */
  isDarkMode: boolean;
  /** Bảng màu theo theme */
  colors: any;
}

/**
 * Component AppointmentCard: Vẽ 1 thẻ lịch hẹn trên trục thời gian của Bác sĩ.
 * - Đầu vào: object `appointment`, các cờ vị trí (`isFirst`, `isLast`, `isOverdue`, `isCurrentOrNext`) và callback hành động.
 * - Đầu ra: JSX thẻ lịch khám đầy đủ thông tin và nút thao tác phù hợp trạng thái.
 */
export const AppointmentCard: React.FC<AppointmentCardProps> = ({
  appointment: apt,
  isFirst = false,
  isLast = false,
  isCurrentOrNext = false,
  isOverdue = false,
  onViewPatient,
  onConfirm,
  onMarkCompleted,
  onEdit,
  onCancel,
  onDelete,
  isDarkMode,
  colors,
}) => {
  // Bước 1: Phân loại trạng thái hiện tại của lịch hẹn và xem lịch này do gia đình gửi yêu cầu hay bác sĩ tự tạo
  const isUpcoming = apt.status === 'UPCOMING' || apt.status === 'CONFIRMED';
  const isCompleted = apt.status === 'COMPLETED';
  const isCancelled = apt.status === 'CANCELLED';
  const isFamilyRequested = Boolean(apt.created_by && apt.doctor_id && String(apt.created_by) !== String(apt.doctor_id));
  const isFamilyConfirmed = isAppointmentFamilyConfirmed(apt);

  const cleanInstructions = stripDoctorAppointmentTags(
    apt.instructions || (isFamilyRequested ? apt.clinical_notes : '')
  );
  const initial = (apt.patient_name || 'B').trim().split(/\s+/).slice(-1)[0][0]?.toUpperCase() || 'B';
  const isHomeVisit = apt.visit_type === 'HOME_VISIT' || apt.exam_type === 'HOME_VISIT';
  const recurrenceLabel = apt.recurrence_pattern ? RECURRENCE_LABELS[apt.recurrence_pattern] ?? null : null;
  const timeFormatted = formatTimelineTime(apt.scheduled_at);
  const nodeColor = isCompleted ? '#059669' : isUpcoming ? '#2563EB' : '#DC2626';
  const statusPill = getStatusPillConfig(apt.status, isUpcoming, isCompleted, isOverdue, isDarkMode);

  return (
    <View style={styles.timelineRow}>
      {/* CỘT MỐC GIỜ BÊN TRÁI (TIMELINE AXIS) */}
      <View style={styles.timelineAxisCol}>
        <LocalizedText style={[styles.timelineTimeText, { color: colors.textPrimary }]}>
          {timeFormatted.time}
        </LocalizedText>
        <LocalizedText style={[styles.timelineDateText, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
          {timeFormatted.dateStr}
        </LocalizedText>

        <View style={styles.timelineTrackWrap}>
          {!isFirst && <View style={[styles.timelineTrackLine, { backgroundColor: isDarkMode ? '#334155' : '#CBD5E1' }]} />}
          <View
            style={[
              styles.timelineNode,
              {
                borderColor: nodeColor,
                backgroundColor: isUpcoming ? '#EFF6FF' : isCompleted ? '#ECFDF5' : '#FEF2F2',
              },
            ]}
          >
            <View style={[styles.timelineNodeCore, { backgroundColor: nodeColor }]} />
          </View>
          {!isLast && <View style={[styles.timelineTrackLine, { backgroundColor: isDarkMode ? '#334155' : '#CBD5E1' }]} />}
        </View>
      </View>

      {/* THẺ CA KHÁM BÊN PHẢI TRỤC */}
      <View style={{ flex: 1, minWidth: 0, paddingBottom: 16 }}>
        {isCurrentOrNext && (
          <View style={styles.nowIndicatorRow}>
            <View style={styles.nowBadge}>
              <View style={styles.nowDot} />
              <LocalizedText style={styles.nowBadgeText}>BÂY GIỜ</LocalizedText>
            </View>
            <View style={[styles.nowDashedLine, { borderColor: isDarkMode ? '#10B98166' : '#10B98199' }]} />
          </View>
        )}

        <View
          style={[
            styles.aptCard,
            {
              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
              borderColor: isUpcoming ? '#3B82F644' : isCompleted ? '#10B98133' : '#EF444433',
            },
          ]}
        >
          <View style={styles.cardTopRow}>
            <View style={styles.examTypeHeader}>
              <Ionicons
                name={isHomeVisit ? 'home' : apt.visit_type === 'TELEHEALTH' ? 'videocam' : 'business'}
                size={14}
                color="#2563EB"
                style={{ marginRight: 5 }}
              />
              <LocalizedText style={[styles.examTypeHeaderText, { color: colors.textPrimary }]} numberOfLines={1}>
                {getCleanAppointmentTitle(apt)}
              </LocalizedText>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {recurrenceLabel && (
                <View style={styles.recurrencePill}>
                  <Ionicons name="repeat" size={10} color="#7C3AED" style={{ marginRight: 2 }} />
                  <LocalizedText style={styles.recurrencePillText}>{recurrenceLabel}</LocalizedText>
                </View>
              )}

              <View style={[styles.statusPill, { backgroundColor: statusPill.bg }]}>
                <LocalizedText style={[styles.statusPillText, { color: statusPill.color }]}>
                  {statusPill.label}
                </LocalizedText>
              </View>
            </View>
          </View>

          <View style={styles.patientRow}>
            <View style={styles.patientAvatar}>
              {apt.patient_avatar_url || (apt.patient_name && apt.patient_name.includes('Nguyễn Văn A')) ? (
                <Image
                  source={{
                    uri: getPatientAvatarUrl(
                      apt.patient_avatar_url || '/static/faces/fc51dc68-3ea2-4394-ac4b-906364ae425d.jpg'
                    )!,
                  }}
                  style={styles.patientAvatarImg}
                  resizeMode="cover"
                />
              ) : (
                <LocalizedText style={styles.patientAvatarText}>{initial}</LocalizedText>
              )}
            </View>
            <View style={{ flex: 1, minWidth: 0, marginLeft: 10 }}>
              <LocalizedText style={[styles.patientName, { color: colors.textPrimary }]}>
                {apt.patient_name}
              </LocalizedText>
              {apt.location ? (
                <LocalizedText
                  style={[styles.aptMetaText, { color: isDarkMode ? '#94A3B8' : '#64748B', lineHeight: 17 }]}
                >
                  📍 {apt.location}
                </LocalizedText>
              ) : null}
            </View>
          </View>

          {cleanInstructions ? (
            <View style={[styles.instructionsBox, { backgroundColor: isDarkMode ? '#0F172A88' : '#F8FAFC' }]}>
              <LocalizedText style={[styles.instructionsText, { color: isDarkMode ? '#CBD5E1' : '#475569' }]}>
                📝 <LocalizedText style={{ fontWeight: '700' }}>Dặn dò:</LocalizedText> {cleanInstructions}
              </LocalizedText>
            </View>
          ) : null}

          {isCancelled && apt.cancellation_reason ? (
            <View
              style={[
                styles.cancelReasonBox,
                { backgroundColor: isDarkMode ? '#450A0A44' : '#FEF2F2', borderColor: '#EF444444' },
              ]}
            >
              <Ionicons name="alert-circle" size={14} color="#DC2626" style={{ marginRight: 5, marginTop: 1 }} />
              <LocalizedText
                style={[styles.cancelReasonText, { color: isDarkMode ? '#FCA5A5' : '#B91C1C' }]}
              >
                <LocalizedText style={{ fontWeight: '700' }}>Lý do hủy:</LocalizedText> {apt.cancellation_reason}
              </LocalizedText>
            </View>
          ) : null}

          <AppointmentHistoryLine
            appointmentId={apt.id}
            lastEvent={apt.last_event}
            createdAt={apt.created_at}
            isDarkMode={isDarkMode}
          />

          {isUpcoming && (
            <View style={styles.metaBadgesRow}>
              <View
                style={[
                  styles.familyBadge,
                  isFamilyConfirmed
                    ? {
                        backgroundColor: isDarkMode ? '#064E3B66' : '#ECFDF5',
                        borderColor: isDarkMode ? '#10B98166' : '#10B98155',
                      }
                    : {
                        backgroundColor: isDarkMode ? '#78350F55' : '#FEF3C7',
                        borderColor: isDarkMode ? '#F59E0B66' : '#F59E0B66',
                      },
                ]}
              >
                <Ionicons
                  name={isFamilyConfirmed ? 'checkmark-circle' : 'hourglass-outline'}
                  size={12}
                  color={isFamilyConfirmed ? (isDarkMode ? '#34D399' : '#059669') : (isDarkMode ? '#FBBF24' : '#D97706')}
                  style={{ marginRight: 4 }}
                />
                <LocalizedText
                  style={[
                    styles.familyBadgeText,
                    { color: isFamilyConfirmed ? (isDarkMode ? '#6EE7B7' : '#047857') : (isDarkMode ? '#FDE68A' : '#92400E') },
                  ]}
                >
                  {isFamilyConfirmed
                    ? isFamilyRequested
                      ? 'Bác sĩ đã xác nhận lịch'
                      : 'Gia đình đã xác nhận đón tiếp'
                    : isFamilyRequested
                      ? 'Gia đình yêu cầu — Chờ BS xác nhận'
                      : 'Chờ gia đình xác nhận'}
                </LocalizedText>
              </View>
            </View>
          )}

          <View style={[styles.actionGroup, { borderTopColor: isDarkMode ? '#334155' : '#E2E8F0' }]}>
            {isUpcoming && isFamilyRequested && apt.status === 'UPCOMING' && onConfirm && (
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[styles.btnComplete, { backgroundColor: '#0284C7', shadowColor: '#0284C7' }]}
                  onPress={() => onConfirm(apt.id)}
                  activeOpacity={0.85}
                >
                  <Ionicons name="checkmark-done" size={15} color="#FFFFFF" style={{ marginRight: 4 }} />
                  <LocalizedText style={styles.btnCompleteText} numberOfLines={1}>
                    Xác nhận
                  </LocalizedText>
                </TouchableOpacity>
              </View>
            )}

            <View style={styles.actionRow}>
              <TouchableOpacity
                style={[
                  styles.btnViewPatient,
                  { backgroundColor: isDarkMode ? '#1E293B' : '#EFF6FF', borderColor: isDarkMode ? '#334155' : '#BFDBFE' },
                ]}
                onPress={() => onViewPatient(apt.patient_id)}
                activeOpacity={0.75}
              >
                <Ionicons name="document-text" size={14} color="#2563EB" style={{ marginRight: 4 }} />
                <LocalizedText style={styles.btnViewPatientText} numberOfLines={1}>
                  Hồ sơ
                </LocalizedText>
              </TouchableOpacity>

              {isUpcoming && (
                <TouchableOpacity
                  style={styles.btnComplete}
                  onPress={() => onMarkCompleted(apt.id)}
                  activeOpacity={0.85}
                >
                  <Ionicons name="checkmark-circle" size={15} color="#FFFFFF" style={{ marginRight: 4 }} />
                  <LocalizedText style={styles.btnCompleteText} numberOfLines={1}>
                    Đã khám
                  </LocalizedText>
                </TouchableOpacity>
              )}

              {!isUpcoming && (
                <TouchableOpacity
                  style={[
                    styles.btnDelete,
                    { backgroundColor: isDarkMode ? '#450A0A55' : '#FEE2E2', borderColor: isDarkMode ? '#7F1D1D55' : '#FECACA' },
                  ]}
                  onPress={() => onDelete(apt.id, apt.exam_type || 'Khám bệnh')}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="trash-outline" size={15} color="#DC2626" />
                </TouchableOpacity>
              )}
            </View>

            {isUpcoming && (
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[
                    styles.btnSecondaryAction,
                    { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#475569' : '#CBD5E1' },
                  ]}
                  onPress={() => onEdit(apt)}
                  activeOpacity={0.75}
                >
                  <Ionicons name="calendar-outline" size={14} color={isDarkMode ? '#E2E8F0' : '#334155'} style={{ marginRight: 5 }} />
                  <LocalizedText style={[styles.btnSecondaryText, { color: isDarkMode ? '#E2E8F0' : '#334155' }]} numberOfLines={1}>
                    Dời lịch
                  </LocalizedText>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.btnSecondaryAction,
                    { backgroundColor: isDarkMode ? '#450A0A44' : '#FFFFFF', borderColor: isDarkMode ? '#7F1D1D' : '#FECACA' },
                  ]}
                  onPress={() => (onCancel ? onCancel(apt) : onDelete(apt.id, apt.exam_type || 'Khám bệnh'))}
                  activeOpacity={0.75}
                >
                  <Ionicons name="close-circle-outline" size={15} color="#DC2626" style={{ marginRight: 5 }} />
                  <LocalizedText style={[styles.btnSecondaryText, { color: isDarkMode ? '#FCA5A5' : '#DC2626' }]} numberOfLines={1}>
                    Hủy lịch
                  </LocalizedText>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>
      </View>
    </View>
  );
};
