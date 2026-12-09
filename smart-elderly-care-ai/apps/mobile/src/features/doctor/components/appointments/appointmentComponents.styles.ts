/**
 * ============================================================================
 * TỔNG QUAN FILE: appointmentComponents.styles.ts (apps/mobile/src/features/doctor/components/appointments)
 * ============================================================================
 * - Vai trò: Định nghĩa `appointmentComponentStyles` cho giao diện quản lý lịch hẹn
 *   của Bác sĩ: 4 thẻ thống kê trạng thái, dải bộ lọc chip, thanh chọn ngày
 *   theo tuần (`WeekCalendarStrip`), trục dòng thời gian (`Timeline`) và thẻ lịch hẹn (`AppointmentCard`).
 * - Ai gọi / Nơi sử dụng:
 *   + `AppointmentComponents.tsx`: dùng cho `AppointmentStatsSummary` (thẻ đếm + chip lọc).
 *   + `WeekCalendarStrip.tsx`: dùng cho thanh chọn 7 ngày trong tuần có chấm trạng thái.
 *   + `AppointmentCard.tsx`: dùng cho bố cục dòng thời gian và thẻ thông tin từng ca khám.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Khai báo helper nội bộ `actionButtonBase` chứa thuộc tính chung cho các nút
 *     cuối thẻ, rồi spread (`...actionButtonBase`) vào từng nút để tránh lặp code.
 *   + Các màu nền/viền/chữ phụ thuộc Light/Dark Theme được component gọi ghép động qua `colors`.
 * ============================================================================
 */
// src/features/doctor/components/appointments/appointmentComponents.styles.ts
// Định nghĩa style dùng chung cho thẻ lịch hẹn và bộ chọn ngày khám của Bác sĩ
import { StyleSheet } from 'react-native';

/**
 * Helper cấu hình style nền tảng dùng chung cho hàng nút hành động ở chân thẻ lịch hẹn
 * (giúp các nút chia đều chiều ngang `flex: 1, flexBasis: 0` và đạt chuẩn vùng chạm tối thiểu `minHeight: 44`).
 */
const actionButtonBase = {
  flex: 1,
  flexBasis: 0,
  minWidth: 0,
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  minHeight: 44,
  paddingVertical: 8,
  paddingHorizontal: 10,
  borderRadius: 10,
};

export const appointmentComponentStyles = StyleSheet.create({
  // ---- 1. Cụm 4 thẻ thống kê tổng quan & dải chip lọc nhanh theo trạng thái ----
  statsSummaryWrap: {
    width: '100%',
    minWidth: 0,
  },
  summaryGrid: {
    flexDirection: 'row',
    width: '100%',
    minWidth: 0,
    marginBottom: 10,
    gap: 6,
  },
  summaryCard: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  statIconBox: {
    width: 30,
    height: 30,
    borderRadius: 15,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 4,
  },
  statNumber: { fontSize: 17, fontWeight: '800' },
  statLabel: { fontSize: 10.5, fontWeight: '600', marginTop: 2 },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    width: '100%',
    minWidth: 0,
    gap: 6,
    marginBottom: 10,
  },
  filterChip: {
    flexGrow: 1,
    paddingHorizontal: 8,
    minHeight: 38,
    paddingVertical: 6,
    borderRadius: 19,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterChipText: { fontSize: 12 },

  // ---- 2. Thanh lịch tuần 7 ngày chọn nhanh ngày khám (WeekCalendarStrip) ----
  // Week Calendar Strip Styles
  weekStripWrapper: {
    width: '100%',
    minWidth: 0,
    marginTop: 4,
    marginBottom: 4,
  },
  weekStripHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    flexWrap: 'wrap',
    gap: 6,
  },
  weekStripTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  weekDaysRow: {
    flexDirection: 'row',
    width: '100%',
    minWidth: 0,
    gap: 5,
  },
  dayCard: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 60,
    paddingVertical: 8,
    paddingHorizontal: 2,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Ô ngày đang được bác sĩ chọn xem lịch (nền xanh dương chủ đạo)
  dayCardSelected: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  dayLabelText: {
    fontSize: 10.5,
    marginBottom: 3,
  },
  dayNumText: {
    fontSize: 16,
    lineHeight: 20,
  },
  // Hàng chấm màu nhỏ bên dưới số ngày biểu thị trạng thái các lịch hẹn trong ngày đó
  dotsRow: {
    flexDirection: 'row',
    gap: 3,
    marginTop: 4,
    minHeight: 5,
    alignItems: 'center',
  },
  statusDotSmall: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },

  // ---- 3. Bố cục trục dòng thời gian (Timeline) & vạch chỉ mốc "Hiện tại" ----
  // Timeline Layout Styles
  timelineRow: {
    flexDirection: 'row',
    width: '100%',
    minWidth: 0,
  },
  // Cột bên trái rộng cố định 54px hiển thị giờ khám, ngày và đường nối dọc
  timelineAxisCol: {
    width: 54,
    flexShrink: 0,
    alignItems: 'center',
    paddingTop: 4,
  },
  timelineTimeText: {
    fontSize: 13,
    fontWeight: '800',
  },
  timelineDateText: {
    fontSize: 10,
    marginTop: 1,
    fontWeight: '600',
  },
  timelineTrackWrap: {
    flex: 1,
    alignItems: 'center',
    marginTop: 6,
    width: 20,
  },
  timelineTrackLine: {
    width: 2,
    flex: 1,
  },
  // Nút tròn đánh dấu từng mốc lịch hẹn trên trục thời gian
  timelineNode: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: 2,
  },
  timelineNodeCore: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  // Thanh kẻ nét đứt kèm badge xanh lá báo mốc thời gian thực tại trong ngày
  nowIndicatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  nowBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#10B981',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    gap: 5,
  },
  nowDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#FFFFFF',
  },
  nowBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  nowDashedLine: {
    flex: 1,
    borderBottomWidth: 1,
    borderStyle: 'dashed',
  },

  // ---- 4. Thẻ thông tin chi tiết lịch hẹn khám (Appointment Card) ----
  // Appointment Card
  aptCard: {
    borderRadius: 20,
    padding: 14,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 2,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 5,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  examTypeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 6,
  },
  examTypeHeaderText: {
    fontSize: 13,
    fontWeight: '700',
  },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3.5, borderRadius: 6 },
  statusPillText: { fontSize: 10, fontWeight: '800' },

  // Hàng thông tin bệnh nhân (avatar tròn, tên, thông tin phụ)
  patientRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  patientAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#2563EB',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  patientAvatarImg: {
    width: '100%',
    height: '100%',
    borderRadius: 20,
  },
  patientAvatarText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  patientName: { fontSize: 15, fontWeight: '800' },
  aptMetaText: { fontSize: 11.5, marginTop: 2 },

  // Hộp ghi chú dặn dò & các badge ngữ cảnh (gia đình, lịch lặp lại định kỳ)
  instructionsBox: { borderRadius: 10, padding: 9, marginBottom: 8 },
  instructionsText: { fontSize: 12, lineHeight: 17 },
  metaBadgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  familyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 4,
    minHeight: 26,
    borderRadius: 8,
    borderWidth: 1,
  },
  familyBadgeText: { fontSize: 11, fontWeight: '700' },

  // ---- 5. Cụm nút thao tác cuối thẻ (Xem hồ sơ, Hoàn thành, Sửa/Hủy, Xóa) & lý do hủy ----
  actionGroup: {
    paddingTop: 10,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  btnViewPatient: {
    ...actionButtonBase,
    borderWidth: 1,
  },
  btnViewPatientText: { fontSize: 12.5, color: '#2563EB', fontWeight: '700' },
  btnComplete: {
    ...actionButtonBase,
    backgroundColor: '#059669',
  },
  btnCompleteText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  btnSecondaryAction: {
    ...actionButtonBase,
    borderWidth: 1,
  },
  btnSecondaryText: { fontSize: 12.5, fontWeight: '700' },
  btnDelete: {
    width: 44,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // Nhãn tím hiển thị lịch khám có chu kỳ lặp lại (hàng tuần / hàng tháng)
  recurrencePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F3FF',
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 5,
  },
  recurrencePillText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#7C3AED',
  },
  // Hộp hiển thị lý do khi lịch hẹn đã bị hủy
  cancelReasonBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    marginBottom: 8,
  },
  cancelReasonText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
