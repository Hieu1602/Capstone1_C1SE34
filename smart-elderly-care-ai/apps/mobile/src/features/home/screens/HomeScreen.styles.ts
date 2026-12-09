/**
 * ============================================================================
 * TỔNG QUAN FILE: HomeScreen.styles.ts (apps/mobile/src/features/home/screens)
 * ============================================================================
 * - Vai trò: Định nghĩa bộ `StyleSheet` cho khung màn hình Trang chủ gia đình
 *   (`HomeScreen`), thông báo nổi chuyển chế độ an ninh, thanh tiêu đề trên cùng
 *   và hàng nút chuyển nhanh chế độ bảo vệ ngôi nhà.
 * - Ai gọi / Nơi sử dụng:
 *   + `HomeScreen.tsx`: dùng `styles.safeArea` và `styles.scrollContent`.
 *   + `HomeScreenHeader.tsx`: dùng cho 3 subcomponent (`HomeModeToast`,
 *     `HomeTopHeader`, `HomeSecurityModesRow`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Sử dụng token `Colors` và `Shadows.card` / `Shadows.soft` từ `../../../theme/colors`.
 *   + Khi bật Dark Mode, `HomeScreen.tsx` và `HomeScreenHeader.tsx` nối thêm màu
 *     từ `useTheme()` (`colors.background`, `colors.textPrimary`, ...) đè lên style mặc định.
 * ============================================================================
 */
// Bảng style cho màn hình Trang chủ (header, toast chế độ an ninh và hàng nút chọn chế độ nhà)
import { StyleSheet } from 'react-native';
import { Colors, Shadows } from '../../../theme/colors';

export const styles = StyleSheet.create({
  // ---- 1. Khung an toàn gốc & thông báo nổi (Toast) khi đổi chế độ bảo vệ ----
  // Khung an toàn và thông báo nổi khi đổi chế độ bảo vệ
  safeArea: { flex: 1, backgroundColor: Colors.background },
  // Hộp Toast đặt tuyệt đối phía dưới thanh Header (`zIndex: 999`) để hiện phản hồi tức thì
  modeToastContainer: {
    position: 'absolute',
    top: 56,
    left: 16,
    right: 16,
    zIndex: 999,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    ...Shadows.card,
  },
  modeToastHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  modeToastTitle: { fontSize: 13, fontWeight: '800' },
  modeToastBody: { fontSize: 11.5, lineHeight: 16 },

  // ---- 2. Thanh tiêu đề trên cùng (Tên ngôi nhà & cụm nút thao tác nhanh bên phải) ----
  // Thanh tiêu đề trên cùng gồm tên nhà và các nút thao tác nhanh
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
  },
  houseTitleRow: { flexDirection: 'row', alignItems: 'center' },
  houseTitleText: { fontSize: 22, fontWeight: '800', color: Colors.textPrimary },
  topRightActions: { flexDirection: 'row', alignItems: 'center' },
  // Nút tròn chứa icon (đổi theme Sáng/Tối, chuông thông báo, thêm thiết bị)
  iconCircleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  // Chấm đỏ báo có cảnh báo/thông báo mới chưa đọc trên icon chuông
  redBadgeDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: Colors.danger,
  },

  // ---- 3. Vùng cuộn chính & hàng nút chuyển chế độ an ninh (Ra ngoài / Ở nhà / Tạm tắt / Tạm hoãn) ----
  // Vùng cuộn chính và hàng nút chuyển chế độ an ninh (Xa / Ở nhà / Tạm tắt)
  scrollContent: { paddingHorizontal: 16, paddingBottom: 70 },
  modesRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, marginBottom: 16 },
  modePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  // Các biến thể màu theo trạng thái kích hoạt của từng nút chế độ nhà
  modePillActiveAway: { backgroundColor: '#ECFDF5', borderColor: '#10B981', opacity: 1, ...Shadows.soft },
  modePillActiveHome: { backgroundColor: '#EFF6FF', borderColor: '#3B82F6', opacity: 1, ...Shadows.soft },
  modePillActiveDisarm: { backgroundColor: '#F1F5F9', borderColor: '#64748B', opacity: 1, ...Shadows.soft },
  modePillInactive: { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0', opacity: 0.6 },
  modePillActiveSnooze: { backgroundColor: '#FFFBEB', borderColor: '#F59E0B', opacity: 1, ...Shadows.soft },
  modeIconCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 6,
  },
  modePillText: { fontSize: 13, fontWeight: '700' },
});
