/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthDetailScreen.styles.ts (apps/mobile/src/features/health/screens)
 * ============================================================================
 * - Vai trò: Định nghĩa bộ `StyleSheet` giao diện cho khung màn hình Chi tiết
 *   Sức khỏe (`HealthDetailScreen`) cùng thanh tiêu đề, dải chọn người cao tuổi,
 *   thanh chuyển đổi khoảng thời gian và banner trạng thái vòng đeo tay.
 * - Ai gọi / Nơi sử dụng:
 *   + `HealthDetailScreen.tsx`: dùng `styles.safeArea` và `styles.scrollContent`.
 *   + `HealthDetailBanners.tsx`: dùng cho 4 subcomponent (`HealthDetailHeaderBar`,
 *     `HealthPatientChips`, `HealthBandStatusBanner`, `HealthRangeSelector`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Khai báo style mặc định theo Light Theme cùng màu thương hiệu `Colors`
 *     từ `../../../theme/colors`.
 *   + Khi `isDarkMode = true`, các component trong `HealthDetailBanners.tsx` và
 *     `HealthDetailScreen.tsx` ghi đè nền/viền/chữ theo `colors` từ `useTheme()`.
 * ============================================================================
 */
// Bảng style cho màn hình Chi tiết sức khỏe (header, chip chọn bệnh nhân, bộ lọc thời gian và banner vòng tay)
import { StyleSheet } from 'react-native';
import { Colors } from '../../../theme/colors';

export const styles = StyleSheet.create({
  // ---- 1. Khung vùng an toàn & thanh tiêu đề điều hướng trên cùng ----
  // Khung màn hình và thanh tiêu đề phía trên
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 8,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  headerSubtitle: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 1,
  },

  // ---- 2. Hàng chip chọn nhanh từng người cao tuổi & nút làm mới dữ liệu ----
  // Hàng chip chọn người cao tuổi trong nhà
  patientChipsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
    paddingHorizontal: 2,
  },
  patientChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
  },
  patientChipActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  patientChipInactive: {
    backgroundColor: '#FFFFFF',
    borderColor: '#E2E8F0',
  },
  patientChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  patientChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  // Nút tròn làm mới (refresh) dữ liệu sinh hiệu trên thanh header
  refreshBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ---- 3. Vùng cuộn nội dung chính của màn hình ----
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
  },

  // ---- 4. Thanh chọn khung thời gian dạng Segmented Control (Hôm nay / 7 ngày / 30 ngày) ----
  // Thanh chọn khung thời gian (ngày / tuần / tháng)
  rangeSelector: {
    flexDirection: 'row',
    backgroundColor: '#E2E8F0',
    borderRadius: 12,
    padding: 3,
    marginBottom: 14,
  },
  rangePill: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 10,
    alignItems: 'center',
  },
  rangePillActive: {
    backgroundColor: '#FFFFFF',
  },
  rangePillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  rangePillTextActive: {
    fontWeight: '700',
    color: '#0F172A',
  },

  // ---- 5. Banner cảnh báo chưa gán vòng tay & banner trạng thái kết nối BLE/Server ----
  // Banner cảnh báo chưa gán vòng tay và trạng thái kết nối BLE/di động
  unassignedBandBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 12,
    padding: 12,
    gap: 10,
    marginBottom: 14,
  },
  unassignedBandTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#B45309',
    marginBottom: 2,
  },
  unassignedBandText: {
    fontSize: 12,
    lineHeight: 17,
    color: '#78350F',
  },
  connectionModeBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  connectionModeTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1E293B',
  },
  connectionModeSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
    lineHeight: 16,
  },
});
