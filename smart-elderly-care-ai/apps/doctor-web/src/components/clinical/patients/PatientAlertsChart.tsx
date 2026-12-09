/**
 * TỔNG QUAN FILE: PatientAlertsChart.tsx (apps/doctor-web/src/components/clinical/patients/PatientAlertsChart.tsx)
 * - Vai trò: Hiển thị biểu đồ vùng phân loại cảnh báo y tế (té ngã AI, nhịp tim, SpO2, SOS) cho riêng 1 bệnh nhân,
 *   dùng chung logic lọc (`computeAlertStats`) và giao diện (`DoctorAlertsAreaChart`) với Dashboard để số liệu luôn khớp.
 * - Nơi sử dụng: Tab Đồ thị Sinh hiệu trong ngăn kéo chi tiết bệnh nhân (`apps/doctor-web`).
 * - Luồng dữ liệu: Lấy `clinicalIncidents` và `patients` từ `useDoctorDataStore` -> lọc sự cố theo `patientId` -> truyền vào `DoctorAlertsAreaChart`.
 */
import React, { useMemo } from 'react';
import { DoctorAlertsAreaChart } from '../../dashboard/DoctorAlertsAreaChart';
import { useDoctorDataStore } from '../../../store/useDoctorDataStore';
import { filterIncidentsByPatient } from '../../../utils/incidentFilter';
import { computeAlertStats, useAlertChartPeriod } from '../../../utils/alertStats';

/**
 * Biểu đồ thống kê cảnh báo y tế và sự cố của một bệnh nhân cụ thể theo tuần hoặc tháng.
 *
 * @param props Chứa `patientId` của hồ sơ bệnh nhân đang mở.
 * @returns Component `DoctorAlertsAreaChart` đã nạp dữ liệu lọc riêng cho bệnh nhân đó.
 */
export const PatientAlertsChart: React.FC<{ patientId: string }> = ({ patientId }) => {
  const { clinicalIncidents, patients } = useDoctorDataStore();
  const period = useAlertChartPeriod();
  const patient = patients.find((p) => p.id === patientId);

  // Lọc sự cố của riêng bệnh nhân đang xem và tổng hợp thống kê theo kỳ đã chọn
  const data = useMemo(
    () =>
      patient
        ? computeAlertStats(filterIncidentsByPatient(clinicalIncidents, patient), period.chartRange, period.chartAnchorDate)
        : computeAlertStats([], period.chartRange, period.chartAnchorDate),
    [clinicalIncidents, patient, period.chartRange, period.chartAnchorDate],
  );

  return (
    <DoctorAlertsAreaChart
      data={data}
      range={period.chartRange}
      onRangeChange={period.setChartRange}
      periodLabel={period.periodLabel}
      onPrev={period.handlePrevChart}
      onNext={period.handleNextChart}
      isNextDisabled={period.isNextDisabled}
      onResetCurrent={period.handleResetCurrentChart}
      isCurrentPeriod={period.isCurrentPeriod}
      selectedMonthStr={period.selectedMonthStr}
      onMonthSelect={period.handleMonthSelect}
      footnote="Té ngã AI tính theo camera của nhà bệnh nhân (dùng chung nếu nhà có nhiều người)."
    />
  );
};
