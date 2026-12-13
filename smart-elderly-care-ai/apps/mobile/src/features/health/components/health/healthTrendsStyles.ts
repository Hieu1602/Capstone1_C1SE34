/**
 * ============================================================================
 * TỔNG QUAN FILE: healthTrendsStyles.ts (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Định nghĩa `healthTrendsStyles` cho khối "Xu hướng sinh hiệu hôm nay"
 *   trên Trang chủ gia đình: tiêu đề chuẩn y khoa, cặp thẻ biểu đồ mini
 *   (Nhịp tim 12h & Phân bổ vận động) và thước đo SpO2.
 * - Ai gọi / Nơi sử dụng:
 *   + `HealthTrendsCard.tsx`: dùng cho phần tiêu đề khối & hàng chứa 2 thẻ mini.
 *   + `HeartRateMiniCard.tsx`: dùng cho thẻ biểu đồ đường/cột nhịp tim và trạng thái rỗng.
 *   + `ActivityMiniCard.tsx`: dùng cho thanh tiến trình xếp chồng (Stacked Bar) & chú giải vận động.
 *   + `Spo2RulerCard.tsx`: dùng cho thẻ thước đo phân vùng SpO2 và kim chỉ mốc phần trăm.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Sử dụng token `Colors` và `Shadows.soft` (tự động chọn CSS `boxShadow` trên Web
 *     hoặc `elevation` trên Native) từ `../../../../theme/colors`.
 *   + Hỗ trợ Dark Mode bằng cách các component con ghép thêm màu `colors` từ `useTheme()`.
 * ============================================================================
 */
// Bảng style cho phần biểu đồ xu hướng sức khỏe (nhịp tim, vận động, thước đo SpO2)
import { StyleSheet } from 'react-native';
import { Colors, Shadows } from '../../../../theme/colors';

export const healthTrendsStyles = StyleSheet.create({
  // ---- 1. Phần tiêu đề khối & badge trạng thái chuẩn y khoa ----
  // Phần tiêu đề và badge chuẩn y khoa của mục xu hướng
  trendSectionContainer: {
    marginTop: 18,
    marginBottom: 8,
  },
  trendSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  trendSectionTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  trendStandardBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  trendStandardBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
  },

  // ---- 2. Hàng 2 thẻ biểu đồ mini cạnh nhau (Nhịp tim 12h & Phân bổ vận động) ----
  // Hàng thẻ biểu đồ mini (nhịp tim & phân bổ vận động)
  miniChartsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  miniChartCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    ...Shadows.soft,
  },
  miniCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  miniCardTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  miniCardBadge: {
    backgroundColor: Colors.primaryLight,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  miniCardBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: Colors.primary,
  },
  // Vùng vẽ đồ thị SVG nhịp tim (cao cố định 78px để cân bằng chiều cao với thẻ bên cạnh)
  miniBarChartArea: {
    height: 78,
    justifyContent: 'center',
    position: 'relative',
    marginVertical: 4,
  },
  lineTimeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 3,
    paddingHorizontal: 2,
  },
  // Khung hiển thị thông báo khi chưa có dữ liệu đo từ Database
  miniEmptyBox: {
    height: 78,
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: 4,
  },
  miniEmptyText: {
    fontSize: 10,
    fontWeight: '500',
    color: '#94A3B8',
  },
  miniBarTimeText: {
    fontSize: 8,
    color: '#94A3B8',
    marginTop: 3,
    fontWeight: '500',
  },
  miniCardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#F8FAFC',
  },
  miniStatusDotGreen: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#10B981',
  },
  miniStatusNote: {
    fontSize: 10,
    color: '#64748B',
    fontWeight: '500',
  },

  // ---- 3. Thanh xếp chồng (Stacked Bar), chú giải & tóm tắt mức độ vận động ----
  // Thanh tiến trình xếp chồng và chú giải phân bổ hoạt động
  stackedBarTrack: {
    height: 12,
    flexDirection: 'row',
    borderRadius: 6,
    overflow: 'hidden',
    marginTop: 10,
    marginBottom: 8,
  },
  stackedSegment: {
    height: '100%',
  },
  stackedLegendGrid: {
    gap: 4,
    marginBottom: 8,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  legendText: {
    fontSize: 10,
    color: Colors.textSecondary,
    fontWeight: '500',
  },
  // Hộp tóm tắt tổng bước chân / số phút vận động (đẩy xuống sát đáy thẻ nhờ marginTop: 'auto')
  activitySummaryCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 6,
    alignItems: 'center',
    marginTop: 'auto',
  },
  activitySummaryText: {
    fontSize: 10,
    color: Colors.textSecondary,
    fontWeight: '500',
  },
  boldGreen: {
    fontWeight: '700',
    color: '#10B981',
  },
  boldBlue: {
    fontWeight: '700',
    color: '#0284C7',
  },

  // ---- 4. Thẻ thước đo nồng độ oxy máu SpO2 (vùng cảnh báo/an toàn & kim chỉ) ----
  // Thẻ thước đo nồng độ oxy máu SpO2 và kim chỉ mốc
  spo2GaugeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    marginBottom: 16,
    ...Shadows.soft,
  },
  spo2CardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  spo2IconCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  spo2CardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  spo2BadgeGreen: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    flexShrink: 0,
  },
  spo2BadgeGreenText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
  },
  rulerContainer: {
    marginBottom: 10,
  },
  // Thanh thước chia 2 vùng: cam nhạt (cảnh báo < 95%) và xanh lá (an toàn >= 95%)
  rulerTrackBg: {
    height: 14,
    flexDirection: 'row',
    borderRadius: 7,
    overflow: 'visible',
    position: 'relative',
    marginBottom: 6,
  },
  rulerZoneWarning: {
    flex: 50,
    height: 14,
    borderTopLeftRadius: 7,
    borderBottomLeftRadius: 7,
    backgroundColor: '#FED7AA',
  },
  rulerZoneSafe: {
    flex: 50,
    height: 14,
    borderTopRightRadius: 7,
    borderBottomRightRadius: 7,
    backgroundColor: '#86EFAC',
  },
  // Kim chỉ vị trí SpO2 hiện tại đặt tuyệt đối theo % dọc thanh thước
  rulerMarkerPin: {
    position: 'absolute',
    top: -6,
    marginLeft: -7,
    alignItems: 'center',
    zIndex: 2,
  },
  // Tam giác mũi tên tạo bằng kỹ thuật CSS border trong suốt 2 bên
  rulerPointerArrow: {
    width: 0,
    height: 0,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderTopWidth: 6,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: '#15803D',
  },
  rulerPointerDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#15803D',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    marginTop: 1,
    ...Shadows.soft,
  },
  rulerTicksRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    marginTop: 8,
  },
  rulerTickText: {
    fontSize: 10,
    color: '#94A3B8',
    fontWeight: '500',
  },
  spo2FooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F8FAFC',
  },
  spo2FooterNote: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontWeight: '500',
  },
});
