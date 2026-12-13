/**
 * TỔNG QUAN FILE: DoctorAppointmentsScreen.tsx (apps/mobile/src/features/doctor/screens/DoctorAppointmentsScreen.tsx)
 * - Vai trò: Màn hình Quản lý Lịch hẹn Khám bệnh của Bác sĩ gia đình trên di động: xem lịch theo thanh tuần/tháng,
 *   lọc theo trạng thái, tạo/sửa lịch khám định kỳ, đánh dấu hoàn thành, hủy lịch và đồng bộ nhắc lịch qua loa.
 * - Nơi sử dụng: Tab Lịch Khám của phân hệ Bác sĩ trong `apps/mobile`.
 * - Luồng dữ liệu: Đọc & đồng bộ qua `useDoctorAppointmentsStore` -> lắng nghe sự kiện `APPOINTMENT_*` trên `alertsWS` (debounce 350ms).
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StatusBar,
  RefreshControl,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';

import { useTheme } from '../../../store/useThemeStore';
import { useDoctorAppointmentsStore } from '../../../store/useDoctorAppointmentsStore';
import { doctorApi } from '../../../services/api';
import { alertsWS } from '../../../services/websocket';
import { LocalizedAlert, LocalizedText } from '../../../i18n/LocalizedComponents';
import AdminMarqueeBanner from '../../../components/AdminMarqueeBanner';
import {
  getLocalToday,
  isSameLocalDay,
  isTodayLocal,
  isAppointmentHappeningNow,
  isAppointmentOverdue,
  stripDoctorAppointmentTags,
} from '../utils/dateUtils';

import {
  AppointmentItem,
  AppointmentStatsSummary,
  WeekCalendarStrip,
  AppointmentCard,
  AppointmentFormModal,
  AppointmentCancelModal,
  AppointmentCompleteModal,
} from '../components';

export type { AppointmentItem };

/**
 * Màn hình Quản lý Lịch hẹn Khám bệnh và Tái khám Định kỳ dành cho Bác sĩ gia đình.
 *
 * @returns Giao diện quản lý lịch khám kèm thanh lịch tuần, thống kê và các modal tạo/hủy/hoàn thành.
 */
export default function DoctorAppointmentsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const { isDarkMode, colors } = useTheme();

  const {
    appointments,
    loading: storeLoading,
    fetchAppointments: fetchStoreAppointments,
    upsertAppointments,
    updateAppointmentStatus,
    removeAppointment,
  } = useDoctorAppointmentsStore();

  const [refreshing, setRefreshing] = useState(false);
  const [filterTab, setFilterTab] = useState<'ALL' | 'UPCOMING' | 'COMPLETED' | 'CANCELLED'>('ALL');
  const [selectedWeekDate, setSelectedWeekDate] = useState<Date | null>(() => getLocalToday());
  const [patients, setPatients] = useState<any[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const loading = storeLoading;

  // Create / Edit Modal State
  const [modalVisible, setModalVisible] = useState(false);
  const [editingAptId, setEditingAptId] = useState<string | null>(null);
  const [patientId, setPatientId] = useState('');
  const [patientName, setPatientName] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [examType, setExamType] = useState('');
  const [visitType, setVisitType] = useState<'HOME_VISIT' | 'CLINIC' | 'TELEHEALTH'>('HOME_VISIT');
  const [location, setLocation] = useState('');
  const [instructions, setInstructions] = useState('');
  const [enableSpeaker, setEnableSpeaker] = useState(true);
  const [recurrencePattern, setRecurrencePattern] = useState<'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY'>('NONE');
  const [recurrenceOccurrences, setRecurrenceOccurrences] = useState(1);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Cancellation Modal State
  const [cancelModalVisible, setCancelModalVisible] = useState(false);
  const [targetCancelApt, setTargetCancelApt] = useState<AppointmentItem | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  // Completion Confirmation Modal State
  const [completeModalVisible, setCompleteModalVisible] = useState(false);
  const [targetCompleteApt, setTargetCompleteApt] = useState<AppointmentItem | null>(null);
  const [isCompleting, setIsCompleting] = useState(false);

  const isFetchingRef = useRef(false);
  const wsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Tải đồng thời danh sách lịch hẹn vào store và danh sách bệnh nhân phụ trách (có khóa chống gọi chồng chéo).
   */
  const fetchAppointments = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    // Gọi song song API lịch hẹn và danh sách bệnh nhân qua Promise.allSettled để tránh lỗi một nhánh làm hỏng nhánh còn lại.
    try {
      const [, patRes] = await Promise.allSettled([
        fetchStoreAppointments(),
        doctorApi.getPatients(),
      ]);
      // Kiểm tra API danh sách bệnh nhân trả về mảng hợp lệ trước khi cập nhật state nhằm tránh ghi đè dữ liệu rỗng.
      if (patRes.status === 'fulfilled' && patRes.value.data && Array.isArray(patRes.value.data)) {
        setPatients(patRes.value.data);
      }
    } catch {} finally {
      isFetchingRef.current = false;
      setRefreshing(false);
    }
  }, [fetchStoreAppointments]);

  // Kết nối WebSocket lắng nghe sự kiện lịch hẹn hoặc sự cố được xử lý để debounce làm mới danh sách lịch khám.
  useEffect(() => {
    alertsWS.connect();
    const unsub = alertsWS.subscribe((event: any) => {
      const t = String(event?.alert_type || event?.type || '');
      if (t.startsWith('APPOINTMENT_') || t === 'INCIDENT_RESOLVED') {
        if (wsRefreshTimerRef.current) clearTimeout(wsRefreshTimerRef.current);
        wsRefreshTimerRef.current = setTimeout(() => {
          fetchAppointments();
        }, 350);
      }
    });
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => {
      unsub();
      clearInterval(timer);
      if (wsRefreshTimerRef.current) clearTimeout(wsRefreshTimerRef.current);
    };
  }, [fetchAppointments]);

  useFocusEffect(
    useCallback(() => {
      setNowMs(Date.now());
      fetchAppointments();
    }, [fetchAppointments])
  );

  /**
   * Kích hoạt thao tác kéo xuống làm mới danh sách lịch khám mới nhất.
   */
  const onRefresh = () => {
    setRefreshing(true);
    fetchAppointments();
  };

  /**
   * Gắn bệnh nhân vừa chọn vào form đặt lịch và tự điền sẵn địa chỉ nhà nếu hình thức khám là tại nhà (`HOME_VISIT`).
   *
   * @param pat Object thông tin bệnh nhân được chọn.
   */
  const handleSelectPatient = (pat: any) => {
    setPatientId(String(pat.id));
    setPatientName(pat.name || '');
    if (visitType === 'HOME_VISIT') {
      if (pat.house_address) {
        setLocation(`Tại nhà: ${pat.house_address}`);
      } else {
        setLocation('Tại nhà bệnh nhân (Khám tại gia)');
      }
    }
  };

  // Mở modal tạo mới lịch hẹn và điền sẵn thông tin bệnh nhân đầu tiên cùng chế độ khám tại nhà mặc định.
  const handleOpenCreateModal = () => {
    setEditingAptId(null);
    const defaultPat = patients[0];
    const patId = defaultPat?.id ? String(defaultPat.id) : '';
    setPatientId(patId);
    setPatientName(defaultPat?.name || '');
    setVisitType('HOME_VISIT');

    // Default to tomorrow 08:30
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 30, 0, 0);
    setScheduledAt(tomorrow.toISOString());

    setExamType('Khám định kỳ');
    setLocation(
      defaultPat?.house_address
        ? `Tại nhà: ${defaultPat.house_address}`
        : 'Tại nhà bệnh nhân (Khám tại gia)'
    );
    setInstructions('');
    setEnableSpeaker(true);
    setRecurrencePattern('NONE');
    setRecurrenceOccurrences(1);
    setModalVisible(true);
  };

  // Mở modal chỉnh sửa lịch hẹn và tách thẻ chuyên khoa cùng hướng dẫn từ ghi chú lâm sàng để điền sẵn vào form.
  const handleOpenEditModal = (apt: AppointmentItem) => {
    setEditingAptId(apt.id);
    setPatientId(apt.patient_id);
    setPatientName(apt.patient_name);
    setScheduledAt(apt.scheduled_at);

    const rawNotes = stripDoctorAppointmentTags(apt.clinical_notes);
    const tagMatch = rawNotes.match(/^\[([^\]]+)\]\s*(.*)$/s);
    const derivedExam = apt.exam_type || (tagMatch ? tagMatch[1].trim() : rawNotes) || 'Khám tổng quát định kỳ';
    const derivedInst =
      stripDoctorAppointmentTags(apt.instructions) ||
      (tagMatch ? tagMatch[2].trim() : rawNotes && rawNotes !== derivedExam ? rawNotes : '');

    setExamType(derivedExam);
    setVisitType((apt.visit_type as any) || 'HOME_VISIT');
    setLocation(apt.location || '');
    setInstructions(derivedInst);
    setEnableSpeaker(apt.enable_speaker_reminder ?? true);
    setRecurrencePattern((apt.recurrence_pattern as any) || 'NONE');
    setRecurrenceOccurrences(apt.recurrence_occurrences || 1);
    setModalVisible(true);
  };

  // Kiểm tra dữ liệu đầu vào, chuẩn hóa mốc thời gian ISO và gửi API tạo mới hoặc cập nhật lịch hẹn khám bệnh.
  const handleSaveAppointment = async () => {
    // Chặn lưu lịch hẹn khi trường chuyên khoa hoặc mục đích khám còn trống để tránh gửi dữ liệu thiếu lên máy chủ.
    if (!examType.trim()) {
      LocalizedAlert.alert('Thiếu thông tin', 'Vui lòng nhập chuyên khoa hoặc mục đích khám.');
      return;
    }

    // Format ISO timestamp
    let finalScheduledAt = scheduledAt.trim();
    if (!finalScheduledAt) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(8, 30, 0, 0);
      finalScheduledAt = tomorrow.toISOString();
    } else {
      const parsed = new Date(finalScheduledAt);
      if (!isNaN(parsed.getTime())) {
        finalScheduledAt = parsed.toISOString();
      }
    }

    // Gửi yêu cầu tạo hoặc sửa lịch hẹn, bắt lỗi HTTP 409 trùng khung giờ và các lỗi kết nối để báo người dùng.
    try {
      setIsSubmitting(true);
      const chosenPatientId = patientId || (patients[0]?.id ? String(patients[0].id) : null);
      // Kiểm tra đã có ID bệnh nhân hợp lệ chưa, nếu thiếu thì cảnh báo bác sĩ chọn bệnh nhân trước khi gọi API.
      if (!chosenPatientId) {
        LocalizedAlert.alert('Chưa chọn bệnh nhân', 'Vui lòng chọn một bệnh nhân từ danh sách để đặt lịch khám.');
        return;
      }
      const chosenPatientName = patientName.trim() || patients.find((p) => String(p.id) === String(chosenPatientId))?.name || 'Bệnh nhân';

      const baseNotes = instructions.trim() ? `[${examType.trim()}] ${instructions.trim()}` : examType.trim();

      const payload: any = {
        patient_id: chosenPatientId,
        patient_name: chosenPatientName,
        scheduled_at: finalScheduledAt,
        visit_type: visitType,
        exam_type: examType.trim(),
        location: location.trim() || 'Tại nhà bệnh nhân',
        clinical_notes: baseNotes,
        instructions: instructions.trim(),
        enable_speaker_reminder: enableSpeaker,
        recurrence_pattern: recurrencePattern,
        recurrence_occurrences: recurrencePattern !== 'NONE' ? recurrenceOccurrences : 1,
      };

      if (editingAptId) {
        const res = await doctorApi.updateAppointment(editingAptId, payload);
        if (res.data) {
          upsertAppointments([res.data]);
        }
        setModalVisible(false);
        LocalizedAlert.alert('Thành công', 'Đã cập nhật lịch hẹn tái khám.');
      } else {
        const res = await doctorApi.createAppointment(payload);
        if (res.data) {
          const added =
            Array.isArray(res.data.created_appointments) && res.data.created_appointments.length > 0
              ? res.data.created_appointments
              : Array.isArray(res.data)
                ? res.data
                : [res.data];
          upsertAppointments(added);
        }
        setModalVisible(false);
        const displayTime = new Date(finalScheduledAt).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        });
        LocalizedAlert.alert(
          'Đã đặt lịch khám',
          `Đã tạo lịch khám "${payload.exam_type}" cho ${chosenPatientName} vào ${displayTime}. Thông báo tức thì đã được gửi đến Người nhà để xác nhận đón tiếp, đồng thời kích hoạt nhắc nhở loa Hub!`
        );
      }
    } catch (err: any) {
      const status = err?.response?.status;
      const rawDetail = err?.response?.data?.detail;
      const detail =
        typeof rawDetail === 'string'
          ? rawDetail
          : Array.isArray(rawDetail)
            ? rawDetail.map((d: any) => d?.msg || JSON.stringify(d)).join('\n')
            : rawDetail && typeof rawDetail === 'object'
              ? rawDetail.message || JSON.stringify(rawDetail)
              : undefined;
      // Bắt mã lỗi HTTP 409 hoặc thông báo trùng giờ để cảnh báo bác sĩ chọn khung giờ khám khác thay vì lỗi chung.
      if (status === 409 || (detail && (detail.includes('trùng') || detail.includes('đã có lịch')))) {
        LocalizedAlert.alert(
          'Trùng lịch khám',
          detail || 'Khung giờ này đã có lịch khám khác. Vui lòng chọn giờ khác.'
        );
      } else {
        LocalizedAlert.alert('Lỗi', detail || 'Không thể kết nối lưu lịch hẹn.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Tìm đúng lịch hẹn theo ID trong danh sách để gán vào state và mở modal xác nhận hoàn tất buổi khám.
  const handleOpenCompleteModal = (aptId: string) => {
    const target = appointments.find((a) => a.id === aptId);
    if (target) {
      setTargetCompleteApt(target);
      setCompleteModalVisible(true);
    }
  };

  // Gọi API đánh dấu lịch hẹn đã hoàn thành, cập nhật trạng thái COMPLETED trên store và đóng modal xác nhận.
  const handleConfirmComplete = async () => {
    if (!targetCompleteApt) return;
    // Gửi yêu cầu hoàn tất buổi khám lên server và bắt lỗi phản hồi API để hiển thị thông báo chi tiết nếu thất bại.
    try {
      setIsCompleting(true);
      await doctorApi.completeAppointment(targetCompleteApt.id);
      updateAppointmentStatus(targetCompleteApt.id, 'COMPLETED');
      setCompleteModalVisible(false);
      LocalizedAlert.alert('Đã khám xong', 'Đã ghi nhận hoàn tất buổi khám.');
    } catch (err: any) {
      LocalizedAlert.alert('Lỗi', err?.response?.data?.detail || 'Không thể cập nhật trạng thái lịch khám.');
    } finally {
      setIsCompleting(false);
    }
  };

  // Lưu thông tin lịch hẹn cần hủy vào state và mở modal nhập lý do hủy gửi tới gia đình bệnh nhân.
  const handleOpenCancelModal = (apt: AppointmentItem) => {
    setTargetCancelApt(apt);
    setCancelModalVisible(true);
  };

  // Gửi API hủy lịch kèm lý do, chuyển trạng thái lịch sang CANCELLED trên store và thông báo đã hủy nhắc nhở loa Hub.
  const handleConfirmCancel = async (reason: string) => {
    if (!targetCancelApt) return;
    // Gửi yêu cầu hủy lịch khám lên máy chủ và bắt lỗi phản hồi API để giữ nguyên trạng thái nếu thao tác thất bại.
    try {
      setIsCancelling(true);
      await doctorApi.cancelAppointment(targetCancelApt.id, { cancellation_reason: reason });
      updateAppointmentStatus(targetCancelApt.id, 'CANCELLED', { cancellation_reason: reason });
      setCancelModalVisible(false);
      LocalizedAlert.alert(
        'Đã hủy lịch khám',
        'Đã hủy lịch hẹn thành công, hủy các mốc nhắc nhở qua loa Hub và đồng bộ thông báo tới Gia đình.'
      );
    } catch (err: any) {
      const rawDetail = err?.response?.data?.detail;
      let errorMsg = 'Không thể hủy lịch khám.';
      if (typeof rawDetail === 'string') {
        errorMsg = rawDetail;
      } else if (Array.isArray(rawDetail)) {
        errorMsg = rawDetail.map((d: any) => d.msg || JSON.stringify(d)).join('\n');
      } else if (rawDetail && typeof rawDetail === 'object') {
        errorMsg = rawDetail.message || JSON.stringify(rawDetail);
      }
      LocalizedAlert.alert('Lỗi', errorMsg);
    } finally {
      setIsCancelling(false);
    }
  };

  // Khởi tạo hàm xóa bản ghi lịch hẹn khám bệnh theo ID và đồng bộ xóa mục đó khỏi store cục bộ.
  const handleDeleteAppointment = (aptId: string, title: string) => {
    // Thực thi bất đồng bộ lời gọi API xóa lịch hẹn, cập nhật store và thông báo kết quả cho bác sĩ.
    const doDelete = async () => {
      // Gọi API xóa vĩnh viễn lịch hẹn và bắt lỗi mạng hoặc lỗi server để thông báo không thể xóa bản ghi.
      try {
        await doctorApi.deleteAppointment(aptId);
        removeAppointment(aptId);
        // Chỉ hiển thị hộp thoại Alert thông báo xóa thành công trên mobile nhằm tránh hộp thoại chặn tương tác trên nền tảng web.
        if (Platform.OS !== 'web') {
          LocalizedAlert.alert('Đã xóa', 'Đã xóa bản ghi lịch hẹn thành công.');
        }
      } catch {
        LocalizedAlert.alert('Lỗi', 'Không thể xóa lịch hẹn.');
      }
    };

    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm) {
        if (window.confirm(`Bác sĩ có chắc chắn muốn xóa bản ghi lịch khám "${title}"?`)) {
          doDelete();
        }
      } else {
        doDelete();
      }
    } else {
      LocalizedAlert.alert('Xóa lịch khám', `Bác sĩ có chắc chắn muốn xóa bản ghi lịch khám "${title}"?`, [
        { text: 'Quay lại', style: 'cancel' },
        {
          text: 'Xóa',
          style: 'destructive',
          onPress: doDelete,
        },
      ]);
    }
  };

  // Gọi API xác nhận lịch hẹn, cập nhật trạng thái CONFIRMED trên store và tải lại danh sách lịch mới nhất.
  const handleConfirmAppointment = async (aptId: string) => {
    // Gửi xác nhận lịch khám tới gia đình qua API và bắt lỗi phản hồi từ backend nếu chưa thể xác nhận lúc này.
    try {
      await doctorApi.confirmAppointment(aptId);
      updateAppointmentStatus(aptId, 'CONFIRMED');
      fetchAppointments();
      // Kiểm tra không phải nền tảng web trước khi bật Alert xác nhận thành công để tránh pop-up thừa trên trình duyệt.
      if (Platform.OS !== 'web') {
        LocalizedAlert.alert('Đã xác nhận', 'Đã xác nhận lịch khám và gửi thông báo tới gia đình.');
      }
    } catch (err: any) {
      LocalizedAlert.alert('Lỗi', err?.response?.data?.detail || 'Không thể xác nhận lịch khám lúc này.');
    }
  };

  // Điều hướng bác sĩ sang màn hình chi tiết hồ sơ bệnh nhân dựa theo patientId được chọn từ thẻ lịch hẹn.
  const handleViewPatient = (pId: string) => {
    navigation.navigate('DoctorPatientDetail', { patientId: pId });
  };

  const totalCount = appointments.length;
  const upcomingCount = appointments.filter((a) => a.status === 'UPCOMING' || a.status === 'CONFIRMED').length;
  const completedCount = appointments.filter((a) => a.status === 'COMPLETED').length;
  const cancelledCount = appointments.filter((a) => a.status === 'CANCELLED').length;

  const filteredAppointments = appointments
    .filter((a) => {
      // Loại bỏ các lịch hẹn không có trạng thái UPCOMING hoặc CONFIRMED khi bác sĩ đang lọc tab lịch khám sắp tới.
      if (filterTab === 'UPCOMING' && a.status !== 'UPCOMING' && a.status !== 'CONFIRMED') return false;
      // Loại bỏ các lịch hẹn chưa hoàn thành khi bác sĩ đang xem danh sách lọc ở tab lịch đã khám xong.
      if (filterTab === 'COMPLETED' && a.status !== 'COMPLETED') return false;
      // Chỉ giữ lại các lịch hẹn mang trạng thái CANCELLED khi người dùng đang lọc ở tab danh sách lịch đã hủy.
      if (filterTab === 'CANCELLED' && a.status !== 'CANCELLED') return false;

      if (selectedWeekDate) {
        if (!a.scheduled_at || !isSameLocalDay(a.scheduled_at, selectedWeekDate)) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime());

  return (
    <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      {/* Header */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 8,
            backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
            borderBottomColor: colors.border,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <LocalizedText style={[styles.headerTitle, { color: colors.textPrimary }]}>
              Lịch Khám
            </LocalizedText>
            <LocalizedText style={[styles.headerSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
              Theo dõi lịch định kỳ & Tự động phát loa nhắc qua Hub AI
            </LocalizedText>
          </View>
          <TouchableOpacity style={styles.btnAdd} onPress={handleOpenCreateModal} activeOpacity={0.85}>
            <Ionicons name="add" size={20} color="#FFFFFF" style={{ marginRight: 3 }} />
            <LocalizedText style={styles.btnAddText}>Đặt lịch</LocalizedText>
          </TouchableOpacity>
        </View>

        {/* 4 Thẻ thống kê & Bộ lọc */}
        <AppointmentStatsSummary
          totalCount={totalCount}
          upcomingCount={upcomingCount}
          completedCount={completedCount}
          cancelledCount={cancelledCount}
          filterTab={filterTab}
          onFilterChange={setFilterTab}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* Dải chọn 7 ngày trong tuần nằm ngang (Ảnh 2 & 3) */}
        <WeekCalendarStrip
          selectedDate={selectedWeekDate}
          onSelectDate={setSelectedWeekDate}
          appointments={appointments}
          isDarkMode={isDarkMode}
          colors={colors}
        />
      </View>

      {/* Thanh thông báo chạy chữ từ Admin (dành cho Bác sĩ) */}
      <AdminMarqueeBanner targetAudience="doctors" />

      {/* Danh sách lịch hẹn theo dòng thời gian (Vertical Timeline - Ảnh 4) */}
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {loading && appointments.length === 0 && !refreshing && (
          <ActivityIndicator size="small" color="#2563EB" style={{ marginVertical: 20 }} />
        )}

        {filteredAppointments.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="calendar-outline" size={44} color="#94A3B8" />
            <LocalizedText style={[styles.emptyText, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
              {selectedWeekDate
                ? isTodayLocal(selectedWeekDate)
                  ? 'Hôm nay không có lịch khám nào.'
                  : 'Không có lịch khám nào trong ngày đã chọn.'
                : 'Không có lịch khám nào trong danh mục này.'}
            </LocalizedText>
          </View>
        ) : (
          filteredAppointments.map((apt, index) => (
            <AppointmentCard
              key={apt.id}
              appointment={apt}
              isFirst={index === 0}
              isLast={index === filteredAppointments.length - 1}
              isCurrentOrNext={(apt.status === 'UPCOMING' || apt.status === 'CONFIRMED') && isAppointmentHappeningNow(apt.scheduled_at, nowMs)}
              isOverdue={isAppointmentOverdue(apt.scheduled_at, apt.status, nowMs)}
              onViewPatient={handleViewPatient}
              onConfirm={handleConfirmAppointment}
              onMarkCompleted={handleOpenCompleteModal}
              onEdit={handleOpenEditModal}
              onCancel={handleOpenCancelModal}
              onDelete={handleDeleteAppointment}
              isDarkMode={isDarkMode}
              colors={colors}
            />
          ))
        )}
      </ScrollView>

      {/* Modal Đặt lịch / Sửa lịch */}
      <AppointmentFormModal
        visible={modalVisible}
        isEditing={!!editingAptId}
        patients={patients}
        appointments={appointments}
        editingAppointmentId={editingAptId}
        patientId={patientId}
        patientName={patientName}
        scheduledAt={scheduledAt}
        examType={examType}
        visitType={visitType}
        location={location}
        instructions={instructions}
        enableSpeaker={enableSpeaker}
        recurrencePattern={recurrencePattern}
        recurrenceOccurrences={recurrenceOccurrences}
        isSubmitting={isSubmitting}
        onSelectPatient={handleSelectPatient}
        onChangePatientName={setPatientName}
        onChangeScheduledAt={setScheduledAt}
        onChangeExamType={setExamType}
        onChangeVisitType={setVisitType}
        onChangeLocation={setLocation}
        onChangeInstructions={setInstructions}
        onToggleEnableSpeaker={setEnableSpeaker}
        onChangeRecurrencePattern={setRecurrencePattern}
        onChangeRecurrenceOccurrences={setRecurrenceOccurrences}
        onSave={handleSaveAppointment}
        onClose={() => setModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal Xác nhận hoàn thành khám */}
      <AppointmentCompleteModal
        visible={completeModalVisible}
        appointment={targetCompleteApt}
        isSubmitting={isCompleting}
        onConfirm={handleConfirmComplete}
        onClose={() => setCompleteModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal Hủy lịch hẹn (Bắt buộc lý do) */}
      <AppointmentCancelModal
        visible={cancelModalVisible}
        appointment={targetCancelApt}
        isSubmitting={isCancelling}
        onConfirm={handleConfirmCancel}
        onClose={() => setCancelModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, width: '100%', minWidth: 0 },
  header: {
    width: '100%',
    minWidth: 0,
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  headerTitle: { fontSize: 19, fontWeight: '800' },
  headerSub: { fontSize: 11.5, marginTop: 2 },
  btnAdd: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    backgroundColor: '#2563EB',
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 22,
  },
  btnAddText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '700' },
  scrollContent: { width: '100%', minWidth: 0, padding: 14, paddingBottom: 120 },
  emptyBox: { alignItems: 'center', paddingVertical: 50 },
  emptyText: { fontSize: 13.5, marginTop: 8 },
});
