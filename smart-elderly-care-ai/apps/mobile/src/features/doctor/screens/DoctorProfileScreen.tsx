/**
 * TỔNG QUAN FILE: DoctorProfileScreen.tsx (features/doctor/screens)
 * - Vai trò: Màn hình hồ sơ cá nhân của bác sĩ (ảnh đại diện, thông tin chuyên môn, thống kê, cài đặt và đăng xuất).
 * - Nơi sử dụng: Tab Hồ sơ trong luồng điều hướng dành cho bác sĩ trên ứng dụng Mobile.
 * - Luồng dữ liệu: Đọc hồ sơ đã lưu và tải thống kê tổng quan từ API/storage -> cho phép chỉnh sửa thông tin, đổi giao diện hoặc đăng xuất.
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  StatusBar,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { doctorApi, usersApi } from '../../../services/api';
import { resolveAvatarUrl, convertAssetToDataUri } from '../../auth/hooks/useProfileManager';
import { ViewAvatarModal } from '../../auth/components/profile';
import {
  DoctorProfileInfo,
  DoctorProfileCard,
  DoctorProfileSettings,
  DoctorEditProfileModal,
  DoctorChangePasswordModal,
  DoctorLogoutModal,
  DoctorCertificateModal,
} from '../components';

export type { DoctorProfileInfo };

/**
 * Màn hình hồ sơ cá nhân của bác sĩ hiển thị thông tin chuyên môn, thống kê hoạt động và truy cập phần cài đặt tài khoản.
 * @param props Props chứa đối tượng `navigation` để điều hướng giữa các màn hình.
 */
export default function DoctorProfileScreen({ navigation }: any) {
  const insets = useSafeAreaInsets();
  const { isDarkMode, colors, toggleTheme } = useTheme();
  const { userName, userPhone, avatarUrl, avatar_url, setAvatar, setProfile, logout } = useAuthStore();

  const [docInfo, setDocInfo] = useState<DoctorProfileInfo>({
    name: userName || 'Bác sĩ',
    gender: 'Nam',
    degree: 'Bác sĩ chuyên khoa',
    specialty: 'Y học Gia đình & Lão khoa',
    hospital: 'Hệ thống Smart Elderly Care AI',
    department: 'Khoa Chăm sóc Người cao tuổi',
    phone: userPhone || '',
    cchn_number: '028491/BYT-CCHN',
  });

  const [patientCount, setPatientCount] = useState<number>(0);
  const [appointmentCount, setAppointmentCount] = useState<number>(0);
  const [avatarUri, setAvatarUri] = useState<string | null>(() => {
    const raw = avatarUrl || avatar_url;
    return raw && !raw.startsWith('blob:') ? resolveAvatarUrl(raw) : null;
  });

  // Modals state
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editName, setEditName] = useState(docInfo.name);
  const [editGender, setEditGender] = useState(docInfo.gender || 'Nam');
  const [editDegree, setEditDegree] = useState(docInfo.degree);
  const [editSpecialty, setEditSpecialty] = useState(docInfo.specialty);
  const [editHospital, setEditHospital] = useState(docInfo.hospital);
  const [editDepartment, setEditDepartment] = useState(docInfo.department);
  const [editPhone, setEditPhone] = useState(docInfo.phone);
  const [editAvatarUri, setEditAvatarUri] = useState<string | null>(avatarUri);
  const [isViewingAvatar, setIsViewingAvatar] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const [logoutModalVisible, setLogoutModalVisible] = useState(false);
  const [certificateModalVisible, setCertificateModalVisible] = useState(false);

  /** Tải các số liệu thống kê tổng quan (bệnh nhân, lịch hẹn, cảnh báo) cho hồ sơ bác sĩ. */
  const fetchDoctorStats = useCallback(async () => {
    // Gọi song song API lấy số lượng bệnh nhân và lịch hẹn bằng allSettled, giữ nguyên số cũ nếu gặp lỗi mạng.
    try {
      const [patientsRes, appointmentsRes] = await Promise.allSettled([
        doctorApi.getPatients(),
        doctorApi.getAppointments(),
      ]);
      // Chỉ cập nhật số lượng bệnh nhân lên giao diện khi API trả về thành công và dữ liệu là mảng hợp lệ.
      if (patientsRes.status === 'fulfilled' && Array.isArray(patientsRes.value.data)) {
        setPatientCount(patientsRes.value.data.length);
      }
      // Chỉ cập nhật tổng số lịch hẹn khi API hoàn thành hợp lệ và dữ liệu trả về đúng định dạng mảng.
      if (appointmentsRes.status === 'fulfilled' && Array.isArray(appointmentsRes.value.data)) {
        setAppointmentCount(appointmentsRes.value.data.length);
      }
    } catch {
      // Giữ số liệu hiện tại
    }
  }, []);

  // Gọi hàm thống kê số lượng bệnh nhân và lịch hẹn của bác sĩ khi màn hình hồ sơ được gắn.
  useEffect(() => {
    fetchDoctorStats();
  }, [fetchDoctorStats]);

  /** Nạp thông tin hồ sơ bác sĩ đã lưu từ bộ nhớ cục bộ hoặc đồng bộ lại từ API. */
  const loadSavedProfile = useCallback(async () => {
    let loadedFromBackend = false;
    let serverAvatar: string | null = null;
    // Lấy thông tin tài khoản và ảnh đại diện bác sĩ từ backend, bỏ qua âm thầm để fallback sang bộ nhớ cục bộ.
    try {
      const meRes = await usersApi.getMe();
      if (meRes?.data) {
        loadedFromBackend = true;
        const user = meRes.data;
        serverAvatar = user.avatar_url || null;
        setDocInfo((prev) => ({
          ...prev,
          name: user.full_name || prev.name,
          phone: user.phone || prev.phone,
          specialty: user.specialty || prev.specialty,
          hospital: user.workplace || prev.hospital,
        }));
        if (user.avatar_url) {
          const resolved = resolveAvatarUrl(user.avatar_url);
          setAvatarUri(resolved);
          setAvatar(user.avatar_url);
          setProfile({ avatar_url: user.avatar_url });
        } else {
          setAvatarUri(null);
          setAvatar('');
          setProfile({ avatar_url: null });
        }
      }
    } catch {}
    // Đọc hồ sơ tùy chỉnh từ AsyncStorage để khôi phục thông tin bác sĩ và đồng bộ avatar cục bộ khi mất mạng.
    try {
      const raw = await AsyncStorage.getItem('doctor_profile_custom');
      if (raw) {
        const parsed = JSON.parse(raw);
        setDocInfo((prev) => ({
          ...prev,
          ...parsed,
          name: parsed.name || userName || 'Bác sĩ',
          phone: parsed.phone || userPhone || '',
        }));
        if (loadedFromBackend) {
          if (parsed.avatarUri !== serverAvatar) {
            await AsyncStorage.setItem('doctor_profile_custom', JSON.stringify({ ...parsed, avatarUri: serverAvatar }));
          }
        } else if ('avatarUri' in parsed) {
          setAvatarUri(parsed.avatarUri || null);
        }
      }
    } catch {}
  }, [userName, userPhone, setAvatar, setProfile]);

  useFocusEffect(
    useCallback(() => {
      fetchDoctorStats();
      loadSavedProfile();
    }, [fetchDoctorStats, loadSavedProfile])
  );

  // Theo dõi thay đổi URL ảnh đại diện từ store để chuẩn hóa đường dẫn hiển thị và bỏ qua dạng blob.
  useEffect(() => {
    const raw = avatarUrl || avatar_url;
    if (!raw) {
      setAvatarUri(null);
    } else if (!raw.startsWith('blob:')) {
      const resolved = resolveAvatarUrl(raw);
      if (resolved) {
        setAvatarUri(resolved);
      }
    }
  }, [avatarUrl, avatar_url]);

  // Tự động tải hồ sơ bác sĩ từ máy chủ và bộ nhớ cục bộ ngay khi màn hình được khởi tạo.
  useEffect(() => {
    loadSavedProfile();
  }, [loadSavedProfile]);

  // Chọn ảnh đại diện bác sĩ từ thư viện thiết bị, chuyển data URI và đồng bộ lên máy chủ.
  const pickImage = async () => {
    // Bắt lỗi truy cập thư viện ảnh hoặc tải ảnh đại diện thất bại để hiện thông báo cho người dùng.
    try {
      // Chỉ xin quyền truy cập thư viện ảnh trên thiết bị di động, bỏ qua bước này khi chạy web.
      if (Platform.OS !== 'web') {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        // Chặn mở thư viện ảnh và cảnh báo nếu người dùng từ chối cấp quyền truy cập thư viện.
        if (!permission.granted) {
          Alert.alert('Quyền bị từ chối', 'Ứng dụng cần quyền truy cập thư viện để chọn ảnh đại diện.');
          return;
        }
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: Platform.OS !== 'web',
        aspect: [1, 1],
        quality: 0.8,
        base64: true,
      });
      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        const selectedUri = await convertAssetToDataUri(asset);
        setEditAvatarUri(selectedUri);
        setAvatarUri(selectedUri);
        setAvatar(selectedUri);
        setProfile({ avatar_url: selectedUri });
        if (selectedUri.startsWith('data:image')) {
          let finalAvatar = selectedUri;
          // Thử tải ảnh đại diện base64 lên endpoint chuyên biệt, nếu lỗi sẽ chuyển sang API dự phòng updateMe.
          try {
            const upRes = await usersApi.uploadAvatarBase64(selectedUri);
            if (upRes?.data?.avatar_url) finalAvatar = upRes.data.avatar_url;
          } catch {
            // Gửi ảnh đại diện qua updateMe khi API upload riêng lỗi, bỏ qua ngoại lệ để giữ ảnh cục bộ.
            try {
              const meRes = await usersApi.updateMe({ avatar_url: selectedUri });
              if (meRes?.data?.avatar_url) finalAvatar = meRes.data.avatar_url;
            } catch {}
          }
          const resolved = resolveAvatarUrl(finalAvatar);
          setEditAvatarUri(resolved);
          setAvatarUri(resolved);
          setAvatar(finalAvatar);
          setProfile({ avatar_url: finalAvatar });
        }
      }
    } catch {
      Alert.alert('Lỗi', 'Không thể chọn ảnh từ thư viện.');
    }
  };

  // Nạp thông tin chuyên môn và ảnh đại diện hiện tại của bác sĩ vào form trước khi mở modal sửa.
  const handleOpenEditModal = () => {
    setEditName(docInfo.name);
    setEditGender(docInfo.gender || 'Nam');
    setEditDegree(docInfo.degree);
    setEditSpecialty(docInfo.specialty);
    setEditHospital(docInfo.hospital);
    setEditDepartment(docInfo.department);
    setEditPhone(docInfo.phone);
    setEditAvatarUri(avatarUri);
    setEditModalVisible(true);
  };

  // Cập nhật hồ sơ chuyên môn, đồng bộ ảnh đại diện với backend và lưu cấu hình bác sĩ vào AsyncStorage.
  const executeSaveProfile = async () => {
    setIsSavingProfile(true);
    // Bao bọc quá trình lưu hồ sơ bác sĩ để đảm bảo luôn tắt cờ đang lưu trong khối finally.
    try {
      const updated: DoctorProfileInfo = {
        name: editName.trim(),
        gender: editGender,
        degree: editDegree.trim(),
        specialty: editSpecialty.trim(),
        hospital: editHospital.trim(),
        department: editDepartment.trim(),
        phone: editPhone.trim(),
        avatarUri: editAvatarUri,
      };
      setDocInfo(updated);
      if (editAvatarUri) {
        setAvatarUri(editAvatarUri);
        setAvatar(editAvatarUri);
        setProfile({ avatar_url: editAvatarUri });
        // Đồng bộ ảnh đại diện lên backend
        if (editAvatarUri.startsWith('data:image')) {
          // Thử tải ảnh đại diện mới dạng base64 lên backend, nếu thất bại sẽ fallback sang cập nhật qua updateMe.
          try {
            await usersApi.uploadAvatarBase64(editAvatarUri);
          } catch {
            // Dự phòng lưu chuỗi ảnh đại diện qua updateMe khi uploadAvatarBase64 lỗi, tránh làm gián đoạn quá trình lưu hồ sơ.
            try {
              await usersApi.updateMe({ avatar_url: editAvatarUri });
            } catch {}
          }
        }
      } else {
        setAvatarUri(null);
        setAvatar('');
        setProfile({ avatar_url: null });
        // Thử gọi API xóa ảnh đại diện trên server khi ảnh trống, fallback sang updateMe nếu endpoint xóa lỗi.
        try {
          await usersApi.deleteAvatar();
        } catch {
          // Đặt avatar_url về null qua updateMe khi deleteAvatar thất bại để giữ đồng bộ trạng thái xóa ảnh với backend.
          try {
            await usersApi.updateMe({ avatar_url: null });
          } catch {}
        }
      }
      // Gửi họ tên, chuyên khoa và nơi công tác lên backend rồi cập nhật store, bỏ qua lỗi mạng tạm thời.
      try {
        await usersApi.updateMe({
          full_name: editName.trim(),
          specialty: editSpecialty.trim(),
          workplace: editHospital.trim(),
        });
        setProfile({ full_name: editName.trim() });
      } catch {}
      // Lưu bản sao hồ sơ bác sĩ vào AsyncStorage và bỏ qua lỗi bộ nhớ cục bộ nếu lưu thất bại.
      try {
        await AsyncStorage.setItem('doctor_profile_custom', JSON.stringify(updated));
      } catch {}
      setEditModalVisible(false);
      Alert.alert('Thành công', 'Đã cập nhật hồ sơ chuyên môn Bác sĩ thành công.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  // Xóa ảnh đại diện tùy chỉnh trên UI, AsyncStorage và backend để khôi phục ảnh chữ M mặc định.
  const handleResetAvatar = async () => {
    setEditAvatarUri(null);
    setAvatarUri(null);
    setAvatar('');
    setProfile({ avatar_url: null });
    // Bắt lỗi đọc hoặc ghi AsyncStorage khi xóa trường avatarUri để không chặn thao tác đặt lại ảnh đại diện.
    try {
      const raw = await AsyncStorage.getItem('doctor_profile_custom');
      const parsed = raw ? JSON.parse(raw) : {};
      await AsyncStorage.setItem('doctor_profile_custom', JSON.stringify({ ...parsed, avatarUri: null }));
    } catch {}
    // Gọi API xóa ảnh đại diện trên backend và tự động chuyển sang updateMe nếu endpoint xóa gặp lỗi.
    try {
      await usersApi.deleteAvatar();
    } catch {
      // Đặt avatar_url về null qua updateMe khi deleteAvatar lỗi, bỏ qua ngoại lệ để hoàn tất đặt lại ảnh.
      try {
        await usersApi.updateMe({ avatar_url: null });
      } catch {}
    }
    Alert.alert('Thành công', 'Đã đặt lại ảnh đại diện mặc định (Chữ M nền xanh y tế).');
  };

  // Kiểm tra họ tên bác sĩ không để trống trước khi gọi hàm lưu hồ sơ chuyên môn lên hệ thống.
  const handleSaveProfile = () => {
    // Chặn lưu hồ sơ và báo lỗi khi người dùng bỏ trống hoặc chỉ nhập khoảng trắng cho họ tên bác sĩ.
    if (!editName.trim()) {
      Alert.alert('Lỗi', 'Vui lòng nhập họ tên bác sĩ.');
      return;
    }
    executeSaveProfile();
  };

  // Đóng modal chỉnh sửa thông tin hồ sơ chuyên môn của bác sĩ.
  const handleCloseEditModal = () => {
    setEditModalVisible(false);
  };

  // Gửi yêu cầu đổi mật khẩu lên API, xóa sạch các ô nhập khi thành công hoặc hiện lỗi chi tiết.
  const executeSavePassword = async () => {
    // Bắt lỗi từ API đổi mật khẩu, trích xuất thông báo detail từ backend và luôn tắt spinner trong finally.
    try {
      setIsChangingPassword(true);
      await usersApi.changePassword({
        current_password: oldPassword,
        new_password: newPassword,
        confirm_new_password: confirmPassword,
      });

      setPasswordModalVisible(false);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      Alert.alert('Thành công 🎉', 'Đã thay đổi mật khẩu tài khoản Bác sĩ thành công.');
    } catch (err: any) {
      let errorMsg = 'Không thể thay đổi mật khẩu. Vui lòng kiểm tra lại mật khẩu hiện tại.';
      if (err?.response?.data?.detail) {
        const detail = err.response.data.detail;
        if (typeof detail === 'string') {
          errorMsg = detail;
        } else if (Array.isArray(detail) && detail[0]?.msg) {
          errorMsg = String(detail[0].msg).replace(/^Value error,\s*/i, '');
        }
      } else if (err?.message) {
        errorMsg = err.message;
      }
      Alert.alert('Đổi mật khẩu thất bại', errorMsg);
    } finally {
      setIsChangingPassword(false);
    }
  };

  // Xác thực độ dài, độ mạnh và tính khớp của mật khẩu mới trước khi gửi yêu cầu đổi mật khẩu.
  const handleSavePassword = () => {
    // Ngăn gửi yêu cầu đổi mật khẩu và cảnh báo nếu bác sĩ chưa nhập mật khẩu hiện tại.
    if (!oldPassword.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập mật khẩu hiện tại.');
      return;
    }
    // Ngăn tiếp tục đổi mật khẩu và nhắc nhập mật khẩu mới khi trường này còn trống.
    if (!newPassword.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập mật khẩu mới.');
      return;
    }
    // Chặn mật khẩu mới ngắn hơn 8 hoặc dài quá 16 ký tự theo chính sách bảo mật tài khoản.
    if (newPassword.length < 8 || newPassword.length > 16) {
      Alert.alert('Mật khẩu không hợp lệ', 'Mật khẩu mới phải từ 8 đến 16 ký tự.');
      return;
    }
    const hasUpper = /[A-Z]/.test(newPassword);
    const hasLower = /[a-z]/.test(newPassword);
    const hasDigit = /[0-9]/.test(newPassword);
    const hasSpecial = /[^A-Za-z0-9]/.test(newPassword);
    // Bắt buộc mật khẩu mới có đủ chữ hoa, chữ thường, chữ số và ký tự đặc biệt trước khi lưu.
    if (!hasUpper || !hasLower || !hasDigit || !hasSpecial) {
      Alert.alert(
        'Mật khẩu chưa đủ mạnh',
        'Mật khẩu mới phải bao gồm đầy đủ: chữ hoa, chữ thường, chữ số và ký tự đặc biệt (!@#$%^&*...).'
      );
      return;
    }
    // Chặn gửi API khi mật khẩu xác nhận không trùng khớp với mật khẩu mới vừa nhập.
    if (newPassword !== confirmPassword) {
      Alert.alert('Mật khẩu không khớp', 'Mật khẩu xác nhận không trùng khớp với mật khẩu mới.');
      return;
    }
    // Chặn đặt lại mật khẩu mới trùng hệt mật khẩu cũ đang sử dụng trước khi gọi API.
    if (oldPassword === newPassword) {
      Alert.alert('Mật khẩu trùng lặp', 'Mật khẩu mới phải khác mật khẩu hiện tại.');
      return;
    }

    // Thực hiện lưu trực tiếp, không dùng Alert.alert lồng xác nhận (vốn bị nuốt callback trên Expo Web)
    executeSavePassword();
  };

  // Xóa trắng các trường mật khẩu đang nhập dở và đóng modal đổi mật khẩu bác sĩ.
  const handleClosePasswordModal = () => {
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordModalVisible(false);
  };

  // Đóng modal xác nhận, xóa phiên đăng nhập cùng token cục bộ rồi điều hướng về màn hình Login.
  const performLogout = async () => {
    // Bắt lỗi khi xóa trạng thái auth và khóa token trong AsyncStorage để vẫn tiếp tục điều hướng đăng xuất.
    try {
      setLogoutModalVisible(false);
      logout();
      await useAuthStore.persist?.clearStorage?.();
      await AsyncStorage.multiRemove([
        'auth-storage',
        'auth_token',
        'token',
        'user_role',
        'user_info',
      ]);
    } catch (e) {
      console.warn('Lỗi khi đăng xuất tài khoản Bác sĩ:', e);
    }

    // Bắt lỗi reset stack điều hướng về màn hình Login nhằm tránh văng ứng dụng nếu navigator chưa sẵn sàng.
    try {
      if (navigation?.getParent()) {
        navigation.getParent()?.reset({
          index: 0,
          routes: [{ name: 'Login' }],
        });
      } else if (navigation?.navigate) {
        navigation.navigate('Login');
      }
    } catch (err) {
      console.warn('Lỗi điều hướng sau đăng xuất:', err);
    }
  };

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
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>Hồ Sơ Bác Sĩ</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* PROFILE CARD */}
        <DoctorProfileCard
          info={docInfo}
          avatarUri={avatarUri}
          patientCount={patientCount}
          appointmentCount={appointmentCount}
          onPickImage={pickImage}
          onResetAvatar={handleResetAvatar}
          onViewAvatar={() => setIsViewingAvatar(true)}
          onEditProfile={handleOpenEditModal}
          onPressPatients={() => navigation.navigate('DoctorPatients')}
          onPressAppointments={() => navigation.navigate('DoctorAppointments')}
          onPressCertificate={() => setCertificateModalVisible(true)}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* TIỆN ÍCH LÂM SÀNG, BẢN QUYỀN & NÚT ĐĂNG XUẤT */}
        <DoctorProfileSettings
          isDarkMode={isDarkMode}
          toggleTheme={toggleTheme}
          onOpenPasswordModal={() => setPasswordModalVisible(true)}
          onOpenLogoutModal={() => setLogoutModalVisible(true)}
          colors={colors}
        />
      </ScrollView>

      {/* MODAL 1: CHỈNH SỬA THÔNG TIN */}
      <DoctorEditProfileModal
        visible={editModalVisible}
        editName={editName}
        editGender={editGender}
        editDegree={editDegree}
        editSpecialty={editSpecialty}
        editHospital={editHospital}
        editDepartment={editDepartment}
        editPhone={editPhone}
        editAvatarUri={editAvatarUri}
        onChangeName={setEditName}
        onChangeGender={setEditGender}
        onChangeDegree={setEditDegree}
        onChangeSpecialty={setEditSpecialty}
        onChangeHospital={setEditHospital}
        onChangeDepartment={setEditDepartment}
        onChangePhone={setEditPhone}
        onPickImage={pickImage}
        onClearAvatar={() => setEditAvatarUri(null)}
        onSave={handleSaveProfile}
        onClose={handleCloseEditModal}
        isDarkMode={isDarkMode}
        colors={colors}
        isSubmitting={isSavingProfile}
      />

      {/* MODAL 2: ĐỔI MẬT KHẨU */}
      <DoctorChangePasswordModal
        visible={passwordModalVisible}
        oldPassword={oldPassword}
        newPassword={newPassword}
        confirmPassword={confirmPassword}
        onChangeOldPassword={setOldPassword}
        onChangeNewPassword={setNewPassword}
        onChangeConfirmPassword={setConfirmPassword}
        onSave={handleSavePassword}
        onClose={handleClosePasswordModal}
        isDarkMode={isDarkMode}
        colors={colors}
        isSubmitting={isChangingPassword}
      />

      {/* MODAL 3: XÁC NHẬN ĐĂNG XUẤT */}
      <DoctorLogoutModal
        visible={logoutModalVisible}
        onConfirm={performLogout}
        onClose={() => setLogoutModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* MODAL 4: XEM AVATAR BÁC SĨ (CHẾ ĐỘ XEM, CÓ NÚT ĐỔI RIÊNG) */}
      <ViewAvatarModal
        visible={isViewingAvatar}
        avatarUri={avatarUri}
        displayName={docInfo.name || 'Bác sĩ'}
        isDarkMode={isDarkMode}
        onClose={() => setIsViewingAvatar(false)}
        onEditAvatar={pickImage}
      />

      {/* MODAL 5: CHI TIẾT CHỨNG CHỈ HÀNH NGHỀ */}
      <DoctorCertificateModal
        visible={certificateModalVisible}
        info={docInfo}
        onClose={() => setCertificateModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerTitle: { fontSize: 20, fontWeight: '800' },
  scrollContent: { padding: 16, paddingBottom: 120 },
});
