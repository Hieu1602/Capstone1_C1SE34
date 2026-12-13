/**
 * ============================================================================
 * TỔNG QUAN FILE: DoctorHomeComponents.styles.ts (apps/mobile/src/features/doctor/components)
 * ============================================================================
 * - Vai trò: Định nghĩa `doctorHomeStyles` cho các khối giao diện chính trên
 *   màn hình Trang chủ Bác sĩ (lời mời vào nhà, banner lịch khám hôm nay,
 *   cảnh báo lâm sàng, dải avatar chọn bệnh nhân và thẻ Hero sinh hiệu).
 * - Ai gọi / Nơi sử dụng:
 *   + `DoctorHomeComponents.tsx`: dùng cho `DoctorInviteCard`, `ClinicalWarningsSection`,
 *     `PatientQuickSelector` và thẻ Hero tổng quan bệnh nhân.
 *   + `DoctorHomeScheduleBanner.tsx`: dùng cho `TodayScheduleBanner`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Giữ bố cục tĩnh và các màu chủ đạo xanh y tế (`#1D4ED8`, `#1E40AF`, `#2563EB`);
 *     các thành phần nền/chữ phụ được truyền động qua `colors` / `isDarkMode` tại component gọi.
 * ============================================================================
 */
// Bảng style cho các component trên màn hình Trang chủ Bác sĩ
import { StyleSheet } from 'react-native';

export const doctorHomeStyles = StyleSheet.create({
  // ---- 1. Tiêu đề từng phân khu & liên kết "Xem tất cả" ----
  sectionArea: { marginBottom: 16 },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  sectionTitle: { fontSize: 14.5, fontWeight: '800' },
  seeAllText: { fontSize: 12, fontWeight: '700', color: '#2563EB' },

  // ---- 2. Thẻ lời mời tham gia hộ gia đình với vai trò Bác sĩ gia đình ----
  inviteCard: { borderRadius: 18, borderWidth: 1.5, padding: 14, marginBottom: 14 },
  inviteCardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 12 },
  inviteIconCircle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  inviteCardTitle: { fontSize: 13.5, fontWeight: '700' },
  pendingBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  pendingBadgeText: { color: '#D97706', fontSize: 10, fontWeight: '700' },
  inviteCardMessage: { fontSize: 12, marginTop: 4, lineHeight: 16 },
  inviteBtnRow: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  inviteRejectBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1 },
  inviteRejectBtnText: { color: '#DC2626', fontSize: 11.5, fontWeight: '700' },
  inviteAcceptBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8 },
  inviteAcceptBtnText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '700' },

  // ---- 3. Banner lịch khám hôm nay (nền xanh dương kèm ảnh bác sĩ & trạng thái trống) ----
  scheduleBannerCard: {
    borderRadius: 20,
    backgroundColor: '#1D4ED8',
    overflow: 'hidden',
    position: 'relative',
    height: 156,
    minHeight: 148,
    maxHeight: 168,
    flexDirection: 'row',
    shadowColor: '#1D4ED8',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 4,
  },
  // Lớp phủ xanh dương đảm bảo độ tương phản chữ trắng trên banner
  cardGradientLayer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(29, 78, 216, 0.95)' },
  bannerLeftContent: { flex: 1, padding: 16, zIndex: 2, justifyContent: 'center' },
  nextTagBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.22)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, alignSelf: 'flex-start', marginBottom: 6 },
  nextTagText: { color: '#FFFFFF', fontSize: 10.5, fontWeight: '700' },
  bannerPatientName: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginBottom: 2 },
  bannerReasonText: { color: 'rgba(255,255,255,0.85)', fontSize: 11.5, marginBottom: 8 },
  bannerTimeContainer: { flexDirection: 'row', alignItems: 'center' },
  bannerTimeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  bannerRightImageWrap: { width: 115, height: '100%', position: 'relative', overflow: 'hidden', flexShrink: 0 },
  doctorBannerImage: { width: 115, height: '100%' },
  imageFadeOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(29, 78, 216, 0.25)' },
  // Nội dung hiển thị trên banner khi hôm nay chưa có lịch hẹn nào
  emptyCardTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', marginBottom: 2 },
  emptyCardSub: { color: 'rgba(255,255,255,0.85)', fontSize: 11, marginBottom: 10, lineHeight: 15 },
  btnWhiteAddSchedule: { backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' },
  btnWhiteAddScheduleText: { color: '#2563EB', fontSize: 11.5, fontWeight: '700' },

  // ---- 4. Thẻ cảnh báo bệnh nhân có chỉ số bất thường cần lưu ý lâm sàng ----
  warningAlertCard: {
    borderRadius: 18,
    borderWidth: 1.5,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  warningAlertTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  warningIconSquare: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  warningPatientName: { fontSize: 13.5, fontWeight: '700', marginBottom: 2 },
  warningVitalText: { fontSize: 12, color: '#64748B' },
  warningActionRow: { flexDirection: 'row', gap: 8 },
  btnOutlineRecord: { flex: 1, paddingVertical: 7, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btnOutlineRecordText: { fontSize: 11.5, fontWeight: '700', color: '#2563EB' },
  btnPrimaryAppt: { flex: 1, backgroundColor: '#2563EB', paddingVertical: 7, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  btnPrimaryApptText: { fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' },

  // ---- 5. Dải avatar cuộn ngang chọn nhanh bệnh nhân đang theo dõi ----
  patientSelectorSection: { marginBottom: 14 },
  sectionHeaderCompact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  selectorHeading: { fontSize: 14, fontWeight: '800' },
  patientAvatarStrip: { gap: 10, paddingVertical: 4 },
  avatarPillItem: { alignItems: 'center', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: 'transparent', minWidth: 70 },
  stripAvatarRing: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center', padding: 2, marginBottom: 6 },
  stripAvatarImg: { width: '100%', height: '100%', borderRadius: 22 },
  stripAvatarPlaceholder: { width: '100%', height: '100%', borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  stripAvatarLetter: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  stripPatientName: { fontSize: 11, fontWeight: '600' },

  // ---- 6. Thẻ Hero hiển thị điểm an toàn & cụm ô kính mờ (Glass Pills) sinh hiệu ----
  heroHealthCard: {
    width: '100%',
    minWidth: 0,
    borderRadius: 20,
    backgroundColor: '#1E40AF',
    borderWidth: 1,
    borderColor: '#1D4ED8',
    padding: 16,
    marginBottom: 16,
  },
  heroCardTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  // Vòng tròn điểm an toàn (Safety Score) nổi bật bên trái thẻ Hero
  heroScoreCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: 2.5,
    borderColor: '#34D399',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  heroScoreVal: { color: '#FFFFFF', fontSize: 19, fontWeight: '800', lineHeight: 22 },
  heroScoreMax: { color: 'rgba(219, 234, 254, 0.85)', fontSize: 10.5, fontWeight: '700' },
  heroPatientMeta: { flex: 1, minWidth: 0 },
  heroStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 12,
    alignSelf: 'flex-start',
    marginBottom: 5,
    gap: 5,
  },
  heroStatusDot: { width: 6, height: 6, borderRadius: 3 },
  heroStatusText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '700' },
  heroPatientName: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', lineHeight: 21 },
  heroAddressText: { color: 'rgba(219, 234, 254, 0.88)', fontSize: 12, marginTop: 2 },
  heroChevronWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  // Hàng các thẻ kính mờ bán trong suốt hiển thị nhịp tim, SpO2, huyết áp
  glassPillsRow: { flexDirection: 'row', width: '100%', minWidth: 0, gap: 8 },
  glassPill: {
    flexBasis: 0,
    minWidth: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'flex-start',
  },
  pillIconRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 },
  glassPillLabel: { color: 'rgba(224, 242, 254, 0.9)', fontSize: 11.5, fontWeight: '600' },
  glassPillVal: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '800', lineHeight: 19 },
  glassPillValCompact: { fontSize: 12, lineHeight: 17, fontWeight: '700' },
});
