import type { DoctorPatientCard } from '../types';

/** Bệnh nhân đang trực tuyến và có sinh hiệu cần chú ý hoặc nguy cấp */
export const isAtRisk = (p: DoctorPatientCard): boolean =>
  Boolean(p.is_online) && (p.health_status === 'WARNING' || p.health_status === 'DANGER');
