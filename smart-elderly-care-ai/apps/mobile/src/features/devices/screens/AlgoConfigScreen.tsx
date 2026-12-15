/**
 * TỔNG QUAN FILE: AlgoConfigScreen.tsx (apps/mobile/src/features/devices/screens/AlgoConfigScreen.tsx)
 * - Vai trò: Màn hình Cài đặt Tham số Thuật toán & Ngưỡng Cảnh báo Y tế (Nhịp tim min/max, SpO2 min, Nhiệt độ,
 *   Góc ngã và Thời gian bất động) đồng bộ trực tiếp với cấu hình của vòng đeo tay trên máy chủ.
 * - Nơi sử dụng: Điều hướng từ Cài đặt hoặc Chi tiết Thiết bị trong `apps/mobile`.
 * - Luồng dữ liệu: Lấy ngưỡng mới nhất từ `fetchThresholds(devId)` -> kiểm tra quyền & giới hạn an toàn lâm sàng
 *   (HR thấp 40..80, HR cao 90..160, SpO2 85..98%) -> gửi API `devicesApi.updateDeviceConfig`.
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { View, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator, Alert, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../theme/colors';
import { useVitalStore } from '../../../store/useVitalStore';
import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { useDeviceStore } from '../../../store/useDeviceStore';
import { usePatientStore } from '../../../store/usePatientStore';
import { devicesApi } from '../../../services/deviceService';
import { LocalizedAlert, LocalizedText, LocalizedTextInput } from '../../../i18n/LocalizedComponents';
import { formatCriticalHr } from '../../../utils/criticalHr';
import { handleHeaderBack } from '../../../navigation/navigationHelpers';
import { KeyboardSafeView } from '../../../components/KeyboardSafeView';


/**
 * Màn hình cấu hình ngưỡng cảnh báo nhịp tim, SpO2, thời gian bất động và tham số phát hiện ngã cho từng vòng tay.
 *
 * @param props Props điều hướng `navigation` và `route` (có thể truyền `deviceId` mục tiêu).
 * @returns Giao diện hiệu chuẩn tham số thuật toán và ngưỡng y tế.
 */
export default function AlgoConfigScreen({ navigation, route }: any) {
  const { isDarkMode } = useTheme();
  const { algoSettings, updateAlgoSettings, fetchThresholds, applyServerThresholds } = useVitalStore();
  const { userRole, role, permissions, fetchMyPermissions } = useAuthStore();
  const [checkingPerms, setCheckingPerms] = useState(true);

  const { iotDevices, activeDevice, fetchDevicesFromBackend } = useDeviceStore();
  const { patientsList, fetchPatientsList } = usePatientStore();

  // Tải quyền người dùng, danh sách thiết bị và danh sách người cao tuổi ngay khi màn hình cấu hình được mount.
  useEffect(() => {
    fetchMyPermissions().finally(() => setCheckingPerms(false));
    fetchDevicesFromBackend();
    fetchPatientsList();
  }, []);

  // Lọc danh sách vòng đeo tay thông minh từ kho thiết bị IoT của hộ gia đình
  const watchDevices = useMemo(
    () => (iotDevices || []).filter((d) => d.type === 'watch' || d.device_type === 'SMARTBAND'),
    [iotDevices]
  );
  const [selectedWatchId, setSelectedWatchId] = useState<string>(
    route?.params?.deviceId ? String(route.params.deviceId) : ''
  );

  // Tự động chọn vòng đeo tay đầu tiên làm mặc định khi danh sách thay đổi hoặc ID đang chọn không hợp lệ.
  useEffect(() => {
    if (watchDevices.length > 0 && !watchDevices.some((w) => String(w.id) === selectedWatchId)) {
      setSelectedWatchId(String(watchDevices[0].id));
    }
  }, [watchDevices, selectedWatchId]);

  // Xác định thiết bị vòng đeo tay đang được chọn để hiển thị và lưu ngưỡng AI
  const selectedWatch = useMemo(
    () => watchDevices.find((w) => String(w.id) === selectedWatchId) || watchDevices[0] || null,
    [watchDevices, selectedWatchId]
  );

  /**
   * Lấy tên hiển thị của người cao tuổi đang đeo vòng tay (ưu tiên `wearer_name`, sau đó tra theo `elderly_id`).
   *
   * @param w Object thiết bị vòng đeo tay.
   * @returns Tên người đeo hoặc tên thiết bị mặc định.
   */
  const getWearerLabel = (w: any) => {
    if (w?.wearer_name) return w.wearer_name;
    if (w?.elderly_id) {
      const p = (patientsList || []).find((pt: any) => String(pt.id) === String(w.elderly_id));
      if (p?.name || p?.full_name) return p.name || p.full_name;
    }
    return w?.name || 'Vòng đeo tay';
  };

  const isOwnerOrAdmin =
    userRole === 'admin' ||
    role === 'admin' ||
    userRole === 'owner' ||
    role === 'owner' ||
    Boolean(permissions?.is_owner) ||
    permissions?.role_in_house === 'OWNER';
  const canManageDevices = isOwnerOrAdmin || Boolean(permissions?.can_manage_devices);
  const [isEditing, setIsEditing] = useState(false);
  const canEditNow = canManageDevices && isEditing;

  const [maxHR, setMaxHR] = useState(algoSettings.maxHeartRate.toString());
  const [minHR, setMinHR] = useState(algoSettings.minHeartRate.toString());
  const [marginHigh, setMarginHigh] = useState(algoSettings.criticalMarginHigh.toString());
  const [marginLow, setMarginLow] = useState(algoSettings.criticalMarginLow.toString());
  const [minSpO2, setMinSpO2] = useState(algoSettings.minSpO2.toString());
  const [maxTemp, setMaxTemp] = useState(algoSettings.maxTemp.toString());
  const [fallAngle, setFallAngle] = useState(algoSettings.fallAngle.toString());
  const [immobilitySec, setImmobilitySec] = useState(algoSettings.immobilitySec.toString());

  // Lấy ngưỡng mới nhất từ server cho đồng hồ đang chọn – khi mở / quay lại màn hình hoặc đổi người cao tuổi.
  // Thông báo DEVICE_CONFIG_UPDATED được xử lý tập trung ở websocket.ts / fcm.ts (refetch vào store).
  const thresholdDevId = selectedWatch ? String(selectedWatch.id || selectedWatch.deviceId) : null;
  useFocusEffect(
    useCallback(() => {
      if (thresholdDevId) fetchThresholds(thresholdDevId);
    }, [thresholdDevId, fetchThresholds])
  );

  // Đồng bộ ô nhập với ngưỡng trong store khi không đang chỉnh sửa
  useEffect(() => {
    if (isEditing) return;
    setMaxHR(algoSettings.maxHeartRate.toString());
    setMinHR(algoSettings.minHeartRate.toString());
    setMarginHigh(algoSettings.criticalMarginHigh.toString());
    setMarginLow(algoSettings.criticalMarginLow.toString());
    setMinSpO2(algoSettings.minSpO2.toString());
    setImmobilitySec(algoSettings.immobilitySec.toString());
  }, [algoSettings, isEditing]);

  /**
   * Kiểm tra quyền Chủ hộ/quản trị và giới hạn an toàn y tế rồi lưu cấu hình mới vào store và đồng bộ lên backend.
   */
  const handleSave = async () => {
    // Chặn lưu thay đổi khi tài khoản thành viên chưa được chủ hộ cấp quyền cấu hình thiết bị và thuật toán AI.
    if (!canManageDevices) {
      LocalizedAlert.alert(
        'Không có quyền thay đổi',
        'Tài khoản Thành viên của bạn chưa được Chủ hộ cấp quyền "Cấu hình thiết bị & Tham số thuật toán AI". Vui lòng liên hệ Chủ hộ để được cấp quyền.'
      );
      return;
    }
    const newMaxHR = Number(maxHR) || 120;
    const newMinHR = Number(minHR) || 50;
    const newMarginHigh = Number(marginHigh);
    const newMarginLow = Number(marginLow);
    const newMinSpO2 = Number(minSpO2) || 90;
    const newMaxTemp = Number(maxTemp) || 37.8;
    const newFallAngle = Number(fallAngle) || 60;
    const newImmobilitySec = Number(immobilitySec) || 30;

    // Chặn lưu nếu ngưỡng nhịp tim tối thiểu nằm ngoài khoảng an toàn 40 đến 80 bpm.
    if (newMinHR < 40 || newMinHR > 80) {
      LocalizedAlert.alert('Ngưỡng không hợp lệ', 'Nhịp tim tối thiểu phải nằm trong khoảng 40 - 80 bpm.');
      return;
    }
    // Chặn lưu nếu nhịp tim tối đa ngoài khoảng 90 đến 160 bpm hoặc không lớn hơn ngưỡng tối thiểu.
    if (newMaxHR < 90 || newMaxHR > 160 || newMinHR >= newMaxHR) {
      LocalizedAlert.alert('Ngưỡng không hợp lệ', 'Nhịp tim tối đa phải nằm trong khoảng 90 - 160 bpm và lớn hơn nhịp tim tối thiểu.');
      return;
    }
    if ([newMarginHigh, newMarginLow].some((m) => !Number.isInteger(m) || m < 5 || m > 40)) {
      LocalizedAlert.alert('Ngưỡng không hợp lệ', 'Khoảng cách tới mức khẩn cấp phải là số nguyên từ 5 đến 40 bpm.');
      return;
    }
    // Chặn lưu nếu ngưỡng SpO2 tối thiểu nằm ngoài khoảng hợp lệ 85% đến 98%.
    if (newMinSpO2 < 85 || newMinSpO2 > 98) {
      LocalizedAlert.alert('Ngưỡng không hợp lệ', 'Ngưỡng SpO₂ tối thiểu phải nằm trong khoảng 85% - 98%.');
      return;
    }

    updateAlgoSettings({
      maxHeartRate: newMaxHR,
      minHeartRate: newMinHR,
      criticalMarginHigh: newMarginHigh,
      criticalMarginLow: newMarginLow,
      minSpO2: newMinSpO2,
      maxTemp: newMaxTemp,
      fallAngle: newFallAngle,
      immobilitySec: newImmobilitySec,
    });

    // Gửi ngưỡng nhịp tim, SpO2 và thời gian bất động lên API cấu hình thiết bị và xử lý lỗi validation.
    try {
      const targetDev = selectedWatch || watchDevices[0] || iotDevices[0];
      const devId = targetDev?.deviceId || targetDev?.id || activeDevice?.id;
      if (devId) {
        const res = await devicesApi.updateDeviceConfig(devId, {
          hr_threshold_high: newMaxHR,
          hr_threshold_low: newMinHR,
          hr_critical_margin_high: newMarginHigh,
          hr_critical_margin_low: newMarginLow,
          spo2_threshold_low: newMinSpO2,
          immobility_seconds: newImmobilitySec,
        });
        // Dùng giá trị server đã lưu làm nguồn chuẩn
        applyServerThresholds(res.data);
        await fetchDevicesFromBackend();
      }
    } catch (e: any) {
      // Bắt mã lỗi HTTP 422 từ server để hiển thị chi tiết ngưỡng không hợp lệ và dừng luồng lưu thành công.
      if (e?.response?.status === 422) {
        const detail = e.response.data?.detail;
        LocalizedAlert.alert('Ngưỡng không hợp lệ', typeof detail === 'string' ? detail : 'Giá trị thấp phải nhỏ hơn giá trị cao.');
        return;
      }
      console.warn('Sync device config fallback:', e);
    }

    setIsEditing(false);
    const title = 'Cập nhật ngưỡng thành công';
    const msg = 'Đã lưu và đồng bộ các ngưỡng an toàn y tế và thuật toán cảnh báo xuống AI Edge Hub.';
    // Phân nhánh dùng window.alert trên web hoặc Alert.alert trên mobile để báo lưu ngưỡng thành công và quay lại.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.alert(`${title}\n${msg}`);
      navigation.goBack();
    } else {
      Alert.alert(title, msg, [
        { text: 'Đồng ý', onPress: () => navigation.goBack() }
      ]);
    }
  };

  return (
    <SafeAreaView style={[styles.safeArea, isDarkMode && { backgroundColor: '#0B0F19' }]} edges={['top']}>
      <View style={[styles.topHeader, isDarkMode && { backgroundColor: '#0B0F19', borderBottomColor: '#334155' }]}>
        <TouchableOpacity
          style={[
            styles.backBtn,
            isDarkMode && { backgroundColor: '#1E293B', borderRadius: 18, borderWidth: 1, borderColor: '#334155' },
          ]}
          onPress={() => handleHeaderBack(navigation, route, 'Home', true)}
        >
          <Ionicons name="chevron-back" size={24} color={isDarkMode ? '#F8FAFC' : Colors.textPrimary} />
        </TouchableOpacity>
        <LocalizedText style={[styles.headerTitle, isDarkMode && { color: '#F8FAFC' }]}>Cài Đặt Thuật Toán </LocalizedText>
        {canManageDevices && (
          <TouchableOpacity
            style={[
              styles.editBtn,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 },
            ]}
            onPress={() => {
              if (isEditing) {
                setMaxHR(algoSettings.maxHeartRate.toString());
                setMinHR(algoSettings.minHeartRate.toString());
                setMarginHigh(algoSettings.criticalMarginHigh.toString());
                setMarginLow(algoSettings.criticalMarginLow.toString());
                setMinSpO2(algoSettings.minSpO2.toString());
                setMaxTemp(algoSettings.maxTemp.toString());
                setFallAngle(algoSettings.fallAngle.toString());
                setImmobilitySec(algoSettings.immobilitySec.toString());
                setIsEditing(false);
              } else {
                setIsEditing(true);
              }
            }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons
              name={isEditing ? 'close' : 'create-outline'}
              size={20}
              color={isEditing ? (isDarkMode ? '#94A3B8' : '#64748B') : Colors.primary}
            />
          </TouchableOpacity>
        )}
      </View>

      <KeyboardSafeView mode="screen" iosVerticalOffset={88} style={{ flex: 1 }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scrollContent}
      >


        <LocalizedText style={[styles.introText, isDarkMode && { color: '#94A3B8' }]}>
          Tùy chỉnh ngưỡng kích hoạt báo động khẩn cấp để phù hợp với tình trạng sức khỏe cụ thể của người cao tuổi.
        </LocalizedText>

        {/* 1. Ngưỡng Té ngã */}
        <View style={[styles.groupCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
          <LocalizedText style={styles.groupTitle}>1. Thuật toán phát hiện ngã</LocalizedText>
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Góc nghiêng cột sống tối đa:</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={fallAngle}
                onChangeText={setFallAngle}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>độ (°)</LocalizedText>
            </View>
          </View>
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Thời gian nằm bất động:</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={immobilitySec}
                onChangeText={setImmobilitySec}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>giây</LocalizedText>
            </View>
          </View>
        </View>

        {/* 2. Ngưỡng Sức khoẻ Vòng BLE (riêng từng người cao tuổi) */}
        <View style={[styles.groupCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
          <LocalizedText style={styles.groupTitle}>2. Thuật toán sức khoẻ vòng đeo tay</LocalizedText>
          {watchDevices.length > 0 ? (
            <View style={{ marginBottom: 10 }}>
              <LocalizedText style={[styles.watchSelectorHint, isDarkMode && { color: '#94A3B8' }]}>
                Chọn người cao tuổi / vòng đeo tay để cấu hình ngưỡng riêng:
              </LocalizedText>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
                {watchDevices.map((w) => {
                  const isSel = String(w.id) === String(selectedWatch?.id);
                  const wearer = getWearerLabel(w);
                  return (
                    <TouchableOpacity
                      key={String(w.id)}
                      onPress={() => setSelectedWatchId(String(w.id))}
                      activeOpacity={0.75}
                      style={[
                        styles.watchPill,
                        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                        isSel && styles.watchPillActive,
                      ]}
                    >
                      <Ionicons name="watch-outline" size={14} color={isSel ? '#FFF' : (isDarkMode ? '#94A3B8' : '#475569')} />
                      <LocalizedText style={[styles.watchPillText, isDarkMode && { color: '#E2E8F0' }, isSel && { color: '#FFF' }]} numberOfLines={1}>
                        {wearer}
                      </LocalizedText>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          ) : (
            <LocalizedText style={[styles.watchSubNote, { marginBottom: 8 }, isDarkMode && { color: '#94A3B8' }]}>
              Chưa có vòng đeo tay nào trong nhà.
            </LocalizedText>
          )}
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Nhịp tim tối đa (Cảnh báo cao):</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={maxHR}
                onChangeText={setMaxHR}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>bpm</LocalizedText>
            </View>
          </View>
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Nhịp tim tối thiểu (Cảnh báo thấp):</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={minHR}
                onChangeText={setMinHR}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>bpm</LocalizedText>
            </View>
          </View>
          {[
            { label: 'Khẩn cấp khi cao hơn mức tối đa:', sign: '+', value: marginHigh, onChange: setMarginHigh },
            { label: 'Khẩn cấp khi thấp hơn mức tối thiểu:', sign: '−', value: marginLow, onChange: setMarginLow },
          ].map((m) => (
            <View key={m.sign} style={styles.inputRow}>
              <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>{m.label}</LocalizedText>
              <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>{m.sign}</LocalizedText>
                <LocalizedTextInput
                  style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                  keyboardType="numeric"
                  value={m.value}
                  onChangeText={m.onChange}
                  editable={canEditNow}
                  accessibilityLabel={m.label}
                />
                <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>bpm</LocalizedText>
              </View>
            </View>
          ))}
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, { fontWeight: '700', color: '#DC2626' }]}>Mức nhịp tim báo khẩn cấp:</LocalizedText>
            <LocalizedText style={{ fontWeight: '700', color: '#DC2626' }}>{formatCriticalHr(minHR, maxHR, marginLow, marginHigh)}</LocalizedText>
          </View>
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Nồng độ oxy SpO₂ tối thiểu:</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={minSpO2}
                onChangeText={setMinSpO2}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>%</LocalizedText>
            </View>
          </View>
        </View>

        {/* 3. Ngưỡng Cảm biến nhiệt AMG8833 */}
        <View style={[styles.groupCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
          <LocalizedText style={styles.groupTitle}>3. Thuật toán nhiệt độ trán</LocalizedText>
          <View style={styles.inputRow}>
            <LocalizedText style={[styles.inputLabel, isDarkMode && { color: '#F8FAFC' }]}>Ngưỡng sốt cao bất thường:</LocalizedText>
            <View style={[styles.inputBoxWrap, !canEditNow && styles.inputBoxDisabled, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <LocalizedTextInput
                style={[styles.inputVal, !canEditNow && { opacity: 0.6 }, isDarkMode && { color: '#F8FAFC' }]}
                keyboardType="numeric"
                value={maxTemp}
                onChangeText={setMaxTemp}
                editable={canEditNow}
              />
              <LocalizedText style={[styles.inputUnit, isDarkMode && { color: '#94A3B8' }]}>°C</LocalizedText>
            </View>
          </View>
        </View>

        {/* Nút lưu cấu hình thuật toán (chỉ hiển thị khi đã bấm biểu tượng chỉnh sửa) */}
        {canEditNow && (
          <TouchableOpacity
            style={styles.saveBtn}
            onPress={handleSave}
            activeOpacity={0.85}
          >
            <LocalizedText style={styles.saveBtnText}>
              Lưu cấu hình thuật toán
            </LocalizedText>
          </TouchableOpacity>
        )}
      </ScrollView>
      </KeyboardSafeView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  topHeader: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  backBtn: {
    position: 'absolute',
    left: 10,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBtn: {
    position: 'absolute',
    right: 12,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FFF7ED',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 36,
  },
  introText: {
    fontSize: 13,
    color: Colors.textSecondary,
    marginBottom: 16,
    lineHeight: 20,
  },
  groupCard: {
    backgroundColor: Colors.surface,
    borderRadius: 18,
    padding: 16,
    marginBottom: 14,
    ...Shadows.card,
  },
  groupTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.primary,
    marginBottom: 12,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 12,
  },
  inputLabel: {
    fontSize: 14,
    color: Colors.textPrimary,
    fontWeight: '600',
    flex: 1,
    lineHeight: 20,
  },
  inputBoxWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  inputVal: {
    width: 52,
    paddingVertical: 6,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  inputUnit: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginLeft: 2,
  },
  saveBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    marginTop: 10,
    ...Shadows.card,
  },
  saveBtnDisabled: {
    backgroundColor: '#94A3B8',
  },
  saveBtnText: {
    color: '#FFF',
    fontSize: 17,
    fontWeight: '800',
  },
  lockBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#F87171',
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
  },
  lockBannerTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#991B1B',
    marginBottom: 2,
  },
  lockBannerDesc: {
    fontSize: 12,
    color: '#7F1D1D',
    lineHeight: 16,
  },
  inputBoxDisabled: {
    backgroundColor: '#E2E8F0',
    borderColor: '#CBD5E1',
  },
  watchSelectorHint: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginBottom: 6,
  },
  watchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  watchPillActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  watchPillText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: Colors.textPrimary,
    maxWidth: 180,
  },
  watchSubNote: {
    fontSize: 11.5,
    color: Colors.textSecondary,
    marginTop: 4,
    fontStyle: 'italic',
  },
});
