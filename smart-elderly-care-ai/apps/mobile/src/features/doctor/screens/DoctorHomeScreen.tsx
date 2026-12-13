/**
 * TỔNG QUAN FILE: DoctorHomeScreen.tsx (apps/mobile/src/features/doctor/screens/DoctorHomeScreen.tsx)
 * - Vai trò: Màn hình Trang chủ dành riêng cho Bác sĩ gia đình trên ứng dụng di động, hiển thị tóm tắt sức khỏe
 *   bệnh nhân ưu tiên, danh sách bệnh nhân nhanh, cảnh báo lâm sàng, lời mời vào hộ gia đình và lịch khám hôm nay.
 * - Nơi sử dụng: Tab Trang chủ khi đăng nhập bằng tài khoản `doctor` trong `apps/mobile`.
 * - Luồng dữ liệu: Đọc cache cục bộ từ AsyncStorage để hiển thị tức thì -> gọi đồng thời các API trong `fetchData()`
 *   -> lắng nghe WebSocket `alertsWS` -> đồng bộ trạng thái đọc thông báo.
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  StatusBar,
  Image,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Colors } from '../../../theme/colors';
import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { useAlertStore } from '../../../store/useAlertStore';
import { useDoctorAppointmentsStore } from '../../../store/useDoctorAppointmentsStore';
import { useDoctorPatientsStore } from '../../../store/useDoctorPatientsStore';
import { householdApi, usersApi } from '../../../services/api';
import { toLocalYMD, getLocalTodayYMD } from '../utils/dateUtils';
import { alertsWS } from '../../../services/websocket';
import { resolveAvatarUrl } from '../../auth/hooks/useProfileManager';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import AdminMarqueeBanner from '../../../components/AdminMarqueeBanner';
import {
  PatientCardData,
  STANDARD_PATIENT_NAMES,
  normalizePatientsList,
} from '../components/types';
import { AppointmentDetailModal } from '../components';
import NotificationsBottomSheet from '../components/NotificationsBottomSheet';
import {
  loadReadState,
  subscribeReadState,
  syncReadsFromServer,
} from '../components/notifications/notificationReadSync';
import { buildUnifiedNotifications } from '../components/notifications/notificationHelpers';
import {
  withTimeout,
  formatAptTime,
  DoctorInviteCard,
  TodayScheduleBanner,
  ClinicalWarningsSection,
  PatientQuickStrip,
  HeroHealthCard,
} from '../components/DoctorHomeComponents';
import { getDoctorInitial } from '../utils/text';

export { STANDARD_PATIENT_NAMES, normalizePatientsList };

const DOCTOR_HOME_CACHE_KEY = '@seca_doctor_home_cache_v1';

/**
 * Màn hình Trang chủ tổng quan của Bác sĩ gia đình với cảnh báo lâm sàng, danh sách bệnh nhân và lịch khám.
 *
 * @returns Giao diện Dashboard di động dành cho bác sĩ.
 */
export default function DoctorHomeScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const { isDarkMode, colors } = useTheme();
  const { userId, userName, avatarUrl, avatar_url } = useAuthStore();
  // Chuẩn hóa URI ảnh đại diện bác sĩ, bỏ qua blob URL tạm thời
  const doctorAvatarUri = (() => {
    const raw = avatarUrl || avatar_url;
    return raw && !raw.startsWith('blob:') ? resolveAvatarUrl(raw) : null;
  })();
  const { incidents, fetchNotifications: fetchIncidents } = useAlertStore();

  const {
    appointments,
    fetchAppointments: fetchSharedAppointments,
    setAppointments: setSharedAppointments,
  } = useDoctorAppointmentsStore();
  const {
    patients,
    fetchPatients: fetchSharedPatients,
    setPatients: setSharedPatients,
  } = useDoctorPatientsStore();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState(false);
  const [notifModalVisible, setNotifModalVisible] = useState(false);
  const [hasUnreadNotifs, setHasUnreadNotifs] = useState(false);
  const [respondingInviteId, setRespondingInviteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const todayYMD = getLocalTodayYMD();
  // Lọc và sắp xếp lịch hẹn hợp lệ trong ngày hôm nay theo thời gian
  const todayAppointments = useMemo(
    () =>
      appointments
        .filter((apt) => apt.scheduled_at && apt.status !== 'CANCELLED' && toLocalYMD(apt.scheduled_at) === todayYMD)
        .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()),
    [appointments, todayYMD]
  );
  // Lọc các lịch hẹn sắp tới hoặc đã xác nhận theo thứ tự thời gian
  const upcomingAppointments = useMemo(
    () =>
      appointments
        .filter((a) => a.status === 'UPCOMING' || a.status === 'CONFIRMED')
        .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()),
    [appointments]
  );
  // Chọn lịch hẹn ưu tiên tiếp theo (cho phép trễ tối đa 30 phút so với hiện tại)
  const nextAppointment = useMemo(() => {
    const cutoff = nowMs - 30 * 60 * 1000;
    // Kiểm tra trạng thái lịch hẹn có phải UPCOMING hoặc CONFIRMED để ưu tiên hiển thị lịch khám còn hiệu lực trên trang chủ.
    const isActiveStatus = (s?: string) => s === 'UPCOMING' || s === 'CONFIRMED';
    const activeToday = todayAppointments.find(
      (a) => isActiveStatus(a.status) && new Date(a.scheduled_at).getTime() >= cutoff
    );
    if (activeToday) return activeToday;
    const activeUpcoming = upcomingAppointments.find(
      (a) => new Date(a.scheduled_at).getTime() >= cutoff
    );
    if (activeUpcoming) return activeUpcoming;
    return todayAppointments.find((a) => isActiveStatus(a.status)) || upcomingAppointments[0] || null;
  }, [todayAppointments, upcomingAppointments, nowMs]);

  // 1. Nạp Cache tức thì (0ms) từ AsyncStorage khi mở màn hình
  useEffect(() => {
    AsyncStorage.getItem(DOCTOR_HOME_CACHE_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.patients) && parsed.patients.length > 0) {
          if (useDoctorPatientsStore.getState().patients.length === 0) {
            setSharedPatients(parsed.patients);
          }
          setSelectedPatientId((curr) => curr || parsed.selectedPatientId || parsed.patients[0]?.id || null);
        }
        if (useDoctorAppointmentsStore.getState().appointments.length === 0 && Array.isArray(parsed.appointments)) {
          setSharedAppointments(parsed.appointments);
        }
        setLoading(false);
      })
      .catch(() => {});
  }, [setSharedAppointments, setSharedPatients]);

  // 2. Bộ đếm 10s kiểm tra độ trễ sinh hiệu
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(interval);
  }, []);

  // Đọc ở Doctor Web / thiết bị khác -> tính lại chấm "chưa đọc"
  const [readVersion, setReadVersion] = useState(0);
  // Đăng ký lắng nghe thay đổi trạng thái đã đọc thông báo toàn cục để ép giao diện tính lại số lượng tin chưa đọc.
  useEffect(() => subscribeReadState(() => setReadVersion((v) => v + 1)), []);
  // Đồng bộ trạng thái đã đọc thông báo của bác sĩ từ máy chủ ngay khi userId thay đổi hoặc khi đăng nhập xong.
  useEffect(() => {
    syncReadsFromServer(userId);
  }, [userId]);

  // Tổng hợp danh sách thông báo từ sự cố, bệnh nhân cảnh báo và lịch hẹn để cập nhật chấm đỏ chưa đọc.
  useEffect(() => {
    loadReadState(userId)
      .then(({ ids: readSet }) => {
        const warnPats = patients.filter(
          (p) => Boolean(p.is_online) && (p.health_status === 'WARNING' || p.health_status === 'DANGER')
        );
        const list = buildUnifiedNotifications({
          incidents,
          warningPatients: warnPats,
          patients,
          appointments,
          upcomingAppointments,
          readIds: readSet,
          doctorUserId: userId || undefined,
        });
        setHasUnreadNotifs(list.some((i) => !i.isRead));
      })
      .catch(() => {});
  }, [incidents, patients, appointments, upcomingAppointments, userId, readVersion]);

  /**
   * Tải đồng thời danh sách bệnh nhân, lịch khám, hồ sơ bác sĩ và sự cố (giới hạn timeout 5 giây mỗi API),
   * sau đó lưu lại bản cache vào AsyncStorage để giữ khả năng hiển thị ngoại tuyến.
   */
  const fetchData = useCallback(async () => {
    // Gọi đồng thời API bệnh nhân, lịch hẹn, hồ sơ bác sĩ và sự cố với timeout 5s, giữ cache nếu mất mạng.
    try {
      const [patRes, aptRes, meRes] = await Promise.allSettled([
        withTimeout(fetchSharedPatients(), 5000),
        withTimeout(fetchSharedAppointments(), 5000),
        withTimeout(usersApi.getMe(), 5000),
        withTimeout(fetchIncidents(), 5000),
      ]);

      // Cập nhật họ tên và ảnh đại diện bác sĩ vào AuthStore chỉ khi yêu cầu lấy hồ sơ cá nhân trả về thành công.
      if (meRes.status === 'fulfilled' && meRes.value?.data) {
        const u = meRes.value.data;
        useAuthStore.getState().setProfile({ avatar_url: u.avatar_url, full_name: u.full_name });
        useAuthStore.getState().setAvatar(u.avatar_url || '');
      }

      let nextPatients: PatientCardData[] | null = null;
      let nextSelId: string | null = null;
      // Kiểm tra danh sách bệnh nhân trả về hợp lệ và không rỗng để giữ nguyên hoặc tự chọn bệnh nhân cảnh báo ưu tiên.
      if (patRes.status === 'fulfilled' && Array.isArray(patRes.value) && patRes.value.length > 0) {
        const normalized = patRes.value;
        nextPatients = normalized;
        setSelectedPatientId((curr) => {
          if (curr && normalized.some((p) => p.id === curr)) {
            nextSelId = curr;
            return curr;
          }
          const warn = normalized.find(
            (p) => Boolean(p.is_online) && (p.health_status === 'DANGER' || p.health_status === 'WARNING')
          );
          nextSelId = warn ? warn.id : normalized[0]?.id || null;
          return nextSelId;
        });
      }

      const fetchedApts = aptRes.status === 'fulfilled' && Array.isArray(aptRes.value) ? aptRes.value : null;

      setNowMs(Date.now());

      AsyncStorage.getItem(DOCTOR_HOME_CACHE_KEY)
        .then((prevRaw) => {
          const prev = prevRaw ? JSON.parse(prevRaw) : {};
          return AsyncStorage.setItem(
            DOCTOR_HOME_CACHE_KEY,
            JSON.stringify({
              patients: nextPatients ?? prev.patients ?? [],
              selectedPatientId: nextSelId ?? prev.selectedPatientId ?? null,
              appointments: fetchedApts ?? prev.appointments ?? [],
            })
          );
        })
        .catch(() => {});
    } catch {
      // Giữ nguyên dữ liệu cache hiện tại nếu mạng lỗi
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [fetchIncidents, fetchSharedAppointments, fetchSharedPatients, userId]);

  /**
   * Xử lý bác sĩ chấp nhận hoặc từ chối lời mời tham gia chăm sóc một hộ gia đình,
   * đồng thời xác nhận thông báo sự cố liên quan và tải lại danh sách bệnh nhân.
   *
   * @param incident Bản ghi sự cố/thông báo chứa lời mời vào nhà và mã thành viên.
   * @param action Hành động phản hồi của bác sĩ (`accept` để đồng ý, `reject` để từ chối).
   */
  const handleRespondHouseInvite = async (incident: any, action: 'accept' | 'reject') => {
    // Gửi phản hồi lời mời vào nhà kèm xác nhận sự cố qua API, bắt lỗi mạng hoặc quyền để báo thử lại.
    try {
      setRespondingInviteId(incident.id);
      const memberIdMatch = (incident.notes || incident.note || '')?.match(/MEMBER_ID:([a-fA-F0-9-]+)/);
      const memberId = memberIdMatch ? memberIdMatch[1] : (incident.device_id || incident.id);

      await householdApi.respondHouseInvite(memberId, action);
      await useAlertStore.getState().acknowledgeIncident(
        incident.id,
        action === 'accept' ? 'Đã đồng ý vào nhà' : 'Đã từ chối vào nhà',
        userName || 'Bác sĩ'
      );

      await Promise.allSettled([fetchIncidents(), fetchData()]);

      Alert.alert(
        action === 'accept' ? 'Đã tham gia căn nhà' : 'Đã từ chối',
        action === 'accept'
          ? 'Bạn đã xác nhận đồng ý tham gia căn nhà! Các bệnh nhân trong căn nhà đã được thêm vào danh sách theo dõi của bạn.'
          : 'Bạn đã từ chối lời mời tham gia căn nhà.'
      );
    } catch (err: any) {
      console.warn('handleRespondHouseInvite error:', err);
      Alert.alert('Lỗi', err.response?.data?.detail || 'Không thể phản hồi lời mời. Vui lòng thử lại.');
    } finally {
      setRespondingInviteId(null);
    }
  };

  // Tải dữ liệu trang chủ và kết nối WebSocket lắng nghe sự kiện sinh hiệu thời gian thực để cập nhật trạng thái bệnh nhân.
  useEffect(() => {
    fetchData();
    alertsWS.connect();
    const unsub = alertsWS.subscribe((event: any) => {
      const evtType = String(event?.type || '');
      const evtLower = evtType.toLowerCase();
      const alertType = String(event?.alert_type || '');

      if (evtLower === 'vital_update' || evtLower === 'vitals_update') {
        const pid = event?.patient_id || event?.elderly_id;
        const devId = event?.device_id;
        const devUuid = event?.device_uuid;
        const curPatients = useDoctorPatientsStore.getState().patients;
        if (curPatients.length > 0 && (pid || devId || devUuid)) {
          const liveHr = event?.heart_rate != null ? Number(event.heart_rate) : undefined;
          const liveSpo2 = event?.spo2 != null ? Number(event.spo2) : undefined;
          const liveTemp = event?.skin_temp_max != null ? Number(event.skin_temp_max) : undefined;
          useDoctorPatientsStore.getState().setPatients(
            curPatients.map((p) => {
              const matched =
                (pid && String(p.id) === String(pid)) ||
                (devId && p.device_id === devId) ||
                (devUuid && p.device_id === devUuid);
              const nowIso = new Date().toISOString();
              return matched
                ? {
                    ...p,
                    is_online: true,
                    last_updated: nowIso,
                    heart_rate: liveHr !== undefined && liveHr > 0 ? liveHr : p.heart_rate,
                    spo2: liveSpo2 !== undefined && liveSpo2 > 0 ? liveSpo2 : p.spo2,
                    skin_temp_max: liveTemp !== undefined && liveTemp > 0 ? liveTemp : p.skin_temp_max,
                  }
                : p;
            })
          );
          setNowMs(Date.now());
        }
        return;
      }

      if (
        evtType === 'ALERT_NEW' ||
        evtType === 'INCIDENT_RESOLVED' ||
        evtType === 'INCIDENTS_ACKNOWLEDGED' ||
        evtType === 'INCIDENT_ESCALATED' ||
        evtType === 'TELEMETRY_UPDATE' ||
        evtType === 'DEVICE_STATUS' ||
        evtType.startsWith('APPOINTMENT_') ||
        alertType === 'MEDICAL_RECORD_UPDATED' ||
        alertType.startsWith('APPOINTMENT_')
      ) {
        setNowMs(Date.now());
        fetchData();
      }
    });
    return () => unsub();
  }, [fetchData]);

  useFocusEffect(
    useCallback(() => {
      fetchData();
      const timer = setInterval(() => {
        setNowMs(Date.now());
        fetchData();
      }, 15000);
      return () => clearInterval(timer);
    }, [fetchData])
  );

  const warningPatients = patients.filter(
    (p) => Boolean(p.is_online) && (p.health_status === 'WARNING' || p.health_status === 'DANGER')
  );
  const activePatient = patients.find((p) => p.id === selectedPatientId) || patients[0] || null;
  const doctorInitial = getDoctorInitial(userName);

  const pendingHouseInvites = (incidents || []).filter(
    (i) =>
      !i.is_acknowledged &&
      (i.alert_type === 'HOUSE_INVITE_PENDING' ||
        Boolean(i.notes?.includes('HOUSE_INVITE_PENDING')) ||
        (i.message || '').toLowerCase().includes('lời mời bạn tham gia căn nhà'))
  );

  // Đóng modal danh sách thông báo trước rồi mới thực thi callback điều hướng để tránh xung đột chuyển màn hình.
  const closeNotifAndRun = (cb?: () => void) => {
    setNotifModalVisible(false);
    cb?.();
  };

  return (
    <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      {/* 1. HEADER CHÀO HỎI BÁC SĨ */}
      <View
        style={[
          styles.headerGradientArea,
          {
            paddingTop: insets.top + 8,
            backgroundColor: isDarkMode ? '#1E293B' : '#EFF6FF',
            borderBottomColor: isDarkMode ? '#334155' : '#DBEAFE',
          },
        ]}
      >
        <View style={styles.headerLeft}>
          <TouchableOpacity
            style={styles.doctorAvatarContainer}
            activeOpacity={0.85}
            onPress={() => navigation.navigate('DoctorProfile')}
          >
            <View style={styles.doctorAvatar}>
              {doctorAvatarUri ? (
                <Image source={{ uri: doctorAvatarUri }} style={styles.doctorAvatarImg} resizeMode="cover" />
              ) : (
                <LocalizedText style={styles.doctorAvatarLetter}>{doctorInitial}</LocalizedText>
              )}
            </View>
            <View style={[styles.onlineBadge, { borderColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]} />
          </TouchableOpacity>

          <View style={styles.greetingBox}>
            <LocalizedText style={[styles.greetingTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              Xin chào, {userName || 'BS. Trần Văn Minh'} 👋
            </LocalizedText>
            <LocalizedText style={[styles.greetingSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
              Hôm nay công việc thế nào?
            </LocalizedText>
          </View>
        </View>

        <View style={styles.headerRight}>
          <TouchableOpacity
            style={[styles.headerIconBtn, { backgroundColor: isDarkMode ? '#334155' : '#FFFFFF' }]}
            onPress={() => navigation.navigate('DoctorPatients')}
            activeOpacity={0.7}
          >
            <Ionicons name="search-outline" size={19} color={isDarkMode ? '#E2E8F0' : '#1E293B'} />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.headerIconBtn, { backgroundColor: isDarkMode ? '#334155' : '#FFFFFF' }]}
            onPress={() => setNotifModalVisible(true)}
            activeOpacity={0.7}
          >
            <Ionicons name="notifications-outline" size={19} color={isDarkMode ? '#E2E8F0' : '#1E293B'} />
            {hasUnreadNotifs && <View style={styles.badgeDot} />}
          </TouchableOpacity>
        </View>
      </View>

      <AdminMarqueeBanner targetAudience="doctors" />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchData(); }} colors={[Colors.primary]} />}
        showsVerticalScrollIndicator={false}
      >
        {pendingHouseInvites.map((invite) => (
          <DoctorInviteCard
            key={invite.id}
            invite={invite}
            isDarkMode={isDarkMode}
            colors={colors}
            responding={respondingInviteId === invite.id}
            onRespond={handleRespondHouseInvite}
          />
        ))}

        <TodayScheduleBanner
          loading={loading}
          hasPatients={patients.length > 0}
          nextAppointment={nextAppointment}
          isDarkMode={isDarkMode}
          colors={colors}
          onSeeAll={() => navigation.navigate('DoctorAppointments')}
          onPressAppointment={() => setDetailModalVisible(true)}
        />

        <ClinicalWarningsSection
          warningPatients={warningPatients}
          isDarkMode={isDarkMode}
          colors={colors}
          onSeeAll={() => navigation.navigate('DoctorPatients')}
          onViewPatient={(patientId) => {
            const p = patients.find((item) => String(item.id) === String(patientId));
            navigation.navigate('DoctorPatientDetail', { patientId, initialPatient: p });
          }}
          onBookAppointment={() => navigation.navigate('DoctorAppointments')}
        />

        <PatientQuickStrip
          patients={patients}
          activePatientId={activePatient?.id}
          nowMs={nowMs}
          isDarkMode={isDarkMode}
          colors={colors}
          onSeeAll={() => navigation.navigate('DoctorPatients')}
          onSelectPatient={(patientId) => {
            setSelectedPatientId(patientId);
          }}
        />

        <HeroHealthCard
          patient={activePatient}
          nowMs={nowMs}
          onPress={(patientId) => {
            const p = patients.find((item) => String(item.id) === String(patientId)) || activePatient;
            navigation.navigate('DoctorPatientDetail', { patientId, initialPatient: p });
          }}
        />
      </ScrollView>

      <NotificationsBottomSheet
        visible={notifModalVisible}
        onClose={() => closeNotifAndRun()}
        hasUnread={hasUnreadNotifs}
        appointments={appointments}
        upcomingAppointments={upcomingAppointments}
        patients={patients}
        warningPatients={warningPatients}
        incidents={incidents}
        onSelectPatient={(pId) => closeNotifAndRun(() => navigation.navigate('DoctorPatientDetail', { patientId: pId }))}
        onSelectAppointment={() => closeNotifAndRun(() => navigation.navigate('DoctorAppointments'))}
        onNavigate={(screenName, params) => closeNotifAndRun(() => navigation.navigate(screenName, params))}
        onMarkAllRead={async () => {
          setHasUnreadNotifs(pendingHouseInvites.length > 0);
          await useAlertStore.getState().acknowledgeAll();
        }}
        onUnreadCountChange={(count) => setHasUnreadNotifs(count > 0)}
        onRespondHouseInvite={handleRespondHouseInvite}
      />

      <AppointmentDetailModal
        visible={detailModalVisible}
        appointment={nextAppointment}
        patientInfo={activePatient}
        onClose={() => setDetailModalVisible(false)}
        onReschedule={() => {
          setDetailModalVisible(false);
          navigation.navigate('DoctorAppointments');
        }}
        onStartExam={(pId: string) => {
          setDetailModalVisible(false);
          navigation.navigate('DoctorPatientDetail', { patientId: pId });
        }}
        formatAptTime={formatAptTime}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerGradientArea: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  doctorAvatarContainer: { position: 'relative', marginRight: 12 },
  doctorAvatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: '#2563EB',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  doctorAvatarImg: { width: '100%', height: '100%' },
  doctorAvatarLetter: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  onlineBadge: { position: 'absolute', bottom: -1, right: -1, width: 14, height: 14, borderRadius: 7, backgroundColor: '#10B981', borderWidth: 2 },
  greetingBox: { flex: 1, justifyContent: 'center' },
  greetingTitle: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2 },
  greetingSub: { fontSize: 12, marginTop: 1 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  badgeDot: { position: 'absolute', top: 8, right: 8, width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#EF4444' },
  scrollContent: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 100 },
});
