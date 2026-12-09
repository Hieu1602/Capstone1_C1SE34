/**
 * TỔNG QUAN FILE: Axios HTTP Client trung tâm và tập hợp toàn bộ REST API Services của Mobile App.
 * - Vai trò: Khởi tạo instance `api` (Axios), tự động xác định `BASE_URL` theo môi trường, gắn JWT +
 *   metadata thiết bị + ngôn ngữ vào request, tự động refresh token khi gặp 401 và xuất các nhóm hàm API nghiệp vụ.
 * - Ai gọi / Nơi sử dụng: Toàn bộ các Store (Zustand), Screen và Service nền trong `apps/mobile/src`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `getBaseUrl()` chọn URL theo thứ tự: `EXPO_PUBLIC_API_URL` -> host trình duyệt (Web) -> Metro host IP -> AWS EC2.
 *   2. Request interceptor nạp `custom_server_url` (nếu có), gắn `Bearer <accessToken>`, `x-client-platform`,
 *      `x-device-name`, `x-device-os` và `Accept-Language`.
 *   3. Response interceptor bắt lỗi 401 (trừ `/auth/login`, `/auth/refresh`), gọi `/auth/refresh` một lần rồi replay
 *      request gốc; nếu thất bại thì đăng xuất qua `useAuthStore`.
 */
// api.ts
// Axios client setup – kết nối Frontend React Native với Backend FastAPI (http://localhost:8000/api/v1)

import axios, { AxiosInstance, AxiosError } from 'axios';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuthStore } from '../store/useAuthStore';
import { notificationService } from './notificationService';

// Cấu hình BASE_URL tự động:
// - Nếu chạy trên Web: dùng 127.0.0.1 nếu là localhost để tránh xung đột IPv6 [::1] và lỗi IP LAN đổi
// - Ưu tiên EXPO_PUBLIC_API_URL nếu được khai báo
// - Tự động trích xuất IP từ host của Metro Bundler (Expo Constants)
// - Hỗ trợ Android Emulator (10.0.2.2)
// - Fallback về IP máy tính hiện tại: 192.168.162.172
const getBaseUrl = (): string => {
  // 1. Biến môi trường được ưu tiên cho mọi nền tảng, bao gồm Expo Web.
  // Không dùng window.location.hostname ở đây vì khi mở Web tại localhost:8081
  // hostname sẽ trỏ nhầm API về máy local thay vì máy chủ EC2.
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim().length > 0) {
    return envUrl.trim().replace(/\/+$/, '');
  }

  // 2. Khi chạy trên Web trình duyệt: Tự động dùng host trình duyệt đang truy cập
  if (Platform.OS === 'web' || (typeof window !== 'undefined' && window.location?.hostname)) {
    const rawHost = (typeof window !== 'undefined' && window.location?.hostname) || '127.0.0.1';
    const resolvedHost = (rawHost === 'localhost' || rawHost === '::1') ? '127.0.0.1' : rawHost;
    const protocol = (typeof window !== 'undefined' && window.location?.protocol === 'https:') ? 'https' : 'http';
    return `${protocol}://${resolvedHost}:8000/api/v1`;
  }

  // 3. Tự động nhận diện IP máy tính từ Expo Metro host
  const debuggerHost =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoClient?.hostUri ||
    (Constants as any).manifest?.debuggerHost;

  if (debuggerHost) {
    const hostIp = debuggerHost.split(':')[0];
    if (hostIp && !hostIp.includes('exp.direct') && hostIp !== 'localhost' && hostIp !== '127.0.0.1') {
      return `http://${hostIp}:8000/api/v1`;
    }
  }

  // 4. Fallback về máy chủ AWS EC2
  return 'http://16.178.128.42:8000/api/v1';
};

/** Địa chỉ API gốc được tự động xác định lúc khởi chạy ứng dụng. */
export const BASE_URL: string = getBaseUrl();

// Chuẩn hóa URL máy chủ tùy chỉnh, cập nhật API và lưu vào AsyncStorage.
export const setCustomServerUrl = async (url: string) => {
  let formatted = url.trim();
  if (!formatted.startsWith('http://') && !formatted.startsWith('https://')) {
    formatted = `http://${formatted}`;
  }
  if (!formatted.endsWith('/api/v1')) {
    formatted = formatted.replace(/\/+$/, '') + '/api/v1';
  }
  api.defaults.baseURL = formatted;
  await AsyncStorage.setItem('custom_server_url', formatted);
  notificationService.startBackgroundMonitor(formatted);
  return formatted;
};

// Đọc URL máy chủ đã lưu từ AsyncStorage hoặc trả về URL mặc định.
export const getCustomServerUrl = async (): Promise<string> => {
  // Đọc URL máy chủ tùy chỉnh từ AsyncStorage, bắt lỗi lưu trữ cục bộ để fallback về địa chỉ BASE_URL mặc định.
  try {
    const saved = await AsyncStorage.getItem('custom_server_url');
    if (saved && saved.trim()) {
      api.defaults.baseURL = saved.trim();
      return saved.trim();
    }
  } catch { }
  return api.defaults.baseURL || BASE_URL;
};


// Tạo Axios instance dùng chung toàn app với timeout 12 giây và body JSON mặc định
const api: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  timeout: 12000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// ---- Request Interceptor: Attach JWT token ----
api.interceptors.request.use(
  async (config: import('axios').InternalAxiosRequestConfig) => {
    // Nạp lại URL máy chủ tùy chỉnh vào config request và bỏ qua lỗi đọc AsyncStorage để không chặn gọi API.
    try {
      const saved = await AsyncStorage.getItem('custom_server_url');
      if (saved && saved.trim()) {
        config.baseURL = saved.trim();
      }
    } catch { }

    const token = useAuthStore.getState().accessToken;
    // Đính kèm header Authorization Bearer JWT khi người dùng đã đăng nhập để xác thực các request gọi API bảo mật.
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    config.headers['x-client-platform'] = Platform.OS === 'web' ? 'WEB' : 'MOBILE_APP';
    if (Platform.OS !== 'web') {
      // Đọc tên thiết bị và hệ điều hành gắn vào header, bỏ qua lỗi phần cứng để không gián đoạn API.
      try {
        const pConst = (Platform.constants || {}) as Record<string, any>;
        const brand = String(pConst.Brand || pConst.Manufacturer || '').trim();
        const model = String(pConst.Model || Constants.deviceName || '').trim();
        let phoneName = '';
        // Tách riêng tên hãng và tên máy để tránh lặp kiểu "Samsung Samsung Galaxy..."
        if (Platform.OS === 'ios') {
          phoneName = String(Constants.deviceName || pConst.systemName || 'iPhone').trim();
        } else if (model) {
          const brandCap = brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : '';
          phoneName =
            brandCap && !model.toLowerCase().startsWith(brand.toLowerCase())
              ? `${brandCap} ${model}`
              : model;
        } else if (brand) {
          phoneName = brand.charAt(0).toUpperCase() + brand.slice(1);
        }
        if (phoneName) {
          config.headers['x-device-name'] = encodeURIComponent(phoneName);
        }
        const osStr =
          Platform.OS === 'android'
            ? `Android ${pConst.Release || Platform.Version || ''}`.trim()
            : `iOS ${Platform.Version || ''}`.trim();
        if (osStr) {
          config.headers['x-device-os'] = encodeURIComponent(osStr);
        }
      } catch {}
    }
    // Đọc ngôn ngữ người dùng từ AsyncStorage gắn vào Accept-Language, ghi cảnh báo nếu lỗi đọc bộ nhớ cục bộ.
    try {
      const language = await AsyncStorage.getItem('smartcare-user-language');
      if (language === 'en' || language === 'vi') {
        config.headers['Accept-Language'] = language;
      }
    } catch (error) {
      console.warn('[API] Could not load saved language preference:', error);
    }
    return config;
  },
  (error: unknown) => Promise.reject(error),
);

// ---- Response Interceptor: Auto refresh token on 401 ----
api.interceptors.response.use(
  (response: import('axios').AxiosResponse) => response,
  async (error: AxiosError) => {
    const original = error.config as any;
    const isAuthRoute =
      original?.url?.includes('/auth/login') || original?.url?.includes('/auth/refresh');
    // Bắt lỗi HTTP 401 ngoài luồng đăng nhập để tự động làm mới token một lần rồi gửi lại request cũ.
    if (error.response?.status === 401 && !original._retry && !isAuthRoute) {
      original._retry = true;
      // Gọi endpoint refresh cấp lại access token khi gặp 401, nếu thất bại thì đăng xuất phiên người dùng hiện tại.
      try {
        const refreshToken = useAuthStore.getState().refreshToken;
        // Chặn gọi API làm mới token khi thiếu refresh token và ném lỗi để kích hoạt đăng xuất phiên an toàn.
        if (!refreshToken) throw new Error('No refresh token');
        const { data } = await axios.post(`${BASE_URL}/auth/refresh`, {
          refresh_token: refreshToken,
        }, {
          headers: {
            'Accept-Language': original.headers?.['Accept-Language'] || 'vi',
          },
        });
        useAuthStore.getState().setTokens(data.access_token, data.refresh_token);
        original.headers.Authorization = `Bearer ${data.access_token}`;
        return api(original);
      } catch {
        useAuthStore.getState().logout();
      }
    }
    return Promise.reject(error);
  },
);

// Xuất instance Axios đã cấu hình interceptor làm client mặc định
export default api;

// ---- API Service Functions - Các nhóm hàm gọi REST API theo từng phân hệ nghiệp vụ ----

/** Nhóm API xác thực: kiểm tra SĐT, OTP, chứng chỉ hành nghề bác sĩ, đăng nhập/đăng ký, đổi mật khẩu và 2FA. */
export const authApi = {
  logout: (userName?: string, role?: string) =>
    api.post('/auth/logout', { user_name: userName, role }).catch(() => { }),
  checkPhone: (phone: string) => api.post('/auth/check-phone', { phone }),
  requestOtp: (phone: string) => api.post('/auth/request-otp', { phone }),
  verifyOtp: (phone: string, otp_code: string) => api.post('/auth/verify-otp', { phone, otp_code }),
  verifyCchn: (cchn_number: string, full_name: string) =>
    api.post('/auth/verify-cchn', { cchn_number, full_name }),
  login: (phone: string, password: string, clientLocation?: string) => {
    // Chuẩn OAuth2 Password Request quy định application/x-www-form-urlencoded
    const params = new URLSearchParams();
    params.append('username', phone);
    params.append('password', password);
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (clientLocation) {
      headers['x-client-location'] = encodeURIComponent(clientLocation);
    }
    return api.post('/auth/login', params.toString(), { headers });
  },
  register: (data: {
    phone: string;
    full_name: string;
    password: string;
    role: string;
    otp_code?: string;
  }) => api.post('/auth/register', data),
  registerDoctor: (data: {
    phone: string;
    full_name: string;
    password: string;
    role?: string;
    otp_code: string;
    cchn_number: string;
    workplace?: string;
    specialty?: string;
  }) => api.post('/auth/register-doctor', data),
  resetPassword: (data: {
    phone: string;
    otp_code: string;
    new_password: string;
  }) => api.post('/auth/reset-password', data),
  requestPasswordResetOtp: (phone: string) =>
    api.post('/auth/password/request-otp', { phone }),
  completePasswordReset: (data: {
    phone: string;
    otp_code: string;
    new_password: string;
  }) => api.post('/auth/password/reset', data),
  verifyLogin2fa: (twoFactorToken: string, otpCode: string, phone?: string) =>
    api.post('/auth/login/verify-2fa', {
      two_factor_token: twoFactorToken,
      otp_code: otpCode,
      phone,
    }),
  resendLogin2fa: (twoFactorToken: string) =>
    api.post('/auth/login/resend-2fa', { two_factor_token: twoFactorToken }),
};

// 0. Users API - Quản lý thông tin người dùng, bảo mật 2FA, ngôn ngữ, font chữ, phiên đăng nhập và FCM
export const usersApi = {
  getMe: () => api.get('/users/me'),
  updateMe: (data: any) => api.patch('/users/me', data),
  updateTwoFactor: (enabled: boolean) =>
    api.patch('/users/me/two-factor', { enabled }),
  updateLanguage: (language: 'vi' | 'en') =>
    api.patch('/users/me/language', { preferred_language: language, language }),
  updateFontPreferences: (fontSizeMode: 'system' | 'custom', customFontScale: number) =>
    api.patch('/users/me/font-preferences', {
      font_size_mode: fontSizeMode,
      custom_font_scale: customFontScale,
    }),
  changePassword: (data: {
    current_password: string;
    new_password: string;
    confirm_new_password: string;
  }) => api.patch('/users/me/password', data),
  getTerminals: (clientLocation?: string) => {
    const headers: Record<string, string> = {};
    if (clientLocation) {
      headers['x-client-location'] = encodeURIComponent(clientLocation);
    }
    return api.get('/users/me/terminals', { headers });
  },
  deleteTerminal: (terminalId: string) => api.delete(`/users/me/terminals/${terminalId}`),
  getLoginHistory: (limit: number = 20) => api.get('/users/me/login-history', { params: { limit } }),
  getDevices: () => api.get('/users/me/terminals'),
  deleteDevice: (deviceId: string) => api.delete(`/users/me/terminals/${deviceId}`),
  uploadAvatar: (formData: any) =>
    api.post('/users/me/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  uploadAvatarBase64: (base64: string) =>
    api.post('/users/me/avatar', { avatar_base64: base64 }),
  deleteAvatar: () => api.delete('/users/me/avatar'),
  deleteMe: (data: { password?: string; reason?: string }) =>
    api.delete('/users/me', { data }),
  updateFcmToken: (fcm_token: string) =>
    api.patch('/users/me/fcm-token', { fcm_token }),
  testPushNotification: () =>
    api.post('/users/me/test-push'),
  getNotificationPreferences: () =>
    api.get('/users/me/notification-preferences'),
  updateNotificationPreferences: (preferences: {
    notifications_enabled?: boolean;
    alert_sound_enabled?: boolean;
    critical_alert_enabled?: boolean;
  }) =>
    api.patch('/users/me/notification-preferences', preferences),
};

// API SOS báo cho các thành viên trong cùng hộ; app sẽ tự mở trình gọi 115 hoặc tổng đài hỗ trợ 0898230852.
export const emergencyApi = {
  triggerSOS: (data: {
    address?: string;
    latitude?: number;
    longitude?: number;
    message?: string;
  } = {}) => api.post('/emergency/sos', data),
  requestSupportCall: (data: {
    topic?: string;
    note?: string;
  } = {}) => api.post('/emergency/support-call', data),
  getSupportHotline: () => api.get('/emergency/support-hotline'),
  reverseGeocode: (lat: number, lon: number) =>
    api.get<{ address: string | null }>(`/emergency/reverse-geocode?lat=${lat}&lon=${lon}`),
};

// 1. System Mode API - Đọc và thay đổi chế độ an ninh/riêng tư/tắt còi toàn hệ thống
export const systemApi = {
  getMode: () => api.get('/system/mode'),
  updateMode: (data: {
    mode?: string;
    is_mute_alarm?: boolean;
    is_camera_privacy?: boolean;
    mute_mode?: string;
    duration_minutes?: number;
  }) => api.put('/system/mode', data),
};

// 2. Vitals API - Truy vấn và ghi nhận chỉ số sinh hiệu (nhịp tim, SpO2, huyết áp, nhiệt độ da, té ngã)
export const vitalsApi = {
  getCurrent: () => api.get('/vitals/current'),
  getLatest: (deviceId: string) => api.get(`/vitals/${deviceId}/latest`),
  getHistory: (
    deviceId: string = 'BLE_BAND_001',
    limit = 100,
    target_date?: string,
    start_time?: string,
    end_time?: string
  ) =>
    api.get('/vitals/history', {
      params: { device_id: deviceId, limit, target_date, start_time, end_time },
    }),
  getDailySummary: (days = 30, deviceId?: string) =>
    api.get('/vitals/daily-summary', { params: { days, device_id: deviceId } }),
  getStats: (deviceId: string, hours = 24) =>
    api.get(`/vitals/${deviceId}/stats`, { params: { hours } }),
  createVital: (data: {
    device_id?: string;
    heart_rate?: number;
    spo2?: number;
    bp_systolic?: number;
    bp_diastolic?: number;
    skin_temp_max?: number;
    fall_detected?: boolean;
    bracelet_battery?: number;
    battery_level?: number;
    raw_payload?: Record<string, any>;
  }) => api.post('/vitals', data),
};

// 3. Reminders API - Quản lý lịch nhắc uống thuốc, đơn thuốc và lịch uống nước trong ngày
export const remindersApi = {
  getToday: (patientId?: string | number) =>
    api.get('/reminders/today', {
      params: patientId ? { patient_id: patientId } : undefined,
      timeout: 25000,
    }),
  create: (data: any) => api.post('/reminders', data),
  createPrescription: (data: any) => api.post('/reminders/prescription', data, { timeout: 25000 }),
  deletePrescription: (rxId: string, patientId?: string | number) =>
    patientId
      ? api.delete(`/doctor/patients/${patientId}/prescriptions/${rxId}`)
      : api.delete(`/reminders/prescription/${rxId}`),
  toggle: (reminderId: string, patientId?: string | number, taken?: boolean) =>
    api.put(`/reminders/${reminderId}/toggle`, null, {
      params: {
        ...(patientId ? { patient_id: patientId } : {}),
        ...(taken !== undefined ? { taken } : {}),
      },
    }),
  delete: (reminderId: string, patientId?: string | number) =>
    api.delete(`/reminders/${reminderId}`, { params: patientId ? { patient_id: patientId } : undefined }),
  createHydration: (data: { time: string; amount: string; note: string; patient_id?: string | number }) =>
    api.post('/reminders/hydration', data),
  applyHydrationTemplate: (patientId?: string | number) =>
    api.post('/reminders/hydration/template', null, { params: patientId ? { patient_id: patientId } : undefined }),
  toggleHydration: (hydrationId: string, patientId?: string | number) =>
    api.put(`/reminders/hydration/${hydrationId}/toggle`, null, { params: patientId ? { patient_id: patientId } : undefined }),
  deleteHydration: (hydrationId: string, patientId?: string | number) =>
    api.delete(`/reminders/hydration/${hydrationId}`, { params: patientId ? { patient_id: patientId } : undefined }),
};

// 4. Patients & Medical Record API - Quản lý hồ sơ người cao tuổi, bệnh án, đăng ký khuôn mặt và lịch hẹn
export const patientApi = {
  list: () => api.get<any[]>('/patients'),
  create: (data: any) => api.post('/patients', data),
  delete: (patientId: string | number) => api.delete(`/patients/${patientId}`),
  getMedicalRecord: (patientId?: number | string | null, target_date?: string) =>
    patientId ? api.get(`/patients/${patientId}/medical-record`, { params: { target_date } }) : Promise.resolve({ data: null } as any),
  updateMedicalRecord: (patientId: number | string, data: any) =>
    api.put(`/patients/${patientId}/medical-record`, data),
  getVitals: (patientId: number | string, target_date?: string) =>
    api.get(`/patients/${patientId}/vitals`, { params: { target_date, limit: 5000 } }),
  enrollFace: (patientId: number | string, formData: FormData) =>
    api.post(`/patients/${patientId}/face-enroll`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  getAppointments: (patientId?: number | string | null, status?: string) =>
    patientId ? api.get(`/patients/${patientId}/appointments`, { params: status ? { status } : undefined }) : Promise.resolve({ data: [] } as any),
  getBusySlots: (patientId: string) =>
    api.get<BusySlotItem[]>(`/patients/${patientId}/appointments/busy-slots`),
  confirmAppointment: (patientId: number | string, appointmentId: string) =>
    api.post(`/patients/${patientId}/appointments/${appointmentId}/confirm`),
  requestAppointment: (patientId: number | string, data: any) =>
    api.post<AppointmentItem>(`/patients/${patientId}/appointments`, data),
  rescheduleAppointment: (
    patientId: string,
    appointmentId: string,
    data: { scheduled_at: string; visit_type?: string; location?: string; clinical_notes?: string }
  ) => api.put<AppointmentItem>(`/patients/${patientId}/appointments/${appointmentId}`, data),
  cancelAppointment: (patientId: string, appointmentId: string, cancellationReason?: string) =>
    api.post<AppointmentItem>(
      `/patients/${patientId}/appointments/${appointmentId}/cancel`,
      cancellationReason ? { cancellation_reason: cancellationReason } : {}
    ),
};

// 5. Notifications & Incidents API - Xem danh sách thông báo/sự cố và cập nhật trạng thái xử lý (acknowledge/escalate/reopen)
export const incidentsApi = {
  list: (deviceId?: string, limit = 100, alertTypes?: readonly string[]) =>
    api.get('/notifications', {
      params: { device_id: deviceId, limit, alert_type: alertTypes?.length ? alertTypes.join(',') : undefined },
    }),
  get: (id: string) => api.get(`/incidents/${id}`),
  acknowledge: (id: string, notes?: string) =>
    api.post(`/incidents/${id}/acknowledge`, null, { params: { note: notes } }),
  escalate: (id: string, notes?: string) =>
    api.post(`/incidents/${id}/escalate`, null, { params: { note: notes } }),
  reopen: (id: string, notes?: string) =>
    api.post(`/incidents/${id}/reopen`, null, { params: { note: notes } }),
  acknowledgeAll: () =>
    api.post('/incidents/acknowledge-all'),
};

/** Alias tương thích cho các màn hình cũ dùng tên `notificationsApi`. */
export const notificationsApi = incidentsApi;

/** Khung giờ bác sĩ đã bận hoặc đang giữ chỗ tạm cho yêu cầu đặt lịch. */
export interface BusySlotItem {
  id: string;
  scheduled_at: string;
  duration_minutes: number;
  visit_type: string;
  /** BUSY = bác sĩ đã nhận lịch; PENDING = gia đình yêu cầu, chờ bác sĩ xác nhận (vẫn giữ chỗ) */
  kind?: 'BUSY' | 'PENDING' | string;
  /** Lịch của chính bệnh nhân đang đặt */
  is_own?: boolean;
}

/** Thông tin chi tiết một lịch hẹn khám bệnh giữa bác sĩ và bệnh nhân. */
export interface AppointmentItem {
  id: string;
  doctor_id?: string;
  doctor_name?: string;
  patient_id: string;
  patient_name: string;
  house_id?: string;
  visit_type?: string;
  exam_type?: string | null;
  scheduled_at: string;
  duration_minutes?: number;
  location: string;
  clinical_notes?: string;
  instructions?: string | null;
  status: 'UPCOMING' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | string;
  cancellation_reason?: string;
  recurrence_pattern?: 'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | string;
  parent_recurring_id?: string;
  enable_speaker_reminder?: boolean;
  created_by?: string | null;
  created_appointments?: AppointmentItem[] | null;
  created_at?: string;
  updated_at?: string;
}

/** Payload tạo mới lịch hẹn khám (hỗ trợ lặp lịch theo tuần/tháng/quý và nhắc qua loa). */
export interface AppointmentCreateData {
  patient_id: string;
  patient_name?: string;
  doctor_id?: string | null;
  scheduled_at: string;
  duration_minutes?: number;
  visit_type?: string;
  exam_type?: string | null;
  location?: string;
  clinical_notes?: string;
  instructions?: string | null;
  enable_speaker_reminder?: boolean;
  recurrence_pattern?: string;
  recurrence_occurrences?: number;
}

/** Payload cập nhật thông tin, thời gian hoặc ghi chú lâm sàng của lịch hẹn. */
export interface AppointmentUpdateData {
  scheduled_at?: string;
  duration_minutes?: number;
  visit_type?: string;
  exam_type?: string | null;
  location?: string;
  status?: string;
  clinical_notes?: string;
  instructions?: string | null;
  enable_speaker_reminder?: boolean;
}

// 6. Doctor Subsystem API - Nghiệp vụ dành cho bác sĩ: theo dõi bệnh nhân, kê đơn, phân tích, ngưỡng cảnh báo và lịch khám
export const doctorApi = {
  getPatients: () => api.get('/doctor/patients'),
  getPatientDetail: (id: string) => api.get(`/doctor/patients/${id}`),
  getPrescriptions: (id: string) => api.get(`/doctor/patients/${id}/prescriptions`),
  createPrescription: (
    id: string,
    data: {
      medication_name: string;
      dosage: string;
      quantity?: string;
      frequency?: string;
      schedule_times?: string[];
      instructions?: string;
      diagnosis?: string;
      general_notes?: string;
      start_date?: string;
      end_date?: string;
      enable_speaker_reminder?: boolean;
    }
  ) => api.post(`/doctor/patients/${id}/prescriptions`, data),
  createBatchPrescriptions: (
    id: string,
    data: {
      diagnosis?: string;
      general_notes?: string;
      enable_speaker_reminder?: boolean;
      medications: Array<{
        medication_name: string;
        quantity?: string;
        dosage: string;
        frequency?: string;
        schedule_times?: string[];
        instructions?: string;
      }>;
    }
  ) => api.post(`/doctor/patients/${id}/prescriptions/batch`, data),
  updatePrescription: (
    patientId: string,
    rxId: string,
    data: {
      medication_name?: string;
      dosage?: string;
      quantity?: string;
      frequency?: string;
      schedule_times?: string[];
      instructions?: string;
      diagnosis?: string;
      general_notes?: string;
      start_date?: string;
      end_date?: string;
      enable_speaker_reminder?: boolean;
    }
  ) => api.put(`/doctor/patients/${patientId}/prescriptions/${rxId}`, data),
  deletePrescription: (patientId: string, rxId: string) =>
    api.delete(`/doctor/patients/${patientId}/prescriptions/${rxId}`),
  togglePrescriptionReminder: (patientId: string, rxId: string) =>
    api.patch(`/doctor/patients/${patientId}/prescriptions/${rxId}/toggle-reminder`),
  updateMedicalRecord: (id: string, data: any) =>
    api.put(`/doctor/patients/${id}/medical-record`, data),
  getAnalytics: (id: string, days = 7) =>
    api.get(`/doctor/patients/${id}/analytics`, { params: { days } }),
  updateThresholds: (id: string, data: any) =>
    api.put(`/doctor/patients/${id}/thresholds`, data),
  getAppointments: (status?: string, patientId?: string) =>
    api.get('/doctor/appointments', { params: { ...(status ? { status } : {}), ...(patientId ? { patient_id: patientId } : {}) } }),
  createAppointment: (data: AppointmentCreateData) =>
    api.post<
      AppointmentItem & {
        exam_type?: string;
        instructions?: string;
        created_appointments?: (AppointmentItem & { exam_type?: string; instructions?: string })[] | null;
      }
    >('/doctor/appointments', data),
  updateAppointment: (appointmentId: string, data: AppointmentUpdateData) =>
    api.put<AppointmentItem & { exam_type?: string; instructions?: string }>(
      `/doctor/appointments/${appointmentId}`,
      data
    ),
  confirmAppointment: (appointmentId: string) =>
    api.post(`/doctor/appointments/${appointmentId}/confirm`),
  completeAppointment: (appointmentId: string, clinicalNotes?: string) =>
    api.post(
      `/doctor/appointments/${appointmentId}/complete`,
      clinicalNotes?.trim() ? { clinical_notes: clinicalNotes.trim() } : undefined
    ),
  cancelAppointment: (appointmentId: string, data: { cancellation_reason: string }) =>
    api.post(`/doctor/appointments/${appointmentId}/cancel`, data),
  deleteAppointment: (appointmentId: string) =>
    api.delete(`/doctor/appointments/${appointmentId}`),
};

// 7. User & Household Profile API - Thông tin cá nhân, thành viên hộ gia đình, phân quyền và lời mời tham gia nhà
export const userApi = {
  getMe: (params?: { phone?: string; user_id?: number }) => api.get('/users/me', { params }),
  updateProfile: (data: { full_name?: string; phone_number?: string }) => api.put('/users/me', data),
};

/** API quản lý thành viên căn nhà, phân quyền chi tiết và phản hồi lời mời/yêu cầu gia nhập. */
export const householdApi = {
  getMembers: (householdId: number | string = 'current') =>
    api.get(`/houses/${householdId}/members`),
  addMember: (
    householdId: number | string = 1,
    data: {
      phone_number: string;
      role_in_house?: string;
      role?: string;
      full_name?: string;
      can_view_health?: boolean;
      can_view_camera?: boolean;
      can_handle_emergency?: boolean;
      can_manage_devices?: boolean;
      can_manage_records?: boolean;
    }
  ) => api.post(`/houses/${householdId}/members`, data),
  updateMemberPermissions: (
    householdId: number | string = 'current',
    memberId: number | string,
    data: {
      role_in_house?: string;
      permissions?: string;
      can_view_health?: boolean;
      can_view_camera?: boolean;
      can_handle_emergency?: boolean;
      can_manage_devices?: boolean;
      can_manage_records?: boolean;
    }
  ) => api.patch(`/houses/${householdId}/members/${memberId}/permissions`, data),
  removeMember: (householdId: number | string = 1, memberId: number | string) =>
    api.delete(`/houses/${householdId}/members/${memberId}`),
  getMyPermissions: (householdId: number | string = 'current') =>
    api.get(`/houses/${householdId}/my-permissions`),
  joinHouse: (codeOrLink: string) =>
    api.post('/houses/join', { code: codeOrLink }),
  respondHouseInvite: (memberId: string, action: 'accept' | 'reject') =>
    api.post(`/houses/invites/${memberId}/respond`, { action }),
  respondJoinRequest: (memberId: string, action: 'accept' | 'reject') =>
    api.post(`/houses/join-requests/${memberId}/respond`, { action }),
};

/** API thao tác trực tiếp thông tin và chế độ an ninh của căn nhà hiện tại. */
export const houseApi = {
  getCurrent: () => api.get('/houses/current'),
  getCurrentHouse: () => api.get('/houses/current'),
  updateHouse: (data: { name?: string; address?: string; current_mode?: string }) =>
    api.patch('/houses/current', data),
  updateHouseMode: (mode: string) => api.patch('/houses/current/mode', { mode }),
  updateCurrent: (data: { name?: string; address?: string; current_mode?: string }) =>
    api.patch('/houses/current', data),
};

// 8. Chatbot AI API - Trò chuyện trợ lý sức khỏe AI, quản lý phiên và nhận diện giọng nói
export const chatbotApi = {
  chat: (data: { message: string; session_id?: string; context_window?: number; house_id?: string }) =>
    api.post('/chatbot/chat', data, { timeout: 60000 }),
  getHealth: () => api.get('/chatbot/health'),
  getSessions: () => api.get('/chatbot/sessions'),
  getSessionDetail: (sessionId: string) => api.get(`/chatbot/sessions/${sessionId}`),
  deleteSession: (sessionId: string) => api.delete(`/chatbot/sessions/${sessionId}`),
  transcribeAudio: (formData: any) =>
    api.post('/chatbot/transcribe-audio', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    }),
};

// 9. Health Reports API (Báo cáo sức khỏe tổng hợp thực tế từ backend & URL xuất PDF/Excel kèm JWT)
export const reportsApi = {
  getSummary: (period: 'WEEK' | 'MONTH' = 'WEEK', patientId?: string, deviceId?: string) =>
    api.get('/reports/summary', { params: { period, patient_id: patientId, device_id: deviceId } }),
  getPdfUrl: (period: 'WEEK' | 'MONTH' = 'WEEK', patientId?: string, deviceId?: string) => {
    let url = `${BASE_URL}/reports/pdf?period=${period}`;
    if (patientId) url += `&patient_id=${encodeURIComponent(patientId)}`;
    if (deviceId) url += `&device_id=${encodeURIComponent(deviceId)}`;
    const token = useAuthStore.getState().accessToken;
    // Đính kèm JWT access token vào query URL tải báo cáo PDF để xác thực quyền truy cập khi mở file.
    if (token) url += `&token=${encodeURIComponent(token)}`;
    return url;
  },
  getExcelUrl: (period: 'WEEK' | 'MONTH' = 'WEEK', patientId?: string, deviceId?: string) => {
    let url = `${BASE_URL}/reports/excel?period=${period}`;
    if (patientId) url += `&patient_id=${encodeURIComponent(patientId)}`;
    if (deviceId) url += `&device_id=${encodeURIComponent(deviceId)}`;
    const token = useAuthStore.getState().accessToken;
    // Đính kèm JWT access token vào query URL tải báo cáo Excel để xác thực quyền truy cập khi xuất file.
    if (token) url += `&token=${encodeURIComponent(token)}`;
    return url;
  },
};

// 10. Support & Documentation API (CSKH 24/7, tài liệu hướng dẫn, FAQ và phiếu hỗ trợ)
export const supportApi = {
  getHotline: () => api.get('/support/hotline'),
  getDocumentation: () => api.get('/support/documentation'),
  getFaqs: () => api.get('/support/faq'),
  createTicket: (data: {
    topic: string;
    device_type?: string;
    phone?: string;
    note?: string;
  }) => api.post('/support/tickets', data),
  getMyTickets: () => api.get('/support/tickets/me'),
  requestCall: (data: { topic?: string; note?: string } = {}) =>
    api.post('/support/call', data),
};




// 11. System Notifications / Admin Broadcasts API - Bản tin thông báo chung từ quản trị viên hệ thống
export interface SystemAnnouncement {
  id: string;
  title: string;
  body: string;
  type: 'info' | 'system_maintenance' | 'emergency' | 'health_tip' | 'feature_update' | string;
  target_audience: 'all' | 'caregivers' | 'doctors' | 'elderly' | string;
  status: 'draft' | 'scheduled' | 'published' | 'revoked' | string;
  created_at?: string;
  published_at?: string;
  expires_at?: string;
}

/** API lấy các thông báo broadcast đang hiệu lực phù hợp với vai trò người dùng. */
export const adminBroadcastsApi = {
  getActive: (targetAudience?: string) =>
    api.get<SystemAnnouncement[]>('/system-notifications/broadcasts/active', {
      params: targetAudience ? { target_audience: targetAudience } : {},
    }),
};
