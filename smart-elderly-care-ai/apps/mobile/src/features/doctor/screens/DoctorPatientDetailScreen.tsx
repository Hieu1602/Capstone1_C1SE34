/**
 * TỔNG QUAN FILE: DoctorPatientDetailScreen.tsx (features/doctor/screens)
 * - Vai trò: Màn hình chi tiết hồ sơ bệnh nhân dành cho bác sĩ (bệnh án, dị ứng, dinh dưỡng, sinh hiệu và kê/sửa đơn thuốc).
 * - Nơi sử dụng: Luồng điều hướng chi tiết bệnh nhân từ danh sách bệnh nhân hoặc lịch khám của bác sĩ.
 * - Luồng dữ liệu: Nhận `patientId`/snapshot từ route -> dựng dữ liệu tạm thời (optimistic) rồi tải chi tiết từ API với timeout -> render các tab/modal điều trị và gửi cập nhật lên backend.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Modal,
  ActivityIndicator,
  StatusBar,
  RefreshControl,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { alertsWS } from '../../../services/websocket';

import { Colors } from '../../../theme/colors';
import { useTheme } from '../../../store/useThemeStore';
import { useDoctorPatientsStore } from '../../../store/useDoctorPatientsStore';
import { doctorApi } from '../../../services/api';

/**
 * Giới hạn thời gian chờ của một Promise API để tránh màn hình bị treo vô hạn khi mạng chậm.
 * @param promise Promise gọi API cần theo dõi.
 * @param ms Thời gian chờ tối đa tính bằng mili-giây (mặc định 8000ms).
 * @returns Giá trị của `promise` nếu hoàn tất kịp, hoặc reject lỗi `'API Timeout'`.
 */
const withTimeout = <T,>(promise: Promise<T>, ms = 8000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('API Timeout')), ms)),
  ]);

/**
 * Tạo dữ liệu chi tiết bệnh nhân tạm thời từ bản tóm tắt truyền qua navigation để hiển thị tức thì trước khi API trả về.
 * @param p Object tóm tắt bệnh nhân nhận từ màn hình trước.
 * @param fallbackId ID bệnh nhân dự phòng khi `p` chưa có trường `id`.
 * @returns Object `PatientDetail` tạm thời hoặc `null` nếu thiếu dữ liệu đầu vào.
 */
const buildOptimisticDetail = (p: any, fallbackId: string): PatientDetail | null => {
  // Trả về null ngay khi dữ liệu bệnh nhân tóm tắt rỗng để tránh lỗi đọc thuộc tính lúc tạo bản ghi tạm thời.
  if (!p) return null;
  return {
    id: String(p.id || fallbackId),
    name: p.name || p.full_name || 'Bệnh nhân',
    age: p.age,
    gender: p.gender,
    blood_type: p.blood_type,
    avatar_url: p.avatar_url,
    house_name: p.house_name,
    house_address: p.house_address,
    heart_rate: p.is_online ? p.heart_rate : null,
    spo2: p.is_online ? p.spo2 : null,
    blood_pressure: p.is_online ? p.blood_pressure : null,
    skin_temp_max: p.is_online ? p.skin_temp_max : null,
  };
};

import {
  ConditionItem,
  PrescriptionItem,
  MedicationFormItem,
  PatientDetail,
  SeverityType,
  PatientHeroCard,
  PatientRecordTab,
  PatientPrescriptionsTab,
  PatientVitalsTab,
  DoctorNotesModal,
  ConditionFormModal,
  AllergiesDietModal,
  PrescriptionFormModal,
  ThresholdsConfigModal,
} from '../components';
import { calculateTotalQuantity, extractUnitFromText, groupPrescriptionsByOrder } from '../utils/prescriptionUtils';
import { formatCriticalHr } from '../../../utils/criticalHr';

const DEFAULT_MED_ROW: MedicationFormItem = {
  medication_name: '',
  quantity: '5 viên',
  dosage: '1 viên/lần',
  frequency: 'Hàng ngày',
  schedule_times: '08:00',
  instructions: 'Uống sau ăn 15 phút',
};

/**
 * Hiển thị hộp thoại thông báo/xác nhận tương thích cả trình duyệt Web lẫn thiết bị di động (React Native Alert).
 * @param title Tiêu đề hộp thoại.
 * @param msg Nội dung thông báo hiển thị cho bác sĩ.
 * @param onOk Callback tùy chọn chạy sau khi người dùng nhấn xác nhận.
 */
const showPlatformAlert = (title: string, msg: string, onOk?: () => void) => {
  // Phân nhánh dùng window.alert trên trình duyệt web hoặc Alert.alert trên mobile để đảm bảo hộp thoại hiển thị đúng đa nền tảng.
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.alert(`${title}\n\n${msg}`);
    onOk?.();
  } else {
    Alert.alert(title, msg, onOk ? [{ text: 'Đồng ý', onPress: onOk }] : undefined);
  }
};

/**
 * Màn hình chi tiết bệnh nhân của bác sĩ: quản lý hồ sơ bệnh án, danh mục dị ứng, dinh dưỡng, sinh hiệu và đơn thuốc.
 */
export default function DoctorPatientDetailScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { isDarkMode, colors } = useTheme();
  const patientId = String(route.params?.patientId || '');
  const initialPatientParam = route.params?.initialPatient;
  const {
    patients: storePatients,
    patientDetailsCache,
    prescriptionsCache,
    setPatientDetailCache,
    setPrescriptionsCache,
  } = useDoctorPatientsStore();

  const cachedDetail = patientId ? patientDetailsCache[patientId] : undefined;
  const cachedRx = patientId ? prescriptionsCache[patientId] : undefined;
  const storeBasicPatient = storePatients.find((p) => String(p.id) === patientId);
  const initialDetail = cachedDetail || buildOptimisticDetail(initialPatientParam || storeBasicPatient, patientId);

  const [activeTab, setActiveTab] = useState<'RECORD' | 'PRESCRIPTIONS' | 'VITALS'>('RECORD');
  const [loading, setLoading] = useState(!initialDetail);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [detail, setDetail] = useState<PatientDetail | null>(initialDetail);
  const [prescriptions, setPrescriptions] = useState<PrescriptionItem[]>(cachedRx || []);
  const [rxLoaded, setRxLoaded] = useState<boolean>(Boolean(cachedRx));
  const [rxLoading, setRxLoading] = useState(false);
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<{ ids: string[]; name: string } | null>(null);
  const [isDeletingRx, setIsDeletingRx] = useState(false);

  const detailRef = useRef(detail);
  const rxLoadedRef = useRef(rxLoaded);
  const activeTabRef = useRef(activeTab);
  detailRef.current = detail;
  rxLoadedRef.current = rxLoaded;
  activeTabRef.current = activeTab;

  // 1. Modal ghi chú bác sĩ & lịch tái khám
  const [modalNotesVisible, setModalNotesVisible] = useState(false);
  const [editNotes, setEditNotes] = useState('');
  const [editNextAppt, setEditNextAppt] = useState('');
  const [isSavingNotes, setIsSavingNotes] = useState(false);

  // 2. Modal bệnh lý nền
  const [modalConditionVisible, setModalConditionVisible] = useState(false);
  const [editingConditionId, setEditingConditionId] = useState<string | null>(null);
  const [condName, setCondName] = useState('');
  const [condSeverity, setCondSeverity] = useState<SeverityType>('warning');
  const [condNote, setCondNote] = useState('');
  const [isSavingCondition, setIsSavingCondition] = useState(false);

  // 3. Modal dị ứng & dinh dưỡng
  const [modalAllergiesDietVisible, setModalAllergiesDietVisible] = useState(false);
  const [editDrugAllergies, setEditDrugAllergies] = useState('');
  const [editFoodAllergies, setEditFoodAllergies] = useState('');
  const [editDietaryNotes, setEditDietaryNotes] = useState('');
  const [isSavingAllergies, setIsSavingAllergies] = useState(false);

  // 4. Modal đơn thuốc
  const [modalPrescribeVisible, setModalPrescribeVisible] = useState(false);
  const [editingRxId, setEditingRxId] = useState<string | null>(null);
  const [medName, setMedName] = useState('');
  const [rxQuantity, setRxQuantity] = useState('30 viên');
  const [dosage, setDosage] = useState('');
  const [frequency, setFrequency] = useState('Hàng ngày');
  const [scheduleTimes, setScheduleTimes] = useState('08:00');
  const [instructions, setInstructions] = useState('');
  const [enableSpeaker, setEnableSpeaker] = useState(true);
  const [isSubmittingRx, setIsSubmittingRx] = useState(false);
  const [rxDiagnosis, setRxDiagnosis] = useState('Đơn thuốc điều trị');
  const [rxGeneralNotes, setRxGeneralNotes] = useState('');
  const [rxDurationDays, setRxDurationDays] = useState('5');
  const [rxPrefillDates, setRxPrefillDates] = useState<{ start?: string | null; end?: string | null } | null>(null);
  const [batchMedications, setBatchMedications] = useState<MedicationFormItem[]>([{ ...DEFAULT_MED_ROW }]);

  // 5. Modal ngưỡng y tế
  const [modalThresholdVisible, setModalThresholdVisible] = useState(false);
  const [isSavingThreshold, setIsSavingThreshold] = useState(false);
  const [hrHigh, setHrHigh] = useState('120');
  const [hrLow, setHrLow] = useState('50');
  const [spo2Low, setSpo2Low] = useState('90');
  const [marginHigh, setMarginHigh] = useState('20');
  const [marginLow, setMarginLow] = useState('5');

  const fetchDetail = useCallback(async (opts?: { includePrescriptions?: boolean; forceRefresh?: boolean }) => {
    if (!patientId) return;
    const shouldFetchRx = Boolean(opts?.includePrescriptions || activeTabRef.current === 'PRESCRIPTIONS');
    // Tải đồng thời chi tiết hồ sơ bệnh nhân và đơn thuốc với timeout 8s, bắt lỗi kết nối để báo lỗi giao diện.
    try {
      setFetchError(null);
      if (!detailRef.current && !opts?.forceRefresh) setLoading(true);
      if (shouldFetchRx && !rxLoadedRef.current) setRxLoading(true);

      const tasks: Promise<any>[] = [withTimeout(doctorApi.getPatientDetail(patientId), 8000)];
      if (shouldFetchRx) {
        tasks.push(withTimeout(doctorApi.getPrescriptions(patientId), 8000));
      }

      const results = await Promise.allSettled(tasks);
      const resDetail = results[0];
      const resRx = shouldFetchRx ? results[1] : null;

      // Kiểm tra API hồ sơ bệnh nhân thành công để lưu cache và đổ dữ liệu ghi chú, dị ứng vào các state chỉnh sửa.
      if (resDetail.status === 'fulfilled' && resDetail.value?.data) {
        const d = resDetail.value.data;
        setDetail(d);
        setPatientDetailCache(patientId, d);
        setEditNotes(d.doctor_notes || '');
        setEditNextAppt(d.next_appointment || '');
        setEditDrugAllergies(d.drug_allergies || '');
        setEditFoodAllergies(d.food_allergies || '');
        setEditDietaryNotes(d.dietary_notes || '');
        if (d.hr_threshold_low) setHrLow(String(d.hr_threshold_low));
        if (d.hr_threshold_high) setHrHigh(String(d.hr_threshold_high));
        if (d.spo2_threshold_low) setSpo2Low(String(d.spo2_threshold_low));
        if (d.hr_critical_margin_high) setMarginHigh(String(d.hr_critical_margin_high));
        if (d.hr_critical_margin_low) setMarginLow(String(d.hr_critical_margin_low));
      } else if (resDetail.status === 'rejected') {
        setFetchError('Không thể tải đầy đủ hồ sơ y tế (kết nối chậm hoặc lỗi máy chủ).');
      }

      // Xác nhận kết quả đơn thuốc trả về đúng định dạng mảng trước khi lưu cache và đánh dấu đã tải xong tab đơn thuốc.
      if (resRx && resRx.status === 'fulfilled' && Array.isArray(resRx.value?.data)) {
        setPrescriptions(resRx.value.data);
        setPrescriptionsCache(patientId, resRx.value.data);
        setRxLoaded(true);
      }
    } catch {
      setFetchError('Không thể tải dữ liệu hồ sơ bệnh nhân.');
    } finally {
      setLoading(false);
      setRefreshing(false);
      setRxLoading(false);
    }
  }, [patientId, setPatientDetailCache, setPrescriptionsCache]);

  // Làm mới riêng danh sách đơn thuốc hiện tại của bệnh nhân
  const fetchPrescriptionsOnly = useCallback(async () => {
    if (!patientId) return;
    // Gọi API tải riêng danh sách đơn thuốc với timeout 8s và bắt lỗi âm thầm để giữ nguyên dữ liệu đã cache.
    try {
      setRxLoading(true);
      const resRx = await withTimeout(doctorApi.getPrescriptions(patientId), 8000);
      if (Array.isArray(resRx?.data)) {
        setPrescriptions(resRx.data);
        setPrescriptionsCache(patientId, resRx.data);
        setRxLoaded(true);
      }
    } catch {
      // Giữ nguyên dữ liệu đơn thuốc đã cache nếu có
    } finally {
      setRxLoading(false);
    }
  }, [patientId, setPrescriptionsCache]);

  // Kết nối WebSocket cập nhật sinh hiệu thời gian thực cho bệnh nhân hiện tại và làm mới hồ sơ khi có thay đổi.
  useEffect(() => {
    alertsWS.connect();
    const unsub = alertsWS.subscribe((event: any) => {
      const evtLower = String(event?.type || '').toLowerCase();
      if (evtLower === 'vital_update' || evtLower === 'vitals_update') {
        const pid = event?.patient_id || event?.elderly_id;
        const devId = event?.device_id;
        const devUuid = event?.device_uuid;
        const storePatient = useDoctorPatientsStore.getState().patients.find((p) => String(p.id) === patientId);
        const targetDevId = storePatient?.device_id;
        const matched =
          (pid && String(pid) === patientId) ||
          (targetDevId && (devId === targetDevId || devUuid === targetDevId));

        if (matched && detailRef.current) {
          const liveHr = event?.heart_rate != null ? Number(event.heart_rate) : undefined;
          const liveSpo2 = event?.spo2 != null ? Number(event.spo2) : undefined;
          const liveTemp = event?.skin_temp_max != null ? Number(event.skin_temp_max) : undefined;
          const rawSteps = event?.steps ?? event?.raw_payload?.steps;
          const liveSteps = rawSteps != null ? Number(rawSteps) : undefined;
          const liveActivity =
            event?.activity_state || event?.activity || event?.raw_payload?.activity_state || undefined;
          const prev = detailRef.current;
          const next: PatientDetail = {
            ...prev,
            heart_rate: liveHr !== undefined && liveHr > 0 ? liveHr : prev.heart_rate,
            spo2: liveSpo2 !== undefined && liveSpo2 > 0 ? liveSpo2 : prev.spo2,
            skin_temp_max: liveTemp !== undefined && liveTemp > 0 ? liveTemp : prev.skin_temp_max,
            steps: liveSteps !== undefined && !Number.isNaN(liveSteps) ? liveSteps : prev.steps,
            activity_state: liveActivity || prev.activity_state,
          };
          setDetail(next);
          setPatientDetailCache(patientId, next);
        }
        return;
      }

      const aType = event?.alert_type || event?.data?.alert_type;
      if (event?.type === 'ALERT_NEW' && (aType === 'MEDICAL_RECORD_UPDATED' || aType === 'DEVICE_CONFIG_UPDATED')) {
        fetchDetail({ forceRefresh: true });
      }
    });
    return () => unsub();
  }, [fetchDetail, patientId, setPatientDetailCache]);

  useFocusEffect(
    useCallback(() => {
      fetchDetail();
      const timer = setInterval(() => {
        fetchDetail();
      }, 15000);
      return () => clearInterval(timer);
    }, [fetchDetail])
  );

  // Lazy load Đơn thuốc chỉ khi người dùng chuyển sang tab PRESCRIPTIONS
  useEffect(() => {
    if (activeTab === 'PRESCRIPTIONS' && !rxLoaded) {
      fetchPrescriptionsOnly();
    }
  }, [activeTab, rxLoaded, fetchPrescriptionsOnly]);

  // Lưu ghi chú & lịch tái khám
  const handleOpenNotesModal = () => {
    setEditNotes(detail?.doctor_notes || '');
    setEditNextAppt(detail?.next_appointment || '');
    setModalNotesVisible(true);
  };

  // Lưu ghi chú y khoa cùng lịch tái khám lên máy chủ và đồng bộ lại chi tiết hồ sơ bệnh nhân.
  const handleSaveNotes = async () => {
    // Gọi API lưu ghi chú bác sĩ và lịch tái khám, bắt lỗi mất kết nối để báo cho người dùng.
    try {
      setIsSavingNotes(true);
      const res = await doctorApi.updateMedicalRecord(patientId, {
        doctor_notes: editNotes.trim(),
        next_appointment: editNextAppt.trim(),
      });
      if (res.data) setDetail(res.data);
      setModalNotesVisible(false);
      Alert.alert('Thành công', 'Đã cập nhật ghi chú y khoa và lịch hẹn tái khám.');
    } catch {
      Alert.alert('Lỗi', 'Không thể kết nối lưu ghi chú.');
    } finally {
      setIsSavingNotes(false);
    }
  };

  // Thêm / Sửa / Xóa bệnh lý nền
  const handleOpenAddCondition = () => {
    setEditingConditionId(null);
    setCondName('');
    setCondSeverity('warning');
    setCondNote('');
    setModalConditionVisible(true);
  };

  // Nạp sẵn thông tin bệnh lý đang chọn vào biểu mẫu và mở modal cho phép bác sĩ chỉnh sửa.
  const handleOpenEditCondition = (c: ConditionItem) => {
    setEditingConditionId(c.id);
    setCondName(c.name);
    setCondSeverity(c.severity);
    setCondNote(c.note);
    setModalConditionVisible(true);
  };

  // Kiểm tra tên bệnh lý hợp lệ rồi thêm mới hoặc cập nhật danh sách bệnh lý nền lên hồ sơ bệnh nhân.
  const handleSaveCondition = async () => {
    // Chặn lưu bệnh lý nền khi tên chẩn đoán bị bỏ trống hoặc chỉ có khoảng trắng và cảnh báo thiếu thông tin.
    if (!condName.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập tên bệnh lý hoặc chẩn đoán.');
      return;
    }
    // Cập nhật danh sách bệnh lý nền qua API hồ sơ y tế và bắt lỗi mạng khi không thể lưu thay đổi.
    try {
      setIsSavingCondition(true);
      const current: ConditionItem[] = detail?.conditions ? [...detail.conditions] : [];
      const updatedConditions = editingConditionId
        ? current.map((item) => (item.id === editingConditionId ? { ...item, name: condName.trim(), severity: condSeverity, note: condNote.trim() } : item))
        : [{ id: `c-${Date.now()}`, name: condName.trim(), severity: condSeverity, note: condNote.trim() }, ...current];

      const res = await doctorApi.updateMedicalRecord(patientId, { conditions: updatedConditions });
      if (res.data) setDetail(res.data);
      setModalConditionVisible(false);
      Alert.alert('Thành công', editingConditionId ? 'Đã cập nhật chẩn đoán.' : 'Đã thêm bệnh lý mới.');
    } catch {
      Alert.alert('Lỗi', 'Không thể lưu danh mục bệnh lý.');
    } finally {
      setIsSavingCondition(false);
    }
  };

  // Hiển thị hộp thoại xác nhận trước khi xóa một bệnh lý nền khỏi hồ sơ y khoa của bệnh nhân.
  const handleDeleteCondition = (condId: string, name: string) => {
    Alert.alert('Xác nhận xóa', `Bác sĩ có chắc chắn muốn xóa "${name}"?`, [
      { text: 'Hủy', style: 'cancel' },
      {
        text: 'Xóa',
        style: 'destructive',
        onPress: async () => {
          // Lọc bỏ bệnh lý đã chọn và gọi API cập nhật hồ sơ, bắt lỗi khi máy chủ từ chối xóa chẩn đoán.
          try {
            const updated = (detail?.conditions || []).filter((c) => c.id !== condId);
            const res = await doctorApi.updateMedicalRecord(patientId, { conditions: updated });
            if (res.data) setDetail(res.data);
          } catch {
            Alert.alert('Lỗi', 'Không thể xóa chẩn đoán.');
          }
        },
      },
    ]);
  };

  // Lưu dị ứng & dinh dưỡng
  const handleOpenAllergiesDietModal = () => {
    setEditDrugAllergies(detail?.drug_allergies || '');
    setEditFoodAllergies(detail?.food_allergies || '');
    setEditDietaryNotes(detail?.dietary_notes || '');
    setModalAllergiesDietVisible(true);
  };

  // Lưu thông tin dị ứng thuốc, dị ứng thực phẩm và ghi chú dinh dưỡng của bệnh nhân lên hệ thống.
  const handleSaveAllergiesDiet = async () => {
    // Gửi cập nhật dị ứng và chế độ ăn qua API, bắt lỗi lưu thất bại để thông báo cho bác sĩ.
    try {
      setIsSavingAllergies(true);
      const res = await doctorApi.updateMedicalRecord(patientId, {
        drug_allergies: editDrugAllergies.trim(),
        food_allergies: editFoodAllergies.trim(),
        dietary_notes: editDietaryNotes.trim(),
      });
      if (res.data) setDetail(res.data);
      setModalAllergiesDietVisible(false);
      Alert.alert('Thành công', 'Đã cập nhật dị ứng và dinh dưỡng.');
    } catch {
      Alert.alert('Lỗi', 'Không thể lưu dị ứng & dinh dưỡng.');
    } finally {
      setIsSavingAllergies(false);
    }
  };

  // Kê đơn / Sửa / Xóa / Loa đơn thuốc
  const handleOpenCreatePrescription = (prefill?: {
    diagnosis?: string;
    generalNotes?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  }) => {
    setEditingRxId(null);
    setRxDiagnosis(prefill?.diagnosis || 'Đơn thuốc điều trị');
    setRxGeneralNotes(prefill?.generalNotes || '');
    if (prefill?.startDate && prefill?.endDate) {
      const s = new Date(prefill.startDate).getTime();
      const e = new Date(prefill.endDate).getTime();
      const d = Number.isFinite(s) && Number.isFinite(e) && e >= s ? Math.max(1, Math.round((e - s) / 86400_000) + 1) : 5;
      setRxDurationDays(String(d));
      setRxPrefillDates({ start: prefill.startDate, end: prefill.endDate });
    } else {
      setRxDurationDays('5');
      setRxPrefillDates(null);
    }
    setBatchMedications([{ ...DEFAULT_MED_ROW }]);
    setEnableSpeaker(true);
    setModalPrescribeVisible(true);
  };

  // Điền sẵn dữ liệu của đơn thuốc cần sửa vào modal kê đơn và chuyển sang chế độ cập nhật.
  const handleOpenEditPrescription = (rx: PrescriptionItem) => {
    setEditingRxId(rx.id);
    setMedName(rx.medication_name);
    setRxQuantity(rx.quantity || '30 viên');
    setDosage(rx.dosage);
    setFrequency(rx.frequency || 'Hàng ngày');
    setScheduleTimes((rx.schedule_times || ['08:00']).join(', '));
    setInstructions(rx.instructions || '');
    setEnableSpeaker(rx.enable_speaker_reminder);
    setModalPrescribeVisible(true);
  };

  // Xử lý lưu chỉnh sửa một đơn thuốc hiện có hoặc tạo mới hàng loạt thuốc trong phác đồ điều trị.
  const handleSavePrescription = async () => {
    // Phân nhánh xử lý cập nhật một đơn thuốc đang chỉnh sửa thay vì tạo mới cả đợt kê đơn nhiều thuốc.
    if (editingRxId) {
      // Chặn cập nhật đơn thuốc nếu tên thuốc hoặc liều lượng còn trống nhằm tránh lưu đơn thuốc thiếu thông tin.
      if (!medName.trim() || !dosage.trim()) {
        Alert.alert('Thiếu thông tin', 'Vui lòng nhập tên thuốc và liều lượng.');
        return;
      }
      // Chuẩn hóa khung giờ uống thuốc và gọi API cập nhật đơn, bắt lỗi mạng để giữ trạng thái modal an toàn.
      try {
        setIsSubmittingRx(true);
        const parsedTimes = scheduleTimes.split(',').map((t) => t.trim()).filter(Boolean);
        const payload = {
          medication_name: medName.trim(),
          quantity: rxQuantity.trim() || undefined,
          dosage: dosage.trim(),
          frequency: frequency.trim() || 'Hàng ngày',
          schedule_times: parsedTimes.length > 0 ? parsedTimes : ['08:00'],
          instructions: instructions.trim(),
          enable_speaker_reminder: enableSpeaker,
        };
        const res = await doctorApi.updatePrescription(patientId, editingRxId, payload);
        if (res.data) setPrescriptions((prev) => prev.map((rx) => (rx.id === editingRxId ? res.data : rx)));
        setModalPrescribeVisible(false);
        Alert.alert('Thành công', `Đã cập nhật đơn thuốc "${payload.medication_name}".`);
      } catch {
        Alert.alert('Lỗi', 'Không thể lưu đơn thuốc.');
      } finally {
        setIsSubmittingRx(false);
      }
    } else {
      for (let i = 0; i < batchMedications.length; i++) {
        // Kiểm tra từng dòng thuốc trong đơn mới, chặn gửi yêu cầu nếu bất kỳ thuốc nào thiếu tên hoặc liều dùng.
        if (!batchMedications[i].medication_name.trim() || !batchMedications[i].dosage.trim()) {
          Alert.alert('Thiếu thông tin', `Vui lòng nhập tên và liều dùng cho thuốc #${i + 1}.`);
          return;
        }
      }
      // Tính khoảng ngày điều trị, gửi danh sách thuốc kê theo đợt lên API và bắt lỗi khi lưu thất bại.
      try {
        setIsSubmittingRx(true);
        const days = Math.max(1, parseInt(rxDurationDays || '5', 10) || 5);
        const startDt = rxPrefillDates?.start ? new Date(rxPrefillDates.start) : new Date();
        const endDt = rxPrefillDates?.end
          ? new Date(rxPrefillDates.end)
          : new Date(startDt.getTime() + (days - 1) * 86400_000);
        const batchPayload = {
          diagnosis: rxDiagnosis.trim() || 'Đơn thuốc điều trị',
          general_notes: rxGeneralNotes.trim() || undefined,
          enable_speaker_reminder: enableSpeaker,
          start_date: startDt.toISOString(),
          end_date: endDt.toISOString(),
          medications: batchMedications.map((m) => {
            const parsedTimes = m.schedule_times.split(',').map((t) => t.trim()).filter(Boolean);
            return {
              medication_name: m.medication_name.trim(),
              quantity: m.quantity.trim() || undefined,
              dosage: m.dosage.trim(),
              frequency: m.frequency.trim() || 'Hàng ngày',
              schedule_times: parsedTimes.length > 0 ? parsedTimes : ['08:00'],
              instructions: m.instructions.trim() || undefined,
            };
          }),
        };
        const res = await doctorApi.createBatchPrescriptions(patientId, batchPayload);
        if (Array.isArray(res.data)) setPrescriptions((prev) => [...res.data, ...prev]);
        setModalPrescribeVisible(false);
        Alert.alert('Kê đơn thành công', `Đã lưu đơn thuốc gồm ${batchPayload.medications.length} loại thuốc. Lịch nhắc đã đồng bộ qua Hub AI!`);
      } catch {
        Alert.alert('Lỗi', 'Không thể lưu đơn thuốc.');
      } finally {
        setIsSubmittingRx(false);
      }
    }
  };

  // Mở trạng thái xác nhận ngừng một đơn thuốc cụ thể bằng cách lưu mã đơn vào mục chờ xóa.
  const handleDeletePrescription = (rxId: string, name: string) => {
    setDeleteConfirmTarget({ ids: [rxId], name });
  };

  // Mở trạng thái xác nhận ngừng cả nhóm đơn thuốc cùng lúc bằng danh sách mã đơn chờ xóa.
  const handleDeletePrescriptionGroup = (rxIds: string[], name: string) => {
    setDeleteConfirmTarget({ ids: rxIds, name });
  };

  // Cập nhật đồng thời chẩn đoán, ghi chú và ngày điều trị cho nhóm đơn thuốc rồi đồng bộ lại danh sách.
  const handleUpdatePrescriptionGroup = async (
    rxIds: string[],
    updates: { diagnosis: string; general_notes: string; start_date: string; end_date: string }
  ) => {
    const results = await Promise.all(
      rxIds.map((id) => doctorApi.updatePrescription(patientId, id, updates))
    );
    const updatedMap = new Map<string, PrescriptionItem>();
    for (const r of results) {
      if (r?.data?.id) updatedMap.set(r.data.id, r.data);
    }
    setPrescriptions((prev) => prev.map((rx) => updatedMap.get(rx.id) || rx));
  };

  // Thực hiện xóa các đơn thuốc đã xác nhận ngừng trên máy chủ và cập nhật lại danh sách hiển thị.
  const confirmDeletePrescription = async () => {
    if (!deleteConfirmTarget) return;
    const { ids, name } = deleteConfirmTarget;
    // Gọi song song API xóa các đơn thuốc đã chọn, bắt lỗi kết nối nếu không thể ngừng thuốc khỏi phác đồ.
    try {
      setIsDeletingRx(true);
      await Promise.all(ids.map((id) => doctorApi.deletePrescription(patientId, id)));
      const idSet = new Set(ids);
      setPrescriptions((prev) => prev.filter((r) => !idSet.has(r.id)));
      setDeleteConfirmTarget(null);
      showPlatformAlert('Đã ngừng thuốc', `Đã loại bỏ "${name}" khỏi phác đồ.`);
    } catch {
      showPlatformAlert('Lỗi', 'Không thể ngừng thuốc.');
    } finally {
      setIsDeletingRx(false);
    }
  };

  // Bật hoặc tắt nhắc uống thuốc qua loa thông minh cho đơn thuốc và cập nhật ngay trạng thái trên giao diện.
  const handleToggleSpeakerReminder = async (rxId: string) => {
    // Gửi yêu cầu đảo trạng thái nhắc loa cho đơn thuốc, bắt lỗi API để cảnh báo khi thay đổi thất bại.
    try {
      const res = await doctorApi.togglePrescriptionReminder(patientId, rxId);
      if (res.data) {
        setPrescriptions((prev) => prev.map((r) => (r.id === rxId ? { ...r, enable_speaker_reminder: res.data.enable_speaker_reminder } : r)));
      }
    } catch {
      Alert.alert('Lỗi', 'Không thể thay đổi cài đặt loa.');
    }
  };

  // Kiểm tra hợp lệ ngưỡng nhịp tim, SpO2 và lưu cấu hình cảnh báo y tế đồng bộ xuống Hub AI.
  const handleSaveThresholds = async () => {
    const high = parseInt(hrHigh, 10);
    const low = parseInt(hrLow, 10);
    const spo2 = parseInt(spo2Low, 10);
    const margins = { hr_critical_margin_high: parseInt(marginHigh, 10), hr_critical_margin_low: parseInt(marginLow, 10) };

    if (isNaN(high) || high < 90 || high > 160) return showPlatformAlert('Giá trị không hợp lệ', 'Nhịp tim tối đa phải nằm trong khoảng từ 90 đến 160 bpm.');
    if (isNaN(low) || low < 40 || low > 80 || low >= high) return showPlatformAlert('Giá trị không hợp lệ', 'Nhịp tim tối thiểu phải trong khoảng 40 - 80 bpm và nhỏ hơn nhịp tim tối đa.');
    if (isNaN(spo2) || spo2 < 85 || spo2 > 98) return showPlatformAlert('Giá trị không hợp lệ', 'Ngưỡng SpO₂ tối thiểu phải từ 85% đến 98%.');

    if (Object.values(margins).some((m) => isNaN(m) || m < 5 || m > 40)) return showPlatformAlert('Giá trị không hợp lệ', 'Khoảng cách tới mức khẩn cấp phải từ 5 đến 40 bpm.');

    setIsSavingThreshold(true);
    // Gọi API lưu ngưỡng sinh hiệu an toàn và tải lại chi tiết, bắt lỗi khi máy chủ không cập nhật được.
    try {
      await doctorApi.updateThresholds(patientId, { hr_threshold_high: high, hr_threshold_low: low, spo2_threshold_low: spo2, ...margins });
      setDetail((prev) => (prev ? { ...prev, hr_threshold_high: high, hr_threshold_low: low, spo2_threshold_low: spo2, ...margins } : null));
      fetchDetail();
      showPlatformAlert(
        'Cập nhật ngưỡng thành công',
        `Đã lưu ngưỡng an toàn y tế:\n• Nhịp tim: ${low} - ${high} bpm\n• Khẩn cấp: ${formatCriticalHr(hrLow, hrHigh, marginLow, marginHigh)}\n• SpO₂ tối thiểu: ${spo2}%\nDữ liệu đã đồng bộ tức thì xuống Hub AI.`,
        () => setModalThresholdVisible(false)
      );
    } catch {
      showPlatformAlert('Lỗi', 'Không thể cập nhật ngưỡng an toàn y tế.');
    } finally {
      setIsSavingThreshold(false);
    }
  };

  // Điều hướng sang màn hình phân tích biểu đồ sức khỏe kèm dữ liệu tóm tắt hiện có của bệnh nhân.
  const handleNavigateAnalytics = () => {
    navigation.navigate('DoctorAnalytics', {
      patientId,
      patient: detail
        ? {
            id: String(detail.id || patientId),
            name: detail.name || 'Bệnh nhân',
            age: detail.age ?? 0,
            gender: detail.gender ?? '',
            condition: detail.conditions?.map((c) => c.name).join(', ') || '',
            deviceId: '',
            houseName: detail.house_name ? `${detail.house_name}${detail.house_address ? ` • ${detail.house_address}` : ''}` : undefined,
            bloodPressure: detail.blood_pressure,
            heartRate: detail.heart_rate,
            spo2: detail.spo2,
            healthStatus: 'NORMAL',
          }
        : undefined,
    });
  };

  return (
    <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      <View style={[styles.topBar, { paddingTop: insets.top + 8, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderBottomColor: colors.border }]}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={[styles.topTitle, { color: colors.textPrimary }]}>Hồ sơ Bệnh nhân Y tế</Text>
        <TouchableOpacity style={styles.moreBtn} onPress={() => setModalThresholdVisible(true)}>
          <Ionicons name="options-outline" size={22} color={Colors.primary} />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchDetail({ includePrescriptions: activeTab === 'PRESCRIPTIONS', forceRefresh: true }); }} colors={[Colors.primary]} />}
      >
        {loading && !refreshing && !detail && <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: 10 }} />}
        {fetchError && (
          <View style={{ backgroundColor: isDarkMode ? '#450A0A' : '#FEF2F2', borderColor: '#FCA5A5', borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons name="warning-outline" size={16} color="#DC2626" />
            <Text style={{ flex: 1, fontSize: 12, color: isDarkMode ? '#FCA5A5' : '#991B1B' }}>{fetchError}</Text>
          </View>
        )}

        <PatientHeroCard detail={detail} isDarkMode={isDarkMode} colors={colors} onViewAnalytics={handleNavigateAnalytics} />

        <View style={[styles.segmentContainer, { backgroundColor: isDarkMode ? '#1E293B' : '#EEF2F6' }]}>
          {[
            { key: 'RECORD', label: 'Bệnh án' },
            { key: 'PRESCRIPTIONS', label: rxLoaded ? `Đơn thuốc (${groupPrescriptionsByOrder(prescriptions).length})` : 'Đơn thuốc' },
            { key: 'VITALS', label: 'Sinh hiệu & Ngưỡng' },
          ].map((tab) => {
            const active = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[styles.segmentBtn, active && [styles.segmentBtnActive, { backgroundColor: isDarkMode ? '#334155' : '#FFFFFF' }]]}
                onPress={() => setActiveTab(tab.key as any)}
                activeOpacity={0.8}
              >
                <Text numberOfLines={1} style={[styles.segmentText, active ? { color: Colors.primary, fontWeight: '700' } : { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {activeTab === 'RECORD' && (
          <PatientRecordTab
            detail={detail}
            isDarkMode={isDarkMode}
            colors={colors}
            onOpenNotesModal={handleOpenNotesModal}
            onOpenAddCondition={handleOpenAddCondition}
            onOpenEditCondition={handleOpenEditCondition}
            onDeleteCondition={handleDeleteCondition}
            onOpenAllergiesDietModal={handleOpenAllergiesDietModal}
          />
        )}

        {activeTab === 'PRESCRIPTIONS' && (
          rxLoading && prescriptions.length === 0 ? (
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: 24 }} />
          ) : (
            <PatientPrescriptionsTab
              prescriptions={prescriptions}
              isDarkMode={isDarkMode}
              colors={colors}
              onOpenCreatePrescription={handleOpenCreatePrescription}
              onOpenEditPrescription={handleOpenEditPrescription}
              onDeletePrescription={handleDeletePrescription}
              onDeletePrescriptionGroup={handleDeletePrescriptionGroup}
              onUpdatePrescriptionGroup={handleUpdatePrescriptionGroup}
              onToggleSpeakerReminder={handleToggleSpeakerReminder}
            />
          )
        )}

        {activeTab === 'VITALS' && (
          <PatientVitalsTab
            hrHigh={hrHigh}
            hrLow={hrLow}
            spo2Low={spo2Low}
            isDarkMode={isDarkMode}
            colors={colors}
            onOpenThresholdModal={() => setModalThresholdVisible(true)}
            onViewAnalytics={handleNavigateAnalytics}
          />
        )}
      </ScrollView>

      <DoctorNotesModal
        visible={modalNotesVisible}
        notes={editNotes}
        nextAppt={editNextAppt}
        onChangeNotes={setEditNotes}
        onChangeNextAppt={setEditNextAppt}
        isSaving={isSavingNotes}
        onSave={handleSaveNotes}
        onClose={() => setModalNotesVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      <ConditionFormModal
        visible={modalConditionVisible}
        isEditing={!!editingConditionId}
        name={condName}
        severity={condSeverity}
        note={condNote}
        onChangeName={setCondName}
        onChangeSeverity={setCondSeverity}
        onChangeNote={setCondNote}
        isSaving={isSavingCondition}
        onSave={handleSaveCondition}
        onClose={() => setModalConditionVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      <AllergiesDietModal
        visible={modalAllergiesDietVisible}
        drugAllergies={editDrugAllergies}
        foodAllergies={editFoodAllergies}
        dietaryNotes={editDietaryNotes}
        onChangeDrugAllergies={setEditDrugAllergies}
        onChangeFoodAllergies={setEditFoodAllergies}
        onChangeDietaryNotes={setEditDietaryNotes}
        isSaving={isSavingAllergies}
        onSave={handleSaveAllergiesDiet}
        onClose={() => setModalAllergiesDietVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      <PrescriptionFormModal
        visible={modalPrescribeVisible}
        isEditing={!!editingRxId}
        patientName={detail?.name}
        diagnosis={rxDiagnosis}
        onChangeDiagnosis={setRxDiagnosis}
        generalNotes={rxGeneralNotes}
        onChangeGeneralNotes={setRxGeneralNotes}
        durationDays={rxDurationDays}
        onChangeDurationDays={(val) => {
          setRxDurationDays(val);
          setBatchMedications((prev) =>
            prev.map((m) => ({
              ...m,
              quantity: calculateTotalQuantity(val, m.schedule_times, m.dosage, extractUnitFromText(m.quantity || m.dosage)),
            }))
          );
        }}
        medications={batchMedications}
        onAddMedication={() =>
          setBatchMedications((prev) => [
            ...prev,
            {
              ...DEFAULT_MED_ROW,
              quantity: calculateTotalQuantity(rxDurationDays, DEFAULT_MED_ROW.schedule_times, DEFAULT_MED_ROW.dosage, 'viên'),
            },
          ])
        }
        onRemoveMedication={(idx) => batchMedications.length > 1 && setBatchMedications((prev) => prev.filter((_, i) => i !== idx))}
        onUpdateMedication={(idx, field, val) =>
          setBatchMedications((prev) =>
            prev.map((item, i) => {
              if (i !== idx) return item;
              const updated = { ...item, [field]: val };
              if (field === 'dosage' || field === 'schedule_times') {
                updated.quantity = calculateTotalQuantity(
                  rxDurationDays,
                  updated.schedule_times,
                  updated.dosage,
                  extractUnitFromText(updated.dosage || updated.quantity)
                );
              }
              return updated;
            })
          )
        }
        medName={medName}
        quantity={rxQuantity}
        dosage={dosage}
        frequency={frequency}
        scheduleTimes={scheduleTimes}
        instructions={instructions}
        onChangeMedName={setMedName}
        onChangeQuantity={setRxQuantity}
        onChangeDosage={setDosage}
        onChangeFrequency={setFrequency}
        onChangeScheduleTimes={setScheduleTimes}
        onChangeInstructions={setInstructions}
        enableSpeaker={enableSpeaker}
        onToggleEnableSpeaker={setEnableSpeaker}
        isSubmitting={isSubmittingRx}
        onSave={handleSavePrescription}
        onClose={() => setModalPrescribeVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      <ThresholdsConfigModal
        visible={modalThresholdVisible}
        hrHigh={hrHigh}
        hrLow={hrLow}
        spo2Low={spo2Low}
        onChangeHrHigh={setHrHigh}
        onChangeHrLow={setHrLow}
        onChangeSpo2Low={setSpo2Low}
        marginHigh={marginHigh}
        marginLow={marginLow}
        onChangeMarginHigh={setMarginHigh}
        onChangeMarginLow={setMarginLow}
        isSaving={isSavingThreshold}
        onSave={handleSaveThresholds}
        onClose={() => setModalThresholdVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      <Modal
        visible={Boolean(deleteConfirmTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!isDeletingRx) setDeleteConfirmTarget(null);
        }}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'center', padding: 20 }}>
          <View
            style={{
              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
              borderRadius: 16,
              padding: 18,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="trash-outline" size={20} color="#DC2626" />
              </View>
              <Text style={{ fontSize: 16, fontWeight: '800', color: colors.textPrimary, flex: 1 }}>
                Ngừng dùng đơn thuốc
              </Text>
            </View>
            <Text style={{ fontSize: 13.5, color: isDarkMode ? '#CBD5E1' : '#475569', lineHeight: 20, marginBottom: 16 }}>
              Bác sĩ có chắc chắn muốn ngừng kê đơn thuốc <Text style={{ fontWeight: '700', color: colors.textPrimary }}>"{deleteConfirmTarget?.name}"</Text>?
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
              <TouchableOpacity
                disabled={isDeletingRx}
                onPress={() => setDeleteConfirmTarget(null)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 9,
                  borderRadius: 10,
                  backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#E2E8F0' : '#475569' }}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={isDeletingRx}
                onPress={confirmDeletePrescription}
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 9,
                  borderRadius: 10,
                  backgroundColor: '#DC2626',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isDeletingRx && <ActivityIndicator size="small" color="#FFFFFF" />}
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                  {isDeletingRx ? 'Đang xóa...' : 'Ngừng thuốc'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  backBtn: { padding: 4 },
  topTitle: { fontSize: 17, fontWeight: '700' },
  moreBtn: { padding: 4 },
  scrollContent: { padding: 16, paddingBottom: 90 },
  segmentContainer: { flexDirection: 'row', borderRadius: 10, padding: 3, marginBottom: 14 },
  segmentBtn: { flex: 1, paddingVertical: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  segmentBtnActive: { backgroundColor: '#FFFFFF', elevation: 1 },
  segmentText: { fontSize: 11.5, fontWeight: '600', textAlign: 'center' },
});
