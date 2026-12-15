/**
 * TỔNG QUAN FILE: Lớp API client quản lý Căn nhà (Houses), Nhóm thiết bị (Device Groups) và Thiết bị IoT (Devices).
 * - Vai trò: Định nghĩa schema TypeScript khớp với Backend FastAPI và cung cấp các nhóm hàm `houseApi`,
 *   `deviceGroupApi`, `devicesApi` để thêm/sửa/xóa thiết bị, đổi chế độ nhà, gán phòng và chỉnh ngưỡng sinh hiệu.
 * - Ai gọi / Nơi sử dụng: DevicesScreen, HomeScreen, các modal cài đặt ngưỡng và store thiết bị/hệ thống.
 * - Luồng dữ liệu / Cách hoạt động: Gọi HTTP qua axios instance `api` (đã gắn JWT & BASE_URL) tới các endpoint
 *   `/houses/*`, `/device-groups/*` và `/devices/*`.
 */
/**
 * deviceService.ts
 * Dịch vụ REST API gọi Backend cho Thiết bị (Devices), Nhóm (Device Groups), và Căn nhà (Houses).
 * Người làm: DuongVanHieu
 * Nghiệp vụ: Cung cấp API client giao tiếp với Backend FastAPI để quản lý phần cứng IoT,
 * điều khiển chế độ căn nhà, định tuyến nhóm thiết bị và cấu hình tham số telemetry y tế.
 */

import api from './api';

// ==========================================
// TypeScript Interfaces đồng bộ Backend
// ==========================================

/** Cấu hình kỹ thuật và ngưỡng cảnh báo y tế riêng của từng thiết bị (camera hoặc vòng đeo tay). */
export interface DeviceConfigBackend {
  stream_url?: string | null;
  resolution?: string;
  is_sleep?: boolean;
  is_ai_protect?: boolean;
  has_two_way_audio?: boolean;
  hr_threshold_high?: number;
  hr_threshold_low?: number;
  /** Cao hơn ngưỡng cao / thấp hơn ngưỡng thấp bao nhiêu bpm thì thành khẩn cấp. */
  hr_critical_margin_high?: number;
  hr_critical_margin_low?: number;
  spo2_threshold_low?: number;
  bp_systolic_high?: number;
  bp_systolic_low?: number;
  bp_diastolic_high?: number;
  bp_diastolic_low?: number;
  fall_impact_threshold?: number;
  immobility_seconds?: number;
  is_custom_thresholds?: boolean;
  configured_by_user_id?: string | null;
  configured_by_role?: string | null;
  mqtt_topic?: string | null;
  extra_settings?: Record<string, any>;
  updated_at?: string;
}

/** Thông tin bản ghi thiết bị phần cứng IoT (Camera, Vòng đeo tay, Cảm biến, Edge Hub) từ Backend. */
export interface DeviceBackend {
  id: string;
  device_id: string;
  name: string;
  sub_title?: string | null;
  device_type: 'CAMERA' | 'SMARTBAND' | 'SENSOR' | 'EDGE_HUB';
  location?: string | null;
  is_online: boolean;
  status_text?: string | null;
  battery_level?: number | null;
  mac_address?: string | null;
  ip_address?: string | null;
  firmware_version?: string | null;
  last_heartbeat?: string | null;
  house_id?: string | null;
  group_id?: string | null;
  elderly_id?: string | null;
  wearer_name?: string | null;
  created_at: string;
  updated_at: string;
  config?: DeviceConfigBackend | null;
}

/** Thông tin nhóm / phòng chức năng dùng để gom các thiết bị trong một căn nhà. */
export interface DeviceGroupBackend {
  id: string;
  house_id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  sort_order: number;
  device_count: number;
  created_at: string;
  updated_at: string;
}

/** Thông tin căn nhà hiện tại cùng chế độ an ninh/bảo vệ đang kích hoạt. */
export interface HouseBackend {
  id: string;
  owner_id: string;
  name: string;
  address?: string | null;
  current_mode: 'HOME' | 'AWAY' | 'NIGHT' | 'DISARM' | 'ALARM' | 'PRIVACY';
  created_at: string;
  updated_at: string;
}

/** Tập hợp chế độ hoạt động hợp lệ của căn nhà (ở nhà, đi vắng, ban đêm, tắt còi, báo động, riêng tư). */
export type HouseMode = HouseBackend['current_mode'];

/** Payload tạo mới hoặc cập nhật nhóm thiết bị và danh sách thiết bị gán kèm. */
export interface DeviceGroupPayload {
  name: string;
  icon?: string;
  color?: string;
  sort_order?: number;
  device_ids?: string[];
}

// ==========================================
// House APIs - Quản lý thông tin và chế độ căn nhà
// ==========================================

export const houseApi = {
  /** Lấy thông tin căn nhà hiện tại của hộ gia đình đang đăng nhập. */
  getCurrentHouse: () => api.get<HouseBackend>('/houses/current'),

  /** Cập nhật tên hoặc địa chỉ căn nhà hiện tại. */
  updateHouse: (data: { name?: string; address?: string }) =>
    api.patch<HouseBackend>('/houses/current', data),

  /** Chuyển đổi chế độ hoạt động toàn căn nhà (HOME, AWAY, NIGHT, DISARM, ALARM, PRIVACY). */
  updateHouseMode: (mode: HouseMode) =>
    api.patch<HouseBackend>('/houses/current/mode', { mode }),
};

// ==========================================
// Device Groups APIs - Quản lý phòng / nhóm thiết bị
// ==========================================

export const deviceGroupApi = {
  /** Lấy danh sách tất cả nhóm/phòng thiết bị trong căn nhà. */
  listGroups: () => api.get<DeviceGroupBackend[]>('/device-groups'),

  /** Tạo mới một nhóm thiết bị theo phòng hoặc khu vực. */
  createGroup: (data: DeviceGroupPayload) =>
    api.post<DeviceGroupBackend>('/device-groups', data),

  /** Lấy chi tiết một nhóm thiết bị theo ID. */
  getGroup: (groupId: string) =>
    api.get<DeviceGroupBackend>(`/device-groups/${groupId}`),

  /** Cập nhật thông tin tên, biểu tượng, màu sắc hoặc thứ tự của nhóm. */
  updateGroup: (groupId: string, data: Partial<DeviceGroupPayload>) =>
    api.put<DeviceGroupBackend>(`/device-groups/${groupId}`, data),

  /** Xóa nhóm thiết bị khỏi căn nhà. */
  deleteGroup: (groupId: string) =>
    api.delete<{ message: string }>(`/device-groups/${groupId}`),

  /** Gán hàng loạt thiết bị vào một nhóm cụ thể (hoặc `null` để bỏ phân nhóm). */
  assignDevices: (deviceIds: string[], groupId: string | null) =>
    api.post<{ message: string; updated_count: number }>('/device-groups/assign', {
      device_ids: deviceIds,
      group_id: groupId,
    }),

  /** Lấy danh sách các thiết bị đang thuộc một nhóm theo ID. */
  getGroupDevices: (groupId: string) =>
    api.get<DeviceBackend[]>(`/device-groups/${groupId}/devices`),
};

// ==========================================
// Devices APIs - CRUD, cấu hình ngưỡng và trạng thái phần cứng
// ==========================================

export const devicesApi = {
  /** Liệt kê thiết bị trong hộ gia đình, hỗ trợ lọc theo loại, nhóm và trạng thái online. */
  listDevices: (params?: {
    device_type?: 'CAMERA' | 'SMARTBAND';
    group_id?: string;
    is_online?: boolean;
    skip?: number;
    limit?: number;
  }) => api.get<DeviceBackend[]>('/devices', { params }),

  /** Lấy thông tin chi tiết một thiết bị theo UUID nội bộ hoặc `device_id`. */
  getDevice: (idOrDeviceId: string) =>
    api.get<DeviceBackend>(`/devices/${idOrDeviceId}`),

  /** Đăng ký thêm một thiết bị phần cứng mới vào hệ thống. */
  createDevice: (data: {
    device_id: string;
    name: string;
    sub_title?: string;
    device_type: 'CAMERA' | 'SMARTBAND';
    location?: string;
    group_id?: string;
    house_id?: string;
    mac_address?: string;
    ip_address?: string;
    config?: Partial<DeviceConfigBackend>;
  }) => api.post<DeviceBackend>('/devices', data),

  /** Cập nhật thông tin hiển thị, vị trí, nhóm hoặc người đeo của thiết bị. */
  updateDevice: (
    idOrDeviceId: string,
    data: Partial<{
      name: string;
      sub_title: string;
      location: string;
      group_id: string | null;
      elderly_id: string | null;
      is_online: boolean;
      status_text: string;
      battery_level: number;
    }>
  ) => api.put<DeviceBackend>(`/devices/${idOrDeviceId}`, data),

  /** Kích hoạt cả bộ thiết bị bằng mã vạch; người quét thành chủ nếu bộ chưa có chủ. */
  claimKit: (code: string) =>
    api.post<{ kit_name: string; house_id: string; devices: { id: string; name: string; device_type: string }[] }>(
      '/devices/claim',
      { code },
    ),

  /** Gỡ thiết bị khỏi căn nhà hiện tại; thiết bị thuộc bộ thì cả bộ được gỡ (`removed_ids`). */
  deleteDevice: (idOrDeviceId: string) =>
    api.delete<{ message: string; removed_ids?: string[] }>(`/devices/${idOrDeviceId}`),

  /** Đọc cấu hình kỹ thuật và ngưỡng sinh hiệu hiện tại của thiết bị. */
  getDeviceConfig: (idOrDeviceId: string) =>
    api.get<DeviceConfigBackend>(`/devices/${idOrDeviceId}/config`),

  /** Cập nhật một phần cấu hình hoặc ngưỡng cảnh báo y tế cho thiết bị. */
  updateDeviceConfig: (idOrDeviceId: string, config: Partial<DeviceConfigBackend>) =>
    api.patch<DeviceConfigBackend>(`/devices/${idOrDeviceId}/config`, config),

  /** Cập nhật trạng thái trực tuyến, mức pin và mô tả trạng thái tức thời của thiết bị. */
  updateDeviceStatus: (
    idOrDeviceId: string,
    status: {
      is_online?: boolean;
      battery_level?: number;
      status_text?: string;
    }
  ) => api.patch<DeviceBackend>(`/devices/${idOrDeviceId}/status`, status),

  /** Gửi tín hiệu nhịp tim (heartbeat) xác nhận thiết bị đang hoạt động. */
  sendHeartbeat: (idOrDeviceId: string) =>
    api.post<{ message: string; last_heartbeat: string }>(
      `/devices/${idOrDeviceId}/heartbeat`
    ),
};

