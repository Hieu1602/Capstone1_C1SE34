/**
 * ============================================================================
 * TỔNG QUAN FILE: AlertsListScreen.styles.ts (apps/mobile/src/features/alerts/screens)
 * ============================================================================
 * - Vai trò: Định nghĩa bộ `StyleSheet` giao diện cho màn hình Danh sách Cảnh báo
 *   & Nhắc thuốc (`AlertsListScreen`) và phần Header + thanh bộ lọc của màn hình này.
 * - Ai gọi / Nơi sử dụng:
 *   + `AlertsListScreen.tsx`: dùng `styles.safeArea` và `styles.listContainer` cho `FlatList`.
 *   + `AlertsListHeader.tsx`: dùng các style thanh tiêu đề trên cùng (`topHeader`, nút đọc hết,
 *     nút mở nhanh camera) và thanh cuộn ngang bộ lọc (`filterBarContainer`, `filterPill*`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Định nghĩa bố cục tĩnh mặc định theo Light Theme kết hợp `Colors` từ `../../../theme/colors`.
 *   + Khi chế độ tối được bật qua `useTheme()`, các component gọi sẽ nối thêm màu `colors`
 *     động (nền, viền, chữ) đè lên `styles.*` bằng cú pháp mảng style.
 * ============================================================================
 */
// AlertsListScreen.styles.ts
import { StyleSheet } from 'react-native';
import { Colors } from '../../../theme/colors';

export const styles = StyleSheet.create({
  // ---- 1. Khung vùng an toàn gốc của màn hình ----
  safeArea: { flex: 1, backgroundColor: '#F8FAFC' },

  // ---- 2. Thanh tiêu đề trên cùng (Header) & cụm nút thao tác nhanh ----
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  headerLeftRow: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 },
  headerTitleCol: { flex: 1, marginRight: 4 },
  headerTitle: { fontSize: 16.5, fontWeight: '800', color: Colors.textPrimary, letterSpacing: -0.3 },
  headerSubtitle: { fontSize: 11, color: '#94A3B8', marginTop: 2, fontWeight: '500' },
  headerRightActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // Nút "Đọc tất cả" tông cam nhạt giúp đánh dấu đã xem toàn bộ cảnh báo
  markAllReadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#FFF4EC',
    borderWidth: 1,
    borderColor: '#FED7AA',
  },
  markAllReadText: { fontSize: 11, fontWeight: '700', color: '#EA580C' },
  // Nút tắt chuyển nhanh sang xem trực tiếp Camera khi cần kiểm tra sự cố
  cameraQuickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.primary,
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 4,
  },
  cameraQuickText: { color: '#FFF', fontSize: 11.5, fontWeight: '700' },

  // ---- 3. Thanh bộ lọc ngang các loại cảnh báo (Tất cả / Khẩn cấp / Thuốc...) ----
  filterBarContainer: { backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  filterBarScroll: { flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10, gap: 8, alignItems: 'center' },
  filterPill: {
    paddingVertical: 7,
    paddingHorizontal: 13,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Trạng thái pill đang chọn chung (tông cam thương hiệu)
  filterPillActive: { backgroundColor: '#FFF4EC', borderColor: '#FF6B00', borderWidth: 1.5 },
  // Trạng thái pill đang chọn riêng cho tab Nhắc uống thuốc (tông xanh lá y tế)
  filterPillActiveMed: { backgroundColor: '#ECFDF5', borderColor: '#10B981', borderWidth: 1.5 },
  filterText: { fontSize: 12, fontWeight: '600', color: '#64748B' },
  filterTextActive: { color: '#FF6B00', fontWeight: '700' },

  // ---- 4. Khoảng đệm cho danh sách FlatList các thẻ thông báo ----
  listContainer: { padding: 16, gap: 12, paddingBottom: 40 },
});
