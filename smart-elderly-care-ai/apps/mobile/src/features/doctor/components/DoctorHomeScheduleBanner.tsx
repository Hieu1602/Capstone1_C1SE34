/**
 * TỔNG QUAN FILE:
 * Banner tóm tắt lịch khám hôm nay (`TodayScheduleBanner`) trên Trang chủ Bác sĩ,
 * hiển thị skeleton khi tải, trạng thái xác nhận từ gia đình hoặc lịch khám kế tiếp.
 */
// Component banner hiển thị lịch khám hôm nay (skeleton tải, lịch kế tiếp hoặc trạng thái trống) cho Bác sĩ
import React from 'react';
import { View, TouchableOpacity, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { AppointmentItem } from './types';
import {
  formatAppointmentDateTimeLabel,
  getCleanAppointmentTitle,
  isAppointmentFamilyConfirmed,
} from '../utils/dateUtils';
import { doctorHomeStyles as styles } from './DoctorHomeComponents.styles';

const doctorBannerImg = require('../../../../assets/images/doctor-banner.png');

/** Ảnh minh họa bác sĩ bên phải thẻ banner lịch khám */
const BannerRightImage: React.FC = () => (
  <View style={styles.bannerRightImageWrap}>
    <Image source={doctorBannerImg} style={styles.doctorBannerImage} resizeMode="cover" />
    <View style={styles.imageFadeOverlay} />
  </View>
);

export interface TodayScheduleBannerProps {
  loading: boolean;
  hasPatients: boolean;
  nextAppointment: AppointmentItem | null;
  isDarkMode: boolean;
  colors: any;
  onSeeAll: () => void;
  onPressAppointment: () => void;
}

/** Banner tóm tắt lịch khám hôm nay trên Trang chủ Bác sĩ */
export const TodayScheduleBanner: React.FC<TodayScheduleBannerProps> = ({
  loading,
  hasPatients,
  nextAppointment,
  isDarkMode,
  colors,
  onSeeAll,
  onPressAppointment,
}) => {
  // Kiểm tra phía gia đình đã xác nhận lịch hẹn hay chưa
  const isFamilyConfirmed = nextAppointment ? isAppointmentFamilyConfirmed(nextAppointment) : false;

  return (
    <View style={[styles.sectionArea, { marginTop: 8 }]}>
      <View style={styles.sectionHeaderRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="calendar" size={18} color="#2563EB" />
          <LocalizedText style={[styles.sectionTitle, { color: colors.textPrimary }]}>Lịch khám hôm nay</LocalizedText>
        </View>
        <TouchableOpacity onPress={onSeeAll}>
          <LocalizedText style={styles.seeAllText}>Xem tất cả</LocalizedText>
        </TouchableOpacity>
      </View>

      {loading && !nextAppointment && !hasPatients ? (
        <View
          style={[
            styles.scheduleBannerCard,
            {
              backgroundColor: isDarkMode ? '#1E293B' : '#E2E8F0',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: 16,
            },
          ]}
        >
          <View style={{ flex: 1, gap: 10, justifyContent: 'center', paddingRight: 12 }}>
            <View style={{ width: '70%', height: 16, borderRadius: 8, backgroundColor: isDarkMode ? '#334155' : '#CBD5E1' }} />
            <View style={{ width: '90%', height: 12, borderRadius: 6, backgroundColor: isDarkMode ? '#334155' : '#CBD5E1' }} />
            <View style={{ width: 110, height: 30, borderRadius: 12, backgroundColor: isDarkMode ? '#334155' : '#CBD5E1', marginTop: 4 }} />
          </View>
          <View style={{ width: 96, height: '100%', borderRadius: 14, backgroundColor: isDarkMode ? '#334155' : '#CBD5E1' }} />
        </View>
      ) : nextAppointment ? (
        <TouchableOpacity style={styles.scheduleBannerCard} activeOpacity={0.92} onPress={onPressAppointment}>
          <View style={styles.cardGradientLayer} />
          <View style={styles.bannerLeftContent}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              <View style={[styles.nextTagBadge, { marginBottom: 0 }]}>
                <Ionicons name="calendar" size={11} color="#FFFFFF" style={{ marginRight: 4 }} />
                <LocalizedText style={styles.nextTagText}>Lịch khám kế tiếp</LocalizedText>
              </View>
              <View
                style={[
                  styles.nextTagBadge,
                  {
                    marginBottom: 0,
                    backgroundColor: isFamilyConfirmed ? 'rgba(16,185,129,0.28)' : 'rgba(245,158,11,0.28)',
                  },
                ]}
              >
                <Ionicons
                  name={isFamilyConfirmed ? 'checkmark-circle' : 'hourglass-outline'}
                  size={11}
                  color="#FFFFFF"
                  style={{ marginRight: 3 }}
                />
                <LocalizedText style={styles.nextTagText}>
                  {isFamilyConfirmed ? 'Đã xác nhận' : 'Chờ xác nhận'}
                </LocalizedText>
              </View>
            </View>
            <LocalizedText style={styles.bannerPatientName} numberOfLines={1}>
              {nextAppointment.patient_name || 'Bệnh nhân'}
            </LocalizedText>
            <LocalizedText style={styles.bannerReasonText} numberOfLines={2}>
              {getCleanAppointmentTitle(nextAppointment)} • {nextAppointment.visit_type === 'CLINIC' ? 'Phòng khám' : 'Tại nhà'}
            </LocalizedText>
            <View style={styles.bannerTimeContainer}>
              <Ionicons name="time" size={13} color="#FFFFFF" style={{ marginRight: 5 }} />
              <LocalizedText style={styles.bannerTimeText}>{formatAppointmentDateTimeLabel(nextAppointment.scheduled_at)}</LocalizedText>
            </View>
          </View>
          <BannerRightImage />
        </TouchableOpacity>
      ) : (
        <View style={styles.scheduleBannerCard}>
          <View style={styles.cardGradientLayer} />
          <View style={styles.bannerLeftContent}>
            <LocalizedText style={styles.emptyCardTitle} numberOfLines={2}>Hôm nay không có lịch khám nào</LocalizedText>
            <LocalizedText style={styles.emptyCardSub} numberOfLines={2}>
              Bác sĩ có thể chủ động lên lịch thăm khám định kỳ cho các bệnh nhân.
            </LocalizedText>
            <TouchableOpacity style={styles.btnWhiteAddSchedule} activeOpacity={0.85} onPress={onSeeAll}>
              <Ionicons name="add-circle" size={16} color="#2563EB" style={{ marginRight: 4 }} />
              <LocalizedText style={styles.btnWhiteAddScheduleText}>Đặt lịch mới</LocalizedText>
            </TouchableOpacity>
          </View>
          <BannerRightImage />
        </View>
      )}
    </View>
  );
};
