/**
 * TỔNG QUAN FILE: DoctorPatientsScreen.tsx (apps/mobile/src/features/doctor/screens/DoctorPatientsScreen.tsx)
 * - Vai trò: Màn hình Danh sách Bệnh nhân Người cao tuổi do Bác sĩ phụ trách, hiển thị dạng danh sách thẻ có lọc
 *   theo trạng thái (`Tất cả`, `Nguy cấp`, `Cảnh báo`, `Bình thường`, `Ngoại tuyến`), tìm kiếm không dấu và đặt lịch khám nhanh.
 * - Nơi sử dụng: Tab Bệnh nhân của phân hệ Bác sĩ trong `apps/mobile`.
 * - Luồng dữ liệu: Tải từ `doctorApi.getPatients()` -> hiển thị `PatientSkeletonCard` khi đang tải -> điều hướng tới `DoctorPatientDetailScreen`.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  RefreshControl,
  StatusBar,
  Animated,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect, useRoute } from '@react-navigation/native';

import { Colors } from '../../../theme/colors';
import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { doctorApi } from '../../../services/api';
import { useDoctorAppointmentsStore } from '../../../store/useDoctorAppointmentsStore';
import { LocalizedAlert, LocalizedText } from '../../../i18n/LocalizedComponents';
import AdminMarqueeBanner from '../../../components/AdminMarqueeBanner';

import {
  PatientCardData,
  DoctorPatientsHeader,
  DoctorPatientCard,
  AppointmentFormModal,
} from '../components';
import { normalizePatientsList } from './DoctorHomeScreen';
import { removeVietnameseTones } from '../utils/text';

export type { PatientCardData };

/** Component thẻ giữ chỗ (Skeleton Loading) nhấp nháy trong lúc chờ tải danh sách bệnh nhân. */
const PatientSkeletonCard = ({ isDarkMode }: { isDarkMode: boolean }) => {
  const pulseAnim = useRef(new Animated.Value(0.35)).current;

  // Khởi chạy hiệu ứng nhấp nháy vô hạn cho thẻ skeleton để tạo phản hồi trực quan khi đang tải danh sách.
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 0.85,
          duration: 750,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0.35,
          duration: 750,
          useNativeDriver: true,
        }),
      ])
    ).start();
  }, [pulseAnim]);

  return (
    <Animated.View
      style={[
        styles.skeletonCard,
        {
          backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
          borderColor: isDarkMode ? '#334155' : '#E2E8F0',
          opacity: pulseAnim,
        },
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
        <View
          style={{
            width: 48,
            height: 48,
            borderRadius: 24,
            backgroundColor: isDarkMode ? '#334155' : '#E2E8F0',
            marginRight: 12,
          }}
        />
        <View style={{ flex: 1 }}>
          <View
            style={{
              width: '60%',
              height: 15,
              borderRadius: 6,
              backgroundColor: isDarkMode ? '#334155' : '#E2E8F0',
              marginBottom: 8,
            }}
          />
          <View
            style={{
              width: '40%',
              height: 12,
              borderRadius: 4,
              backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
            }}
          />
        </View>
      </View>
      <View
        style={{
          width: '100%',
          height: 38,
          borderRadius: 8,
          backgroundColor: isDarkMode ? '#334155' : '#E0F2FE',
        }}
      />
    </Animated.View>
  );
};

/**
 * Màn hình Danh sách Bệnh nhân phụ trách hỗ trợ tìm kiếm tên, lọc mức độ sức khỏe và đặt lịch khám nhanh.
 *
 * @returns Giao diện danh sách thẻ bệnh nhân và modal tạo lịch khám nhanh.
 */
export default function DoctorPatientsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { isDarkMode, colors } = useTheme();
  const { userName } = useAuthStore();
  const searchRef = useRef<any>(null);
  const { appointments, upsertAppointments } = useDoctorAppointmentsStore();

  const [patients, setPatients] = useState<PatientCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'ALL' | 'DANGER' | 'WARNING' | 'NORMAL' | 'OFFLINE'>('ALL');

  // Modal Đặt lịch hẹn nhanh cho bệnh nhân từ Card
  const [appointmentModalVisible, setAppointmentModalVisible] = useState(false);
  const [selectedPatientForApt, setSelectedPatientForApt] = useState<PatientCardData | null>(null);
  const [scheduledAt, setScheduledAt] = useState('');
  const [examType, setExamType] = useState('Khám định kỳ');
  const [visitType, setVisitType] = useState<'HOME_VISIT' | 'CLINIC' | 'TELEHEALTH'>('HOME_VISIT');
  const [location, setLocation] = useState('');
  const [instructions, setInstructions] = useState('');
  const [enableSpeaker, setEnableSpeaker] = useState(true);
  const [recurrencePattern, setRecurrencePattern] = useState<'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY'>('NONE');
  const [recurrenceOccurrences, setRecurrenceOccurrences] = useState(1);
  const [isSubmittingApt, setIsSubmittingApt] = useState(false);

  /**
   * Tải và chuẩn hóa danh sách bệnh nhân từ API bác sĩ (chỉ hiện alert báo lỗi khi người dùng chủ động kéo làm mới).
   *
   * @param isManual Đặt `true` nếu thao tác xuất phát từ pull-to-refresh để báo lỗi khi mất mạng.
   */
  const fetchPatients = useCallback(async (isManual = false) => {
    // Tải và chuẩn hóa danh sách bệnh nhân từ API, bắt lỗi mạng để chỉ cảnh báo khi người dùng kéo làm mới.
    try {
      const res = await doctorApi.getPatients();
      setPatients(normalizePatientsList(res.data));
    } catch {
      // Chỉ hiện thông báo lỗi kết nối khi người dùng chủ động kéo tải lại, tránh làm phiền lúc tự động tải nền.
      if (isManual) {
        LocalizedAlert.alert('Không thể tải lại', 'Vui lòng kiểm tra kết nối mạng và thử lại.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Tự động tải danh sách bệnh nhân ngay khi màn hình khởi tạo lần đầu tiên.
  useEffect(() => {
    fetchPatients();
  }, [fetchPatients]);

  useFocusEffect(
    useCallback(() => {
      fetchPatients();
    }, [fetchPatients])
  );

  // Auto-focus search when navigated from Home search button
  useEffect(() => {
    if (route.params?.autoFocus) {
      const t = setTimeout(() => searchRef.current?.focus(), 300);
      return () => clearTimeout(t);
    }
  }, [route.params?.autoFocus]);

  // Xử lý thao tác kéo làm mới danh sách bệnh nhân và chặn gọi trùng khi đang tải lại.
  const onRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    fetchPatients(true);
  };

  const filteredPatients = patients.filter((p) => {
    const rawQ = searchQuery.trim();
    if (rawQ.length > 0) {
      const qNorm = removeVietnameseTones(rawQ);
      const nameNorm = removeVietnameseTones(p.name || (p as any).full_name || '');
      const houseNorm = removeVietnameseTones(p.house_name || '');
      const conditionNorm = removeVietnameseTones((p as any).condition || p.medical_history || '');
      const cleanQ = rawQ.replace(/[^0-9]/g, '');
      const cleanPhone = (p.emergency_contact_phone || '').replace(/[^0-9]/g, '');

      const matchesName = nameNorm.includes(qNorm);
      const matchesHouse = houseNorm.includes(qNorm);
      const matchesCondition = conditionNorm.includes(qNorm);
      const matchesPhone = cleanQ.length > 0 && cleanPhone.includes(cleanQ);

      if (!matchesName && !matchesHouse && !matchesCondition && !matchesPhone) return false;
    }

    // Lọc chỉ giữ các bệnh nhân đang trực tuyến và có trạng thái sức khỏe mức nguy hiểm khi chọn tab DANGER.
    if (filterTab === 'DANGER') return Boolean(p.is_online) && p.health_status === 'DANGER';
    // Lọc chỉ giữ các bệnh nhân đang trực tuyến và có cảnh báo sức khỏe khi chọn tab WARNING.
    if (filterTab === 'WARNING') return Boolean(p.is_online) && p.health_status === 'WARNING';
    // Lọc chỉ giữ các bệnh nhân đang trực tuyến và có chỉ số bình thường khi chọn tab NORMAL.
    if (filterTab === 'NORMAL') return p.health_status === 'NORMAL' && Boolean(p.is_online);
    if (filterTab === 'OFFLINE') return !p.is_online;
    return true;
  });

  const totalPatients = patients.length;
  const dangerCount = patients.filter((p) => Boolean(p.is_online) && p.health_status === 'DANGER').length;
  const warningCount = patients.filter((p) => Boolean(p.is_online) && p.health_status === 'WARNING').length;
  const normalCount = patients.filter((p) => p.health_status === 'NORMAL' && Boolean(p.is_online)).length;
  const offlineCount = patients.filter((p) => !p.is_online).length;

  // Điều hướng đến màn hình hồ sơ chi tiết y tế của bệnh nhân theo mã định danh được chọn.
  const handleViewDetail = (patientId: string) => {
    navigation.navigate('DoctorPatientDetail', { patientId });
  };

  // Tìm thông tin bệnh nhân trong danh sách và chuyển sang màn hình phân tích sinh hiệu kèm dữ liệu sẵn có.
  const handleViewAnalytics = (patientId: string) => {
    const p = patients.find((item) => String(item.id) === String(patientId));
    navigation.navigate('DoctorAnalytics', {
      patientId,
      patient: p
        ? {
          id: String(p.id),
          name: p.name,
          age: p.age,
          gender: p.gender,
          condition: p.medical_history || '',
          deviceId: p.device_id || '',
          houseName: p.house_name ? `${p.house_name}${p.house_address ? ` • ${p.house_address}` : ''}` : undefined,
          bloodPressure: p.blood_pressure,
          heartRate: p.heart_rate,
          spo2: p.spo2,
          healthStatus: p.health_status,
          lastUpdated: p.last_updated,
        }
        : undefined,
    });
  };

  // Thiết lập giờ hẹn mặc định sau hai tiếng, điền địa chỉ nhà và mở modal đặt lịch khám cho bệnh nhân.
  const handleOpenAppointmentModal = (patient: PatientCardData) => {
    setSelectedPatientForApt(patient);
    const d = new Date();
    d.setHours(d.getHours() + 2, 0, 0, 0);
    setScheduledAt(d.toISOString());
    setLocation(patient.house_address || patient.house_name || 'Khám tại nhà');
    setAppointmentModalVisible(true);
  };

  // Kiểm tra thời gian hẹn hợp lệ ở tương lai rồi tạo lịch khám mới và đồng bộ vào store dùng chung.
  const handleSaveAppointment = async () => {
    if (!selectedPatientForApt) return;
    const parsed = new Date(scheduledAt);
    // Chặn đặt lịch khám nếu thời gian không hợp lệ hoặc nằm trong quá khứ để tránh tạo lịch sai.
    if (isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      LocalizedAlert.alert('Thời gian không hợp lệ', 'Vui lòng chọn thời gian hẹn ở tương lai.');
      return;
    }
    // Gửi yêu cầu tạo lịch khám kèm tùy chọn lặp lại và bắt lỗi trùng lịch HTTP 409 hoặc lỗi máy chủ.
    try {
      setIsSubmittingApt(true);
      const finalIso = parsed.toISOString();
      const notes = instructions.trim() ? `[${examType.trim()}] ${instructions.trim()}` : examType.trim();
      const res = await doctorApi.createAppointment({
        patient_id: selectedPatientForApt.id,
        patient_name: selectedPatientForApt.name,
        scheduled_at: finalIso,
        visit_type: visitType,
        exam_type: examType.trim(),
        location: location,
        clinical_notes: notes,
        instructions: instructions.trim(),
        enable_speaker_reminder: enableSpeaker,
        recurrence_pattern: recurrencePattern,
        ...(recurrencePattern !== 'NONE' ? { recurrence_occurrences: recurrenceOccurrences } : {}),
      });
      // Sync newly created appointment(s) into the shared store
      if (res.data) {
        const added =
          Array.isArray(res.data.created_appointments) && res.data.created_appointments.length > 0
            ? res.data.created_appointments
            : Array.isArray(res.data)
              ? res.data
              : [res.data];
        upsertAppointments(added);
      }
      setAppointmentModalVisible(false);
      LocalizedAlert.alert('Thành công', 'Đã tạo lịch khám thành công cho bệnh nhân!');
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      LocalizedAlert.alert(
        err?.response?.status === 409 ? 'Trùng lịch khám' : 'Lỗi',
        typeof detail === 'string' ? detail : 'Không thể tạo lịch khám. Vui lòng thử lại sau.'
      );
    } finally {
      setIsSubmittingApt(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      {/* Top Doctor Header & Toolbar */}
      <DoctorPatientsHeader
        insets={insets}
        userName={userName}
        totalPatients={totalPatients}
        warningCount={warningCount}
        dangerCount={dangerCount}
        normalCount={normalCount}
        offlineCount={offlineCount}
        searchQuery={searchQuery}
        filterTab={filterTab}
        onChangeSearch={setSearchQuery}
        onChangeFilter={setFilterTab}
        onRefresh={onRefresh}
        refreshing={refreshing}
        isDarkMode={isDarkMode}
        colors={colors}
        searchInputRef={searchRef}
      />

      {/* Thanh thông báo chạy chữ từ Admin (dành cho Bác sĩ) */}
      <AdminMarqueeBanner targetAudience="doctors" />

      {/* Trạng thái chờ: Skeleton Loading */}
      {loading && !refreshing ? (
        <View style={styles.listContent}>
          <PatientSkeletonCard isDarkMode={isDarkMode} />
          <PatientSkeletonCard isDarkMode={isDarkMode} />
          <PatientSkeletonCard isDarkMode={isDarkMode} />
        </View>
      ) : (
        /* Danh sách bệnh nhân dạng danh thiếp ngang đầy đủ thông tin */
        <FlatList
          style={{ flex: 1 }}
          data={filteredPatients}
          keyExtractor={(item) => item.id.toString()}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="people-outline" size={48} color="#94A3B8" />
              <LocalizedText style={[styles.emptyText, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
                Không tìm thấy hồ sơ bệnh nhân nào phù hợp.
              </LocalizedText>
            </View>
          }
          renderItem={({ item }) => (
            <DoctorPatientCard
              patient={item}
              onViewDetail={handleViewDetail}
              onViewAnalytics={handleViewAnalytics}
              onBookAppointment={handleOpenAppointmentModal}
              isDarkMode={isDarkMode}
              colors={colors}
            />
          )}
        />
      )}

      {/* Modal Đặt lịch hẹn nhanh từ Card Bệnh nhân */}
      {selectedPatientForApt && (
        <AppointmentFormModal
          visible={appointmentModalVisible}
          onClose={() => setAppointmentModalVisible(false)}
          onSave={handleSaveAppointment}
          isEditing={false}
          patientId={selectedPatientForApt.id}
          patientName={selectedPatientForApt.name}
          onChangePatientName={() => { }}
          scheduledAt={scheduledAt}
          onChangeScheduledAt={setScheduledAt}
          examType={examType}
          onChangeExamType={setExamType}
          visitType={visitType}
          onChangeVisitType={setVisitType}
          location={location}
          onChangeLocation={setLocation}
          instructions={instructions}
          onChangeInstructions={setInstructions}
          enableSpeaker={enableSpeaker}
          onToggleEnableSpeaker={setEnableSpeaker}
          recurrencePattern={recurrencePattern}
          onChangeRecurrencePattern={setRecurrencePattern}
          recurrenceOccurrences={recurrenceOccurrences}
          onChangeRecurrenceOccurrences={setRecurrenceOccurrences}
          isSubmitting={isSubmittingApt}
          patients={patients}
          appointments={appointments}
          isDarkMode={isDarkMode}
          colors={colors}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  listContent: {
    padding: 16,
    paddingBottom: 120,
  },
  skeletonCard: {
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    marginBottom: 12,
  },
  emptyBox: {
    alignItems: 'center',
    marginTop: 60,
  },
  emptyText: {
    marginTop: 12,
    fontSize: 14,
    textAlign: 'center',
  },
});
