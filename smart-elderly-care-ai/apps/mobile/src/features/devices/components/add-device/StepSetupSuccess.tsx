/**
 * TỔNG QUAN FILE: StepSetupSuccess.tsx (apps/mobile/src/features/devices/components/add-device)
 * - Vai trò: Màn hình tổng kết khi ghép nối thiết bị thành công (hiển thị tên, loại, giao thức, vị trí/người đeo) kèm nút xem camera trực tiếp hoặc về danh sách/trang chủ.
 * - Ai gọi / Nơi sử dụng: Màn hình Thêm thiết bị (`AddDeviceScreen`) trong `apps/mobile`.
 * - Luồng dữ liệu: Chỉ render khi `currentStep === 'SETUP_SUCCESS'`, đọc thông tin tóm tắt từ `successInfo`.
 */
import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';
import { FlowStep, SetupSuccessInfo } from './types';

/** Props đầu vào cho màn hình hoàn tất ghép nối `StepSetupSuccess`. */
interface StepSetupSuccessProps {
  /** Bước hiện tại của luồng thêm thiết bị. */
  currentStep: FlowStep;
  /** StyleSheet dùng chung. */
  styles: any;
  /** Thông tin thiết bị vừa cấu hình thành công (tên, loại, giao thức, vị trí). */
  successInfo: SetupSuccessInfo;
  /** Callback điều hướng tới màn hình danh sách thiết bị. */
  onNavigateDevices: () => void;
  /** Callback quay về màn hình Trang chủ. */
  onNavigateHome: () => void;
  /** Callback tùy chọn mở ngay màn hình xem camera trực tiếp nếu thiết bị là camera. */
  onNavigateCamera?: () => void;
}

/**
 * Màn hình thông báo thêm thiết bị thành công kèm thông tin tóm tắt và các nút điều hướng tiếp theo.
 */
export const StepSetupSuccess: React.FC<StepSetupSuccessProps> = ({
  currentStep,
  styles,
  successInfo,
  onNavigateDevices,
  onNavigateHome,
  onNavigateCamera,
}) => {
  // Chỉ hiển thị màn hình thông báo thành công khi trạng thái luồng đạt bước SETUP_SUCCESS.
  if (currentStep !== 'SETUP_SUCCESS') return null;

  const isCamera = successInfo.icon === 'videocam' || successInfo.type.toLowerCase().includes('camera');

  return (
    <View style={styles.successContainer}>
      <View style={styles.successIconOuter}>
        <View style={styles.successIconInner}>
          <Ionicons name="checkmark" size={48} color="#FFF" />
        </View>
      </View>

      <LocalizedText style={styles.successTitle}>Cấu Hình Thành Công!</LocalizedText>
      <LocalizedText style={styles.successSubtitle}>
        Thiết bị đã được kết nối và tích hợp vào hệ sinh thái giám sát an sinh người cao tuổi.
      </LocalizedText>

      <View style={styles.successDetailCard}>
        <View style={styles.successHeaderRow}>
          <View style={[styles.successBadgeIcon, { backgroundColor: `${successInfo.color}20` }]}>
            <Ionicons name={successInfo.icon as any} size={24} color={successInfo.color} />
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <LocalizedText style={styles.successDeviceName}>{successInfo.name}</LocalizedText>
            <LocalizedText style={styles.successDeviceType}>{successInfo.type}</LocalizedText>
          </View>
        </View>

        <View style={styles.divider} />

        <View style={styles.successRow}>
          <LocalizedText style={styles.successLabel}>Kiểu kết nối:</LocalizedText>
          <LocalizedText style={styles.successValue}>{successInfo.protocol}</LocalizedText>
        </View>

        <View style={styles.successRow}>
          <LocalizedText style={styles.successLabel}>Chi tiết:</LocalizedText>
          <LocalizedText style={styles.successValue}>{successInfo.details}</LocalizedText>
        </View>

        <View style={styles.successRow}>
          <LocalizedText style={styles.successLabel}>Vị trí / Người đeo:</LocalizedText>
          <LocalizedText style={[styles.successValue, { color: '#059669', fontWeight: 'bold' }]}>
            {successInfo.location}
          </LocalizedText>
        </View>

        <View style={styles.successRow}>
          <LocalizedText style={styles.successLabel}>Trạng thái:</LocalizedText>
          <LocalizedText style={[styles.successValue, { color: '#10B981', fontWeight: 'bold' }]}>
            ● Trực tuyến & Hoạt động tốt
          </LocalizedText>
        </View>
      </View>

      {/* Hiển thị nút xem trực tiếp nếu thiết bị vừa thêm là camera */}
      {isCamera && onNavigateCamera && (
        <TouchableOpacity
          style={[styles.primaryActionButton, { backgroundColor: '#1D4ED8', marginBottom: 12 }]}
          onPress={onNavigateCamera}
          activeOpacity={0.85}
        >
          <Ionicons name="videocam" size={20} color="#FFF" />
          <LocalizedText style={styles.primaryActionButtonText}>
            Xem Camera Trực Tiếp Ngay
          </LocalizedText>
        </TouchableOpacity>
      )}

      <TouchableOpacity
        style={[styles.primaryActionButton, { backgroundColor: '#0284C7', marginBottom: 12 }]}
        onPress={onNavigateDevices}
        activeOpacity={0.85}
      >
        <Ionicons name="list" size={20} color="#FFF" />
        <LocalizedText style={styles.primaryActionButtonText}>
          Xem Danh Sách Thiết Bị
        </LocalizedText>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.primaryActionButton, { backgroundColor: '#F1F5F9' }]}
        onPress={onNavigateHome}
        activeOpacity={0.85}
      >
        <Ionicons name="home" size={20} color="#1E293B" />
        <LocalizedText style={[styles.primaryActionButtonText, { color: '#1E293B' }]}>
          Về Màn Hình Chính (Home)
        </LocalizedText>
      </TouchableOpacity>
    </View>
  );
};
