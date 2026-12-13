/**
 * ============================================================================
 * TỔNG QUAN FILE: AlertDetailModal.styles.ts (apps/mobile/src/features/alerts/components)
 * ============================================================================
 * - Vai trò: Định nghĩa bộ `StyleSheet` bố cục và giao diện cho modal xem nhanh
 *   chi tiết lâm sàng của một cảnh báo/sự cố sức khỏe hoặc camera.
 * - Ai gọi / Nơi sử dụng:
 *   + `AlertDetailModal.tsx` (import `{ styles }`) — hiển thị khi người dùng
 *     chạm vào một thẻ sự cố trong màn hình Danh sách Cảnh báo (`AlertsListScreen`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Xuất object `styles` tĩnh thiết kế mặc định theo nền sáng (`#FFFFFF`, `#F8FAFC`)
 *     kết hợp token `Colors.primary` từ `../../../theme/colors`.
 *   + Khi bật Dark Mode, `AlertDetailModal.tsx` ghép mảng style `[styles.xxx, isDarkMode && { ... }]`
 *     bằng bảng màu `colors` từ `useTheme()` để ghi đè nền và màu chữ phù hợp.
 * ============================================================================
 */
// AlertDetailModal.styles.ts
import { StyleSheet } from 'react-native';
import { Colors } from '../../../theme/colors';

export const styles = StyleSheet.create({
  // ---- 1. Lớp phủ nền mờ & khung thẻ Modal chính ----
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  // Thẻ hộp thoại căn giữa màn hình, giới hạn chiều rộng tối đa 420px cho màn lớn/tablet
  alertDetailModalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 8,
  },

  // ---- 2. Phần đầu Modal: Icon cảnh báo, tiêu đề, badge mức độ & nút đóng ----
  alertDetailHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  // Vòng tròn chứa biểu tượng loại cảnh báo (té ngã, nhịp tim, SpO2...)
  alertDetailIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  alertDetailTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#0F172A',
    lineHeight: 20,
  },
  // Nhãn phân loại mức độ nghiêm trọng (Khẩn cấp / Cảnh báo / Thông tin)
  alertDetailSeverityBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  alertDetailSeverityText: {
    fontSize: 11,
    fontWeight: '700',
  },
  // Nút tròn đóng modal góc trên bên phải
  alertDetailCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F1F5F9',
  },

  // ---- 3. Khối mô tả diễn biến cảnh báo & tiêu đề từng phần ----
  alertDetailSection: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  alertDetailSectionTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#1E293B',
  },
  alertDetailBody: {
    fontSize: 13,
    color: '#334155',
    lineHeight: 18,
  },
  // Nhãn phụ chữ nhỏ in hoa nhẹ phân tách các khối thông tin
  alertDetailSectionSub: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: 0.5,
    marginBottom: 6,
  },

  // ---- 4. Lưới các ô chỉ số sinh hiệu tức thì tại thời điểm xảy ra cảnh báo ----
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  // Mỗi ô chỉ số (Nhịp tim, SpO2, Huyết áp...) tự co giãn tối thiểu 90px
  metricGridItem: {
    flex: 1,
    minWidth: 90,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metricGridLabel: {
    fontSize: 10,
    color: '#64748B',
    marginTop: 2,
    fontWeight: '600',
    textAlign: 'center',
  },
  metricGridValue: {
    fontSize: 13,
    fontWeight: '800',
    marginTop: 2,
    textAlign: 'center',
  },

  // ---- 5. Khung khuyến nghị lâm sàng do AI phân tích ----
  aiAdviceBox: {
    marginTop: 10,
    backgroundColor: '#FFF7ED',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#FFEDD5',
  },
  aiAdviceHeader: {
    fontSize: 12,
    fontWeight: '700',
    color: '#EA580C',
  },
  aiAdviceText: {
    fontSize: 12,
    color: '#9A3412',
    lineHeight: 17,
  },

  // ---- 6. Hàng metadata thiết bị phát hiện & thời gian ghi nhận ----
  deviceMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 10,
    paddingHorizontal: 4,
  },
  deviceMetaText: {
    fontSize: 11,
    color: '#94A3B8',
  },

  // ---- 7. Chân Modal: trạng thái đã xử lý, nút xác nhận, nút phụ & badge người cao tuổi ----
  alertDetailFooter: {
    marginTop: 14,
    gap: 8,
  },
  // Hộp xanh lá hiển thị thông tin người đã xác nhận xử lý sự cố
  handledStatusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ECFDF5',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  handledStatusText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
    flex: 1,
  },
  // Nút hành động chính đánh dấu "Tôi đã xác nhận & xử lý"
  confirmHandledBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16A34A',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    shadowColor: '#16A34A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  confirmHandledBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  // Nút liên kết phụ chuyển sang màn hình chi tiết sự cố đầy đủ
  secondaryDetailBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  secondaryDetailBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
  },
  // Nhãn xanh ngọc hiển thị tên người cao tuổi liên quan đến cảnh báo
  patientBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#CCFBF1',
    maxWidth: '100%',
  },
  patientBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0F766E',
  },
});
