/**
 * ============================================================================
 * TỔNG QUAN FILE: doctorProfile.styles.ts (apps/mobile/src/features/doctor/components/profile)
 * ============================================================================
 * - Vai trò: Định nghĩa kiểu giao diện dùng chung (`ThemeProps`), hàm helper bảo mật
 *   số điện thoại (`maskPhone`) và bộ `doctorProfileStyles` cho toàn bộ màn hình
 *   Hồ sơ & Cài đặt của Bác sĩ trên Mobile App.
 * - Ai gọi / Nơi sử dụng:
 *   + `DoctorProfileComponents.tsx`: dùng `doctorProfileStyles`, `maskPhone`, `ThemeProps`.
 *   + `DoctorProfileSettings.tsx`: dùng `doctorProfileStyles` và `ThemeProps` cho thẻ cài đặt & modal.
 *   + `DoctorProfileShells.tsx`: dùng `doctorProfileStyles` và `ThemeProps` cho vỏ dialog/form modal.
 *   + `DoctorEditProfileModal.tsx`: dùng `ThemeProps` cho modal chỉnh sửa hồ sơ cá nhân.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Chia sẻ `ThemeProps` để mọi component con nhận thống nhất `{ isDarkMode, colors }` từ `useTheme()`.
 *   + `maskPhone` ẩn 4 chữ số giữa của số điện thoại trước khi hiển thị ra UI.
 *   + `doctorProfileStyles` giữ nguyên bố cục hình học, còn màu nền/viền/chữ sáng-tối
 *     được truyền động từ `colors` ở từng component gọi.
 * ============================================================================
 */
// src/features/doctor/components/profile/doctorProfile.styles.ts
// Bộ StyleSheet và kiểu theme dùng cho màn hình hồ sơ bác sĩ trên mobile
import { StyleSheet, Platform } from 'react-native';

// Style và hàm tiện ích cho các thành phần hồ sơ bác sĩ
/** Props giao diện sáng/tối dùng chung trong hồ sơ bác sĩ. */
export interface ThemeProps {
  /** Cờ cho biết app đang bật chế độ tối (Dark Mode) hay không. */
  isDarkMode: boolean;
  /** Bộ token màu theo theme hiện tại lấy từ `useTheme()`. */
  colors: any;
}

/**
 * Helper che bớt phần giữa số điện thoại để bảo mật thông tin hiển thị trên màn hồ sơ.
 * - Nếu rỗng/undefined -> trả về `'Chưa cập nhật'`.
 * - Nếu quá ngắn (<= 4 ký tự) -> trả về `'***'`.
 * - Ngược lại -> giữ 3 số đầu và 3 số cuối, che phần giữa bằng `****`.
 */
export const maskPhone = (phone?: string) => {
  const c = phone?.trim() || '';
  return !c ? 'Chưa cập nhật' : c.length <= 4 ? '***' : `${c.slice(0, 3)}****${c.slice(-3)}`;
};

/** Bộ style cho thẻ thông tin, thống kê, cài đặt và modal trong hồ sơ bác sĩ. */
export const doctorProfileStyles = StyleSheet.create({
  // ---- 1. Tiện ích căn hàng & thẻ Hero thông tin cá nhân Bác sĩ ----
  rowCenter: { flexDirection: 'row', alignItems: 'center' },
  heroCard: { borderRadius: 20, padding: 16, borderWidth: 1, marginBottom: 14, elevation: 2 },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  heroAvatarContainer: { position: 'relative', marginRight: 14 },
  heroAvatarBox: { width: 76, height: 76, borderRadius: 38, backgroundColor: '#2563EB', justifyContent: 'center', alignItems: 'center', overflow: 'hidden', borderWidth: 2.5, borderColor: '#FFFFFF', elevation: 3 },
  heroAvatarLetter: { color: '#FFFFFF', fontSize: 30, fontWeight: '800' },
  // Chấm xanh lá góc dưới phải avatar báo trạng thái bác sĩ đang trực tuyến
  heroOnlineBadge: { position: 'absolute', bottom: 1, right: 1, width: 16, height: 16, borderRadius: 8, backgroundColor: '#10B981', borderWidth: 2.5, borderColor: '#FFFFFF' },
  // Nút camera nhỏ góc trên phải avatar cho phép đổi ảnh đại diện
  heroCameraBadge: { position: 'absolute', top: -2, right: -2, width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, justifyContent: 'center', alignItems: 'center', elevation: 4, zIndex: 10 },
  heroInfoCol: { flex: 1, justifyContent: 'center' },
  verifiedBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ECFDF5', paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 12, borderWidth: 1, borderColor: '#A7F3D0' },
  verifiedBadgeText: { fontSize: 11, fontWeight: '700', color: '#059669' },
  heroDocName: { fontSize: 18, fontWeight: '800', letterSpacing: -0.2, marginBottom: 2 },
  heroDocDegree: { fontSize: 13, fontWeight: '700', marginBottom: 2 },
  heroDocSpecialty: { fontSize: 12.5, fontWeight: '500' },
  heroEditButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 44, borderRadius: 12, borderWidth: 1 },
  heroEditButtonText: { fontSize: 13.5, fontWeight: '700' },
  avatarImage: { width: '100%', height: '100%' },

  // ---- 2. Hàng 3 thẻ thống kê nhanh (Bệnh nhân / Lịch hẹn / Kinh nghiệm) ----
  statsThreeColRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  statCardThreeCol: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  statIconBoxSmall: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 6,
    elevation: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
  },
  statCardValueSmall: {
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 2,
    textAlign: 'center',
  },
  statCardHeadingSmall: {
    fontSize: 10.5,
    fontWeight: '600',
    textAlign: 'center',
  },

  // ---- 3. Thẻ thông tin Chứng chỉ hành nghề (CCHN) ----
  licenseCard: { borderRadius: 16, padding: 16, borderWidth: 1, marginBottom: 14, elevation: 1 },
  licenseHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E155' },
  ribbonIconCircle: { width: 28, height: 28, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  licenseSectionTitle: { fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  verifiedTag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  verifiedTagText: { fontSize: 10, fontWeight: '800', color: '#0284C7' },
  licenseRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2 },
  licenseLabel: { fontSize: 12.5, fontWeight: '500' },
  licenseValue: { fontSize: 13, fontWeight: '600' },
  cchnBadgeText: { fontSize: 12.5, fontWeight: '700', color: '#0284C7' },

  // ---- 4. Nhóm thẻ Cài đặt, nút Đăng xuất & Footer phiên bản ứng dụng ----
  groupTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 0.6, marginBottom: 8, paddingHorizontal: 4 },
  settingsCardGroup: { borderRadius: 16, borderWidth: 1, overflow: 'hidden', elevation: 1 },
  settingsRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  settingsIconCircle: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center', marginRight: 14 },
  settingsRowContent: { flex: 1, paddingRight: 8 },
  settingsRowTitle: { fontSize: 14.5, fontWeight: '600', marginBottom: 2 },
  settingsRowSub: { fontSize: 11.5, lineHeight: 16 },
  rowDivider: { height: 1, marginLeft: 66 },
  nativeLogoutCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 50, borderRadius: 14, borderWidth: 1, elevation: 1 },
  nativeLogoutText: { fontSize: 15, fontWeight: '700', color: '#DC2626' },
  appFooter: { alignItems: 'center', marginTop: 24, marginBottom: 8 },
  appFooterVersion: { fontSize: 12, fontWeight: '600' },
  appFooterOrg: { fontSize: 11, marginTop: 3 },

  // ---- 5. Các Modal/Dialog: Vỏ hộp thoại, Switch thông báo, Tuân thủ y tế, Đổi mật khẩu & Đăng xuất ----
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.6)', justifyContent: 'center', padding: 16 },
  dialogCard: { width: '100%', borderRadius: 20, padding: 20, borderWidth: 1, elevation: 6 },
  dialogHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E155', marginBottom: 14 },
  modalTitle: { fontSize: 16, fontWeight: '800' },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E133' },
  switchTitle: { fontSize: 13.5, fontWeight: '700', marginBottom: 2 },
  switchSub: { fontSize: 11.5 },
  btnPrimary: { backgroundColor: '#2563EB', paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  btnWhite13: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  complianceSectionTitle: { fontSize: 13.5, fontWeight: '700', marginBottom: 4 },
  complianceParagraph: { fontSize: 12.5, lineHeight: 18 },
  // Vỏ Form Modal dùng cho form Đổi mật khẩu và Chỉnh sửa hồ sơ
  formModalBox: { borderRadius: 16, padding: 16, maxHeight: '90%' },
  formModalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E1', paddingBottom: 10 },
  fieldLabel: { fontSize: 12, fontWeight: '600', color: '#64748B', marginTop: 8, marginBottom: 4 },
  // Tùy biến padding dọc trên iOS vì TextInput iOS mặc định không có khoảng đệm dọc lớn như Android
  passwordInputWrap: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 10 : 4 },
  passwordInput: { flex: 1, fontSize: 13, paddingVertical: 6 },
  passwordRuleBox: { marginTop: 8, padding: 8, borderRadius: 8, gap: 4 },
  ruleItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ruleText: { fontSize: 11.5 },
  modalBtnRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#CBD5E1', paddingTop: 10 },
  btnCancel: { minHeight: 42, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btnSave: { minHeight: 42, paddingVertical: 10, paddingHorizontal: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  // Khối hiển thị trong Dialog xác nhận đăng xuất
  logoutIconBox: { width: 60, height: 60, borderRadius: 30, backgroundColor: 'rgba(220, 38, 38, 0.12)', alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  logoutTitle: { fontSize: 18, fontWeight: '700', marginBottom: 8, textAlign: 'center' },
  logoutSub: { fontSize: 13, lineHeight: 20, textAlign: 'center', marginBottom: 20 },
  btnLogoutConfirm: { flex: 1, flexDirection: 'row', paddingVertical: 12, borderRadius: 12, backgroundColor: '#DC2626', alignItems: 'center', justifyContent: 'center' },
});
