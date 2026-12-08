// src/features/doctor/components/PatientDetailModals.styles.ts
// Định nghĩa style cho các modal chi tiết bệnh nhân trên ứng dụng Bác sĩ mobile
import { StyleSheet } from 'react-native';

/** Bộ style dùng chung cho các modal chi tiết bệnh nhân (kê đơn, chỉnh sửa thông tin, nhắc lịch). */
export const patientDetailModalStyles = StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 16 },
  modalBox: { borderRadius: 14, padding: 18, maxHeight: '90%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { fontSize: 16, fontWeight: '800' },
  fieldLabel: { fontSize: 11.5, fontWeight: '700', color: '#64748B', marginTop: 8, marginBottom: 4 },
  inputField: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  patientSelector: { padding: 10, borderRadius: 8, marginBottom: 4 },
  patientSelectorText: { fontSize: 13, fontWeight: '600' },
  switchRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 10, paddingVertical: 6 },
  switchTitle: { fontSize: 12.5, fontWeight: '700' },
  switchSub: { fontSize: 10.5, color: '#64748B' },
  modalSubmitBtn: { backgroundColor: '#2563EB', paddingVertical: 10, borderRadius: 8, alignItems: 'center', marginTop: 14 },
  modalSubmitBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  medItemCard: { borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 10 },
  medItemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  medIndexBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  subFieldLabel: { fontSize: 11, fontWeight: '600', color: '#64748B', marginBottom: 3 },
  inputFieldSmall: { borderWidth: 1, borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6, fontSize: 12.5 },
  btnAddMedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1.2,
    marginTop: 4,
    marginBottom: 6,
  },
  timePresetChip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7, borderWidth: 1 },
  timePresetChipText: { fontSize: 12, fontWeight: '600' },
  selectedTimeBadge: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1 },
  comboSheet: { borderRadius: 14, borderWidth: 1, padding: 14, maxHeight: '70%' },
  comboOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: 8 },
  miniTimeBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
