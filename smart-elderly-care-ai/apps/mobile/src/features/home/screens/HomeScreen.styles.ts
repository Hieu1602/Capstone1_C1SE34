// Bảng style cho màn hình Trang chủ (header, toast chế độ an ninh và hàng nút chọn chế độ nhà)
import { StyleSheet } from 'react-native';
import { Colors, Shadows } from '../../../theme/colors';

export const styles = StyleSheet.create({
  // Khung an toàn và thông báo nổi khi đổi chế độ bảo vệ
  safeArea: { flex: 1, backgroundColor: Colors.background },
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
  iconCircleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  redBadgeDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: Colors.danger,
  },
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
