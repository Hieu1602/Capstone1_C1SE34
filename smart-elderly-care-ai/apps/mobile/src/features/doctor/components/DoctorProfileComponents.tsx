/**
 * TỔNG QUAN FILE:
 * Tập hợp các component giao diện cho màn hình Hồ Sơ Bác Sĩ (`DoctorCertificateModal`,
 * `DoctorProfileCard` và các modal chỉnh sửa/cài đặt tái xuất từ thư mục con `profile/`).
 */
// DoctorProfileComponents.tsx
// Tập hợp các component cho màn hình Hồ Sơ Bác Sĩ (Profile & Settings)

import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image, TextInput, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DoctorProfileInfo } from './types';
import { getDoctorInitial } from '../utils/text';
import { doctorProfileStyles as styles, maskPhone, ThemeProps } from './profile/doctorProfile.styles';
import { DialogShell, FormShell } from './profile/DoctorProfileShells';

export { DoctorProfileSettings } from './profile/DoctorProfileSettings';
export type { DoctorProfileSettingsProps } from './profile/DoctorProfileSettings';
export { DoctorEditProfileModal } from './profile/DoctorEditProfileModal';
export type { DoctorEditProfileModalProps } from './profile/DoctorEditProfileModal';

// =============================================================
// 0. MODAL CHI TIẾT CHỨNG CHỈ HÀNH NGHỀ (CCHN)
// =============================================================
export const DoctorCertificateModal: React.FC<
  ThemeProps & {
    visible: boolean;
    info: DoctorProfileInfo;
    onClose: () => void;
  }
> = ({ visible, info, onClose, isDarkMode, colors }) => {
  const certRows = [
    { label: 'Số CCHN', value: info.cchn_number || '028491/BYT-CCHN', isBadge: true },
    { label: 'Cơ quan cấp', value: 'Bộ Y tế' },
    { label: 'Chuyên khoa', value: info.specialty || 'Y học Gia đình & Lão khoa' },
    { label: 'Trạng thái', value: 'Đã xác minh & Đang hoạt động', isVerified: true },
    { label: 'Ngày cấp', value: '15/06/2020' },
    { label: 'Nơi công tác', value: info.department || 'Khoa Chăm sóc Người cao tuổi' },
  ];

  return (
    <DialogShell
      visible={visible}
      onClose={onClose}
      icon="ribbon"
      iconBg="#059669"
      title="Chứng chỉ hành nghề khám bệnh, chữa bệnh"
      isDarkMode={isDarkMode}
      colors={colors}
    >
      <View style={{ width: '100%', gap: 10, marginTop: 4, marginBottom: 18 }}>
        {certRows.map((row) => (
          <View
            key={row.label}
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingVertical: 8,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0',
              gap: 12,
            }}
          >
            <Text style={{ fontSize: 13, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B' }}>
              {row.label}:
            </Text>
            {row.isBadge ? (
              <View style={{ backgroundColor: isDarkMode ? '#1E3A8A44' : '#EFF6FF', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#2563EB' }}>{row.value}</Text>
              </View>
            ) : row.isVerified ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: isDarkMode ? '#064E3B44' : '#ECFDF5', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Ionicons name="checkmark-circle" size={14} color="#059669" />
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#059669' }}>{row.value}</Text>
              </View>
            ) : (
              <Text style={{ flex: 1, textAlign: 'right', fontSize: 13.5, fontWeight: '700', color: colors.textPrimary }}>
                {row.value}
              </Text>
            )}
          </View>
        ))}
      </View>

      <TouchableOpacity
        style={[
          styles.btnSave,
          { width: '100%', backgroundColor: '#2563EB', flex: 0 },
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : undefined,
        ]}
        activeOpacity={0.85}
        onPress={onClose}
      >
        <Text style={styles.btnWhite13}>Đóng</Text>
      </TouchableOpacity>
    </DialogShell>
  );
};

// =============================================================
// 1. CARD HỒ SƠ & THỐNG KÊ BÁC SĨ (PROFILE CARD)
// =============================================================
export interface DoctorProfileCardProps extends ThemeProps {
  info: DoctorProfileInfo;
  avatarUri: string | null;
  patientCount: number;
  appointmentCount: number;
  onPickImage: () => void;
  onViewAvatar?: () => void;
  onResetAvatar?: () => void;
  onEditProfile: () => void;
  onPressPatients?: () => void;
  onPressAppointments?: () => void;
  onPressCertificate?: () => void;
}

// Thẻ hồ sơ bác sĩ hiển thị ảnh đại diện, chuyên môn và thống kê công việc.
export const DoctorProfileCard: React.FC<DoctorProfileCardProps> = ({
  info, avatarUri, patientCount, appointmentCount, onPickImage, onViewAvatar, onResetAvatar, onEditProfile,
  onPressPatients, onPressAppointments, onPressCertificate, isDarkMode, colors,
}) => {
  const doctorInitial = getDoctorInitial(info.name);
  const cardSurface = { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' };
  const mutedText = isDarkMode ? '#94A3B8' : '#64748B';
  const blueBadgeStyle = { backgroundColor: isDarkMode ? '#1E3A8A33' : '#EFF6FF', borderColor: isDarkMode ? '#1E3A8A' : '#BFDBFE', borderWidth: 1 };

  const stats = [
    {
      icon: 'people' as const,
      bg: isDarkMode ? '#1E3A8A33' : '#EFF6FF',
      color: '#2563EB',
      valColor: isDarkMode ? '#60A5FA' : '#1D4ED8',
      heading: 'Bệnh nhân',
      value: patientCount,
      sub: 'Đang theo dõi',
      onPress: onPressPatients,
    },
    {
      icon: 'calendar' as const,
      bg: isDarkMode ? '#2E106533' : '#F5F3FF',
      color: '#7C3AED',
      valColor: isDarkMode ? '#C084FC' : '#6D28D9',
      heading: 'Ca khám',
      value: appointmentCount,
      sub: 'Đã phụ trách',
      onPress: onPressAppointments,
    },
    {
      icon: 'ribbon' as const,
      bg: isDarkMode ? '#064E3B33' : '#ECFDF5',
      color: '#059669',
      valColor: isDarkMode ? '#34D399' : '#047857',
      heading: 'Chứng chỉ',
      value: 'Đã cấp',
      sub: '10+ năm KN',
      onPress: onPressCertificate,
    },
  ];

  const licenseRows = [
    { label: 'Số CCHN:', badge: info.cchn_number || '028491/BYT-CCHN' },
    { label: 'Giới tính:', val: info.gender || 'Nam', color: colors.textPrimary },
    { label: 'Khoa / Phòng:', val: info.department || 'Khoa Chăm sóc Người cao tuổi', color: colors.textPrimary },
    { label: 'SĐT liên hệ trực:', val: maskPhone(info.phone), color: '#2563EB', bold: true },
  ];

  return (
    <View style={{ marginBottom: 16 }}>
      <View style={[styles.heroCard, cardSurface]}>
        <View style={styles.heroTopRow}>
          <View style={{ alignItems: 'center' }}>
            <View style={styles.heroAvatarContainer}>
              <TouchableOpacity style={styles.heroAvatarBox} activeOpacity={0.88} onPress={onViewAvatar || onPickImage}>
                {avatarUri ? (
                  <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
                ) : (
                  <Text style={styles.heroAvatarLetter}>{doctorInitial}</Text>
                )}
              </TouchableOpacity>
              <View style={styles.heroOnlineBadge} pointerEvents="none" />
              <TouchableOpacity
                style={[styles.heroCameraBadge, { backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#CBD5E1' }]}
                activeOpacity={0.8}
                onPress={onPickImage}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="camera" size={12} color="#2563EB" />
              </TouchableOpacity>
            </View>
            {Boolean(avatarUri) && Boolean(onResetAvatar) && (
              <TouchableOpacity onPress={onResetAvatar} style={{ marginTop: 6 }} hitSlop={{ top: 6, bottom: 6, left: 10, right: 10 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: '#EF4444' }}>Xóa ảnh</Text>
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.heroInfoCol}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 5 }}>
              <View style={[styles.verifiedBadge, { backgroundColor: isDarkMode ? '#064E3B44' : '#ECFDF5', borderColor: isDarkMode ? '#059669' : '#A7F3D0' }]}>
                <Ionicons name="shield-checkmark" size={12} color="#059669" style={{ marginRight: 4 }} />
                <Text style={styles.verifiedBadgeText}>Đã xác minh CCHN</Text>
              </View>
              <View style={[styles.verifiedBadge, { backgroundColor: isDarkMode ? '#1E3A8A44' : '#EFF6FF', borderColor: isDarkMode ? '#2563EB' : '#BFDBFE' }]}>
                <Ionicons name="phone-portrait-outline" size={11} color="#2563EB" style={{ marginRight: 3 }} />
                <Text style={[styles.verifiedBadgeText, { color: '#2563EB' }]}>Web & App</Text>
              </View>
            </View>
            <Text style={[styles.heroDocName, { color: colors.textPrimary }]} numberOfLines={1}>{info.name || 'BS. Trần Văn Minh'}</Text>
            <Text style={[styles.heroDocDegree, { color: isDarkMode ? '#60A5FA' : '#2563EB' }]} numberOfLines={1}>{info.degree || 'Bác sĩ chuyên khoa Lão khoa'}</Text>
            <Text style={[styles.heroDocSpecialty, { color: mutedText }]} numberOfLines={1}>{info.specialty || 'Y học Gia đình & Chăm sóc Người cao tuổi'}</Text>
          </View>
        </View>

        <View style={styles.statsThreeColRow}>
          {stats.map((s) => (
            <TouchableOpacity
              key={s.heading}
              activeOpacity={0.78}
              onPress={s.onPress}
              disabled={!s.onPress}
              accessibilityRole="button"
              style={[
                styles.statCardThreeCol,
                { backgroundColor: isDarkMode ? '#0F172A' : s.bg, borderColor: isDarkMode ? '#334155' : 'transparent' },
                Platform.OS === 'web' && s.onPress ? ({ cursor: 'pointer' } as any) : undefined,
              ]}
            >
              <View style={[styles.statIconBoxSmall, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
                <Ionicons name={s.icon} size={15} color={s.color} />
              </View>
              <Text style={[styles.statCardValueSmall, { color: s.valColor }]}>{s.value}</Text>
              <Text style={[styles.statCardHeadingSmall, { color: mutedText }]}>{s.heading}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity
          style={[styles.heroEditButton, { backgroundColor: isDarkMode ? '#1E3A8A33' : '#EFF6FF', borderColor: isDarkMode ? '#2563EB55' : '#BFDBFE' }]}
          onPress={onEditProfile}
          activeOpacity={0.8}
        >
          <Ionicons name="create-outline" size={16} color="#2563EB" style={{ marginRight: 6 }} />
          <Text style={[styles.heroEditButtonText, { color: '#2563EB' }]}>Chỉnh sửa thông tin bác sĩ</Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.licenseCard, cardSurface]}>
        <View style={styles.licenseHeader}>
          <View style={[styles.rowCenter, { gap: 8 }]}>
            <View style={[styles.ribbonIconCircle, { backgroundColor: isDarkMode ? '#1E3A8A33' : '#EFF6FF' }]}>
              <Ionicons name="ribbon-outline" size={16} color="#2563EB" />
            </View>
            <Text style={[styles.licenseSectionTitle, { color: colors.textPrimary }]}>THÔNG TIN HÀNH NGHỀ & PHÁP LÝ</Text>
          </View>
          <View style={[styles.verifiedTag, blueBadgeStyle]}>
            <Text style={styles.verifiedTagText}>BỘ Y TẾ CẤP</Text>
          </View>
        </View>

        <View style={{ gap: 12 }}>
          {licenseRows.map((r) => (
            <View key={r.label} style={styles.licenseRow}>
              <Text style={[styles.licenseLabel, { color: mutedText }]}>{r.label}</Text>
              {r.badge ? (
                <View style={[styles.verifiedTag, blueBadgeStyle]}>
                  <Text style={styles.cchnBadgeText}>{r.badge}</Text>
                </View>
              ) : (
                <Text style={[styles.licenseValue, { color: r.color }, r.bold && { fontWeight: '700' }]}>{r.val}</Text>
              )}
            </View>
          ))}
        </View>
      </View>
    </View>
  );
};

// =============================================================
// 4. MODAL ĐỔI MẬT KHẨU BÁC SĨ
// =============================================================
export interface DoctorChangePasswordModalProps extends ThemeProps {
  visible: boolean;
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
  onChangeOldPassword: (val: string) => void;
  onChangeNewPassword: (val: string) => void;
  onChangeConfirmPassword: (val: string) => void;
  onSave: () => void;
  onClose: () => void;
  isSubmitting?: boolean;
}

// Modal đổi mật khẩu bác sĩ kèm kiểm tra quy tắc độ mạnh và xác nhận khớp.
export const DoctorChangePasswordModal: React.FC<DoctorChangePasswordModalProps> = ({
  visible, oldPassword, newPassword, confirmPassword, onChangeOldPassword, onChangeNewPassword,
  onChangeConfirmPassword, onSave, onClose, isDarkMode, colors, isSubmitting = false,
}) => {
  const [show, setShow] = useState({ old: false, new: false, confirm: false });
  const isMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const inputBg = isDarkMode ? '#0F172A' : '#F8FAFC';

  const rules = [
    { valid: newPassword.length >= 8 && newPassword.length <= 16, text: 'Độ dài 8 - 16 ký tự' },
    { valid: /[A-Z]/.test(newPassword) && /[a-z]/.test(newPassword), text: 'Chữ hoa & chữ thường' },
    { valid: /[0-9]/.test(newPassword) && /[^A-Za-z0-9]/.test(newPassword), text: 'Có số & ký tự đặc biệt (!@#$)' },
  ];

  // Render ô nhập mật khẩu tái sử dụng với nhãn, màu viền lỗi và trạng thái ẩn hiện tùy chỉnh.
  const renderPwdField = (
    key: 'old' | 'new' | 'confirm', label: string, val: string,
    onChange: (v: string) => void, placeholder: string, borderColor = colors.border, marginTop = 0,
  ) => (
    <View style={marginTop ? { marginTop } : undefined}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={[styles.passwordInputWrap, { borderColor, backgroundColor: inputBg }]}>
        <TextInput
          style={[styles.passwordInput, { color: colors.textPrimary }]}
          secureTextEntry={!show[key]}
          value={val}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor="#94A3B8"
          autoCapitalize="none"
        />
        <TouchableOpacity onPress={() => setShow((s) => ({ ...s, [key]: !s[key] }))} hitSlop={8}>
          <Ionicons name={show[key] ? 'eye-off-outline' : 'eye-outline'} size={19} color="#94A3B8" />
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <FormShell
      visible={visible} onClose={onClose} onSave={onSave} icon="key" iconColor="#2563EB"
      title="Đổi Mật Khẩu Bác Sĩ" saveLabel={isSubmitting ? 'Đang cập nhật...' : 'Cập Nhật Mật Khẩu'}
      saveBg="#2563EB" disabled={isSubmitting} isDarkMode={isDarkMode} colors={colors}
    >
      <View style={{ marginVertical: 10 }}>
        {renderPwdField('old', 'Mật khẩu hiện tại (*)', oldPassword, onChangeOldPassword, 'Nhập mật khẩu hiện tại (mặc định: 12345678)')}
        {renderPwdField('new', 'Mật khẩu mới (*)', newPassword, onChangeNewPassword, '8 - 16 ký tự (Hoa, thường, số, đặc biệt)', colors.border, 8)}

        {newPassword.length > 0 && (
          <View style={[styles.passwordRuleBox, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9' }]}>
            {rules.map((r) => (
              <View key={r.text} style={styles.ruleItem}>
                <Ionicons name={r.valid ? 'checkmark-circle' : 'ellipse-outline'} size={13} color={r.valid ? '#10B981' : '#94A3B8'} />
                <Text style={[styles.ruleText, { color: r.valid ? '#10B981' : '#64748B' }]}>{r.text}</Text>
              </View>
            ))}
          </View>
        )}

        {renderPwdField('confirm', 'Xác nhận mật khẩu mới (*)', confirmPassword, onChangeConfirmPassword, 'Nhập lại mật khẩu mới', confirmPassword.length > 0 ? (isMatch ? '#10B981' : '#EF4444') : colors.border, 8)}
        {confirmPassword.length > 0 && (
          <Text style={{ fontSize: 11, marginTop: 4, color: isMatch ? '#10B981' : '#EF4444', fontWeight: '600' }}>
            {isMatch ? '✓ Mật khẩu xác nhận khớp' : '✗ Mật khẩu xác nhận chưa khớp'}
          </Text>
        )}
      </View>
    </FormShell>
  );
};

// =============================================================
// 5. MODAL XÁC NHẬN ĐĂNG XUẤT
// =============================================================
export interface DoctorLogoutModalProps extends ThemeProps {
  visible: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

// Modal xác nhận đăng xuất khỏi tài khoản bác sĩ.
export const DoctorLogoutModal: React.FC<DoctorLogoutModalProps> = ({ visible, onConfirm, onClose, isDarkMode, colors }) => (
  <DialogShell visible={visible} onClose={onClose} center isDarkMode={isDarkMode} colors={colors}>
    <View style={styles.logoutIconBox}>
      <Ionicons name="log-out-outline" size={32} color="#DC2626" />
    </View>
    <Text style={[styles.logoutTitle, { color: colors.textPrimary }]}>Đăng xuất tài khoản Bác sĩ</Text>
    <Text style={[styles.logoutSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
      Bạn có chắc chắn muốn đăng xuất khỏi hệ thống? Mọi phiên làm việc và bảo mật hồ sơ bệnh án sẽ được kết thúc.
    </Text>
    <View style={{ flexDirection: 'row', gap: 12, width: '100%' }}>
      <TouchableOpacity style={[styles.btnCancel, { flex: 1, paddingVertical: 12, borderColor: isDarkMode ? '#334155' : '#E2E8F0' }]} onPress={onClose}>
        <Text style={{ fontSize: 14, fontWeight: '600', color: isDarkMode ? '#CBD5E1' : '#64748B' }}>Hủy bỏ</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.btnLogoutConfirm} onPress={onConfirm} activeOpacity={0.85}>
        <Ionicons name="log-out" size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
        <Text style={styles.btnPrimaryText}>Đăng xuất ngay</Text>
      </TouchableOpacity>
    </View>
  </DialogShell>
);
