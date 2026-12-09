/**
 * ============================================================================
 * TỔNG QUAN FILE: AnalyticsComponents.styles.ts (apps/mobile/src/features/doctor/components)
 * ============================================================================
 * - Vai trò: Định nghĩa `analyticsStyles` cho toàn bộ các component trực quan hóa
 *   và phân tích dữ liệu sinh hiệu bệnh nhân phía Bác sĩ (danh sách bệnh nhân,
 *   thẻ điểm AI, lưới KPI, biểu đồ cột xu hướng, bảng nhật ký và modal lịch ngày).
 * - Ai gọi / Nơi sử dụng:
 *   + `AnalyticsComponents.tsx`: dùng cho `AnalyticsOverviewCards`, `AnalyticsTrendChart`,
 *     `AnalyticsVitalsTable`.
 *   + `AnalyticsModals.tsx`: dùng cho `DayVitalsDetailModal` và `DayFilterSelectorModal`.
 *   + `AnalyticsPatientSelectionView.tsx`: dùng cho màn chọn bệnh nhân cần phân tích.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Xuất `analyticsStyles` với các thuộc tính hình học/bố cục; màu nền, viền và
 *     màu chữ hỗ trợ Dark Mode được các component truyền vào qua mảng style dùng
 *     `isDarkMode` và `colors` từ `useTheme()`.
 * ============================================================================
 */
// Bảng style cho các component phân tích sức khỏe phía Bác sĩ (danh sách bệnh nhân, biểu đồ, bảng và modal chi tiết ngày)
import { StyleSheet } from 'react-native';

export const analyticsStyles = StyleSheet.create({
  // ---- 1. Khung màn hình, thanh Header, ô tìm kiếm & bộ lọc trạng thái bệnh nhân ----
  container: { flex: 1 },
  header: { paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  headerSubtitle: { fontSize: 11.5, fontWeight: '600' },
  headerTitle: { fontSize: 18, fontWeight: '800', marginTop: 1 },
  reloadBtn: { width: 34, height: 34, borderRadius: 17, justifyContent: 'center', alignItems: 'center' },
  guideText: { fontSize: 12.5, marginBottom: 10, fontWeight: '500' },
  searchBox: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 40, borderRadius: 10, borderWidth: 1, marginBottom: 10 },
  searchInput: { flex: 1, fontSize: 13, paddingVertical: 0 },
  filterRow: { flexDirection: 'row', gap: 8 },
  filterChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 18, backgroundColor: '#F1F5F9' },
  filterChipActive: { backgroundColor: '#2563EB' },
  filterChipText: { fontSize: 12, fontWeight: '600', color: '#64748B' },
  filterChipTextActive: { color: '#FFFFFF', fontWeight: '700' },
  listContainer: { padding: 16, paddingBottom: 95 },
  emptyBox: { alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
  emptyText: { fontSize: 14, marginTop: 10, textAlign: 'center' },

  // ---- 2. Thẻ bệnh nhân trong danh sách tổng quan kèm hàng chỉ số sinh tồn ----
  rosterCard: { borderRadius: 14, padding: 14, borderWidth: 1, marginBottom: 12, elevation: 2 },
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center' },
  avatarCircle: { width: 44, height: 44, borderRadius: 22, borderWidth: 2, justifyContent: 'center', alignItems: 'center' },
  avatarInitial: { fontSize: 18, fontWeight: '800' },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 },
  cardPatientName: { fontSize: 15.5, fontWeight: '800', flex: 1, marginRight: 6 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  statusBadgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.3 },
  cardMeta: { fontSize: 12, marginBottom: 2 },
  cardAddress: { fontSize: 11 },
  cardConditionRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, marginTop: 10, marginBottom: 8 },
  cardConditionText: { fontSize: 12, fontWeight: '500', flex: 1 },
  vitalsRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  vitalItem: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 6, borderRadius: 8 },
  vitalVal: { fontSize: 12, fontWeight: '700' },
  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#E2E8F0', paddingTop: 8 },
  cardActionText: { fontSize: 12.5, fontWeight: '700', color: '#2563EB' },

  // ---- 3. Thẻ điểm đánh giá ổn định sức khỏe AI & lưới 2 cột KPI sinh hiệu ----
  assessmentCard: { borderRadius: 14, padding: 14, borderWidth: 1, marginBottom: 12 },
  scoreRow: { flexDirection: 'row', alignItems: 'center' },
  scoreCircle: { width: 60, height: 60, borderRadius: 30, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  scoreNumber: { fontSize: 20, fontWeight: '800' },
  scoreMax: { fontSize: 10, color: '#94A3B8', marginTop: -2 },
  statusTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, alignSelf: 'flex-start', marginBottom: 4 },
  statusTagText: { fontSize: 10, fontWeight: '800' },
  assessmentTitle: { fontSize: 14, fontWeight: '700' },
  assessmentDesc: { fontSize: 11.5, marginTop: 2, lineHeight: 16 },
  metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  // Mỗi thẻ KPI chiếm ~48.5% chiều ngang để xếp gọn 2 thẻ mỗi hàng
  statCard: { width: '48.5%', borderRadius: 12, padding: 12, borderWidth: 1 },
  statTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  statUnit: { fontSize: 10.5, color: '#94A3B8' },
  statVal: { fontSize: 20, fontWeight: '800', marginBottom: 2 },
  statLbl: { fontSize: 11.5, fontWeight: '600', color: '#64748B' },
  statSubRange: { fontSize: 9.5, color: '#94A3B8', marginTop: 2 },
  // Nhãn nhỏ hiện lên trên thẻ KPI khi bác sĩ đang lọc riêng theo chỉ số đó
  filterActiveBadge: { backgroundColor: '#EFF6FF', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: '#BFDBFE' },
  filterActiveBadgeText: { fontSize: 9, fontWeight: '700', color: '#2563EB' },

  // ---- 4. Biểu đồ thanh ngang xu hướng theo ngày & bảng tổng hợp nhật ký ----
  chartCard: { borderRadius: 14, padding: 14, borderWidth: 1, marginBottom: 14 },
  chartHeader: { marginBottom: 10 },
  chartTitle: { fontSize: 15, fontWeight: '800' },
  chartSub: { fontSize: 11, marginTop: 2 },
  chartTapHint: { fontSize: 11, color: '#2563EB', fontWeight: '600', marginTop: 4 },
  barsContainer: { gap: 8 },
  noDataBox: { paddingVertical: 20, alignItems: 'center' },
  noDataText: { fontSize: 12, color: '#94A3B8', marginTop: 4 },
  trendRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  trendDate: { width: 38, fontSize: 11.5, fontWeight: '700' },
  barTrack: { flex: 1, height: 12, backgroundColor: '#E2E8F0', borderRadius: 6, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 6 },
  barValueText: { width: 56, fontSize: 11, fontWeight: '700', textAlign: 'right' },
  statusTagMini: { paddingHorizontal: 5, paddingVertical: 2, borderRadius: 4 },
  statusTagMiniText: { fontSize: 9.5, fontWeight: '700' },
  tableCard: { borderRadius: 14, padding: 14, borderWidth: 1, marginBottom: 14 },
  tableTitle: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  tableSubtitle: { fontSize: 11, color: '#2563EB', fontWeight: '600', marginBottom: 10 },
  tableHeaderRow: { flexDirection: 'row', paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#CBD5E1', alignItems: 'center' },
  tableColHeader: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  tableColHeaderActive: { color: '#2563EB', fontWeight: '800' },
  tableRow: { flexDirection: 'row', alignItems: 'center' },
  tableCell: { fontSize: 11.5 },
  highlightColCell: { backgroundColor: '#EFF6FF', borderRadius: 4, paddingVertical: 2 },

  // ---- 5. Modal xem chi tiết sinh hiệu từng ngày & trục dòng thời gian các lần đo ----
  modalOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  modalContentCard: { width: '100%', maxWidth: 540, maxHeight: '88%', borderRadius: 20, borderWidth: 1, overflow: 'hidden', elevation: 8 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  modalHeaderIconBox: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#EFF6FF', justifyContent: 'center', alignItems: 'center' },
  modalHeaderTitle: { fontSize: 16, fontWeight: '800' },
  modalHeaderSub: { fontSize: 12, marginTop: 1 },
  modalCloseBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#F1F5F9', justifyContent: 'center', alignItems: 'center' },
  modalBodyScroll: { padding: 16 },
  modalStatusBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ECFDF5', borderColor: '#A7F3D0', borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, marginBottom: 14 },
  modalStatusBannerText: { fontSize: 12, fontWeight: '700', color: '#065F46', flex: 1 },
  modalKpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  modalKpiCard: { width: '48.5%', padding: 10, borderRadius: 10, borderWidth: 1 },
  modalKpiTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 },
  modalKpiUnit: { fontSize: 10, color: '#94A3B8' },
  modalKpiVal: { fontSize: 18, fontWeight: '800', marginBottom: 1 },
  modalKpiLbl: { fontSize: 11, fontWeight: '600', color: '#64748B' },
  modalKpiSub: { fontSize: 9.5, color: '#94A3B8', marginTop: 2 },
  // Dòng thời gian (Timeline) chi tiết các phiên đo trong ngày bên trong Modal
  timelineSection: { marginBottom: 16 },
  timelineSectionTitle: { fontSize: 13.5, fontWeight: '800' },
  timelineSectionSub: { fontSize: 11, marginTop: 1 },
  timelineRow: { flexDirection: 'row', marginBottom: 8 },
  timelineLeftCol: { width: 18, alignItems: 'center', paddingTop: 8 },
  timelineDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#2563EB' },
  timelineLine: { width: 1.5, flex: 1, backgroundColor: '#CBD5E1', marginTop: 2 },
  timelineContentCard: { flex: 1, borderRadius: 10, borderWidth: 1, padding: 10, marginLeft: 6 },
  timelineCardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  timeBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#EFF6FF', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, gap: 3 },
  timeBadgeText: { fontSize: 11, fontWeight: '700', color: '#2563EB' },
  timelineSessionText: { fontSize: 11.5, fontWeight: '600', flex: 1 },
  timelineMetricsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  miniMetricChip: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderWidth: StyleSheet.hairlineWidth, borderColor: '#CBD5E1', paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6, gap: 3 },
  miniMetricText: { fontSize: 10.5, fontWeight: '700', color: '#334155' },
  // Hộp ghi chú nhận định của bác sĩ & cụm nút chân modal
  modalDoctorNoteBox: { borderRadius: 12, borderWidth: 1, padding: 12, marginBottom: 14 },
  modalDoctorNoteTitle: { fontSize: 12.5, fontWeight: '700', color: '#1E40AF' },
  modalDoctorNoteContent: { fontSize: 11.5, lineHeight: 17 },
  modalFooter: { padding: 14, borderTopWidth: StyleSheet.hairlineWidth },
  modalFilterDayActionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#EFF6FF', borderWidth: 1.5, borderColor: '#2563EB', paddingVertical: 10, borderRadius: 10 },
  modalFilterDayActionBtnText: { color: '#2563EB', fontSize: 13, fontWeight: '700' },
  modalCloseFullBtn: { backgroundColor: '#2563EB', paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  modalCloseFullBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  dayOptionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12, borderRadius: 12, marginBottom: 8 },
  dayOptionDate: { fontSize: 14, fontWeight: '800' },
  dayOptionSub: { fontSize: 11.5, marginTop: 2 },
  dayOptionDetailBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#EFF6FF', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#BFDBFE', gap: 2 },
  dayOptionDetailBtnText: { fontSize: 11, fontWeight: '700', color: '#2563EB' },

  // ---- 6. Lưới lịch tháng chọn ngày (7 cột x 14.285%) bên trong modal lọc dữ liệu ----
  calendarCard: { borderRadius: 14, borderWidth: 1, padding: 12, marginTop: 4 },
  calendarMonthBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  calendarNavBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  calendarMonthTitle: { fontSize: 14, fontWeight: '800' },
  calendarWeekRow: { flexDirection: 'row', marginBottom: 6 },
  calendarWeekCell: { width: '14.285%', alignItems: 'center' },
  calendarWeekText: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarDayCell: { width: '14.285%', height: 38, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  calendarDayText: { fontSize: 13, fontWeight: '700' },
  calendarDot: { width: 5, height: 5, borderRadius: 2.5, marginTop: 2 },
  calendarLegendRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#CBD5E1' },
  calendarLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  calendarLegendText: { fontSize: 11, color: '#64748B', fontWeight: '600' },
});
