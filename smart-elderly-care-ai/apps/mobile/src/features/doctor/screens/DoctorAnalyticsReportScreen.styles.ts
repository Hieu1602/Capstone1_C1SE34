// src/features/doctor/screens/DoctorAnalyticsReportScreen.styles.ts
// Bộ StyleSheet cho màn hình báo cáo thống kê và xuất dữ liệu của Bác sĩ
import { StyleSheet } from 'react-native';

export const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  roundBackBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  reloadBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  detailHeaderTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  backBtnText: { fontSize: 13, fontWeight: '700', color: '#2563EB' },
  activePatientCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  activeAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#2563EB',
    justifyContent: 'center',
    alignItems: 'center',
  },
  activeAvatarImg: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E2E8F0',
  },
  activeAvatarText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  activeName: { fontSize: 15, fontWeight: '800' },
  activeSub: { fontSize: 11.5 },
  daysRow: { flexDirection: 'row', gap: 8, marginTop: 4, marginBottom: 8, paddingVertical: 2, paddingRight: 20 },
  dayChip: { paddingHorizontal: 14, paddingVertical: 5, borderRadius: 20 },
  dayChipText: { fontSize: 11.5 },
  dayFilterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
  },

  // Bộ lọc sinh hiệu
  metricFilterRow: { flexDirection: 'row', gap: 6, paddingVertical: 2, paddingRight: 20 },
  metricChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
    borderWidth: 1,
  },
  metricChipText: { fontSize: 11.5, fontWeight: '600' },

  // Banner đang lọc ngày
  activeFilterBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 12,
    gap: 8,
  },
  activeFilterBannerText: { fontSize: 12, flex: 1 },
  activeFilterActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  activeFilterActionBtnText: { fontSize: 11.5, fontWeight: '700', color: '#2563EB' },
  activeFilterClearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
  },
  activeFilterClearBtnText: { fontSize: 11.5, fontWeight: '600', color: '#64748B', marginRight: 2 },

  detailScrollContent: { padding: 16, paddingBottom: 95 },
});
