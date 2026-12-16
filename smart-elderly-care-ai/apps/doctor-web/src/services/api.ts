/**
 * TỔNG QUAN FILE: api.ts (apps/doctor-web/src/services)
 * - Vai trò: Cấu hình Axios client (`api`) với Bearer JWT interceptor + header `x-client-platform: DOCTOR_WEB` và tập hợp toàn bộ module REST API cho Bác sĩ.
 * - Ai gọi / Nơi sử dụng: Toàn bộ pages, stores (`useDoctorAuthStore`, `useDoctorDataStore`) và clinical components trên `doctor-web`.
 * - Luồng dữ liệu: Tự đính kèm token (`seca_doctor_token`), gỡ `Content-Type` khi gửi `FormData`, tự động đẩy về `/login` khi gặp HTTP 401.
 */

import axios from 'axios';
import {
  DoctorPatientCard,
  DoctorPatientDetail,
  PrescriptionItem,
  BatchPrescriptionPayload,
  AppointmentItem,
  AppointmentEvent,
  AnalyticsData,
  DoctorUser,
  Incident,
  SystemNotification,
} from '../types';

const BASE_URL =
  import.meta.env.VITE_API_URL ||
  (typeof window !== 'undefined' && window.location.hostname
    ? `http://${window.location.hostname}:8000/api/v1`
    : 'http://localhost:8000/api/v1');

export const api = axios.create({
  baseURL: BASE_URL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Interceptor đính kèm JWT Token và định danh nền tảng Cổng Web Bác sĩ
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('seca_doctor_token');
  // Đính kèm JWT Bearer token vào header Authorization nếu bác sĩ đã đăng nhập trước khi gửi request API.
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  config.headers['x-client-platform'] = 'DOCTOR_WEB';
  // Để trình duyệt tự gắn boundary cho FormData thay vì giữ application/json mặc định (Axios 1.x AxiosHeaders)
  if (config.data instanceof FormData && config.headers) {
    if (typeof (config.headers as any).delete === 'function') {
      (config.headers as any).delete('Content-Type');
    } else {
      delete config.headers['Content-Type'];
    }
  }
  return config;
});

// Interceptor xử lý lỗi 401: chuyển hướng về trang /login của Doctor
api.interceptors.response.use(
  (res) => res,
  (error) => {
    // Bắt lỗi HTTP 401 hết hạn phiên trừ API đăng nhập để xóa token cục bộ và đẩy bác sĩ về trang login.
    if (error.response?.status === 401 && !error.config?.url?.includes('/auth/login')) {
      localStorage.removeItem('seca_doctor_token');
      localStorage.removeItem('seca_doctor_user');
      if (
        window.location.pathname !== '/login' &&
        window.location.pathname !== '/forgot-password'
      ) {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

// 1. AUTH API
export const authApi = {
  login: async (phone: string, pass: string) => {
    const params = new URLSearchParams();
    const formattedPhone = phone.startsWith('0') ? `+84${phone.slice(1)}` : phone;
    params.append('username', formattedPhone);
    params.append('password', pass);
    const res = await api.post('/auth/login', params.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    return res.data;
  },
  requestPasswordResetOtp: async (phone: string) => {
    const res = await api.post('/auth/password/request-otp', { phone: phone.trim() });
    return res.data;
  },
  verifyOtp: async (phone: string, otp_code: string) => {
    const res = await api.post('/auth/verify-otp', {
      phone: phone.trim(),
      otp_code: otp_code.trim(),
    });
    return res.data;
  },
  completePasswordReset: async (payload: {
    phone: string;
    otp_code: string;
    new_password: string;
  }) => {
    const res = await api.post('/auth/password/reset', payload);
    return res.data;
  },
  getMe: async (): Promise<DoctorUser> => {
    const res = await api.get('/auth/me');
    return res.data;
  },
  updateMe: async (data: any) => {
    const res = await api.patch('/users/me', data);
    return res.data;
  },
  uploadAvatar: async (file: File): Promise<DoctorUser> => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await api.post('/users/me/avatar', formData);
    return res.data;
  },
  deleteAvatar: async () => {
    const res = await api.delete('/users/me/avatar');
    return res.data;
  },
  changePassword: async (data: {
    current_password: string;
    new_password: string;
    confirm_new_password: string;
  }) => {
    const res = await api.patch('/users/me/password', data);
    return res.data;
  },
  getTerminals: async (): Promise<any[]> => {
    // Gọi API lấy danh sách thiết bị đăng nhập và trả về mảng rỗng khi gặp lỗi để giao diện không bị crash.
    try {
      const res = await api.get('/users/me/terminals');
      return Array.isArray(res.data) ? res.data : [];
    } catch {
      return [];
    }
  },
  deleteTerminal: async (terminalId: string) => {
    const res = await api.delete(`/users/me/terminals/${terminalId}`);
    return res.data;
  },
  updateFcmToken: async (fcmToken: string) => {
    const res = await api.patch('/users/me/fcm-token', { fcm_token: fcmToken });
    return res.data;
  },
  testPushNotification: async () => {
    const res = await api.post('/users/me/test-push');
    return res.data;
  },
  logout: async (userName?: string, role: string = 'doctor') => {
    const token = localStorage.getItem('seca_doctor_token');
    // Gửi yêu cầu ghi nhận đăng xuất lên máy chủ và chỉ cảnh báo log nếu lỗi mạng để không chặn thoát phiên.
    try {
      await api.post(
        '/auth/logout',
        { user_name: userName, role },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
    } catch (e) {
      console.warn('[DoctorWeb] Lỗi gửi yêu cầu ghi nhận đăng xuất:', e);
    } finally {
      localStorage.removeItem('seca_doctor_token');
      localStorage.removeItem('seca_doctor_user');
    }
  },
};

// 2. DOCTOR API
export const doctorApi = {
  // Lấy danh sách bệnh nhân được phân công
  getPatients: async (): Promise<DoctorPatientCard[]> => {
    const res = await api.get('/doctor/patients');
    return res.data;
  },

  // Chi tiết bệnh án
  getPatientDetail: async (elderlyId: string): Promise<DoctorPatientDetail> => {
    const res = await api.get(`/doctor/patients/${elderlyId}`);
    return res.data;
  },

  // Cập nhật bệnh án
  updateMedicalRecord: async (elderlyId: string, data: any) => {
    const res = await api.put(`/doctor/patients/${elderlyId}/medical-record`, data);
    return res.data;
  },

  // Cập nhật ngưỡng cảnh báo nhịp tim & SpO2
  updateThresholds: async (
    elderlyId: string,
    data: {
      hr_threshold_high: number;
      hr_threshold_low: number;
      spo2_threshold_low: number;
      hr_critical_margin_high: number;
      hr_critical_margin_low: number;
    }
  ) => {
    const res = await api.put(`/doctor/patients/${elderlyId}/thresholds`, data);
    return res.data;
  },

  // Lấy dữ liệu phân tích sinh hiệu (TimescaleDB)
  getAnalytics: async (
    elderlyId: string,
    days: number = 7,
    startDate?: string,
    endDate?: string
  ): Promise<AnalyticsData> => {
    let url = `/doctor/patients/${elderlyId}/analytics?days=${days}`;
    if (startDate) url += `&start_date=${startDate}`;
    if (endDate) url += `&end_date=${endDate}`;
    const res = await api.get(url);
    return res.data;
  },

  // Đơn thuốc
  getPrescriptions: async (elderlyId: string): Promise<PrescriptionItem[]> => {
    const res = await api.get(`/doctor/patients/${elderlyId}/prescriptions`);
    return res.data;
  },

  createPrescription: async (elderlyId: string, data: any): Promise<PrescriptionItem> => {
    const res = await api.post(`/doctor/patients/${elderlyId}/prescriptions`, data);
    return res.data;
  },

  createBatchPrescriptions: async (elderlyId: string, data: BatchPrescriptionPayload): Promise<PrescriptionItem[]> => {
    const res = await api.post(`/doctor/patients/${elderlyId}/prescriptions/batch`, data);
    return res.data;
  },

  updatePrescription: async (elderlyId: string, rxId: string, data: Partial<PrescriptionItem>): Promise<PrescriptionItem> => {
    const res = await api.put(`/doctor/patients/${elderlyId}/prescriptions/${rxId}`, data);
    return res.data;
  },

  deletePrescription: async (elderlyId: string, rxId: string) => {
    const res = await api.delete(`/doctor/patients/${elderlyId}/prescriptions/${rxId}`);
    return res.data;
  },

  togglePrescriptionReminder: async (elderlyId: string, rxId: string): Promise<PrescriptionItem> => {
    const res = await api.patch(`/doctor/patients/${elderlyId}/prescriptions/${rxId}/toggle-reminder`);
    return res.data;
  },

  // Lịch hẹn & Tái khám
  getAppointments: async (status?: string, patientId?: string): Promise<AppointmentItem[]> => {
    const params = new URLSearchParams();
    // Chỉ thêm tham số truy vấn status vào URL khi có bộ lọc trạng thái lịch khám để tránh gửi giá trị rỗng.
    if (status) params.append('status', status);
    if (patientId) params.append('patient_id', patientId);
    const res = await api.get(`/doctor/appointments?${params.toString()}`);
    return res.data;
  },

  createAppointment: async (data: any): Promise<AppointmentItem> => {
    const res = await api.post('/doctor/appointments', data);
    return res.data;
  },

  updateAppointment: async (appointmentId: string, data: any): Promise<AppointmentItem> => {
    const res = await api.put(`/doctor/appointments/${appointmentId}`, data);
    return res.data;
  },

  cancelAppointment: async (appointmentId: string, reason: string) => {
    const res = await api.post(`/doctor/appointments/${appointmentId}/cancel`, { cancellation_reason: reason });
    return res.data;
  },

  confirmAppointment: async (appointmentId: string): Promise<AppointmentItem> => {
    const res = await api.post(`/doctor/appointments/${appointmentId}/confirm`);
    return res.data;
  },

  getAppointmentHistory: async (appointmentId: string): Promise<AppointmentEvent[]> => {
    const res = await api.get(`/doctor/appointments/${appointmentId}/history`);
    return res.data;
  },

  completeAppointment: async (appointmentId: string, clinicalNotes?: string) => {
    const payload = clinicalNotes?.trim() ? { clinical_notes: clinicalNotes.trim() } : undefined;
    const res = await api.post(`/doctor/appointments/${appointmentId}/complete`, payload);
    return res.data;
  },
};

// 3. HOUSEHOLD API (Lời mời bác sĩ gia đình)
export const householdApi = {
  getInvites: async () => {
    // Gọi API lấy danh sách lời mời vào hộ gia đình và trả về mảng rỗng khi lỗi mạng để giữ UI ổn định.
    try {
      const res = await api.get('/houses/my-invitations');
      return res.data || [];
    } catch {
      return [];
    }
  },

  respondInvite: async (inviteId: string, action: 'accept' | 'reject') => {
    const res = await api.post(`/houses/invitations/${inviteId}/${action}`);
    return res.data;
  },
};

// 4. INCIDENTS & NOTIFICATIONS API (Đồng bộ trực tiếp với Backend CSDL & Mobile App)
export const incidentsApi = {
  list: async (deviceId?: string, limit = 100, targetRole = 'doctor'): Promise<Incident[]> => {
    // Lấy danh sách thông báo sự cố theo thiết bị hoặc vai trò và fallback về mảng rỗng nếu request gặp lỗi.
    try {
      const res = await api.get('/notifications', { params: { device_id: deviceId, limit, target_role: targetRole } });
      return Array.isArray(res.data) ? res.data : [];
    } catch {
      return [];
    }
  },
  get: async (id: string): Promise<Incident> => {
    const res = await api.get(`/incidents/${id}`);
    return res.data;
  },
  /** Đổi đường dẫn bằng chứng (ảnh/clip/ghi âm) thành link xem tạm thời; backend chặn nếu bác sĩ không có quyền xem camera. */
  mediaUrl: async (rawUrl: string, cameraId?: string): Promise<string> => {
    if (/^https?:/i.test(rawUrl)) return rawUrl;
    const params = cameraId ? { camera_id: cameraId } : {};
    const archiveId = rawUrl.match(/\/camera\/archive\/([0-9a-fA-F-]{36})\/playback/)?.[1];
    if (archiveId) return (await api.get(`/camera/archive/${archiveId}/playback`, { params })).data.url;
    const res = await api.post('/camera/ticket', { resource: rawUrl.replace(/^\//, '') }, { params });
    return BASE_URL.replace(/\/$/, '') + res.data.path;
  },
  acknowledge: async (id: string, notes?: string) => {
    const res = await api.post(`/incidents/${id}/acknowledge`, null, { params: { note: notes } });
    return res.data;
  },
  reopen: async (id: string, notes?: string) => {
    const res = await api.post(`/incidents/${id}/reopen`, null, { params: { note: notes } });
    return res.data;
  },
  acknowledgeAll: async () => {
    const res = await api.post('/incidents/acknowledge-all');
    return res.data;
  },
};

// 5. SYSTEM NOTIFICATIONS API (Đồng bộ thông báo toàn hệ thống từ Web Admin)
/** Trạng thái "đã đọc" lưu trên server – đồng bộ Doctor Web <-> App bác sĩ, kèm giờ đọc */
export const notificationReadsApi = {
  list: async (): Promise<{ key: string; read_at: string }[]> => {
    const res = await api.get('/notification-reads');
    return res.data;
  },
  set: async (keys: string[], read = true): Promise<{ key: string; read_at: string }[]> => {
    const res = await api.post('/notification-reads', { keys, read });
    return res.data;
  },
};

export const systemNotificationsApi = {
  getActiveBroadcasts: async (targetAudience: string = 'doctors'): Promise<SystemNotification[]> => {
    // Tải các thông báo phát sóng hệ thống đang hoạt động và trả về mảng rỗng khi lỗi để không gián đoạn UI.
    try {
      const res = await api.get<SystemNotification[]>('/system-notifications/broadcasts/active', {
        params: { target_audience: targetAudience },
      });
      return Array.isArray(res.data) ? res.data : [];
    } catch {
      return [];
    }
  },
};



