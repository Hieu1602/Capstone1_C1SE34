/**
 * ============================================================================
 * TỔNG QUAN FILE: PatientMedicalRecordScreen.tsx (apps/mobile/src/features/health/screens)
 * ============================================================================
 * - Vai trò: Màn hình Hồ sơ Bệnh án Điện tử Người cao tuổi (mã hóa AES-256), quản lý trọn vẹn:
 *   + Thông tin nhân thân, nhóm máu, tự tính BMI và ảnh/đăng ký khuôn mặt AI (Face ID).
 *   + Nhật ký sinh hiệu theo ngày và điều hướng sang biểu đồ chi tiết (`HealthDetailScreen`).
 *   + Tiền sử bệnh nền, dị ứng thuốc/thực phẩm, lưu ý dinh dưỡng (chỉnh sửa inline).
 *   + Thông tin Bác sĩ phụ trách, nút gọi nhanh và modal đặt lịch hẹn khám (`FamilyAppointmentsModal`).
 *   + Thêm mới hoặc xóa hồ sơ người cao tuổi (kèm chọn năm sinh 1920–1970 bằng `BirthYearPickerModal`).
 * - Ai gọi / Nơi sử dụng: Điều hướng từ `HealthMedicalRecordLink`, `HomeScreen` hoặc navigator sức khỏe.
 * - Luồng dữ liệu: Nạp hồ sơ từ `useVitalStore.fetchPatientRecord`, đồng bộ số lượt đo qua `patientApi.getVitals`,
 *   lắng nghe sự kiện WebSocket `alertsWS` để tự làm mới khi bác sĩ hoặc gia đình cập nhật bệnh án/lịch hẹn.
 */
// ==============================================================================
// TỆP: PatientMedicalRecordScreen.tsx
// PHÂN HỆ: Màn hình Hồ sơ Bệnh án Điện tử Người cao tuổi (Bảo mật chuẩn AES-256)
// TÁC GIẢ: Phan Nguyễn Giáng My
// ==============================================================================

import React, { useState, useEffect, useCallback } from 'react';
import {
  View, StyleSheet, TouchableOpacity, ScrollView, TextInput,
  Modal, Pressable, Linking, Platform, Image, ActivityIndicator,
} from 'react-native';
import { LocalizedAlert as Alert, LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { formatGenderVN } from '../../../utils/formatters';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../../../store/useThemeStore';
import { Colors } from '../../../theme/colors';
import { useVitalStore, MedicalConditionItem } from '../../../store/useVitalStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { BASE_URL, patientApi } from '../../../services/api';
import { alertsWS } from '../../../services/websocket';
import { resolveAvatarUrl } from '../../auth/hooks/useProfileManager';
import { handleHeaderBack } from '../../../navigation/navigationHelpers';
import { HealthDatePickerModal } from '../components/HealthDatePickerModal';
import { KeyboardSafeView } from '../../../components/KeyboardSafeView';
import { BirthYearPickerModal } from '../components/BirthYearPickerModal';
import { FamilyAppointmentsModal } from '../../home/components/FamilyAppointmentsModal';

/** Trả về chuỗi ngày `YYYY-MM-DD` lùi lại `days` ngày so với hôm nay (dùng cho lọc nhật ký sinh hiệu). */
const getDaysAgoStr = (days = 0) => {
  const d = new Date(); d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Chuyển đổi chuỗi ngày `YYYY-MM-DD` sang định dạng hiển thị Việt Nam `DD/MM/YYYY`. */
const formatDisplayDateVN = (ymd: string) => {
  const p = ymd?.split('-'); return p?.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : ymd;
};

/**
 * Tính toán chỉ số BMI chuẩn y tế (`BMI = cân nặng / chiều cao^2`) và phân loại 4 ngưỡng thể trạng
 * kèm mã màu chữ/nền tương ứng (`Gầy` / `Bình thường` / `Thừa cân` / `Béo phì`).
 */
const calculateBMIInfo = (hStr: string, wStr: string) => {
  const h = parseFloat(hStr) / 100, w = parseFloat(wStr);
  if (h > 0 && w > 0) {
    const bmiNum = parseFloat((w / (h * h)).toFixed(1));
    const [category, color, bg] =
      bmiNum < 18.5 ? ['Gầy (Thiếu cân)', '#0284C7', '#E0F2FE']
      : bmiNum < 25 ? ['Bình thường (Lý tưởng)', '#15803D', '#DCFCE7']
      : bmiNum < 30 ? ['Tiền béo phì (Thừa cân)', '#D97706', '#FEF3C7']
      : ['Béo phì', '#DC2626', '#FEE2E2'];
    return { bmi: bmiNum.toFixed(1), category, color, bg };
  }
  return { bmi: '--', category: 'Chưa tính', color: '#64748B', bg: '#F1F5F9' };
};

/** Tính tuổi hiện tại từ chuỗi năm sinh (chấp nhận năm trong khoảng 1900..năm hiện tại). */
const calculateAgeFromYear = (yearStr: string) => {
  const y = parseInt(yearStr, 10), cur = new Date().getFullYear();
  return !isNaN(y) && y >= 1900 && y <= cur ? cur - y : 0;
};

/**
 * Màn hình Hồ sơ Bệnh án Điện tử của người cao tuổi: hiển thị và chỉnh sửa thông tin y tế,
 * đăng ký khuôn mặt AI, quản lý bệnh nền/dị ứng và đặt lịch khám với bác sĩ phụ trách.
 */
export default function PatientMedicalRecordScreen({ navigation, route }: any) {
  const { isDarkMode, colors } = useTheme();
  const {
    fetchPatientRecord,
    updatePatientRecord,
    patientRecord,
    enrollPatientFace,
    activePatientId,
    fetchPatientsList,
    setActivePatientId,
    createPatient,
    deletePatient,
  } = useVitalStore();
  // Kiểm tra quyền chỉnh sửa: Admin, Chủ hộ, người được phân quyền quản lý hồ sơ hoặc đang ở vai trò Bác sĩ
  const { userRole, role, permissions, viewRole, userPhone, phone_number } = useAuthStore();
  const ownerPhone = (userPhone || phone_number || '').trim();
  const canEdit = Boolean(
    userRole === 'admin' ||
    role === 'admin' ||
    permissions?.is_owner ||
    permissions?.role_in_house === 'OWNER' ||
    permissions?.can_manage_records ||
    viewRole === 'DOCTOR'
  );

  const hasPatient = Boolean(patientRecord?.name && patientRecord.name.trim() !== '' && patientRecord.name.trim() !== '--');
  const patientName = patientRecord?.name?.trim() || '--';
  const birthYear = patientRecord?.birth_year ? String(patientRecord.birth_year).trim() : '--';
  const age = patientRecord?.age && Number(patientRecord.age) > 0 ? String(patientRecord.age) : birthYear !== '--' && calculateAgeFromYear(birthYear) > 0 ? String(calculateAgeFromYear(birthYear)) : '--';
  const gender = formatGenderVN(patientRecord?.gender, '--'), bloodType = patientRecord?.blood_type?.trim() || '--';
  const height = patientRecord?.height_cm && Number(patientRecord.height_cm) > 0 ? String(patientRecord.height_cm) : '--';
  const weight = patientRecord?.weight_kg && Number(patientRecord.weight_kg) > 0 ? String(patientRecord.weight_kg) : '--';
  const cardBMI = calculateBMIInfo(height, weight), avatarUrl = patientRecord?.avatar_url || null;
  const hasFaceEnrolled = Boolean(patientRecord?.has_face_enrolled);
  const conditions: MedicalConditionItem[] = patientRecord?.conditions || [];
  const drugAllergies = patientRecord?.drug_allergies?.trim() || 'Chưa ghi nhận';
  const foodAllergies = patientRecord?.food_allergies?.trim() || 'Chưa ghi nhận';
  const dietaryNotes = patientRecord?.dietary_notes?.trim() || 'Chưa ghi nhận';
  const doctorName = patientRecord?.doctor_name?.trim() || 'Chưa chỉ định', doctorPhone = patientRecord?.doctor_phone?.trim() || '';
  const doctorSpecialty = patientRecord?.doctor_specialty?.trim() || '--', hospital = patientRecord?.hospital?.trim() || '--';
  const rawNextAppointment = patientRecord?.next_appointment?.trim();
  const hasValidAppointment = Boolean(
    rawNextAppointment &&
    rawNextAppointment !== '' &&
    rawNextAppointment !== '--' &&
    rawNextAppointment !== 'Chưa có lịch hẹn' &&
    rawNextAppointment !== 'Chưa có'
  );
  const nextAppointment = hasValidAppointment ? rawNextAppointment! : 'Chưa có lịch hẹn';
  const doctorAvatar = patientRecord?.doctor_avatar_url ? resolveAvatarUrl(patientRecord.doctor_avatar_url) : null;

  const [selectedDate, setSelectedDate] = useState(() => getDaysAgoStr(0));
  const [isLogDateModalVisible, setLogDateModalVisible] = useState(false);
  const [logDateDraft, setLogDateDraft] = useState(() => getDaysAgoStr(0));
  const [dailyVitalsCount, setDailyVitalsCount] = useState<number>(0);
  const [isFaceModalVisible, setFaceModalVisible] = useState(false);
  const [isAddConditionModalVisible, setAddConditionModalVisible] = useState(false);
  const [condDraft, setCondDraft] = useState<{ name: string; note: string; severity: 'info' | 'warning' | 'danger' }>({
    name: '',
    note: '',
    severity: 'warning',
  });
  const [isEditPatientVisible, setEditPatientVisible] = useState(false);
  const [patientDraft, setPatientDraft] = useState({ name: '', birthYear: '', gender: 'Nam', blood: 'A+', weight: '', height: '' });
  const [isSavingPatient, setIsSavingPatient] = useState(false);

  // Thêm hồ sơ người cao tuổi mới (> 1 người cao tuổi/nhà)
  const [isCreatePatientVisible, setCreatePatientVisible] = useState(false);
  const [isBirthYearPickerVisible, setBirthYearPickerVisible] = useState(false);
  const [createDraft, setCreateDraft] = useState({
    name: '',
    birthYear: '',
    gender: 'Nam',
    blood: 'Chưa rõ',
    weight: '',
    height: '',
    phone: '',
  });
  const [isCreatingPatient, setIsCreatingPatient] = useState(false);
  const [isEditingAllergies, setIsEditingAllergies] = useState(false);
  const [allergyDraft, setAllergyDraft] = useState({ drug: '', food: '', diet: '' });

  // Quản lý Đặt lịch hẹn gặp Bác sĩ từ phía Người nhà
  const [isAppointmentModalVisible, setAppointmentModalVisible] = useState(false);

  // Mở hộp thoại modal để người nhà đặt lịch hẹn khám mới với bác sĩ phụ trách cho người cao tuổi.
  const handleOpenAppointmentModal = () => {
    setAppointmentModalVisible(true);
  };

  // Hiển thị thông báo đa nền tảng bằng window.alert trên trình duyệt web hoặc Alert.alert trên thiết bị di động.
  const showAlert = (title: string, message: string) => {
    // Phân nhánh dùng window.alert trên web vì Alert.alert của React Native không hiển thị hộp thoại native trên trình duyệt.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  };

  // Tính sẵn tuổi & BMI xem trước ngay trên modal sửa hồ sơ và modal tạo hồ sơ mới
  const draftAge = calculateAgeFromYear(patientDraft.birthYear);
  const draftBMI = calculateBMIInfo(patientDraft.height, patientDraft.weight);
  const createAge = calculateAgeFromYear(createDraft.birthYear);
  const createBMI = calculateBMIInfo(createDraft.height, createDraft.weight);

  // Kiểm tra họ tên, năm sinh và gọi API tạo hồ sơ người cao tuổi mới rồi hiển thị kết quả lên giao diện.
  const handleExecuteCreatePatient = async () => {
    const trimmedName = createDraft.name.trim();
    if (!trimmedName || trimmedName.length < 2) {
      return showAlert('Thiếu thông tin', 'Vui lòng nhập họ và tên người cao tuổi (tối thiểu 2 ký tự).');
    }
    const curYear = new Date().getFullYear();
    const byNum = parseInt(createDraft.birthYear, 10);
    const by = !isNaN(byNum) && byNum >= 1900 && byNum <= curYear ? byNum : undefined;

    setIsCreatingPatient(true);
    // Bắt lỗi API tạo hồ sơ bệnh nhân mới để hiển thị thông báo chi tiết từ server và tắt trạng thái đang lưu.
    try {
      await createPatient({
        full_name: trimmedName,
        birth_year: by,
        gender: createDraft.gender,
        blood_type: createDraft.blood === 'Chưa rõ' ? undefined : createDraft.blood,
        height_cm: parseInt(createDraft.height, 10) || undefined,
        weight_kg: parseInt(createDraft.weight, 10) || undefined,
        emergency_contact_phone: createDraft.phone.trim() || undefined,
      });
      setCreatePatientVisible(false);
      setCreateDraft({ name: '', birthYear: '', gender: 'Nam', blood: 'Chưa rõ', weight: '', height: '', phone: '' });
      showAlert('Thành công 🎉', `Đã thêm hồ sơ cụ ${trimmedName} vào căn nhà!`);
    } catch (err: any) {
      showAlert('Lỗi', err?.response?.data?.detail || 'Không thể tạo hồ sơ lúc này. Vui lòng thử lại.');
    } finally {
      setIsCreatingPatient(false);
    }
  };

  // Hiện hộp thoại xác nhận cảnh báo giải phóng thiết bị trước khi thực hiện xóa vĩnh viễn hồ sơ người cao tuổi.
  const handleConfirmDeletePatient = () => {
    Alert.alert(
      'Xác nhận xóa hồ sơ',
      `Bạn có chắc chắn muốn xóa hồ sơ cụ ${patientName} khỏi căn nhà?\n\nToàn bộ dữ liệu theo dõi sức khỏe và các thiết bị gán với cụ sẽ được giải phóng.`,
      [
        { text: 'Hủy', style: 'cancel' },
        {
          text: 'Xóa hồ sơ',
          style: 'destructive',
          onPress: async () => {
            // Bắt lỗi API khi xóa hồ sơ bệnh nhân để thông báo lý do từ backend thay vì im lặng thất bại.
            try {
              const targetId = patientRecord?.id || activePatientId;
              if (targetId) {
                const ok = await deletePatient(targetId);
                if (ok) {
                  showAlert('Đã xóa', `Đã xóa hồ sơ cụ ${patientName} thành công.`);
                }
              }
            } catch (err: any) {
              showAlert('Lỗi', err?.response?.data?.detail || 'Không thể xóa hồ sơ lúc này.');
            }
          },
        },
      ]
    );
  };

  // Tải số lần đo sinh hiệu trong ngày của bệnh nhân
  const loadDayVitals = useCallback(async (pId: string | number, dateStr: string) => {
    // Bắt lỗi gọi patientApi.getVitals khi bệnh nhân chưa có dữ liệu đo trong ngày và đưa bộ đếm số lần đo về 0.
    try {
      const res = await patientApi.getVitals(pId, dateStr);
      if (res.data && Array.isArray(res.data)) {
        setDailyVitalsCount(res.data.length);
        return;
      }
    } catch {
      // Bệnh nhân chưa có dữ liệu đo trong ngày
    }
    setDailyVitalsCount(0);
  }, []);

  // Tự động đồng bộ lại danh sách bệnh nhân, hồ sơ y tế và số lượt đo sinh hiệu mỗi khi màn hình được focus
  useFocusEffect(
    useCallback(() => {
      fetchPatientsList();
      const targetId = route?.params?.patientId || activePatientId || 1;
      if (route?.params?.patientId && String(route.params.patientId) !== String(activePatientId)) {
        setActivePatientId(route.params.patientId);
      }
      fetchPatientRecord(targetId, selectedDate);
      loadDayVitals(targetId, selectedDate);
    }, [selectedDate, activePatientId, route?.params?.patientId, fetchPatientRecord, fetchPatientsList, setActivePatientId, loadDayVitals])
  );

  // Tải hồ sơ bệnh án, số lượt đo trong ngày và đăng ký lắng nghe WebSocket cập nhật cảnh báo hoặc lịch hẹn.
  useEffect(() => {
    const targetId = route?.params?.patientId || activePatientId || 1;
    fetchPatientRecord(targetId, selectedDate);
    loadDayVitals(targetId, selectedDate);
    alertsWS.connect();
    // Lọc các sự kiện WebSocket cập nhật hồ sơ y tế hoặc lịch hẹn để tự động tải lại dữ liệu bệnh án mới nhất.
    const handleWs = (event: any) => {
      if (
        event?.type === 'ALERT_NEW' ||
        event?.alert_type === 'MEDICAL_RECORD_UPDATED' ||
        event?.data?.alert_type === 'MEDICAL_RECORD_UPDATED' ||
        event?.type === 'APPOINTMENT_SCHEDULED' ||
        event?.type === 'APPOINTMENT_CANCELLED' ||
        event?.alert_type === 'APPOINTMENT_SCHEDULED' ||
        event?.alert_type === 'APPOINTMENT_CANCELLED'
      ) {
        fetchPatientRecord(targetId, selectedDate);
        loadDayVitals(targetId, selectedDate);
      }
    };
    const unsub = alertsWS.subscribe(handleWs);
    return () => {
      unsub();
    };
  }, [selectedDate, fetchPatientRecord, loadDayVitals]);

  // Nạp thông tin hiện tại của người cao tuổi vào state nháp rồi mở modal chỉnh sửa hồ sơ cá nhân.
  const openEditPatientModal = () => {
    setPatientDraft({
      name: patientRecord?.name || '',
      birthYear: patientRecord?.birth_year ? String(patientRecord.birth_year) : '',
      gender: formatGenderVN(patientRecord?.gender, 'Nam'),
      blood: patientRecord?.blood_type || 'A+',
      weight: patientRecord?.weight_kg && Number(patientRecord.weight_kg) > 0 ? String(patientRecord.weight_kg) : '',
      height: patientRecord?.height_cm && Number(patientRecord.height_cm) > 0 ? String(patientRecord.height_cm) : '',
    });
    setEditPatientVisible(true);
  };

  // Xác thực dữ liệu nhập gồm tên, năm sinh, chiều cao, cân nặng, tính BMI và gọi API cập nhật hồ sơ bệnh nhân.
  const executeSavePatientInfo = async () => {
    const trimmedName = patientDraft.name.trim();
    if (!trimmedName || trimmedName.length < 2) {
      return showAlert('Thiếu thông tin', 'Vui lòng nhập họ và tên người cao tuổi (tối thiểu 2 ký tự).');
    }

    const curYear = new Date().getFullYear();
    const by = patientDraft.birthYear.trim();
    if (by) {
      const byNum = parseInt(by, 10);
      if (isNaN(byNum) || byNum < 1900 || byNum > curYear) {
        return showAlert('Năm sinh không hợp lệ', `Vui lòng nhập năm sinh từ 1900 đến ${curYear}.`);
      }
    }

    const h = parseInt(patientDraft.height, 10) || 0;
    if (patientDraft.height && (isNaN(h) || h < 50 || h > 250)) {
      return showAlert('Chiều cao không hợp lệ', 'Chiều cao phải nằm trong khoảng từ 50 đến 250 cm.');
    }

    const w = parseInt(patientDraft.weight, 10) || 0;
    if (patientDraft.weight && (isNaN(w) || w < 20 || w > 250)) {
      return showAlert('Cân nặng không hợp lệ', 'Cân nặng phải nằm trong khoảng từ 20 đến 250 kg.');
    }

    const { bmi } = calculateBMIInfo(patientDraft.height, patientDraft.weight);
    const targetId = patientRecord?.id || '1';

    setIsSavingPatient(true);
    // Bắt lỗi lưu cập nhật hồ sơ bệnh nhân để log cảnh báo, thông báo người dùng và luôn tắt spinner lưu dữ liệu.
    try {
      await updatePatientRecord(targetId, {
        name: trimmedName,
        birth_year: by,
        age: calculateAgeFromYear(by),
        gender: patientDraft.gender,
        blood_type: patientDraft.blood,
        weight_kg: w,
        height_cm: h,
        bmi: bmi !== '--' ? parseFloat(bmi) : 0,
      });

      // Tự động refetch/cập nhật lại dữ liệu trên giao diện
      await fetchPatientRecord(targetId, selectedDate);

      showAlert('Thành công 🎉', 'Cập nhật thông tin thành công!');
      setEditPatientVisible(false);
    } catch (err) {
      console.warn('Lỗi cập nhật hồ sơ người cao tuổi:', err);
      showAlert('Lỗi', 'Không thể cập nhật thông tin người cao tuổi. Vui lòng thử lại.');
    } finally {
      setIsSavingPatient(false);
    }
  };

  // Kiểm tra tên người cao tuổi hợp lệ và hiện hộp thoại xác nhận trước khi gửi yêu cầu lưu thay đổi hồ sơ.
  const handleSavePatientInfo = () => {
    // Chặn lưu hồ sơ khi trường họ tên chỉ chứa khoảng trắng hoặc để trống nhằm đảm bảo dữ liệu đầu vào hợp lệ.
    if (!patientDraft.name.trim()) return Alert.alert('Thiếu thông tin', 'Vui lòng nhập họ tên người cao tuổi.');
    Alert.alert(
      'Xác nhận lưu hồ sơ',
      `Bạn có chắc chắn muốn lưu thông tin hồ sơ cho "${patientDraft.name.trim()}" không?`,
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Xác nhận lưu', onPress: executeSavePatientInfo },
      ]
    );
  };

  // Kiểm tra thay đổi chưa lưu trên form chỉnh sửa hồ sơ để hỏi xác nhận người dùng trước khi đóng modal.
  const handleCloseEditPatient = () => {
    const isDirty =
      patientDraft.name.trim() !== (patientRecord?.name || '').trim() ||
      patientDraft.gender !== formatGenderVN(patientRecord?.gender, 'Nam') ||
      patientDraft.blood !== (patientRecord?.blood_type || 'A+') ||
      patientDraft.birthYear !== (patientRecord?.birth_year || '');

    // Chặn đóng nhầm modal khi form đã bị chỉnh sửa bằng hộp thoại chọn tiếp tục sửa, bỏ qua hoặc lưu thay đổi.
    if (isDirty) {
      Alert.alert(
        'Thay đổi chưa lưu',
        'Thông tin hồ sơ đã được chỉnh sửa. Bạn có muốn lưu thay đổi trước khi đóng không?',
        [
          { text: 'Tiếp tục sửa', style: 'cancel' },
          {
            text: 'Không lưu',
            style: 'destructive',
            onPress: () => setEditPatientVisible(false),
          },
          { text: 'Lưu thay đổi', onPress: executeSavePatientInfo },
        ]
      );
    } else {
      setEditPatientVisible(false);
    }
  };

  // Xác thực tên bệnh lý và mã bệnh nhân rồi thêm tiền sử bệnh mới vào hồ sơ bệnh án qua API cập nhật.
  const handleAddCondition = async () => {
    // Ngăn thêm bệnh lý mới khi người dùng chưa nhập tên bệnh hoặc tiền sử bệnh vào ô biểu mẫu.
    if (!condDraft.name.trim()) return Alert.alert('Lỗi', 'Vui lòng nhập tên bệnh lý hoặc tiền sử bệnh.');
    const targetPatientId = patientRecord?.id || activePatientId;
    // Chặn gọi API cập nhật bệnh lý khi chưa xác định được ID hồ sơ bệnh nhân đang chọn để tránh lỗi gửi sai.
    if (!targetPatientId) return Alert.alert('Lỗi', 'Chưa xác định được hồ sơ bệnh nhân.');
    const next = [
      ...conditions,
      {
        id: `c_${Date.now()}`,
        name: condDraft.name.trim(),
        severity: condDraft.severity,
        note: condDraft.note.trim(),
      },
    ];
    setCondDraft({ name: '', note: '', severity: 'warning' });
    setAddConditionModalVisible(false);
    await updatePatientRecord(targetPatientId, { conditions: next });
    Alert.alert('Thành công', 'Đã thêm tiền sử bệnh lý vào hồ sơ.');
  };

  // Kiểm tra ID bệnh nhân và hiện hộp thoại xác nhận trước khi xóa một tiền sử bệnh lý khỏi hồ sơ bệnh án.
  const handleDeleteCondition = (id: string, name: string) => {
    const targetPatientId = patientRecord?.id || activePatientId;
    // Chặn xóa bệnh lý khi chưa xác định được ID bệnh nhân mục tiêu nhằm tránh gửi yêu cầu xóa sai hồ sơ.
    if (!targetPatientId) return Alert.alert('Lỗi', 'Chưa xác định được hồ sơ bệnh nhân.');
    Alert.alert('Xóa bệnh lý', `Bạn có chắc muốn xóa "${name}" khỏi hồ sơ bệnh án?`, [
      { text: 'Hủy', style: 'cancel' },
      { text: 'Xóa', style: 'destructive', onPress: async () => { await updatePatientRecord(targetPatientId, { conditions: conditions.filter(c => c.id !== id) }); } },
    ]);
  };

  // Nạp dữ liệu dị ứng thuốc, thực phẩm và lưu ý dinh dưỡng hiện tại vào nháp rồi bật chế độ chỉnh sửa.
  const handleStartEditAllergies = () => {
    setAllergyDraft({ drug: patientRecord?.drug_allergies || '', food: patientRecord?.food_allergies || '', diet: patientRecord?.dietary_notes || '' });
    setIsEditingAllergies(true);
  };

  // Chuẩn hóa khoảng trắng dữ liệu dị ứng từ bản nháp và gọi API cập nhật trực tiếp vào hồ sơ bệnh nhân.
  const handleSaveAllergies = async () => {
    const targetPatientId = patientRecord?.id || activePatientId;
    // Ngăn lưu thông tin dị ứng và cảnh báo lỗi nếu không xác định được mã hồ sơ bệnh nhân đích.
    if (!targetPatientId) return Alert.alert('Lỗi', 'Chưa xác định được hồ sơ bệnh nhân.');
    setIsEditingAllergies(false);
    await updatePatientRecord(targetPatientId, { drug_allergies: allergyDraft.drug.trim(), food_allergies: allergyDraft.food.trim(), dietary_notes: allergyDraft.diet.trim() });
  };

  // Loại bỏ khoảng trắng khỏi số điện thoại bác sĩ rồi mở trình quay số hệ thống để gọi trực tiếp.
  const handleCallDoctor = async () => {
    // Kiểm tra sự tồn tại của số điện thoại bác sĩ để thông báo sớm thay vì mở liên kết tel rỗng.
    if (!doctorPhone) return Alert.alert('Thông báo', 'Chưa có số điện thoại của bác sĩ phụ trách.');
    const url = `tel:${doctorPhone.replace(/\s+/g, '')}`;
    // Bắt lỗi hệ điều hành không thể mở trình gọi điện qua URI tel và hiển thị thông báo lỗi cho người dùng.
    try {
      // Kiểm tra thiết bị có hỗ trợ mở giao thức gọi điện trước khi quay số, nếu không thì hiện số bác sĩ.
      if (await Linking.canOpenURL(url)) await Linking.openURL(url);
      else Alert.alert('Thông báo', `Gọi số bác sĩ phụ trách: ${doctorPhone}`);
    } catch { Alert.alert('Lỗi', 'Không thể khởi chạy ứng dụng gọi điện thoại.'); }
  };

  // Xin quyền truy cập camera hoặc thư viện ảnh để người dùng chụp, cắt vuông và chọn ảnh khuôn mặt bệnh nhân.
  const handlePickFaceImage = async (fromCamera = false) => {
    // Bắt lỗi ngoại lệ trong quá trình xin quyền hoặc khởi chạy camera và thư viện ảnh trên thiết bị di động.
    try {
      const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      // Ngừng chọn ảnh và yêu cầu cấp quyền camera hoặc thư viện nếu người dùng từ chối quyền truy cập hệ thống.
      if (perm.status !== 'granted') return Alert.alert('Quyền truy cập', `Vui lòng cấp quyền ${fromCamera ? 'Camera' : 'Thư viện ảnh'}.`);
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: true, aspect: [1, 1], quality: 0.8 };
      const res = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (res.canceled || !res.assets?.[0]) return;
      setFaceModalVisible(false);

      const formData = new FormData();
      if (Platform.OS === 'web') {
        const blob = await (await fetch(res.assets[0].uri)).blob();
        formData.append('file', blob, 'elderly_face.jpg');
      } else {
        formData.append('file', { uri: res.assets[0].uri, name: 'elderly_face.jpg', type: 'image/jpeg' } as any);
      }
      const targetId = patientRecord?.id || activePatientId || route?.params?.patientId || 1;
      const enrollRes = await enrollPatientFace(targetId, formData);
      Alert.alert(enrollRes?.success ? 'Đăng ký khuôn mặt thành công 🎉' : 'Thông báo', enrollRes?.success ? 'Đã trích xuất vector đặc trưng nhận diện khuôn mặt.' : (enrollRes?.message || 'Không thể đăng ký khuôn mặt.'));
    } catch { Alert.alert('Lỗi', 'Không thể tải ảnh khuôn mặt lên server.'); }
  };

  // Chuẩn hóa bảng màu giao diện theo chế độ Sáng / Tối dùng chung cho các thẻ và modal bên dưới
  const bgScreen = isDarkMode ? '#0B0F19' : '#F8FAFC', bgCard = isDarkMode ? '#1E293B' : '#FFFFFF';
  const bgSubtle = isDarkMode ? '#0F172A' : '#F8FAFC', borderCol = isDarkMode ? '#334155' : '#E2E8F0';
  const textTitle = isDarkMode ? '#F8FAFC' : '#0F172A', textSub = isDarkMode ? '#94A3B8' : '#64748B';
  const inputStyle = [styles.textInput, { backgroundColor: bgSubtle, color: textTitle, borderColor: borderCol }];

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: bgScreen }]} edges={['top']}>
      {/* Header */}
      <View style={[styles.headerRow, { backgroundColor: isDarkMode ? '#0B0F19' : '#FFFFFF', borderBottomColor: borderCol }]}>
        <TouchableOpacity style={[styles.iconCircleBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderColor: borderCol }]} onPress={() => handleHeaderBack(navigation, route, 'Home', true)} activeOpacity={0.7}>
          <Ionicons name="chevron-back" size={22} color={textTitle} />
        </TouchableOpacity>
        <View style={styles.headerTitleCenter}>
          <Text style={[styles.headerTitle, { color: textTitle }]}>Hồ sơ bệnh án người cao tuổi</Text>
          <Text style={[styles.headerSubtitle, { color: textSub }]}>Thông tin y tế, bệnh nền & đơn thuốc</Text>
        </View>
        {canEdit ? (
          <TouchableOpacity style={[styles.iconCircleBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderColor: borderCol }]} onPress={openEditPatientModal} activeOpacity={0.7}>
            <Ionicons name={hasPatient ? 'create-outline' : 'add'} size={20} color={Colors.primary} />
          </TouchableOpacity>
        ) : (
          <View style={{ width: 40, height: 40 }} />
        )}
      </View>

      <KeyboardSafeView mode="screen" iosVerticalOffset={88} style={{ flex: 1 }}>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scrollContent}>
        {/* Nhãn bảo mật y tế AES-256 */}
        <View style={[styles.securityCard, { backgroundColor: isDarkMode ? '#0F2942' : '#F0F9FF', borderColor: isDarkMode ? '#0369A1' : '#BAE6FD' }]}>
          <View style={styles.securityIconCircle}><Ionicons name="shield-checkmark" size={24} color="#0EA5E9" /></View>
          <View style={{ flex: 1 }}>
            <View style={styles.securityBadgeRow}>
              <Text style={[styles.securityTitle, { color: isDarkMode ? '#38BDF8' : '#0369A1' }]}>Hồ sơ y tế được bảo mật đa lớp</Text>
              <View style={styles.aesTag}><Ionicons name="lock-closed" size={10} color="#0EA5E9" /><Text style={styles.aesTagText}>Bảo mật Y tế</Text></View>
            </View>
            <Text style={[styles.securityDesc, { color: isDarkMode ? '#94A3B8' : '#0C4A6E' }]}>Hồ sơ bệnh án được bảo vệ an toàn và chỉ chia sẻ với bác sĩ điều trị được chỉ định.</Text>
          </View>
        </View>

        {/* Khối 1: Thông tin người cao tuổi */}
        {!hasPatient ? (
          <View style={[styles.cardBlock, styles.emptyPatientCard, { backgroundColor: bgCard, borderColor: borderCol }]}>
            <View style={[styles.emptyPatientIconCircle, { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9' }]}>
              <Ionicons name="person-circle-outline" size={44} color={isDarkMode ? '#64748B' : '#94A3B8'} />
            </View>
            <Text style={[styles.emptyPatientTitle, { color: textTitle }]}>Chưa có hồ sơ người cao tuổi</Text>
            <Text style={[styles.emptyPatientDesc, { color: textSub }]}>Vui lòng thêm thông tin để theo dõi sức khoẻ và lịch uống thuốc</Text>
            <TouchableOpacity style={styles.addPatientPrimaryBtn} onPress={() => setCreatePatientVisible(true)} activeOpacity={0.8}>
              <Ionicons name="add-circle" size={18} color="#FFFFFF" /><Text style={styles.addPatientPrimaryBtnText}>Thêm hồ sơ người cao tuổi</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={[styles.cardBlock, { backgroundColor: bgCard, borderColor: borderCol }]}>
            <View style={styles.cardHeader}>
              <View style={styles.rowCenterGap8}>
                <View style={[styles.cardIconBox, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' }]}><Ionicons name="person-outline" size={20} color="#2563EB" /></View>
                <Text style={[styles.cardTitle, { color: textTitle }]}>Thông tin người cao tuổi</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {canEdit && (<TouchableOpacity onPress={openEditPatientModal}><Text style={styles.editLink}>Chỉnh sửa</Text></TouchableOpacity>)}
                {canEdit && hasPatient && (
                  <TouchableOpacity onPress={handleConfirmDeletePatient} activeOpacity={0.7}>
                    <View style={styles.deleteBadge}>
                      <Ionicons name="trash-outline" size={12} color="#DC2626" />
                      <Text style={styles.deleteLinkText}>Xóa</Text>
                    </View>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            <View style={styles.patientHeroRow}>
              <TouchableOpacity style={[styles.patientAvatarContainer, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9' }]} onPress={canEdit ? () => setFaceModalVisible(true) : undefined} activeOpacity={canEdit ? 0.8 : 1}>
                {avatarUrl ? (
                  <Image source={{ uri: avatarUrl.startsWith('http') ? avatarUrl : `${BASE_URL.replace('/api/v1', '')}${avatarUrl}?t=${Date.now()}` }} style={styles.patientAvatarImg} />
                ) : <Ionicons name="person" size={40} color={isDarkMode ? '#64748B' : '#94A3B8'} />}
                {canEdit && <View style={styles.avatarCameraBadge}><Ionicons name="camera" size={11} color="#FFF" /></View>}
              </TouchableOpacity>
              <View style={{ flex: 1, marginLeft: 14, minWidth: 0 }}>
                <Text style={[styles.patientHeroName, { color: textTitle }]} numberOfLines={1}>{patientName}</Text>
                <Text style={[styles.patientHeroSub, { color: textSub }]}>
                  {birthYear !== '--' ? `Năm sinh: ${birthYear} (${age !== '--' ? `${age} tuổi` : ''}) • Giới tính: ${gender}` : 'Chưa cập nhật thông tin cá nhân'}
                </Text>
                <View style={styles.bloodBadgeRow}>
                  <View style={styles.bloodBadge}><Ionicons name="water" size={12} color="#EF4444" /><Text style={styles.bloodBadgeText}>Nhóm máu: {bloodType}</Text></View>
                  <View style={[styles.bmiBadge, { backgroundColor: isDarkMode ? 'rgba(255,255,255,0.08)' : cardBMI.bg }]}>
                    <Text style={[styles.bmiBadgeText, { color: cardBMI.color }]}>BMI: {cardBMI.bmi} {cardBMI.bmi !== '--' ? `(${cardBMI.category})` : ''}</Text>
                  </View>
                </View>
                <TouchableOpacity
                  style={[styles.faceEnrollPill, hasFaceEnrolled ? { backgroundColor: isDarkMode ? '#064E3B' : '#DCFCE7', borderColor: '#10B981' } : { backgroundColor: isDarkMode ? '#451A03' : '#FEF3C7', borderColor: '#F59E0B' }]}
                  onPress={canEdit ? () => setFaceModalVisible(true) : undefined}
                  activeOpacity={canEdit ? 0.7 : 1}
                >
                  <Ionicons name={hasFaceEnrolled ? 'scan-circle' : 'scan-outline'} size={14} color={hasFaceEnrolled ? '#10B981' : '#F59E0B'} />
                  <Text style={[styles.faceEnrollPillText, { color: hasFaceEnrolled ? '#047857' : '#B45309' }]}>{hasFaceEnrolled ? 'AI Face ID: Đã kích hoạt' : 'Khuôn mặt: Chưa đăng ký'}</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={[styles.metricsGrid, { backgroundColor: bgSubtle }]}>
              {[
                { label: 'Chiều cao', val: height !== '--' ? `${height} cm` : '--' },
                { label: 'Cân nặng', val: weight !== '--' ? `${weight} kg` : '--' },
                { label: 'Nhóm máu', val: bloodType, isBlood: true },
              ].map((m, idx) => (
                <React.Fragment key={m.label}>
                  {idx > 0 && <View style={[styles.metricDivider, { backgroundColor: borderCol }]} />}
                  <View style={styles.metricItem}>
                    <Text style={[styles.metricLabel, { color: textSub }]}>{m.label}</Text>
                    <Text style={[styles.metricVal, { color: m.isBlood && bloodType !== '--' ? '#EF4444' : textTitle }]}>{m.val}</Text>
                  </View>
                </React.Fragment>
              ))}
            </View>
          </View>
        )}

        {/* Khối Lọc Dữ Liệu Sinh Hiệu Theo Ngày */}
        <View style={[styles.cardBlock, { backgroundColor: bgCard, borderColor: borderCol }]}>
          <View style={styles.cardHeader}>
            <View style={[styles.rowCenterGap8, { flex: 1 }]}>
              <View style={[styles.cardIconBox, { backgroundColor: isDarkMode ? 'rgba(37, 99, 235, 0.15)' : '#EFF6FF' }]}><Ionicons name="calendar-outline" size={20} color="#2563EB" /></View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: textTitle }]}>Nhật ký sinh hiệu theo ngày</Text>
                <Text style={[styles.cardSubtitle, { color: textSub }]}>Đồng bộ từ vòng đeo tay BLE và Hub AI</Text>
              </View>
            </View>
            {hasPatient && (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  setLogDateDraft(selectedDate);
                  setLogDateModalVisible(true);
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: isDarkMode ? '#9A3412' : '#FED7AA',
                  backgroundColor: isDarkMode ? 'rgba(249, 115, 22, 0.15)' : '#FFF7ED',
                }}
              >
                <Ionicons name="calendar-outline" size={14} color="#EA580C" />
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#EA580C' }}>Chọn ngày</Text>
              </TouchableOpacity>
            )}
          </View>

          {!hasPatient ? (
            <View style={[styles.emptyNoticeBox, { backgroundColor: bgSubtle, borderColor: borderCol }]}>
              <Ionicons name="information-circle-outline" size={18} color={isDarkMode ? '#64748B' : '#94A3B8'} />
              <Text style={[styles.emptyNoticeText, { color: textSub }]}>Chưa có dữ liệu sinh hiệu do chưa thêm người theo dõi</Text>
            </View>
          ) : (
            <>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={[
                  styles.dateScrollContainer,
                  Platform.OS === 'web' && ({
                    display: 'flex',
                    overflowX: 'auto',
                    whiteSpace: 'nowrap',
                    paddingBottom: 8,
                  } as any),
                ]}
                contentContainerStyle={[
                  styles.dateScrollContent,
                  { paddingRight: 16 },
                  Platform.OS === 'web' && ({
                    display: 'flex',
                    flexDirection: 'row',
                    whiteSpace: 'nowrap',
                    paddingBottom: 8,
                  } as any),
                ]}
              >
                {[0, 1, 2, 3].map((daysAgo) => {
                  const val = getDaysAgoStr(daysAgo), isSelected = selectedDate === val;
                  const label = daysAgo === 0 ? 'Hôm nay' : daysAgo === 1 ? 'Hôm qua' : `${daysAgo} ngày trước`;
                  return (
                    <TouchableOpacity
                      key={val}
                      style={[
                        styles.dateChip,
                        {
                          backgroundColor: isSelected ? Colors.primary : isDarkMode ? '#0F172A' : '#F1F5F9',
                          borderColor: isSelected ? Colors.primary : borderCol,
                        },
                      ]}
                      onPress={() => setSelectedDate(val)}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.dateChipText, { color: isSelected ? '#FFF' : textTitle }]}>
                        {label} ({val.slice(5)})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <View style={[styles.daySummaryBox, { backgroundColor: bgSubtle, borderColor: borderCol }]}>
                <View style={styles.summaryTopRow}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#93C5FD' : '#1D4ED8' }}>Tổng kết ngày {formatDisplayDateVN(selectedDate)}</Text>
                  <Text style={{ fontSize: 11, color: textSub }}>{dailyVitalsCount} mốc đo ghi nhận</Text>
                </View>
                <TouchableOpacity style={styles.openDetailChartBtn} onPress={() => navigation.navigate('HealthDetail')} activeOpacity={0.8}>
                  <Ionicons name="stats-chart" size={16} color="#FFF" /><Text style={styles.openDetailChartBtnText}>Xem Biểu Đồ & Dòng Thời Gian Chi Tiết</Text><Ionicons name="arrow-forward" size={14} color="#FFF" />
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>

        {/* Khối 2: Tiền sử bệnh nền */}
        <View style={[styles.cardBlock, { backgroundColor: bgCard, borderColor: borderCol }]}>
          <View style={styles.cardHeader}>
            <View style={styles.rowCenterGap8}>
              <View style={[styles.cardIconBox, { backgroundColor: isDarkMode ? '#4C1D1D' : '#FEE2E2' }]}><Ionicons name="pulse-outline" size={20} color="#EF4444" /></View>
              <Text style={[styles.cardTitle, { color: textTitle }]}>Tiền sử bệnh nền {hasPatient ? `(${conditions.length})` : ''}</Text>
            </View>
            {canEdit && hasPatient && (
              <TouchableOpacity style={styles.addBtnSmall} onPress={() => setAddConditionModalVisible(true)} activeOpacity={0.7}>
                <Ionicons name="add" size={16} color="#FFF" /><Text style={styles.addBtnSmallText}>Thêm</Text>
              </TouchableOpacity>
            )}
          </View>

          {!hasPatient ? (
            <View style={[styles.emptyNoticeBox, { backgroundColor: bgSubtle, borderColor: borderCol }]}>
              <Ionicons name="information-circle-outline" size={18} color={isDarkMode ? '#64748B' : '#94A3B8'} />
              <Text style={[styles.emptyNoticeText, { color: textSub }]}>Chưa có dữ liệu bệnh nền do chưa thêm người theo dõi</Text>
            </View>
          ) : conditions.length === 0 ? (
            <View style={styles.emptyInlineBox}><Text style={[styles.emptyInlineText, { color: textSub }]}>Chưa có ghi nhận tiền sử bệnh nền.</Text></View>
          ) : (
            <View style={{ gap: 8 }}>
              {conditions.map((item) => (
                <View key={item.id} style={[styles.conditionCard, { backgroundColor: bgSubtle, borderColor: borderCol }]}>
                  <View style={styles.conditionCardTop}>
                    <View style={[styles.rowCenterGap8, { flex: 1 }]}>
                      <View style={[styles.severityDot, { backgroundColor: item.severity === 'danger' ? '#EF4444' : item.severity === 'warning' ? '#F59E0B' : '#0EA5E9' }]} />
                      <Text style={[styles.conditionName, { color: textTitle }]}>{item.name}</Text>
                    </View>
                    {canEdit && (
                      <TouchableOpacity onPress={() => handleDeleteCondition(item.id, item.name)}>
                        <Ionicons name="trash-outline" size={17} color={isDarkMode ? '#94A3B8' : '#CBD5E1'} />
                      </TouchableOpacity>
                    )}
                  </View>
                  {item.note ? <Text style={[styles.conditionNote, { color: textSub }]}>{item.note}</Text> : null}
                </View>
              ))}
            </View>
          )}
        </View>

        {/* Khối 3: Dị ứng & Lưu ý dinh dưỡng (Hỗ trợ Inline Edit) */}
        <View style={[styles.cardBlock, { backgroundColor: bgCard, borderColor: borderCol }]}>
          <View style={styles.cardHeader}>
            <View style={styles.rowCenterGap8}>
              <View style={[styles.cardIconBox, { backgroundColor: isDarkMode ? '#452F10' : '#FEF3C7' }]}><Ionicons name="warning-outline" size={20} color="#D97706" /></View>
              <Text style={[styles.cardTitle, { color: textTitle }]}>Dị ứng & Lưu ý dinh dưỡng</Text>
            </View>
            {canEdit && !isEditingAllergies && (
              <TouchableOpacity
                style={[styles.editBtnSmall, { backgroundColor: isDarkMode ? 'rgba(255, 107, 0, 0.15)' : '#FFF7ED', borderColor: isDarkMode ? '#EA580C' : '#FDBA74' }]}
                onPress={handleStartEditAllergies}
                activeOpacity={0.7}
              >
                <Ionicons name="pencil" size={13} color="#FF6B00" /><Text style={styles.editBtnSmallText}>Chỉnh sửa</Text>
              </TouchableOpacity>
            )}
          </View>

          {isEditingAllergies ? (
            <View style={{ gap: 12 }}>
              {[
                {
                  tagStyle: styles.allergyTagDanger,
                  textStyle: styles.allergyTagDangerText,
                  icon: 'bandage-outline' as const,
                  color: '#EF4444',
                  label: 'Dị ứng thuốc',
                  ph: 'Nhập hoặc thêm thuốc dị ứng khác...',
                  val: allergyDraft.drug,
                  key: 'drug' as const,
                  chips: ['Penicillin', 'Paracetamol', 'Aspirin', 'NSAIDs', 'Kháng sinh Sulfa', 'Không dị ứng'],
                  activeBg: isDarkMode ? 'rgba(239, 68, 68, 0.2)' : '#FEF2F2',
                  activeBorder: '#F87171',
                  activeText: isDarkMode ? '#FCA5A5' : '#B91C1C',
                },
                {
                  tagStyle: styles.allergyTagWarning,
                  textStyle: styles.allergyTagWarningText,
                  icon: 'restaurant-outline' as const,
                  color: '#D97706',
                  label: 'Dị ứng thức ăn',
                  ph: 'Nhập hoặc thêm thức ăn dị ứng khác...',
                  val: allergyDraft.food,
                  key: 'food' as const,
                  chips: ['Hải sản', 'Đậu phộng', 'Sữa & Chế phẩm sữa', 'Trứng', 'Đồ ngọt / Chè', 'Không dị ứng'],
                  activeBg: isDarkMode ? 'rgba(245, 158, 11, 0.2)' : '#FFFBEB',
                  activeBorder: '#FBBF24',
                  activeText: isDarkMode ? '#FCD34D' : '#92400E',
                },
              ].map((f) => {
                // So khớp chuỗi dị ứng đang nhập với nhãn gợi ý, hỗ trợ tách nhiều từ khóa cách nhau bởi dấu gạch chéo.
                const isChipMatched = (raw: string, chip: string) => {
                  const low = (raw || '').toLowerCase();
                  if (!low.trim()) return false;
                  if (chip === 'Không dị ứng') return low.trim() === 'không dị ứng';
                  if (low.includes(chip.toLowerCase())) return true;
                  if (chip.includes('/')) {
                    return chip
                      .toLowerCase()
                      .split('/')
                      .some((part) => {
                        const p = part.trim();
                        return p.length >= 3 && low.includes(p);
                      });
                  }
                  return false;
                };

                // Bật hoặc tắt thẻ dị ứng vào chuỗi nháp, tự xóa các mục khác khi chọn tùy chọn Không dị ứng.
                const toggleChip = (chip: string) => {
                  if (chip === 'Không dị ứng') {
                    const already = isChipMatched(f.val, chip);
                    setAllergyDraft((p) => ({ ...p, [f.key]: already ? '' : 'Không dị ứng' }));
                    return;
                  }
                  const parts = f.val
                    .split(',')
                    .map((s) => s.trim())
                    .filter((s) => s && s.toLowerCase() !== 'không dị ứng');
                  const matchIdx = parts.findIndex((item) => isChipMatched(item, chip));
                  const nextParts =
                    matchIdx >= 0 ? parts.filter((_, i) => i !== matchIdx) : [...parts, chip];
                  setAllergyDraft((p) => ({ ...p, [f.key]: nextParts.join(', ') }));
                };

                return (
                  <View key={f.key}>
                    <View style={[f.tagStyle, { alignSelf: 'flex-start', marginBottom: 6 }]}>
                      <Ionicons name={f.icon} size={14} color={f.color} />
                      <Text style={f.textStyle}>{f.label}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      {f.chips.map((chip) => {
                        const active = isChipMatched(f.val, chip);
                        const isNone = chip === 'Không dị ứng';
                        const bg = active
                          ? isNone
                            ? isDarkMode ? 'rgba(16, 185, 129, 0.2)' : '#ECFDF5'
                            : f.activeBg
                          : isDarkMode ? '#0F172A' : '#F8FAFC';
                        const bdr = active ? (isNone ? '#34D399' : f.activeBorder) : borderCol;
                        const txt = active ? (isNone ? (isDarkMode ? '#6EE7B7' : '#047857') : f.activeText) : textTitle;
                        return (
                          <TouchableOpacity
                            key={chip}
                            activeOpacity={0.75}
                            onPress={() => toggleChip(chip)}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 14,
                              borderWidth: 1,
                              borderColor: bdr,
                              backgroundColor: bg,
                            }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: active ? '700' : '500', color: txt }}>
                              {chip}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <TextInput
                      style={inputStyle}
                      placeholder={f.ph}
                      placeholderTextColor="#94A3B8"
                      value={f.val}
                      onChangeText={(v) => setAllergyDraft((p) => ({ ...p, [f.key]: v }))}
                    />
                  </View>
                );
              })}

              <View>
                <View style={[styles.rowCenterGap8, { marginBottom: 6 }]}>
                  <Ionicons name="nutrition-outline" size={16} color="#10B981" />
                  <Text style={styles.dietaryNoteTitle}>Chế độ ăn khuyến nghị</Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {[
                    'Ăn nhạt (Giảm muối)',
                    'Ít đường / Tinh bột',
                    'Thức ăn mềm dễ tiêu',
                    'Tăng cường rau xanh',
                    'Tránh thực phẩm từ đậu nành',
                  ].map((dietPreset) => {
                    const already = allergyDraft.diet.toLowerCase().includes(dietPreset.toLowerCase());
                    return (
                      <TouchableOpacity
                        key={dietPreset}
                        activeOpacity={0.75}
                        onPress={() =>
                          setAllergyDraft((p) => {
                            const cur = p.diet.trim();
                            if (cur.toLowerCase().includes(dietPreset.toLowerCase())) return p;
                            return { ...p, diet: cur ? `${cur}, ${dietPreset}` : dietPreset };
                          })
                        }
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 14,
                          borderWidth: 1,
                          borderColor: already ? '#10B981' : borderCol,
                          backgroundColor: already
                            ? isDarkMode ? 'rgba(16, 185, 129, 0.2)' : '#ECFDF5'
                            : isDarkMode ? '#0F172A' : '#F8FAFC',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: already ? '700' : '500',
                            color: already ? (isDarkMode ? '#6EE7B7' : '#047857') : textTitle,
                          }}
                        >
                          + {dietPreset}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TextInput
                  style={[...inputStyle, styles.textArea]}
                  placeholder="Nhập chế độ ăn khuyến nghị..."
                  placeholderTextColor="#94A3B8"
                  multiline
                  numberOfLines={3}
                  value={allergyDraft.diet}
                  onChangeText={(diet) => setAllergyDraft((p) => ({ ...p, diet }))}
                />
              </View>

              <View style={styles.inlineEditActionRow}>
                <TouchableOpacity style={[styles.inlineCancelBtn, { backgroundColor: isDarkMode ? '#334155' : '#E2E8F0' }]} onPress={() => setIsEditingAllergies(false)} activeOpacity={0.7}>
                  <Text style={[styles.inlineCancelBtnText, { color: isDarkMode ? '#E2E8F0' : '#475569' }]}>Hủy</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.inlineSaveBtn} onPress={handleSaveAllergies} activeOpacity={0.8}>
                  <Text style={styles.inlineSaveBtnText}>Lưu thay đổi</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {[
                { tagStyle: styles.allergyTagDanger, textStyle: styles.allergyTagDangerText, icon: 'bandage-outline' as const, color: '#EF4444', label: 'Dị ứng thuốc:', val: drugAllergies },
                { tagStyle: styles.allergyTagWarning, textStyle: styles.allergyTagWarningText, icon: 'restaurant-outline' as const, color: '#D97706', label: 'Dị ứng thức ăn:', val: foodAllergies },
              ].map((row) => (
                <View key={row.label} style={styles.allergyRow}>
                  <View style={row.tagStyle}><Ionicons name={row.icon} size={14} color={row.color} /><Text style={row.textStyle}>{row.label}</Text></View>
                  <Text style={[styles.allergyValueText, { color: textTitle }]}>{row.val}</Text>
                </View>
              ))}
              <View style={[styles.dietaryNoteCard, { backgroundColor: bgSubtle }]}>
                <View style={[styles.rowCenterGap8, { marginBottom: 4 }]}>
                  <Ionicons name="nutrition-outline" size={16} color="#10B981" /><Text style={styles.dietaryNoteTitle}>Chế độ ăn khuyến nghị</Text>
                </View>
                <Text style={[styles.dietaryNoteBody, { color: textSub }]}>{dietaryNotes}</Text>
              </View>
            </View>
          )}
        </View>

        {/* Khối 4: Bác sĩ điều trị & Bệnh viện */}
        <View style={[styles.cardBlock, { backgroundColor: bgCard, borderColor: borderCol }]}>
          <View style={styles.cardHeader}>
            <View style={styles.rowCenterGap8}>
              <View style={[styles.cardIconBox, { backgroundColor: isDarkMode ? '#133E3B' : '#CCFBF1' }]}><Ionicons name="medkit-outline" size={20} color="#0F766E" /></View>
              <Text style={[styles.cardTitle, { color: textTitle }]}>Bác sĩ & Bệnh viện phụ trách</Text>
            </View>
          </View>
          <View style={[styles.doctorCard, { backgroundColor: bgSubtle, borderColor: borderCol }]}>
            <View style={styles.doctorHeader}>
              <View style={[styles.doctorAvatarBox, { overflow: 'hidden' }]}>
                {doctorAvatar ? (
                  <Image source={{ uri: doctorAvatar }} style={styles.doctorAvatarImg} />
                ) : (
                  <Ionicons name="medical" size={24} color="#0EA5E9" />
                )}
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={[styles.doctorName, { color: textTitle }]}>{doctorName}</Text>
                <Text style={[styles.doctorSpecialty, { color: textSub }]}>Chuyên khoa: {doctorSpecialty}</Text>
                <Text style={[styles.hospitalName, { color: textSub }]}>Cơ sở: {hospital}</Text>
              </View>
            </View>
            <View style={styles.appointmentRow}>
              <Ionicons
                name="calendar-outline"
                size={15}
                color={hasValidAppointment ? Colors.primary : textSub}
              />
              <Text style={[styles.appointmentText, { color: textSub }]}>
                Lịch tái khám:{' '}
                <Text
                  style={{
                    fontWeight: '700',
                    color: hasValidAppointment ? Colors.primary : textSub,
                  }}
                >
                  {nextAppointment}
                </Text>
              </Text>
            </View>
            <View style={styles.doctorActionBtnRow}>
              {doctorPhone ? (
                <TouchableOpacity style={styles.callDoctorBtn} onPress={handleCallDoctor} activeOpacity={0.8}>
                  <Ionicons name="call" size={15} color="#FFF" />
                  <Text style={styles.callDoctorBtnText}>Gọi Bác sĩ</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                style={styles.bookAppointmentBtn}
                onPress={handleOpenAppointmentModal}
                activeOpacity={0.8}
              >
                <Ionicons name="calendar" size={15} color="#FFF" />
                <Text style={styles.bookAppointmentBtnText}>Đặt lịch gặp Bác sĩ</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </ScrollView>
      </KeyboardSafeView>

      {/* Modal Thêm Bệnh Lý */}
      <Modal transparent statusBarTranslucent visible={isAddConditionModalVisible} animationType="fade" onRequestClose={() => setAddConditionModalVisible(false)}>
        <KeyboardSafeView mode="modal" style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAddConditionModalVisible(false)} />
          <Pressable style={[styles.modalCard, { backgroundColor: bgCard, borderColor: borderCol, maxHeight: '88%' }]} onPress={() => {}}>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: textTitle }]}>Thêm tiền sử bệnh nền</Text>

              <Text style={[styles.inputLabel, { color: textSub }]}>Tên bệnh lý / Chẩn đoán:</Text>
              <TextInput
                style={inputStyle}
                placeholder="VD: Tăng huyết áp, Đái tháo đường Type 2..."
                placeholderTextColor="#94A3B8"
                value={condDraft.name}
                onChangeText={(name) => setCondDraft(p => ({ ...p, name }))}
              />

              {/* Gợi ý nhanh bệnh lý nền phổ biến */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {[
                  'Tăng huyết áp',
                  'Đái tháo đường Type 2',
                  'Rối loạn mỡ máu',
                  'Bệnh mạch vành / Tim mạch',
                  'Thoái hóa khớp',
                  'COPD / Hen phế quản',
                  'Rối loạn tiền đình',
                ].map((preset) => {
                  const selected = condDraft.name.trim() === preset;
                  return (
                    <TouchableOpacity
                      key={preset}
                      activeOpacity={0.75}
                      onPress={() => setCondDraft(p => ({ ...p, name: preset }))}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: selected ? '#F97316' : borderCol,
                        backgroundColor: selected
                          ? (isDarkMode ? 'rgba(249, 115, 22, 0.2)' : '#FFF7ED')
                          : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: selected ? '700' : '500', color: selected ? '#EA580C' : textTitle }}>
                        + {preset}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Mức độ kiểm soát hiện tại */}
              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Mức độ kiểm soát hiện tại:</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[
                  { key: 'info' as const, label: 'Đang ổn định', color: '#10B981', bg: '#ECFDF5' },
                  { key: 'warning' as const, label: 'Cần theo dõi', color: '#F59E0B', bg: '#FFFBEB' },
                  { key: 'danger' as const, label: 'Nguy cơ cao', color: '#EF4444', bg: '#FEF2F2' },
                ].map((st) => {
                  const active = condDraft.severity === st.key;
                  return (
                    <TouchableOpacity
                      key={st.key}
                      activeOpacity={0.8}
                      onPress={() => setCondDraft(p => ({ ...p, severity: st.key }))}
                      style={{
                        flex: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        paddingVertical: 9,
                        paddingHorizontal: 6,
                        borderRadius: 10,
                        borderWidth: active ? 1.5 : 1,
                        borderColor: active ? st.color : borderCol,
                        backgroundColor: active ? (isDarkMode ? '#0F172A' : st.bg) : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                      }}
                    >
                      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: st.color }} />
                      <Text style={{ fontSize: 11, fontWeight: active ? '800' : '600', color: active ? st.color : textTitle }} numberOfLines={1}>
                        {st.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Gợi ý ghi chú điều trị nhanh */}
              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Ghi chú điều trị:</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {[
                  'Đang uống thuốc duy trì hằng ngày',
                  'Tái khám định kỳ hằng tháng',
                  'Kiêng đồ ngọt & mặn',
                ].map((notePreset) => (
                  <TouchableOpacity
                    key={notePreset}
                    activeOpacity={0.75}
                    onPress={() =>
                      setCondDraft(p => ({
                        ...p,
                        note: p.note.trim() ? (p.note.includes(notePreset) ? p.note : `${p.note.trim()}; ${notePreset}`) : notePreset,
                      }))
                    }
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: borderCol,
                      backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9',
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '500', color: textSub }}>+ {notePreset}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                style={[...inputStyle, styles.textArea]}
                placeholder="Ghi chú điều trị hoặc lưu ý..."
                placeholderTextColor="#94A3B8"
                multiline
                numberOfLines={3}
                value={condDraft.note}
                onChangeText={(note) => setCondDraft(p => ({ ...p, note }))}
              />

              <View style={styles.modalBtnRow}>
                <TouchableOpacity style={[styles.modalCancelBtn, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9', borderColor: borderCol }]} onPress={() => setAddConditionModalVisible(false)}>
                  <Text style={[styles.modalCancelText, { color: textSub }]}>Hủy</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.modalSaveBtn} onPress={handleAddCondition}>
                  <Text style={styles.modalSaveText}>Lưu bệnh lý</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </Pressable>
        </KeyboardSafeView>
      </Modal>

      {/* Custom Calendar Modal cho Nhật ký sinh hiệu theo ngày */}
      <HealthDatePickerModal
        visible={isLogDateModalVisible}
        onClose={() => setLogDateModalVisible(false)}
        draftDate={logDateDraft}
        setDraftDate={setLogDateDraft}
        onConfirmDate={(val) => setSelectedDate(val)}
        todayStr={getDaysAgoStr(0)}
        datesWithData={dailyVitalsCount > 0 ? [selectedDate] : []}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal Chỉnh Sửa / Thêm Mới Thông Tin Bệnh Nhân */}
      <Modal transparent statusBarTranslucent visible={isEditPatientVisible} animationType="fade" onRequestClose={handleCloseEditPatient}>
        <KeyboardSafeView mode="modal" style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={handleCloseEditPatient} />
          <Pressable style={[styles.modalCard, { backgroundColor: bgCard, borderColor: borderCol, maxHeight: '92%' }]} onPress={() => {}}>
            <Text style={[styles.modalTitle, { color: textTitle }]}>{hasPatient ? 'Chỉnh sửa thông tin bệnh nhân' : 'Thêm hồ sơ người cao tuổi'}</Text>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 6 }}>
              <Text style={[styles.inputLabel, { color: textSub }]}>Họ tên người cao tuổi:</Text>
              <TextInput style={inputStyle} value={patientDraft.name} onChangeText={(name) => setPatientDraft(p => ({ ...p, name }))} placeholder="Nhập họ và tên người cao tuổi..." placeholderTextColor="#94A3B8" />

              <View style={{ marginTop: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text style={[styles.inputLabel, { color: textSub, marginBottom: 0 }]}>Năm sinh:</Text>
                  {draftAge > 0 && (
                    <View style={[styles.calcBadge, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' }]}>
                      <Ionicons name="calendar-outline" size={12} color="#2563EB" /><Text style={[styles.calcBadgeText, { color: '#2563EB' }]}>Tự động tính: {draftAge} tuổi</Text>
                    </View>
                  )}
                </View>
                <TextInput style={inputStyle} keyboardType="numeric" maxLength={4} value={patientDraft.birthYear} onChangeText={(val) => setPatientDraft(p => ({ ...p, birthYear: val.replace(/[^0-9]/g, '') }))} placeholder="VD: 1950 (nhập 4 chữ số)" placeholderTextColor="#94A3B8" />
              </View>

              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Giới tính:</Text>
              <View style={styles.genderRow}>
                {(['Nam', 'Nữ'] as const).map((g) => {
                  const isSel = patientDraft.gender === g;
                  return (
                    <TouchableOpacity key={g} style={[styles.genderBtn, isDarkMode && { backgroundColor: bgSubtle, borderColor: borderCol }, isSel && { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF', borderColor: '#2563EB', borderWidth: 1.5 }]} onPress={() => setPatientDraft(p => ({ ...p, gender: g }))} activeOpacity={0.7}>
                      <Ionicons name={g === 'Nam' ? 'male' : 'female'} size={15} color={isSel ? '#2563EB' : textSub} />
                      <Text style={[styles.genderBtnText, { color: isSel ? '#2563EB' : textTitle, fontWeight: isSel ? '700' : '500' }]}>{g}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Nhóm máu:</Text>
              <View style={styles.bloodTypeGrid}>
                {['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((type) => {
                  const isSel = patientDraft.blood === type;
                  return (
                    <TouchableOpacity key={type} style={[styles.bloodChip, isDarkMode && { backgroundColor: bgSubtle, borderColor: borderCol }, isSel && { backgroundColor: isDarkMode ? '#4C1D1D' : '#FEE2E2', borderColor: '#EF4444', borderWidth: 1.5 }]} onPress={() => setPatientDraft(p => ({ ...p, blood: type }))} activeOpacity={0.7}>
                      <Ionicons name="water" size={12} color={isSel ? '#EF4444' : textSub} />
                      <Text style={[styles.bloodChipText, { color: isSel ? '#EF4444' : textTitle, fontWeight: isSel ? '800' : '600' }]}>{type}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                {[
                  { label: 'Chiều cao (cm):', val: patientDraft.height, ph: 'VD: 165', key: 'height' },
                  { label: 'Cân nặng (kg):', val: patientDraft.weight, ph: 'VD: 60', key: 'weight' },
                ].map((f) => (
                  <View key={f.key} style={{ flex: 1 }}>
                    <Text style={[styles.inputLabel, { color: textSub }]}>{f.label}</Text>
                    <TextInput style={inputStyle} keyboardType="numeric" maxLength={3} placeholder={f.ph} placeholderTextColor="#94A3B8" value={f.val} onChangeText={(v) => setPatientDraft(p => ({ ...p, [f.key]: v.replace(/[^0-9]/g, '') }))} />
                  </View>
                ))}
              </View>

              <View style={[styles.bmiCalcBox, { backgroundColor: isDarkMode ? 'rgba(255,255,255,0.05)' : draftBMI.bg, borderColor: draftBMI.color }]}>
                <Ionicons name="calculator-outline" size={18} color={draftBMI.color} />
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={[styles.bmiCalcTitle, { color: draftBMI.color }]}>Chỉ số BMI: {draftBMI.bmi} {draftBMI.bmi !== '--' ? 'kg/m²' : ''}</Text>
                  <Text style={[styles.bmiCalcSub, { color: isDarkMode ? '#CBD5E1' : '#475569' }]}>
                    {draftBMI.bmi !== '--' ? `Thể trạng: ${draftBMI.category} (BMI = Cân nặng / Chiều cao²)` : 'Nhập đủ chiều cao và cân nặng để tự động tính BMI'}
                  </Text>
                </View>
              </View>
            </ScrollView>

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={[styles.modalCancelBtn, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9', borderColor: borderCol }]}
                onPress={handleCloseEditPatient}
                disabled={isSavingPatient}
              >
                <Text style={[styles.modalCancelText, { color: textSub }]}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSaveBtn, isSavingPatient && { opacity: 0.7 }]}
                onPress={handleSavePatientInfo}
                disabled={isSavingPatient}
                activeOpacity={0.8}
              >
                {isSavingPatient ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.modalSaveText}>{hasPatient ? 'Lưu thay đổi' : 'Lưu hồ sơ'}</Text>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </KeyboardSafeView>
      </Modal>

      {/* Modal Chụp / Đăng Ký Khuôn Mặt AI */}
      <Modal visible={isFaceModalVisible} transparent animationType="fade" onRequestClose={() => setFaceModalVisible(false)}>
        <Pressable style={styles.modalOverlay} onPress={() => setFaceModalVisible(false)}>
          <Pressable style={[styles.modalCard, { backgroundColor: bgCard, borderColor: borderCol }]}>
            <View style={{ alignItems: 'center', marginBottom: 14 }}>
              <View style={[styles.modalIconCircle, { backgroundColor: isDarkMode ? '#064E3B' : '#DCFCE7' }]}><Ionicons name="scan" size={28} color="#10B981" /></View>
              <Text style={[styles.modalTitle, { color: textTitle, marginTop: 10 }]}>Đăng ký khuôn mặt AI</Text>
              <Text style={[styles.modalSubDesc, { color: textSub }]}>Chụp ảnh rõ nét chính diện khuôn mặt để camera AI nhận diện an toàn.</Text>
            </View>

            {[
              { isCam: true, icon: 'camera' as const, bg: '#EFF6FF', color: '#2563EB', title: 'Mở máy ảnh chụp trực tiếp', sub: 'Chụp khuôn mặt ngay bây giờ' },
              { isCam: false, icon: 'images' as const, bg: '#F0FDF4', color: '#16A34A', title: 'Chọn ảnh từ thư viện', sub: 'Tải ảnh chân dung có sẵn' },
            ].map((act, idx) => (
              <TouchableOpacity key={act.title} style={[styles.modalActionRowBtn, idx > 0 && { marginTop: 10 }]} onPress={() => handlePickFaceImage(act.isCam)} activeOpacity={0.8}>
                <View style={[styles.modalActionIconBox, { backgroundColor: act.bg }]}><Ionicons name={act.icon} size={20} color={act.color} /></View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <Text style={[styles.modalActionTitle, { color: textTitle }]}>{act.title}</Text>
                  <Text style={[styles.modalActionSub, { color: textSub }]}>{act.sub}</Text>
                </View>
              </TouchableOpacity>
            ))}

            <TouchableOpacity style={[styles.modalCloseBtn, { borderColor: borderCol, marginTop: 14 }]} onPress={() => setFaceModalVisible(false)}>
              <Text style={[styles.modalCloseBtnText, { color: textSub }]}>Hủy bỏ</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Modal Đặt Lịch Hẹn với Bác sĩ Phụ trách */}
      <FamilyAppointmentsModal
        visible={isAppointmentModalVisible}
        patientId={patientRecord?.id || activePatientId || ''}
        patientName={patientName !== '--' ? patientName : undefined}
        doctorName={doctorName !== 'Chưa chỉ định' ? doctorName : undefined}
        defaultClinicLocation={hospital !== '--' ? hospital : undefined}
        initialMode={canEdit ? 'BOOK' : 'LIST'}
        canManageRecords={canEdit}
        onAppointmentChanged={() => {
          const id = patientRecord?.id || activePatientId;
          if (id) fetchPatientRecord(id, selectedDate);
        }}
        onClose={() => setAppointmentModalVisible(false)}
      />

      {/* Modal Thêm Hồ Sơ Người Cao Tuổi Mới */}
      <Modal visible={isCreatePatientVisible} transparent statusBarTranslucent animationType="fade" onRequestClose={() => setCreatePatientVisible(false)}>
        <KeyboardSafeView mode="modal" style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setCreatePatientVisible(false)} />
          <Pressable style={[styles.modalCard, { backgroundColor: bgCard, borderColor: borderCol, maxHeight: '88%' }]} onPress={() => {}}>
            <Text style={[styles.modalTitle, { color: textTitle }]}>Thêm hồ sơ người cao tuổi</Text>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 10 }}>
              <Text style={[styles.inputLabel, { color: textSub }]}>Họ và tên người cao tuổi (*):</Text>
              <TextInput
                style={inputStyle}
                placeholder="VD: Cụ Nguyễn Văn B..."
                placeholderTextColor="#94A3B8"
                value={createDraft.name}
                onChangeText={(v) => setCreateDraft((p) => ({ ...p, name: v }))}
              />

              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 12 }}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.inputLabel, { color: textSub }]}>Năm sinh:</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TextInput
                      style={[inputStyle, { flex: 1, height: 42 }]}
                      keyboardType="numeric"
                      maxLength={4}
                      placeholder="VD: 1948"
                      placeholderTextColor="#94A3B8"
                      value={createDraft.birthYear}
                      onChangeText={(v) => setCreateDraft((p) => ({ ...p, birthYear: v.replace(/[^0-9]/g, '') }))}
                    />
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => setBirthYearPickerVisible(true)}
                      style={{
                        height: 42,
                        paddingHorizontal: 10,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: '#FED7AA',
                        backgroundColor: isDarkMode ? 'rgba(249, 115, 22, 0.15)' : '#FFF7ED',
                        justifyContent: 'center',
                        alignItems: 'center',
                      }}
                    >
                      <Ionicons name="calendar-outline" size={18} color="#EA580C" />
                    </TouchableOpacity>
                  </View>
                </View>
                <View style={[styles.calcBadge, { height: 42, paddingHorizontal: 12, borderRadius: 10, backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', justifyContent: 'center', alignItems: 'center' }]}>
                  <Text style={[styles.calcBadgeText, { color: textTitle }]}>
                    {createAge > 0 ? `${createAge} tuổi` : '-- tuổi'}
                  </Text>
                </View>
              </View>

              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Giới tính:</Text>
              <View style={styles.genderRow}>
                {['Nam', 'Nữ'].map((g) => {
                  const isSel = createDraft.gender === g;
                  return (
                    <TouchableOpacity
                      key={g}
                      style={[
                        styles.genderBtn,
                        isDarkMode && { backgroundColor: bgSubtle, borderColor: borderCol },
                        isSel && { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF', borderColor: '#2563EB', borderWidth: 1.5 },
                      ]}
                      onPress={() => setCreateDraft((p) => ({ ...p, gender: g }))}
                      activeOpacity={0.7}
                    >
                      <Ionicons name={g === 'Nam' ? 'male' : 'female'} size={15} color={isSel ? '#2563EB' : textSub} />
                      <Text style={[styles.genderBtnText, { color: isSel ? '#2563EB' : textTitle, fontWeight: isSel ? '700' : '500' }]}>{g}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.inputLabel, { color: textSub, marginTop: 12 }]}>Nhóm máu:</Text>
              <View style={[styles.bloodTypeGrid, { gap: 8 }]}>
                {['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-', 'Chưa rõ'].map((type) => {
                  const isSel = createDraft.blood === type;
                  const isUnknown = type === 'Chưa rõ';
                  return (
                    <TouchableOpacity
                      key={type}
                      style={[
                        styles.bloodChip,
                        { width: '31.3%', height: 38, paddingVertical: 0 },
                        isDarkMode && { backgroundColor: bgSubtle, borderColor: borderCol },
                        isSel && {
                          backgroundColor: isUnknown ? (isDarkMode ? '#1E293B' : '#FFF7ED') : (isDarkMode ? '#4C1D1D' : '#FEE2E2'),
                          borderColor: isUnknown ? '#F97316' : '#EF4444',
                          borderWidth: 1.5,
                        },
                      ]}
                      onPress={() => setCreateDraft((p) => ({ ...p, blood: type }))}
                      activeOpacity={0.7}
                    >
                      {!isUnknown && <Ionicons name="water" size={12} color={isSel ? '#EF4444' : textSub} />}
                      <Text
                        style={[
                          styles.bloodChipText,
                          {
                            color: isSel ? (isUnknown ? '#EA580C' : '#EF4444') : textTitle,
                            fontWeight: isSel ? '800' : '600',
                          },
                        ]}
                      >
                        {type}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.inputLabel, { color: textSub }]}>Chiều cao (cm):</Text>
                  <TextInput
                    style={inputStyle}
                    keyboardType="numeric"
                    maxLength={3}
                    placeholder="VD: 165"
                    placeholderTextColor="#94A3B8"
                    value={createDraft.height}
                    onChangeText={(v) => setCreateDraft((p) => ({ ...p, height: v.replace(/[^0-9]/g, '') }))}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.inputLabel, { color: textSub }]}>Cân nặng (kg):</Text>
                  <TextInput
                    style={inputStyle}
                    keyboardType="numeric"
                    maxLength={3}
                    placeholder="VD: 60"
                    placeholderTextColor="#94A3B8"
                    value={createDraft.weight}
                    onChangeText={(v) => setCreateDraft((p) => ({ ...p, weight: v.replace(/[^0-9]/g, '') }))}
                  />
                </View>
              </View>

              <View style={[styles.bmiCalcBox, { backgroundColor: isDarkMode ? 'rgba(255,255,255,0.05)' : createBMI.bg, borderColor: createBMI.color }]}>
                <Ionicons name="calculator-outline" size={18} color={createBMI.color} />
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={[styles.bmiCalcTitle, { color: createBMI.color }]}>
                    Chỉ số BMI: {createBMI.bmi} {createBMI.bmi !== '--' ? 'kg/m²' : ''}
                  </Text>
                  <Text style={[styles.bmiCalcSub, { color: isDarkMode ? '#CBD5E1' : '#475569' }]}>
                    {createBMI.bmi !== '--' ? `Thể trạng: ${createBMI.category}` : 'Nhập chiều cao và cân nặng để tính BMI'}
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, marginBottom: 4 }}>
                <Text style={[styles.inputLabel, { color: textSub, marginBottom: 0 }]}>Số ĐT liên hệ khẩn cấp (tùy chọn):</Text>
                {Boolean(ownerPhone) && (
                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => setCreateDraft((p) => ({ ...p, phone: ownerPhone }))}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: 12,
                      backgroundColor: isDarkMode ? 'rgba(249, 115, 22, 0.2)' : '#FFF7ED',
                      borderWidth: 1,
                      borderColor: '#FED7AA',
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#EA580C' }}>Dùng số của tôi</Text>
                  </TouchableOpacity>
                )}
              </View>
              <TextInput
                style={inputStyle}
                keyboardType="phone-pad"
                placeholder="VD: 0912345678"
                placeholderTextColor="#94A3B8"
                value={createDraft.phone}
                onChangeText={(v) => setCreateDraft((p) => ({ ...p, phone: v }))}
              />
            </ScrollView>

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={[styles.modalCancelBtn, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9', borderColor: borderCol }]}
                onPress={() => setCreatePatientVisible(false)}
                disabled={isCreatingPatient}
              >
                <Text style={[styles.modalCancelText, { color: textSub }]}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSaveBtn, isCreatingPatient && { opacity: 0.7 }]}
                onPress={handleExecuteCreatePatient}
                disabled={isCreatingPatient}
                activeOpacity={0.8}
              >
                {isCreatingPatient ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.modalSaveText}>Thêm hồ sơ</Text>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </KeyboardSafeView>
      </Modal>

      <BirthYearPickerModal
        visible={isBirthYearPickerVisible}
        selectedYear={createDraft.birthYear}
        onSelectYear={(yr) => setCreateDraft((p) => ({ ...p, birthYear: yr }))}
        onClose={() => setBirthYearPickerVisible(false)}
        isDarkMode={isDarkMode}
        bgCard={bgCard}
        borderCol={borderCol}
        textTitle={textTitle}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  elderlySelectorWrapper: { marginBottom: 14 },
  elderlySelectorRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  elderlyChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1 },
  elderlyChipText: { fontSize: 12.5 },
  deleteBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  deleteLinkText: { fontSize: 11.5, fontWeight: '700', color: '#DC2626' },
  safeArea: { flex: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  iconCircleBtn: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  headerTitleCenter: { flex: 1, marginHorizontal: 12 },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  headerSubtitle: { fontSize: 11.5, marginTop: 2 },
  scrollContent: { padding: 16, paddingBottom: 40 },
  securityCard: { flexDirection: 'row', alignItems: 'center', borderRadius: 14, padding: 12, borderWidth: 1, marginBottom: 14, gap: 10 },
  securityIconCircle: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(14,165,233,0.15)', alignItems: 'center', justifyContent: 'center' },
  securityBadgeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 },
  securityTitle: { fontSize: 12.5, fontWeight: '700', flex: 1, marginRight: 6 },
  aesTag: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: 'rgba(14,165,233,0.12)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  aesTagText: { fontSize: 10, fontWeight: '800', color: '#0EA5E9' },
  securityDesc: { fontSize: 11, lineHeight: 15 },
  cardBlock: { borderRadius: 16, padding: 14, borderWidth: 1, marginBottom: 14 },
  emptyPatientCard: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 20 },
  emptyPatientIconCircle: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  emptyPatientTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center', marginBottom: 6 },
  emptyPatientDesc: { fontSize: 12.5, textAlign: 'center', lineHeight: 18, marginBottom: 18 },
  addPatientPrimaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: Colors.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12 },
  addPatientPrimaryBtnText: { fontSize: 13.5, fontWeight: '700', color: '#FFFFFF' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  rowCenterGap8: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardIconBox: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 14.5, fontWeight: '700' },
  cardSubtitle: { fontSize: 11, marginTop: 1 },
  editLink: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
  patientHeroRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  patientAvatarContainer: { width: 70, height: 70, borderRadius: 35, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  patientAvatarImg: { width: 70, height: 70, borderRadius: 35 },
  avatarCameraBadge: { position: 'absolute', bottom: -2, right: -2, backgroundColor: Colors.primary, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFF' },
  patientHeroName: { fontSize: 16, fontWeight: '800' },
  patientHeroSub: { fontSize: 12, marginTop: 2 },
  bloodBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
    maxWidth: '100%',
    ...(Platform.OS === 'web' ? { flexWrap: 'wrap' } : {}),
  },
  bloodBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    flexShrink: 0,
  },
  bloodBadgeText: { fontSize: 11, fontWeight: '700', color: '#B91C1C' },
  bmiBadge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    flexShrink: 1,
    maxWidth: '100%',
    alignSelf: 'flex-start',
    ...(Platform.OS === 'web' ? { whiteSpace: 'normal', wordBreak: 'break-word' } : {}),
  },
  bmiBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
    flexShrink: 1,
    flexWrap: 'wrap',
    lineHeight: 14,
    ...(Platform.OS === 'web' ? { whiteSpace: 'normal', wordBreak: 'break-word' } : {}),
  },
  faceEnrollPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, alignSelf: 'flex-start', marginTop: 8 },
  faceEnrollPillText: { fontSize: 11.5, fontWeight: '700' },
  metricsGrid: { flexDirection: 'row', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 8, alignItems: 'center' },
  metricItem: { flex: 1, alignItems: 'center' },
  metricLabel: { fontSize: 11, fontWeight: '500' },
  metricVal: { fontSize: 14, fontWeight: '800', marginTop: 3 },
  metricDivider: { width: 1, height: 26 },
  emptyNoticeBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 10, borderWidth: 1 },
  emptyNoticeText: { fontSize: 12, flex: 1, lineHeight: 17 },
  dateScrollContainer: {
    marginVertical: 10,
    maxWidth: '100%',
    ...(Platform.OS === 'web' ? {
      display: 'flex',
      overflowX: 'auto',
      whiteSpace: 'nowrap',
      paddingBottom: 8,
    } : {}),
  },
  dateScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 8,
    paddingRight: 16,
    ...(Platform.OS === 'web' ? {
      display: 'flex',
      flexDirection: 'row',
      whiteSpace: 'nowrap',
      paddingBottom: 8,
    } : {}),
  },
  dateChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
    marginRight: 8,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    ...(Platform.OS === 'web' ? { flexShrink: 0, whiteSpace: 'nowrap' } : {}),
  },
  dateChipText: {
    fontSize: 12,
    fontWeight: '600',
    ...(Platform.OS === 'web' ? { whiteSpace: 'nowrap' } : {}),
  },
  daySummaryBox: { borderRadius: 10, padding: 10, borderWidth: 1, marginTop: 6 },
  summaryTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  openDetailChartBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: Colors.primary, borderRadius: 8, paddingVertical: 8 },
  openDetailChartBtnText: { fontSize: 12, fontWeight: '700', color: '#FFF' },
  addBtnSmall: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: Colors.primary, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6 },
  addBtnSmallText: { fontSize: 11.5, fontWeight: '700', color: '#FFF' },
  editBtnSmall: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6, borderWidth: 1 },
  editBtnSmallText: { fontSize: 11.5, fontWeight: '700', color: '#FF6B00' },
  inlineEditActionRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  inlineCancelBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 6 },
  inlineCancelBtnText: { fontSize: 12, fontWeight: '600' },
  inlineSaveBtn: { backgroundColor: Colors.primary, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 6 },
  inlineSaveBtnText: { fontSize: 12, fontWeight: '700', color: '#FFF' },
  emptyInlineBox: { paddingVertical: 12, alignItems: 'center' },
  emptyInlineText: { fontSize: 12 },
  conditionCard: { borderRadius: 10, padding: 10, borderWidth: 1 },
  conditionCardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 },
  severityDot: { width: 8, height: 8, borderRadius: 4 },
  conditionName: { fontSize: 13.5, fontWeight: '700' },
  conditionNote: { fontSize: 11.5, marginLeft: 16 },
  allergyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  allergyTagDanger: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEE2E2', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  allergyTagDangerText: { fontSize: 11, fontWeight: '700', color: '#B91C1C' },
  allergyTagWarning: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  allergyTagWarningText: { fontSize: 11, fontWeight: '700', color: '#B45309' },
  allergyValueText: { fontSize: 12.5, fontWeight: '600', flex: 1 },
  dietaryNoteCard: { borderRadius: 10, padding: 10, marginTop: 4 },
  dietaryNoteTitle: { fontSize: 11.5, fontWeight: '700', color: '#10B981' },
  dietaryNoteBody: { fontSize: 11.5, lineHeight: 17 },
  doctorCard: { borderRadius: 12, padding: 12, borderWidth: 1 },
  doctorHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  doctorAvatarBox: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#E0F2FE', alignItems: 'center', justifyContent: 'center' },
  doctorAvatarImg: { width: 44, height: 44, borderRadius: 22 },
  doctorName: { fontSize: 15, fontWeight: '800' },
  doctorSpecialty: { fontSize: 11.5, marginTop: 2 },
  hospitalName: { fontSize: 11.5, marginTop: 1 },
  appointmentRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  appointmentText: { fontSize: 11.5 },
  doctorActionBtnRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  callDoctorBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#0284C7', borderRadius: 10, paddingVertical: 10 },
  callDoctorBtnText: { fontSize: 12.5, fontWeight: '700', color: '#FFF' },
  bookAppointmentBtn: { flex: 1.2, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#059669', borderRadius: 10, paddingVertical: 10 },
  bookAppointmentBtnText: { fontSize: 12.5, fontWeight: '700', color: '#FFF' },
  quickSlotsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginBottom: 10 },
  quickSlotChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1 },
  quickSlotChipText: { fontSize: 11.5, fontWeight: '600' },
  visitTypeRow: { flexDirection: 'row', gap: 8, marginTop: 6, marginBottom: 10 },
  visitTypeBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingVertical: 9 },
  visitTypeBtnText: { fontSize: 12.5 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.6)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  modalCard: { width: '100%', maxWidth: 420, borderRadius: 18, padding: 18, borderWidth: 1 },
  modalTitle: { fontSize: 16, fontWeight: '800', marginBottom: 12, textAlign: 'center' },
  inputLabel: { fontSize: 11.5, fontWeight: '600', marginBottom: 4 },
  textInput: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5 },
  textArea: { height: 68, textAlignVertical: 'top' },
  modalBtnRow: { flexDirection: 'row', gap: 10, marginTop: 16 },
  modalCancelBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  modalCancelText: { fontSize: 13, fontWeight: '600' },
  modalSaveBtn: { flex: 1, backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  modalSaveText: { fontSize: 13, fontWeight: '700', color: '#FFF' },
  modalIconCircle: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  modalSubDesc: { fontSize: 11.5, textAlign: 'center', marginTop: 4, paddingHorizontal: 10 },
  modalActionRowBtn: { flexDirection: 'row', alignItems: 'center', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  modalActionIconBox: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  modalActionTitle: { fontSize: 13, fontWeight: '700' },
  modalActionSub: { fontSize: 10.5, marginTop: 2 },
  modalCloseBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  modalCloseBtnText: { fontSize: 12.5, fontWeight: '600' },
  calcBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  calcBadgeText: { fontSize: 11.5, fontWeight: '700' },
  genderRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  genderBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingVertical: 9, borderColor: '#CBD5E1' },
  genderBtnText: { fontSize: 12.5 },
  bloodTypeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  bloodChip: { width: '23%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 8, paddingVertical: 7, borderColor: '#CBD5E1' },
  bloodChipText: { fontSize: 12 },
  bmiCalcBox: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, borderWidth: 1, padding: 10, marginTop: 12 },
  bmiCalcTitle: { fontSize: 12.5, fontWeight: '800' },
  bmiCalcSub: { fontSize: 11, marginTop: 2 },
});
