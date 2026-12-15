/**
 * TỔNG QUAN FILE: DoctorEditProfileModal.tsx (apps/mobile/src/features/doctor/components/profile/DoctorEditProfileModal.tsx)
 * - Vai trò: Modal bottom-sheet cho phép Bác sĩ cập nhật hồ sơ cá nhân (ảnh đại diện, họ tên, giới tính, SĐT)
 *   và thông tin hành nghề chuyên môn (học vị, chuyên khoa, bệnh viện, khoa phòng công tác).
 * - Nơi sử dụng: Màn hình Hồ sơ Bác sĩ (`DoctorProfileScreen`) trên `apps/mobile`.
 * - Luồng dữ liệu: Nhận giá trị nháp và callbacks `onChange*` từ màn hình cha -> hỗ trợ chọn nhanh từ danh mục gợi ý hoặc nhập tay -> bấm `onSave`.
 */
import React, { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Image, Modal,
  ScrollView, TextInput, KeyboardAvoidingView, Platform, ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getDoctorInitial } from '../../utils/text';
import { ThemeProps } from './doctorProfile.styles';
import { KeyboardSafeView } from '../../../../components/KeyboardSafeView';

/** Props đầu vào cho modal chỉnh sửa hồ sơ bác sĩ DoctorEditProfileModal. */
export interface DoctorEditProfileModalProps extends ThemeProps {
  /** Bật/tắt hiển thị modal sửa hồ sơ. */
  visible: boolean;
  /** Họ tên bác sĩ đang chỉnh sửa. */
  editName: string;
  /** Giới tính (`Nam` / `Nữ`). */
  editGender: string;
  /** Học hàm / học vị (ví dụ: CKI, Thạc sĩ Y khoa). */
  editDegree: string;
  /** Chuyên khoa phụ trách (ví dụ: Y học Gia đình & Lão khoa). */
  editSpecialty: string;
  /** Tên bệnh viện hoặc cơ sở y tế công tác. */
  editHospital: string;
  /** Khoa / phòng công tác. */
  editDepartment: string;
  /** Số điện thoại liên hệ của bác sĩ. */
  editPhone: string;
  /** URI ảnh đại diện xem trước hiện tại (hoặc `null` nếu dùng chữ viết tắt). */
  editAvatarUri: string | null;
  /** Callback cập nhật họ tên. */
  onChangeName: (val: string) => void;
  /** Callback cập nhật giới tính. */
  onChangeGender: (val: string) => void;
  /** Callback cập nhật học vị. */
  onChangeDegree: (val: string) => void;
  /** Callback cập nhật chuyên khoa. */
  onChangeSpecialty: (val: string) => void;
  /** Callback cập nhật cơ sở y tế. */
  onChangeHospital: (val: string) => void;
  /** Callback cập nhật khoa/phòng công tác. */
  onChangeDepartment: (val: string) => void;
  /** Callback cập nhật số điện thoại. */
  onChangePhone: (val: string) => void;
  /** Callback mở thư viện ảnh chọn ảnh đại diện mới. */
  onPickImage: () => void;
  /** Callback xóa ảnh đại diện hiện tại (tùy chọn). */
  onClearAvatar?: () => void;
  /** Callback lưu thông tin hồ sơ bác sĩ lên máy chủ. */
  onSave: () => void;
  /** Callback đóng modal. */
  onClose: () => void;
  /** Cờ báo đang gửi API cập nhật hồ sơ. */
  isSubmitting?: boolean;
}

const GENDER_OPTIONS = [
  { value: 'Nam', label: 'Nam', icon: 'male' as const },
  { value: 'Nữ', label: 'Nữ', icon: 'female' as const },
];

/**
 * Modal chỉnh sửa thông tin cá nhân, trình độ chuyên môn, nơi công tác và ảnh đại diện cho Bác sĩ.
 *
 * @param props Các giá trị form chỉnh sửa, URI ảnh đại diện và callbacks lưu/hủy/chọn ảnh.
 * @returns Giao diện Modal trượt từ dưới lên để chỉnh sửa hồ sơ bác sĩ.
 */
export const DoctorEditProfileModal: React.FC<DoctorEditProfileModalProps> = ({
  visible, editName, editGender, editDegree, editSpecialty, editHospital, editDepartment, editPhone,
  editAvatarUri, onChangeName, onChangeGender, onChangeDegree, onChangeSpecialty, onChangeHospital,
  onChangeDepartment, onChangePhone, onPickImage, onClearAvatar, onSave, onClose, isDarkMode, colors,
  isSubmitting = false,
}) => {
  const docInitial = getDoctorInitial(editName);
  // State điều khiển bottom-sheet chọn danh mục chuyên môn và chế độ tự nhập tay
  const [activeSelectKey, setActiveSelectKey] = useState<'degree' | 'specialty' | 'hospital' | 'department' | null>(null);
  const [customSelectText, setCustomSelectText] = useState('');
  const [isCustomMode, setIsCustomMode] = useState(false);

  // Cấu hình 4 trường lựa chọn chuyên môn & nơi công tác kèm danh sách gợi ý sẵn
  const GROUP2_FIELDS = [
    {
      key: 'degree' as const,
      label: 'Học hàm, học vị',
      icon: 'school-outline' as const,
      val: editDegree,
      setVal: onChangeDegree,
      ph: 'Chọn học hàm, học vị',
      options: [
        'Bác sĩ đa khoa',
        'Bác sĩ chuyên khoa',
        'Bác sĩ chuyên khoa I (CKI)',
        'Bác sĩ chuyên khoa II (CKII)',
        'Thạc sĩ Y khoa',
        'Tiến sĩ Y khoa',
      ],
    },
    {
      key: 'specialty' as const,
      label: 'Chuyên khoa',
      icon: 'medkit-outline' as const,
      val: editSpecialty,
      setVal: onChangeSpecialty,
      ph: 'Chọn chuyên khoa',
      options: [
        'Y học Gia đình & Lão khoa',
        'Nội tổng quát',
        'Tim mạch',
        'Hô hấp',
        'Thần kinh',
        'Nội tiết - Đái tháo đường',
      ],
    },
    {
      key: 'hospital' as const,
      label: 'Bệnh viện / Cơ sở y tế',
      icon: 'business-outline' as const,
      val: editHospital,
      setVal: onChangeHospital,
      ph: 'Chọn bệnh viện / cơ sở y tế',
      options: [
        'Bệnh viện Gia đình SECA',
        'Bệnh viện Đa khoa Đà Nẵng',
        'Bệnh viện C Đà Nẵng',
        'Bệnh viện Hoàn Mỹ Đà Nẵng',
        'Phòng khám Bác sĩ Gia đình',
      ],
    },
    {
      key: 'department' as const,
      label: 'Khoa / Phòng công tác',
      icon: 'briefcase-outline' as const,
      val: editDepartment,
      setVal: onChangeDepartment,
      ph: 'Chọn khoa / phòng công tác',
      options: [
        'Khoa Chăm sóc Người cao tuổi',
        'Khoa Nội tổng hợp',
        'Khoa Khám bệnh',
        'Khoa Tim mạch - Lão học',
        'Phòng Quản lý Sức khỏe Từ xa',
      ],
    },
  ];
  const activeField = GROUP2_FIELDS.find((f) => f.key === activeSelectKey) || null;

  // Token style dùng chung cho nhãn và khung nhập liệu theo dark/light mode
  const fieldLabelStyle = { fontSize: 12, fontWeight: '600' as const, color: isDarkMode ? '#CBD5E1' : '#475569', marginBottom: 6 };
  const fieldBoxStyle = {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
  };
  const iconInputStyle = {
    ...fieldBoxStyle,
    paddingLeft: 38,
    paddingRight: 12,
    fontSize: 13,
    fontWeight: '500' as const,
    color: colors.textPrimary,
  };

  return (
    <Modal visible={visible} animationType="slide" transparent statusBarTranslucent onRequestClose={onClose}>
      <KeyboardSafeView mode="modal" style={localStyles.overlay}>
        <View style={[localStyles.sheet, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' }]}>
          <View style={[localStyles.dragHandle, { backgroundColor: isDarkMode ? '#475569' : '#CBD5E1' }]} />

          <View style={[localStyles.header, { borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={localStyles.headerIcon}>
                <Ionicons name="person-circle" size={22} color="#2563EB" />
              </View>
              <View>
                <Text style={{ fontSize: 16, fontWeight: '800', color: colors.textPrimary }}>Sửa Hồ Sơ Bác Sĩ</Text>
                <Text style={{ fontSize: 11, color: '#64748B' }}>Cập nhật định danh & hồ sơ y tế</Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={10} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={localStyles.scrollContent}>
            {/* 1. Khu Vực Ảnh Đại Diện */}
            <View style={[localStyles.avatarCard, { backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF', borderColor: isDarkMode ? '#334155' : '#DBEAFE' }]}>
              <View style={{ position: 'relative' }}>
                <View style={localStyles.avatarCircle}>
                  {editAvatarUri ? (
                    <Image source={{ uri: editAvatarUri }} style={{ width: '100%', height: '100%' }} />
                  ) : (
                    <Text style={{ fontSize: 28, fontWeight: '800', color: '#FFFFFF' }}>{docInitial}</Text>
                  )}
                </View>
                <TouchableOpacity onPress={onPickImage} activeOpacity={0.8} style={localStyles.cameraBtn}>
                  <Ionicons name="camera" size={14} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: colors.textPrimary }} numberOfLines={1}>
                    {editName || 'BS. Trần Văn Minh'}
                  </Text>
                  <View style={localStyles.cchnPill}>
                    <Ionicons name="checkmark-circle" size={11} color="#16A34A" />
                    <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#16A34A' }}>CCHN Đã xác thực</Text>
                  </View>
                </View>
                <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2, lineHeight: 15 }}>
                  Ảnh chân dung hiển thị trên hồ sơ bệnh nhân & cổng tư vấn
                </Text>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <TouchableOpacity
                    onPress={onPickImage}
                    activeOpacity={0.8}
                    style={[localStyles.avatarActionBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: '#BFDBFE' }]}
                  >
                    <Ionicons name="camera-outline" size={14} color="#2563EB" />
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#2563EB' }}>Tải ảnh mới</Text>
                  </TouchableOpacity>
                  {Boolean(editAvatarUri) && Boolean(onClearAvatar) && (
                    <TouchableOpacity
                      onPress={onClearAvatar}
                      activeOpacity={0.8}
                      style={[localStyles.avatarActionBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#FEF2F2', borderColor: '#FECACA', paddingHorizontal: 8, gap: 3 }]}
                    >
                      <Ionicons name="trash-outline" size={13} color="#DC2626" />
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#DC2626' }}>Xóa ảnh</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            </View>

            {/* 2. Nhóm 1 — Thông tin Định danh & Liên hệ */}
            <View style={{ marginBottom: 18 }}>
              <View style={localStyles.groupHeader}>
                <View style={[localStyles.groupDot, { backgroundColor: '#2563EB' }]} />
                <Text style={localStyles.groupTitle}>Nhóm 1 — Thông tin Định danh & Liên hệ</Text>
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={fieldLabelStyle}>
                  Họ và tên Bác sĩ <Text style={{ color: '#EF4444' }}>(*)</Text>
                </Text>
                <View style={{ position: 'relative', justifyContent: 'center' }}>
                  <View style={localStyles.leftIcon}><Ionicons name="person-outline" size={18} color="#94A3B8" /></View>
                  <TextInput style={iconInputStyle} value={editName} onChangeText={onChangeName} placeholder="Nhập họ và tên bác sĩ" placeholderTextColor="#94A3B8" />
                </View>
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={fieldLabelStyle}>Giới tính</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {GENDER_OPTIONS.map((g) => {
                    const isSelected = (editGender || 'Nam') === g.value;
                    return (
                      <TouchableOpacity
                        key={g.value}
                        onPress={() => onChangeGender(g.value)}
                        activeOpacity={0.8}
                        style={[
                          localStyles.genderCard,
                          {
                            borderWidth: isSelected ? 2 : 1,
                            borderColor: isSelected ? '#2563EB' : colors.border,
                            backgroundColor: isSelected ? (isDarkMode ? '#1E3A8A33' : '#EFF6FF') : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                          },
                        ]}
                      >
                        <Ionicons name={g.icon} size={15} color={isSelected ? '#2563EB' : '#94A3B8'} style={{ marginRight: 4 }} />
                        <Text style={{ fontSize: 13, fontWeight: isSelected ? '700' : '500', color: isSelected ? '#2563EB' : colors.textPrimary }}>{g.label}</Text>
                        {isSelected && (
                          <View style={{ position: 'absolute', right: 6 }}>
                            <Ionicons name="checkmark-circle" size={15} color="#2563EB" />
                          </View>
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View>
                <Text style={fieldLabelStyle}>
                  Số điện thoại liên hệ <Text style={{ color: '#EF4444' }}>(*)</Text>
                </Text>
                <View style={{ position: 'relative', justifyContent: 'center' }}>
                  <View style={localStyles.leftIcon}><Ionicons name="call-outline" size={18} color="#94A3B8" /></View>
                  <TextInput style={[iconInputStyle, { paddingRight: 96 }]} value={editPhone} onChangeText={onChangePhone} keyboardType="phone-pad" placeholder="VD: 0905111222" placeholderTextColor="#94A3B8" />
                  <View style={localStyles.phoneVerifiedBadge}>
                    <Ionicons name="checkmark-circle" size={12} color="#16A34A" />
                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#16A34A' }}>Đã xác thực</Text>
                  </View>
                </View>
              </View>
            </View>

            {/* 3. Nhóm 2 — Thông tin Chuyên môn & Công tác */}
            <View>
              <View style={localStyles.groupHeader}>
                <View style={[localStyles.groupDot, { backgroundColor: '#4F46E5' }]} />
                <Text style={localStyles.groupTitle}>Nhóm 2 — Thông tin Chuyên môn & Công tác</Text>
              </View>

              {GROUP2_FIELDS.map((f, idx, arr) => (
                <View key={f.key} style={{ marginBottom: idx === arr.length - 1 ? 0 : 12 }}>
                  <Text style={fieldLabelStyle}>{f.label}</Text>
                  {/* Kiểm tra giá trị hiện tại có thuộc danh sách gợi ý hay không để bật sẵn chế độ tự nhập */}
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      const inPreset = f.options.includes(f.val);
                      setIsCustomMode(Boolean(f.val && !inPreset));
                      setCustomSelectText(f.val && !inPreset ? f.val : '');
                      setActiveSelectKey(f.key);
                    }}
                    style={[fieldBoxStyle, localStyles.selectRow]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 }}>
                      <Ionicons name={f.icon} size={18} color="#64748B" />
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, fontWeight: f.val ? '500' : '400', color: f.val ? colors.textPrimary : '#94A3B8' }}>
                        {f.val || f.ph}
                      </Text>
                    </View>
                    <Ionicons name="chevron-down" size={18} color="#94A3B8" />
                  </TouchableOpacity>
                </View>
              ))}

              {/* Modal chọn giá trị từ danh sách gợi ý hoặc nhập tay mục "Khác" */}
              <Modal visible={Boolean(activeField)} transparent statusBarTranslucent animationType="fade" onRequestClose={() => setActiveSelectKey(null)}>
                <KeyboardSafeView mode="modal" style={localStyles.pickerOverlay}>
                  <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => setActiveSelectKey(null)} />
                  <View style={[localStyles.pickerSheet, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]} onStartShouldSetResponder={() => true}>
                    <View style={localStyles.pickerHeader}>
                      <Text style={{ fontSize: 15, fontWeight: '800', color: colors.textPrimary }}>Chọn {activeField?.label}</Text>
                      <TouchableOpacity onPress={() => setActiveSelectKey(null)} hitSlop={8}>
                        <Ionicons name="close" size={22} color="#94A3B8" />
                      </TouchableOpacity>
                    </View>

                    <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexShrink: 1, maxHeight: 320 }}>
                      {activeField?.options.map((opt) => {
                        const selected = activeField.val === opt;
                        return (
                          <TouchableOpacity
                            key={opt}
                            onPress={() => {
                              activeField.setVal(opt);
                              setIsCustomMode(false);
                              setActiveSelectKey(null);
                            }}
                            style={[
                              localStyles.pickerOption,
                              {
                                backgroundColor: selected ? (isDarkMode ? '#1E3A8A' : '#EFF6FF') : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                                borderColor: selected ? '#2563EB' : colors.border,
                              },
                            ]}
                          >
                            <Text style={{ fontSize: 13.5, fontWeight: selected ? '700' : '500', color: selected ? '#2563EB' : colors.textPrimary, flex: 1 }}>{opt}</Text>
                            {selected && <Ionicons name="checkmark-circle" size={18} color="#2563EB" />}
                          </TouchableOpacity>
                        );
                      })}

                      <TouchableOpacity
                        onPress={() => setIsCustomMode(true)}
                        style={[
                          localStyles.pickerOption,
                          {
                            marginBottom: 8,
                            backgroundColor: isCustomMode ? (isDarkMode ? '#1E3A8A' : '#EFF6FF') : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                            borderColor: isCustomMode ? '#2563EB' : colors.border,
                          },
                        ]}
                      >
                        <Text style={{ fontSize: 13.5, fontWeight: '600', color: isCustomMode ? '#2563EB' : colors.textPrimary }}>Khác (Tự nhập)</Text>
                        <Ionicons name="create-outline" size={18} color={isCustomMode ? '#2563EB' : '#64748B'} />
                      </TouchableOpacity>

                      {isCustomMode && activeField && (
                        <View style={{ marginTop: 4, gap: 8 }}>
                          <TextInput
                            style={[localStyles.customInput, { backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', color: colors.textPrimary }]}
                            placeholder={`Nhập ${activeField.label.toLowerCase()}...`}
                            placeholderTextColor="#94A3B8"
                            value={customSelectText}
                            onChangeText={setCustomSelectText}
                            autoFocus
                          />
                          <TouchableOpacity
                            onPress={() => {
                              if (customSelectText.trim()) activeField.setVal(customSelectText.trim());
                              setActiveSelectKey(null);
                            }}
                            style={localStyles.customConfirmBtn}
                          >
                            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>Xác nhận</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </ScrollView>
                  </View>
                </KeyboardSafeView>
              </Modal>
            </View>
          </ScrollView>

          {/* 4. Sticky Footer */}
          <View style={[localStyles.footer, { borderTopColor: isDarkMode ? '#334155' : '#F1F5F9', backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
            <TouchableOpacity onPress={onClose} disabled={isSubmitting} style={[localStyles.btnCancelFooter, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }]} activeOpacity={0.8}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>Hủy</Text>
            </TouchableOpacity>

            <TouchableOpacity onPress={onSave} disabled={isSubmitting} style={[localStyles.btnSaveFooter, { opacity: isSubmitting ? 0.7 : 1 }]} activeOpacity={0.8}>
              {isSubmitting ? (
                <>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                  <Text style={localStyles.btnSaveText}>Đang lưu...</Text>
                </>
              ) : (
                <>
                  <Ionicons name="checkmark-sharp" size={17} color="#FFFFFF" />
                  <Text style={localStyles.btnSaveText}>Lưu thay đổi</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
};

const localStyles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.6)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '92%', borderWidth: 1, borderBottomWidth: 0, overflow: 'hidden' },
  dragHandle: { width: 44, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 10, marginBottom: 8 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 12, borderBottomWidth: 1 },
  headerIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: '#EFF6FF', justifyContent: 'center', alignItems: 'center' },
  scrollContent: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24 },
  avatarCard: { borderWidth: 1, borderRadius: 20, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 18 },
  avatarCircle: { width: 76, height: 76, borderRadius: 38, borderWidth: 3, borderColor: '#FFFFFF', backgroundColor: '#2563EB', overflow: 'hidden', justifyContent: 'center', alignItems: 'center', elevation: 3, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.1, shadowRadius: 4 },
  cameraBtn: { position: 'absolute', bottom: -2, right: -2, width: 28, height: 28, borderRadius: 14, backgroundColor: '#2563EB', borderWidth: 2, borderColor: '#FFFFFF', justifyContent: 'center', alignItems: 'center', elevation: 2 },
  cchnPill: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ECFDF5', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0', gap: 2 },
  avatarActionBtn: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, gap: 4 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  groupDot: { width: 6, height: 6, borderRadius: 3 },
  groupTitle: { fontSize: 11, fontWeight: '800', color: '#2563EB', textTransform: 'uppercase', letterSpacing: 0.8 },
  leftIcon: { position: 'absolute', left: 12, zIndex: 1 },
  genderCard: { flex: 1, height: 46, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, position: 'relative' },
  phoneVerifiedBadge: { position: 'absolute', right: 10, flexDirection: 'row', alignItems: 'center', backgroundColor: '#ECFDF5', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: '#A7F3D0', gap: 3 },
  selectRow: { paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pickerOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.5)', justifyContent: 'flex-end' },
  pickerSheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24, maxHeight: '72%' },
  pickerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  pickerOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, paddingHorizontal: 14, borderRadius: 12, marginBottom: 6, borderWidth: 1 },
  customInput: { height: 44, borderRadius: 10, borderWidth: 1, borderColor: '#2563EB', paddingHorizontal: 12, fontSize: 13 },
  customConfirmBtn: { height: 42, borderRadius: 10, backgroundColor: '#2563EB', justifyContent: 'center', alignItems: 'center' },
  footer: { paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, flexDirection: 'row', gap: 12 },
  btnCancelFooter: { flex: 1, height: 46, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  btnSaveFooter: { flex: 1.5, height: 46, borderRadius: 12, backgroundColor: '#2563EB', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, shadowColor: '#2563EB', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 4 },
  btnSaveText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' },
});
