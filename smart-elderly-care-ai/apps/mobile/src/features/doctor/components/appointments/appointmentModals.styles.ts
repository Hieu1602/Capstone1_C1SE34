/**
 * ============================================================================
 * TỔNG QUAN FILE: appointmentModals.styles.ts (apps/mobile/src/features/doctor/components/appointments)
 * ============================================================================
 * - Vai trò: Định nghĩa `appointmentModalStyles` cho hệ thống modal và popover
 *   quản lý lịch khám của Bác sĩ (Bottom Sheet tạo/sửa lịch, Popover chọn
 *   bệnh nhân / lịch ngày / khung giờ, Dialog xác nhận hoàn thành/hủy/xóa và xem chi tiết).
 * - Ai gọi / Nơi sử dụng:
 *   + `AppointmentFormModal.tsx`: form chính tạo hoặc cập nhật lịch khám.
 *   + `AppointmentFormPopovers.tsx`: popover chọn bệnh nhân, lịch tháng và khung giờ.
 *   + `AppointmentModalPrimitives.tsx`: các khối giao diện tái sử dụng trong form/dialog.
 *   + `AppointmentModals.tsx`: các dialog xác nhận thao tác (hủy, xóa, hoàn thành, chi tiết).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Xuất object `appointmentModalStyles` chứa bố cục thuần và một số màu thương hiệu
 *     cố định (`#0284C7`, `#2563EB`, `#DC2626`, `#10B981`); nền và chữ Light/Dark được
 *     các component ghép thêm từ `colors` qua props.
 * ============================================================================
 */
// src/features/doctor/components/appointments/appointmentModals.styles.ts
// Định nghĩa style cho modal tạo, sửa và xem chi tiết lịch khám trên Mobile App
import { StyleSheet } from 'react-native';

/** Bộ style dùng chung cho các modal quản lý lịch hẹn (tạo mới, chỉnh sửa, chi tiết, popover chọn ngày/giờ). */
export const appointmentModalStyles = StyleSheet.create({
  // ---- 1. Tiện ích căn hàng ngang & trạng thái nút chọn nhanh ----
  rowCenter: { flexDirection: 'row', alignItems: 'center' },
  rowGap10: { flexDirection: 'row', gap: 10 },
  dialogFooterRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  activePill: { backgroundColor: '#0284C7', borderColor: '#0284C7' },
  avatarFull: { width: '100%', height: '100%', borderRadius: 13 },

  // ---- 2. Khung Bottom Sheet chính tạo / chỉnh sửa lịch hẹn ----
  sheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheetBox: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '92%', paddingTop: 16, elevation: 12 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  headerIconWrap: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#E0F2FE', justifyContent: 'center', alignItems: 'center' },
  sheetTitle: { fontSize: 16, fontWeight: '800' },
  sheetSubtitle: { fontSize: 11, marginTop: 1 },
  scrollBody: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 20 },

  // ---- 3. Trường nhập liệu, dropdown chọn bệnh nhân & ô chọn ngày/giờ ----
  sectionBlock: { marginBottom: 12 },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 5 },
  fieldLabelPrimary: { fontSize: 12, fontWeight: '700', color: '#0284C7' },
  subFieldLabel: { fontSize: 11.5, fontWeight: '600', marginBottom: 6 },
  inputField: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13 },
  dropdownTrigger: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10 },
  patientAvatarMini: { width: 26, height: 26, borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  patientAvatarMiniText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  dropdownValueText: { fontSize: 13, fontWeight: '700' },
  dropdownSubText: { fontSize: 11, color: '#64748B', marginTop: 1 },
  dateTimeInputBox: { flex: 1, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8 },
  inputMiniLabel: { fontSize: 10, color: '#64748B', fontWeight: '500' },
  dateTimeValueText: { fontSize: 12.5, fontWeight: '700', marginTop: 1 },

  // ---- 4. Thanh chọn chế độ viên thuốc (Pill Switch) & khối Accordion cấu hình lặp lại ----
  pillSwitchContainer: {
    flexDirection: 'row',
    borderRadius: 24,
    padding: 4,
    gap: 4,
  },
  pillSwitchBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 20,
  },
  // Khối Accordion đóng/mở thiết lập lịch khám định kỳ và số lần lặp
  accordionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 9, borderWidth: 1 },
  accordionTitle: { fontSize: 12.5, fontWeight: '700' },
  accordionContent: { marginTop: 6, padding: 12, borderRadius: 10, borderWidth: 1 },
  recurrenceOptionPill: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1 },
  occurrencesBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, borderWidth: 1, borderColor: '#BAE6FD' },
  occurrencesLabel: { fontSize: 11.5, fontWeight: '600' },
  stepperBtn: { width: 26, height: 26, borderRadius: 6, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#0284C7', justifyContent: 'center', alignItems: 'center' },
  stepperValue: { fontSize: 13, fontWeight: '800', minWidth: 20, textAlign: 'center' },
  switchTitle: { fontSize: 12.5, fontWeight: '700' },
  switchSub: { fontSize: 11, marginTop: 2, lineHeight: 15 },

  // ---- 5. Chân Bottom Sheet chứa nút Hủy và Lưu lịch khám ----
  modalFooter: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  btnAction: { flexDirection: 'row', paddingVertical: 11, paddingHorizontal: 20, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btnActionText: { fontSize: 13, fontWeight: '700' },
  btnSavePrimary: { flex: 1, backgroundColor: '#2563EB', paddingVertical: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  btnSavePrimaryText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' },

  // ---- 6. Popover chọn danh sách bệnh nhân, lịch tháng & lưới khung giờ khám ----
  popoverBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  popoverCard: { width: '100%', maxWidth: 360, borderRadius: 16, padding: 16, elevation: 15 },
  popoverHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 10, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E1' },
  popoverTitle: { fontSize: 14, fontWeight: '800' },
  popoverOptionRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, borderRadius: 9, marginBottom: 4 },
  calendarNavBtn: { width: 28, height: 28, borderRadius: 7, backgroundColor: '#E0F2FE', justifyContent: 'center', alignItems: 'center' },
  calendarWeekRow: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 6 },
  calendarWeekText: { width: 36, textAlign: 'center', fontSize: 11, fontWeight: '700', color: '#64748B' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarCell: { width: '14.28%', height: 36, justifyContent: 'center', alignItems: 'center', borderRadius: 8 },
  calendarCloseBtn: { marginTop: 10, alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 6 },
  timeSlotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  timeSlotBtn: { width: '22.5%', paddingVertical: 8, borderRadius: 8, borderWidth: 1, alignItems: 'center' },
  customTimeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  btnConfirmSmall: { backgroundColor: '#0284C7', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },

  // ---- 7. Dialog xác nhận thao tác (Hủy lịch, Xóa, Hoàn thành) & Thẻ xem chi tiết ----
  dialogOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 18 },
  dialogBox: { borderRadius: 16, padding: 18, borderWidth: 1, elevation: 10 },
  detailCard: { width: '100%', maxWidth: 380, alignSelf: 'center', borderRadius: 18, padding: 18, borderWidth: 1, elevation: 8 },
  dialogHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 12, marginBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E1' },
  iconCircle: { width: 34, height: 34, borderRadius: 17, justifyContent: 'center', alignItems: 'center', marginRight: 10 },
  dialogTitle: { fontSize: 15, fontWeight: '800' },
  infoCard: { padding: 12, borderRadius: 10, borderWidth: 1, marginBottom: 12, gap: 3 },
  infoPatient: { fontSize: 14, fontWeight: '800' },
  infoTime: { fontSize: 12, fontWeight: '500' },
  inputReason: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 8, fontSize: 12.5, height: 68, textAlignVertical: 'top', marginTop: 4 },
  quickSuggestionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8, marginBottom: 8 },
  quickPill: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 14, borderWidth: 1 },
  errorText: { fontSize: 11.5, color: '#EF4444', fontWeight: '600', marginBottom: 6 },
  noticeText: { fontSize: 11, lineHeight: 15, marginBottom: 14 },
  confirmPrompt: { fontSize: 13.5, fontWeight: '700', marginBottom: 4 },
  confirmDesc: { fontSize: 12, lineHeight: 17, marginBottom: 16 },
  btnDangerConfirm: { flex: 1, flexDirection: 'row', backgroundColor: '#DC2626', paddingVertical: 11, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  btnSuccessConfirm: { flex: 1, backgroundColor: '#10B981', paddingVertical: 11, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  btnWhiteText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
});
