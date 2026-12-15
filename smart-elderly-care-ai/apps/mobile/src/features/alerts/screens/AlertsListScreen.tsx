/**
 * TỔNG QUAN FILE: AlertsListScreen.tsx (apps/mobile/src/features/alerts/screens/AlertsListScreen.tsx)
 * - Vai trò: Màn hình Danh sách Cảnh báo & Thông báo Sự kiện Khẩn cấp trên ứng dụng di động (Tác giả gốc: Phan Nguyễn Giáng My),
 *   hiển thị danh sách gộp giữa cảnh báo sự cố (té ngã, SpO2, nhịp tim, lời mời nhà, lịch hẹn, cập nhật đơn thuốc) và nhắc uống thuốc.
 * - Nơi sử dụng: Tab Cảnh báo trên thanh điều hướng chính của `apps/mobile`.
 * - Luồng dữ liệu: Đọc từ `useAlertStore`, `usePatientStore`, `useDeviceStore` -> lọc theo `filterType` -> mở modal chi tiết sự cố, toa thuốc hoặc lời mời.
 */

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { FlatList, RefreshControl, Platform } from 'react-native';
import { LocalizedAlert as Alert } from '../../../i18n/LocalizedComponents';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../../../theme/colors';
import { useAlertStore } from '../../../store';
import { usePatientStore, ReminderItem } from '../../../store/usePatientStore';
import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { useDeviceStore } from '../../../store/useDeviceStore';
import { useVitalStore } from '../../../store/useVitalStore';
import { FamilyAppointmentsModal } from '../../home/components/FamilyAppointmentsModal';
import { AlertDetailModal } from '../components/AlertDetailModal';
import { DoseSlotDetailModal } from '../components/DoseSlotDetailModal';
import { PrescriptionOrderDetailModal } from '../components/PrescriptionOrderDetailModal';
import { MedicationAlertCard } from '../components/MedicationAlertCard';
import {
  groupMedicationsByDoseSlot,
  groupPrescriptionsByOrder,
  type DoseSlotGroup,
  type PrescriptionGroup,
} from '../../doctor/utils/prescriptionUtils';
import { IncidentAlertCard } from '../components/IncidentAlertCard';
import { HouseActionModal, HouseModalMode } from '../components/HouseActionModal';
import { AlertsEmptyState } from '../components/AlertsEmptyState';
import { notificationService } from '../../../services/notificationService';
import { getMedicationReminderActionLabel, getMedicationReminderStage } from '../utils/alertConfig';
import { AlertsListHeader } from './AlertsListHeader';
import { styles } from './AlertsListScreen.styles';
import {
  FilterType,
  APPOINTMENT_ALERT_TYPES,
  parseFilterParam,
  collectDeviceIds,
  filterValidIncidents,
  filterIncidentsByType,
  resolveAppointmentPatient,
  executeRespondInvite,
  executeRespondJoinRequest,
} from './AlertsListScreen.helpers';

type ListItem =
  | { itemType: 'MEDICATION'; id: string; data: DoseSlotGroup<ReminderItem> }
  | { itemType: 'INCIDENT'; id: string; data: any };

/**
 * Màn hình Danh sách Cảnh báo & Nhắc thuốc hiển thị sự cố khẩn cấp, thay đổi đơn thuốc và cữ uống thuốc trong ngày.
 *
 * @param props Props điều hướng `navigation` và `route` (hỗ trợ truyền sẵn `initialFilter` / `filter`).
 * @returns Giao diện danh sách cảnh báo kèm bộ lọc và các modal chi tiết.
 */
export default function AlertsListScreen({ navigation, route }: any) {
  const { isDarkMode, colors } = useTheme();

  const { incidents, setIncidents, fetchNotifications, acknowledgeIncident, acknowledgeAll } = useAlertStore();
  const {
    patientRecord,
    activePatientId,
    patientsList,
    fetchPatientsList,
    todayReminders,
    markMedicationTaken,
    snoozeMedication,
    fetchReminders,
  } = usePatientStore();
  const { userName, userId, userRole, role, permissions, fetchMyPermissions } = useAuthStore();
  const { house, iotDevices, fetchHouseFromBackend, fetchDevicesFromBackend } = useDeviceStore();

  const isOwnerOrAdmin =
    userRole === 'admin' ||
    role === 'admin' ||
    userRole === 'owner' ||
    role === 'owner' ||
    permissions?.is_owner === true ||
    permissions?.role_in_house === 'OWNER';
  const canViewCamera = isOwnerOrAdmin || Boolean(permissions?.can_view_camera);
  const hasLinkedHouse = Boolean(
    (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
      (permissions?.role_in_house &&
        permissions?.role_in_house !== 'NEW_USER' &&
        permissions?.role_in_house !== 'NONE')
  );
  const isUnassignedAccount = !hasLinkedHouse;

  const [loading, setLoading] = useState(incidents.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [familyAppointmentsModalVisible, setFamilyAppointmentsModalVisible] = useState(false);
  const [selectedAppointmentPatientId, setSelectedAppointmentPatientId] = useState<string | number | null>(null);
  const [selectedAppointmentPatientName, setSelectedAppointmentPatientName] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<FilterType>(
    () => parseFilterParam(route?.params?.initialFilter || route?.params?.filter) ?? 'ALL'
  );
  const [houseActionModal, setHouseActionModal] = useState<{ item: any; mode: HouseModalMode } | null>(null);
  const [selectedAlertDetailItem, setSelectedAlertDetailItem] = useState<any>(null);
  const [selectedDoseSlot, setSelectedDoseSlot] = useState<DoseSlotGroup<ReminderItem> | null>(null);
  const [selectedMedReminderIncident, setSelectedMedReminderIncident] = useState<any>(null);
  const [selectedPrescriptionGroup, setSelectedPrescriptionGroup] = useState<PrescriptionGroup<any> | null>(null);
  const [prescriptionHighlight, setPrescriptionHighlight] = useState<{
    rxId?: string | null;
    fields: string[];
    summary?: string | null;
  } | null>(null);
  const [selectedPrescriptionIncident, setSelectedPrescriptionIncident] = useState<any>(null);
  const [isResponding, setIsResponding] = useState(false);

  // Đồng bộ bộ lọc loại cảnh báo theo tham số route khi điều hướng từ màn hình khác sang với bộ lọc cụ thể
  useEffect(() => {
    const nextFilter = parseFilterParam(route?.params?.initialFilter || route?.params?.filter);
    if (nextFilter) setFilterType(nextFilter);
  }, [route?.params?.initialFilter, route?.params?.filter]);

  const isFetchingRef = useRef(false);

  /**
   * Tải danh sách thông báo sự cố và lịch uống thuốc; khi khởi tạo (`isInitial = true`) sẽ tải thêm bệnh nhân, quyền và thiết bị.
   * Có ref khóa chống gọi trùng khi màn hình vừa mount vừa nhận sự kiện focus.
   *
   * @param isInitial Đặt `true` trong lần tải đầu để đồng bộ thêm thông tin hộ gia đình và thiết bị.
   */
  const loadData = useCallback(
    async (isInitial = false) => {
      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      if (isInitial && incidents.length === 0) setLoading(true);
      // Tải song song thông báo, nhắc thuốc và dữ liệu nhà bằng Promise.allSettled rồi mở khóa cờ tải trong finally
      try {
        const tasks: Array<Promise<any>> = [fetchNotifications(), fetchReminders()];
        if (isInitial) {
          if (fetchPatientsList) tasks.push(fetchPatientsList());
          if (fetchMyPermissions) tasks.push(fetchMyPermissions());
          if (fetchHouseFromBackend) tasks.push(fetchHouseFromBackend());
          if (fetchDevicesFromBackend) tasks.push(fetchDevicesFromBackend());
        }
        await Promise.allSettled(tasks);
      } finally {
        isFetchingRef.current = false;
        setLoading(false);
      }
    },
    [
      fetchNotifications,
      fetchReminders,
      fetchPatientsList,
      fetchMyPermissions,
      fetchHouseFromBackend,
      fetchDevicesFromBackend,
      incidents.length,
    ]
  );

  // Tải đầy đủ dữ liệu lúc mới mở màn hình và gắn listener focus để làm mới cảnh báo mỗi khi quay lại
  useEffect(() => {
    loadData(true);
    const unsub = navigation?.addListener?.('focus', () => {
      loadData(false);
    });
    return unsub;
  }, [navigation, loadData]);

  /**
   * Xử lý thao tác kéo xuống làm mới toàn bộ cảnh báo, lịch thuốc, bệnh nhân, quyền và thiết bị.
   */
  const handleRefresh = async () => {
    setRefreshing(true);
    // Tải đồng thời thông báo, lịch nhắc, bệnh nhân, quyền và thiết bị bằng Promise.allSettled để tránh lỗi chéo khi làm mới.
    try {
      await Promise.allSettled([
        fetchNotifications(),
        fetchReminders(),
        fetchPatientsList?.(),
        fetchMyPermissions?.(),
        fetchHouseFromBackend?.(),
        fetchDevicesFromBackend?.(),
      ]);
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  };

  const medications: ReminderItem[] = isUnassignedAccount ? [] : todayReminders?.medications || [];
  const currentUid = (
    userId || (useAuthStore.getState().user_id ? String(useAuthStore.getState().user_id) : '')
  )?.toLowerCase();

  // Gom danh sách mã thiết bị thuộc quyền quản lý của các hộ gia đình hiện tại
  const myDeviceIds = useMemo(
    () => collectDeviceIds(iotDevices, patientsList),
    [iotDevices, patientsList]
  );

  // Lọc bỏ các sự cố không thuộc quyền xem hoặc không gắn thiết bị hợp lệ
  const validIncidents = useMemo(
    () =>
      filterValidIncidents(incidents, {
        isOwnerOrAdmin,
        isUnassignedAccount,
        currentUid,
        myDeviceIds,
      }),
    [isUnassignedAccount, isOwnerOrAdmin, currentUid, incidents, myDeviceIds]
  );

  const medDoseSlots = useMemo(() => groupMedicationsByDoseSlot(medications), [medications]);
  const unreadMedIncidentCount = validIncidents.filter(
    (item) =>
      !item.is_acknowledged &&
      ['MEDICATION_REMINDER', 'PRESCRIPTION_CREATED', 'PRESCRIPTION_UPDATED'].includes(item.alert_type)
  ).length;
  const unreadIncidentsCount = validIncidents.filter((item) => !item.is_acknowledged).length;
  const unreadCount = unreadIncidentsCount;

  // Lọc danh sách sự cố theo tab loại cảnh báo đang chọn
  const filteredIncidents = useMemo(
    () => filterIncidentsByType(validIncidents, filterType),
    [validIncidents, filterType]
  );

  // Chuyển mảng sự cố đã lọc thành item có khóa định danh ổn định cho FlatList
  const listData: ListItem[] = useMemo(() => {
    return filteredIncidents.map((inc) => ({ itemType: 'INCIDENT', id: `inc-${inc.id}`, data: inc }));
  }, [filteredIncidents]);

  // Xác nhận đã uống toàn bộ thuốc trong cữ hiện tại kèm giờ uống và đồng bộ lên máy chủ theo bệnh nhân.
  const handleConfirmMedication = async (slot: DoseSlotGroup<ReminderItem>) => {
    const d = new Date();
    const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const targetPatientId = activePatientId || patientsList?.[0]?.id || patientsList?.[0]?.elderly_id || undefined;
    // Gửi API đánh dấu từng thuốc trong cữ đã uống và hiển thị thông báo lỗi đồng bộ nếu máy chủ thất bại.
    try {
      await Promise.all(
        slot.items.map((med) => markMedicationTaken(med.id, true, timeStr, targetPatientId))
      );
      Alert.alert(
        'Xác nhận thành công',
        `Đã ghi nhận người cao tuổi đã uống cữ ${slot.sessionName} (${slot.time}) lúc ${timeStr}.`
      );
    } catch {
      Alert.alert('Lỗi', 'Không thể đồng bộ trạng thái đã uống lên máy chủ. Vui lòng thử lại.');
    }
  };

  // Hoãn nhắc uống thuốc cho cả cữ thêm 15 phút trước khi hệ thống phát loa Hub nhắc lại.
  const handleSnoozeMedication = (slot: DoseSlotGroup<ReminderItem>) => {
    slot.items.forEach((med) => snoozeMedication(med.id, 15));
    Alert.alert('Đã hoãn nhắc nhở', `Hệ thống sẽ phát loa Hub và nhắc lại cữ ${slot.time} sau 15 phút nữa.`);
  };

  // Tổng hợp tên và liều các thuốc trong cữ để mô phỏng phát lại lời nhắc qua loa Hub.
  const handleReplaySpeakerMedication = (slot: DoseSlotGroup<ReminderItem>) => {
    const summary = slot.items.map((m) => `${m.name} (${m.dose})`).join(', ');
    Alert.alert(
      'Loa Hub đã phát lời nhắc',
      `📢 "Đã đến giờ uống thuốc cữ ${slot.time}: ${summary}. Cụ nhớ uống thuốc cùng một cốc nước ấm nhé!"`
    );
  };

  // Cập nhật tức thì trạng thái đã xác nhận và người xử lý trong danh sách sự cố trước khi đồng bộ.
  const applyOptimisticAck = (itemId: string, handler: string, notes?: string) => {
    const nowIso = new Date().toISOString();
    const updated = incidents.map((i) =>
      i.id === itemId
        ? {
            ...i,
            is_acknowledged: true,
            acknowledged_by: handler,
            acknowledged_by_name: handler,
            acknowledged_at: nowIso,
            ...(notes ? { notes } : {}),
          }
        : i
    );
    setIncidents(updated);
    return updated;
  };

  // Tắt còi khẩn cấp, kiểm tra còn sự kiện chưa đọc và cập nhật toàn bộ thông báo thành đã đọc.
  const handleMarkAllAsRead = async () => {
    notificationService.stopEmergencyAlarm();
    // Chặn gọi API đánh dấu tất cả khi không còn sự kiện chưa đọc để tránh thao tác thừa.
    if (unreadIncidentsCount === 0) {
      Alert.alert('Thông báo', 'Tất cả sự kiện đều đã được đánh dấu đọc.');
      return;
    }
    const handler = userName || 'Người chăm sóc';
    const nowIso = new Date().toISOString();
    setIncidents(
      incidents.map((i) => ({
        ...i,
        is_acknowledged: true,
        acknowledged_by: handler,
        acknowledged_by_name: handler,
        acknowledged_at: nowIso,
      }))
    );

    // Gọi API xác nhận đã đọc toàn bộ thông báo rồi tải lại danh sách, bỏ qua lỗi mạng tạm thời.
    try {
      await acknowledgeAll();
      fetchNotifications();
    } catch {}

    Alert.alert('Thành công', 'Đã đánh dấu đã đọc tất cả thông báo.');
  };

  // Xác nhận nhanh sự cố từ danh sách, tắt còi báo động và xóa cảnh báo sinh hiệu nếu hết nguy kịch.
  const handleQuickAcknowledge = async (item: any, e?: any) => {
    e?.stopPropagation?.();
    notificationService.stopEmergencyAlarm();

    const handler = userName || 'Người chăm sóc';
    const isMedReminder = item.alert_type === 'MEDICATION_REMINDER';
    const medStage = isMedReminder ? getMedicationReminderStage(item) : null;
    const ackNote = isMedReminder
      ? medStage === 'PRE15'
        ? 'Đã rõ'
        : 'Đã Uống Thuốc'
      : 'Đã kiểm tra an toàn từ danh sách sự kiện';

    const updated = applyOptimisticAck(item.id, handler);
    acknowledgeIncident(item.id, ackNote, handler);

    // Chỉ đánh dấu đã uống thuốc trong cữ khi xác nhận ở mốc đúng giờ hoặc nhắc lại (PRE15 chỉ xác nhận "Đã rõ")
    if (isMedReminder && medStage !== 'PRE15') {
      const noteStr = String(item.notes || item.note || '');
      const rawTime =
        noteStr.match(/TIME:(\d{1,2}:\d{2})/)?.[1] ||
        String(item.message || '').match(/\((\d{1,2}:\d{2})\)/)?.[1] ||
        '';
      const [hPart, mPart] = rawTime.split(':');
      const targetTime =
        hPart && mPart ? `${hPart.padStart(2, '0')}:${mPart.padStart(2, '0')}` : '';
      const patientFromNote = noteStr.match(/PATIENT:([0-9a-fA-F-]+)/)?.[1];
      const targetPatientId =
        patientFromNote ||
        activePatientId ||
        patientsList?.[0]?.id ||
        patientsList?.[0]?.elderly_id ||
        undefined;
      const matchedSlot = targetTime
        ? medDoseSlots.find((s) => s.time === targetTime)
        : undefined;
      if (matchedSlot) {
        const d = new Date();
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        Promise.all(
          matchedSlot.items
            .filter((med) => !med.taken)
            .map((med) => markMedicationTaken(med.id, true, timeStr, targetPatientId))
        ).catch(() => {});
      }
    }

    const remainingCritical = updated.some(
      (i) => !i.is_acknowledged && (i.alert_level === 'CRITICAL' || (!i.alert_level && i.alert_type === 'FALL_DETECTED'))
    );
    // Kiểm tra không còn sự cố nguy kịch hoặc té ngã chưa xử lý để đặt lại trạng thái sinh hiệu bình thường.
    if (!remainingCritical) {
      // Đặt lại trạng thái té ngã và âm thanh về bình thường trong store sinh hiệu, bỏ qua lỗi đồng bộ cục bộ.
      try {
        useVitalStore.getState().setVitals({ fall_detected: false, acoustic_status: 'Bình thường' });
      } catch {}
    }
  };

  // Xử lý phản hồi chấp nhận hoặc từ chối lời mời vào nhà từ thông báo và đóng modal khi xong.
  const handleRespondInvite = async (item: any, action: 'accept' | 'reject') => {
    if (!item) return;
    // Gọi luồng phản hồi lời mời vào nhà, báo lỗi chi tiết từ server nếu thất bại và luôn tắt trạng thái chờ.
    try {
      setIsResponding(true);
      await executeRespondInvite(item, action, {
        userName,
        applyOptimisticAck,
        fetchNotifications,
        onCloseModal: () => setHouseActionModal(null),
        navigation,
      });
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.detail || 'Không thể thực hiện thao tác. Vui lòng thử lại.');
      fetchNotifications().catch(() => {});
    } finally {
      setIsResponding(false);
    }
  };

  // Xử lý duyệt hoặc từ chối yêu cầu xin gia nhập nhà và tải lại danh sách thông báo.
  const handleRespondJoinRequest = async (item: any, action: 'accept' | 'reject') => {
    if (!item) return;
    // Thực thi yêu cầu duyệt hoặc từ chối thành viên, hiển thị lỗi backend khi thất bại và reset cờ đang xử lý.
    try {
      setIsResponding(true);
      await executeRespondJoinRequest(item, action, {
        userName,
        applyOptimisticAck,
        fetchNotifications,
        onCloseModal: () => setHouseActionModal(null),
      });
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.detail || 'Không thể thực hiện thao tác. Vui lòng thử lại.');
      await fetchNotifications();
    } finally {
      setIsResponding(false);
    }
  };

  // Xác nhận xử lý sự cố từ modal chi tiết và cập nhật đồng bộ người xử lý cùng thời gian lên UI.
  const handleConfirmAlertAction = async (item: any) => {
    if (!item) return;
    setIsResponding(true);
    // Gọi xác nhận nhanh sự cố và cập nhật modal chi tiết, báo lỗi nếu không thể xử lý lúc này.
    try {
      await handleQuickAcknowledge(item);
      const handler = userName || 'Người chăm sóc';
      const nowIso = new Date().toISOString();
      setSelectedAlertDetailItem((prev: any) =>
        prev
          ? {
              ...prev,
              is_acknowledged: true,
              acknowledged_by: handler,
              acknowledged_by_name: handler,
              acknowledged_at: nowIso,
            }
          : null
      );
    } catch {
      Alert.alert('Lỗi', 'Không thể xác nhận xử lý lúc này.');
    } finally {
      setIsResponding(false);
    }
  };

  // Điều hướng hoặc mở modal tương ứng theo từng loại thông báo như lời mời nhà, lịch hẹn, đơn thuốc, uống thuốc.
  const handlePressCard = async (item: any) => {
    if (item.alert_type === 'HOUSE_INVITE_PENDING') {
      if (!item.is_acknowledged) setHouseActionModal({ item, mode: 'invite' });
      return;
    }
    if (item.alert_type === 'HOUSE_JOIN_REQUEST') {
      if (!item.is_acknowledged) setHouseActionModal({ item, mode: 'join_request' });
      return;
    }
    // Điều hướng thẳng tới màn hình chi tiết ngôi nhà khi nhấn vào thông báo có thành viên mới được thêm.
    if (item.alert_type === 'HOUSE_MEMBER_ADDED' || item.alert_type === 'MEMBER_ADDED') {
      navigation.navigate('HouseDetail');
      return;
    }
    if ((APPOINTMENT_ALERT_TYPES as readonly string[]).includes(item.alert_type)) {
      const pList =
        patientsList && patientsList.length > 0
          ? patientsList
          : usePatientStore.getState().patientsList || [];
      const resolved = resolveAppointmentPatient(item, pList, patientRecord, activePatientId);
      setSelectedAppointmentPatientId(resolved.patientId);
      setSelectedAppointmentPatientName(resolved.patientName);
      setFamilyAppointmentsModalVisible(true);
      return;
    }
    if (item.alert_type === 'PRESCRIPTION_CREATED' || item.alert_type === 'PRESCRIPTION_UPDATED') {
      const targetPatientId = item.elderly_id ? String(item.elderly_id) : undefined;
      let rxList = todayReminders?.doctor_prescriptions || [];
      if (
        rxList.length === 0 ||
        (targetPatientId && rxList.some((rx: any) => rx.patient_id && String(rx.patient_id) !== targetPatientId))
      ) {
        const fetched = await fetchReminders(targetPatientId);
        if (fetched?.doctor_prescriptions) {
          rxList = fetched.doctor_prescriptions;
        }
      }
      const noteStr = String(item.notes || item.note || '');
      const rxIdMatch = noteStr.match(/RX_ID:([0-9a-fA-F-]+)/)?.[1] || null;
      const fieldsMatch = noteStr.match(/FIELDS:([a-zA-Z0-9_,]+)/)?.[1];
      const fields = fieldsMatch ? fieldsMatch.split(',').filter(Boolean) : [];

      const groups = groupPrescriptionsByOrder(rxList);
      const diagMatch = item.message?.match(/điều trị\s+'([^']+)'/i)?.[1]?.trim().toLowerCase();
      const matched =
        (rxIdMatch && groups.find((g) => g.items.some((m: any) => String(m.id) === rxIdMatch))) ||
        (diagMatch && groups.find((g) => g.title.trim().toLowerCase() === diagMatch)) ||
        groups[0] ||
        null;
      if (matched) {
        setPrescriptionHighlight(
          item.alert_type === 'PRESCRIPTION_UPDATED'
            ? { rxId: rxIdMatch, fields, summary: item.message }
            : null
        );
        setSelectedPrescriptionIncident(item);
        setSelectedPrescriptionGroup(matched);
      } else {
        setSelectedAlertDetailItem(item);
      }
      return;
    }
    if (item.alert_type === 'MEDICATION_REMINDER') {
      const noteStr = String(item.notes || item.note || '');
      const timeFromNote = noteStr.match(/TIME:(\d{1,2}:\d{2})/)?.[1];
      const timeFromMsg = String(item.message || '').match(/\((\d{1,2}:\d{2})\)/)?.[1];
      const rawTime = timeFromNote || timeFromMsg || '';
      const [hPart, mPart] = rawTime.split(':');
      const targetTime =
        hPart && mPart ? `${hPart.padStart(2, '0')}:${mPart.padStart(2, '0')}` : '';
      const patientFromNote = noteStr.match(/PATIENT:([0-9a-fA-F-]+)/)?.[1];
      const currentPid = String(
        activePatientId || patientsList?.[0]?.id || patientsList?.[0]?.elderly_id || ''
      );
      const isSamePatient = !patientFromNote || !currentPid || patientFromNote === currentPid;
      const matchedSlot =
        isSamePatient && targetTime ? medDoseSlots.find((s) => s.time === targetTime) || null : null;
      // Mở modal chi tiết cữ thuốc khớp giờ nhắc kèm nút xác nhận đúng giai đoạn, hoặc mở AlertDetailModal nếu khác bệnh nhân.
      if (matchedSlot) {
        setSelectedMedReminderIncident(item);
        setSelectedDoseSlot(matchedSlot);
      } else {
        setSelectedAlertDetailItem(item);
      }
      return;
    }
    setSelectedAlertDetailItem(item);
  };

  // Kiểm tra tài khoản đã thuộc nhà và có quyền xem camera hay chưa trước khi mở màn hình xem trực tiếp.
  const handlePressCamera = () => {
    // Chặn mở camera và nhắc người dùng liên hệ chủ hộ khi tài khoản chưa được gán vào nhà nào.
    if (isUnassignedAccount) {
      Alert.alert(
        'Chưa liên kết ngôi nhà',
        'Tài khoản chưa được thêm vào căn nhà nào. Hãy nhắc Chủ hộ thêm số điện thoại của bạn vào nhà nhé!'
      );
      return;
    }
    // Chặn điều hướng sang màn hình camera khi tài khoản chưa được chủ hộ cấp quyền xem camera an ninh.
    if (!canViewCamera) {
      Alert.alert(
        'Chưa có quyền xem camera',
        'Bạn chưa được cấp quyền xem camera an ninh. Hãy liên hệ Chủ hộ để được cấp quyền.'
      );
      return;
    }
    navigation.navigate('CameraDetail');
  };

  return (
    <SafeAreaView style={[styles.safeArea, isDarkMode && { backgroundColor: colors.background }]} edges={['top']}>
      <AlertsListHeader
        unreadCount={unreadCount}
        unreadIncidentsCount={unreadIncidentsCount}
        totalAllCount={incidents.length + medications.length}
        pendingMedCount={unreadMedIncidentCount}
        isUnassignedAccount={isUnassignedAccount}
        filterType={filterType}
        isDarkMode={isDarkMode}
        colors={colors}
        onMarkAllRead={handleMarkAllAsRead}
        onPressCamera={handlePressCamera}
        onSelectFilter={setFilterType}
      />

      {/* 3. Danh sách thông báo */}
      <FlatList
        data={listData}
        keyExtractor={(item) =>
          item.itemType === 'INCIDENT'
            ? `${item.id}_${item.data.is_acknowledged ? 'handled' : 'unread'}_${item.data.acknowledged_at || ''}`
            : `${item.id}_${item.data.taken ? 'taken' : 'pending'}`
        }
        extraData={[incidents, filterType]}
        refreshControl={
          Platform.OS !== 'web' ? (
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={Colors.primary} />
          ) : undefined
        }
        renderItem={({ item }) =>
          item.itemType === 'MEDICATION' ? (
            <MedicationAlertCard
              item={item.data}
              isDarkMode={isDarkMode}
              colors={colors}
              onPress={() => setSelectedDoseSlot(item.data)}
              onConfirm={handleConfirmMedication}
              onSnooze={handleSnoozeMedication}
              onReplaySpeaker={handleReplaySpeakerMedication}
            />
          ) : (
            <IncidentAlertCard
              inc={item.data}
              isDarkMode={isDarkMode}
              colors={colors}
              onPress={handlePressCard}
              onQuickAcknowledge={handleQuickAcknowledge}
              onRespondInvite={handleRespondInvite}
              onRespondJoinRequest={handleRespondJoinRequest}
            />
          )
        }
        contentContainerStyle={styles.listContainer}
        ListEmptyComponent={
          <AlertsEmptyState
            loading={loading}
            isUnassignedAccount={isUnassignedAccount}
            filterType={filterType}
            isDarkMode={isDarkMode}
            colors={colors}
            onRefresh={handleRefresh}
          />
        }
      />

      <HouseActionModal
        visible={Boolean(houseActionModal)}
        mode={houseActionModal?.mode || 'invite'}
        item={houseActionModal?.item}
        isResponding={isResponding}
        isDarkMode={isDarkMode}
        colors={colors}
        onClose={() => setHouseActionModal(null)}
        onRespond={(item, action) =>
          houseActionModal?.mode === 'join_request'
            ? handleRespondJoinRequest(item, action)
            : handleRespondInvite(item, action)
        }
      />

      <DoseSlotDetailModal
        visible={Boolean(selectedDoseSlot)}
        slot={selectedDoseSlot}
        isDarkMode={isDarkMode}
        colors={colors}
        confirmLabel={
          selectedMedReminderIncident
            ? getMedicationReminderActionLabel(selectedMedReminderIncident)
            : undefined
        }
        canConfirmOverride={
          selectedMedReminderIncident
            ? !selectedMedReminderIncident.is_acknowledged
            : undefined
        }
        onClose={() => {
          setSelectedDoseSlot(null);
          setSelectedMedReminderIncident(null);
        }}
        onConfirmTaken={async (slot) => {
          if (selectedMedReminderIncident) {
            const incRef = selectedMedReminderIncident;
            const stage = getMedicationReminderStage(incRef);
            await handleQuickAcknowledge(incRef);
            if (stage !== 'PRE15') {
              Alert.alert(
                'Xác nhận thành công',
                `Đã ghi nhận người cao tuổi đã uống cữ ${slot.sessionName} (${slot.time}).`
              );
            }
            return;
          }
          await handleConfirmMedication(slot);
        }}
      />

      <PrescriptionOrderDetailModal
        visible={Boolean(selectedPrescriptionGroup)}
        group={selectedPrescriptionGroup}
        isDarkMode={isDarkMode}
        colors={colors}
        highlightRxId={prescriptionHighlight?.rxId}
        highlightFields={prescriptionHighlight?.fields}
        changeSummary={prescriptionHighlight?.summary}
        isAcknowledged={Boolean(selectedPrescriptionIncident?.is_acknowledged)}
        isConfirming={isResponding}
        onConfirmAcknowledge={
          selectedPrescriptionIncident
            ? async () => {
                await handleConfirmAlertAction(selectedPrescriptionIncident);
                setSelectedPrescriptionGroup(null);
                setPrescriptionHighlight(null);
                setSelectedPrescriptionIncident(null);
              }
            : undefined
        }
        onClose={() => {
          setSelectedPrescriptionGroup(null);
          setPrescriptionHighlight(null);
          setSelectedPrescriptionIncident(null);
        }}
      />

      <AlertDetailModal
        visible={Boolean(selectedAlertDetailItem)}
        item={selectedAlertDetailItem}
        onClose={() => setSelectedAlertDetailItem(null)}
        onConfirmHandled={handleConfirmAlertAction}
        isResponding={isResponding}
        isDarkMode={isDarkMode}
        colors={colors}
        navigation={navigation}
      />

      <FamilyAppointmentsModal
        visible={familyAppointmentsModalVisible}
        patientId={
          selectedAppointmentPatientId || patientRecord?.id || activePatientId || patientsList?.[0]?.id || ''
        }
        patientName={selectedAppointmentPatientName || patientRecord?.name}
        onClose={() => {
          setFamilyAppointmentsModalVisible(false);
          setSelectedAppointmentPatientName(null);
          fetchNotifications();
        }}
      />
    </SafeAreaView>
  );
}
