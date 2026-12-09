/**
 * ============================================================================
 * TỔNG QUAN FILE: timelineScrubberStyles.ts (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Định nghĩa `timelineScrubberStyles` cho thành phần thanh trượt tua
 *   dòng thời gian sinh hiệu trong ngày (giúp người dùng kéo xem lại nhịp tim,
 *   SpO2, huyết áp theo từng mốc giờ từ 00:00 đến 23:55).
 * - Ai gọi / Nơi sử dụng:
 *   + `HealthTimelineScrubber.tsx`: dùng cho khung thẻ, header giờ đang chọn,
 *     thanh trượt tương tác `PanResponder` và hàng nút chọn nhanh Sáng/Trưa/Chiều/Tối.
 *   + `HealthTimelineVitalCard.tsx`: dùng cho hộp hiển thị chỉ số nổi bật tại mốc
 *     đã chọn và hộp trạng thái trống khi ngày/mốc giờ chưa có dữ liệu đo.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Dùng `Shadows.soft` từ `../../../../theme/colors` cho bóng thẻ chính.
 *   + Màu nền thẻ, rãnh trượt, nút chọn nhanh và hộp chỉ số được ghép thêm màu động
 *     `colors` khi bật Dark Mode ở component gọi.
 * ============================================================================
 */
// Bảng style cho thanh trượt tua mốc thời gian sinh hiệu trong ngày
import { StyleSheet } from 'react-native';
import { Shadows } from '../../../../theme/colors';

export const timelineScrubberStyles = StyleSheet.create({
  // ---- 1. Khung thẻ chính, tiêu đề & badge hiển thị mốc giờ đang chọn ----
  // Khung thẻ chính và tiêu đề kèm badge giờ đang chọn
  timelineCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...Shadows.soft,
  },
  timelineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  timelineTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  timelineIconDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  timelineTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  timelineSub: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 12,
  },
  // Badge nền xanh nhạt hiển thị chính xác giờ:phút hiện tại của con trỏ trượt
  timeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  timeBadgeText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#2563EB',
  },

  // ---- 2. Khu vực thanh trượt tua mốc thời gian (Track, Progress, Thumb & Nhãn trục) ----
  // Khu vực thanh trượt tua mốc thời gian và nút kéo
  sliderContainer: {
    marginBottom: 12,
  },
  // Vùng chạm cao 38px giúp người lớn tuổi hoặc người chăm sóc dễ kéo thanh trượt hơn
  sliderTouchArea: {
    height: 38,
    justifyContent: 'center',
    position: 'relative',
  },
  sliderMockTrack: {
    height: 8,
    backgroundColor: '#E2E8F0',
    borderRadius: 4,
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
  },
  sliderMockProgress: {
    height: 8,
    backgroundColor: '#2563EB',
    borderRadius: 4,
  },
  // Nút tròn kéo trượt (Thumb) nổi lên trên thanh tiến trình, vị trí `left` tính động theo phút
  sliderMockThumb: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#2563EB',
    borderWidth: 3,
    borderColor: '#FFF',
    top: 7,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
  },
  sliderLabelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  sliderLabelText: {
    fontSize: 10,
    fontWeight: '600',
  },

  // ---- 3. Hàng nút chọn nhanh khung giờ trong ngày (Sáng / Trưa / Chiều / Tối) ----
  // Hàng nút chọn nhanh khung giờ trong ngày
  quickJumpRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 12,
  },
  quickJumpBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickJumpBtnActive: {
    backgroundColor: '#DBEAFE',
    borderWidth: 1,
    borderColor: '#3B82F6',
  },
  quickJumpBtnText: {
    fontSize: 11,
    fontWeight: '600',
  },
  quickJumpBtnTextActive: {
    color: '#1D4ED8',
    fontWeight: '700',
  },

  // ---- 4. Hộp hiển thị chỉ số nổi bật tại mốc thời gian & hộp trạng thái trống ----
  // Hộp hiển thị chỉ số nổi bật tại mốc thời gian đang chọn và trạng thái rỗng
  highlightBox: {
    borderRadius: 12,
    borderWidth: 1.5,
    padding: 12,
  },
  highlightHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  highlightTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  highlightBadge: {
    backgroundColor: 'rgba(37, 99, 235, 0.12)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  highlightBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563EB',
  },
  highlightStatsGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  highlightStatCol: {
    alignItems: 'center',
    flex: 1,
  },
  highlightStatLabel: {
    fontSize: 10,
    fontWeight: '600',
    marginBottom: 3,
  },
  highlightStatVal: {
    fontSize: 13,
    fontWeight: '800',
  },
  highlightStatDivider: {
    width: 1,
    height: 24,
  },
  // Khung viền nét đứt thông báo khi ngày đang xem không có bản ghi sinh hiệu
  timelineEmptyBox: {
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 8,
  },
  timelineEmptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 4,
    textAlign: 'center',
  },
  timelineEmptySub: {
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
});
