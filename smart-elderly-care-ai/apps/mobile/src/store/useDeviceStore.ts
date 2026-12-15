/**
 * ============================================================================
 * TỆP: useDeviceStore.ts
 * NGƯỜI LÀM: DuongVanHieu
 * TỔNG QUAN FILE:
 * - Vai trò: Domain Store Zustand (persisted qua AsyncStorage dưới key `'device-store'`)
 *   quản lý tập trung toàn bộ thiết bị IoT (`iotDevices`), Camera AI đang chọn (`camera`),
 *   thiết bị đeo đang kích hoạt (`activeDevice`), thông tin ngôi nhà (`house`), chế độ
 *   an ninh nhà (`currentMode`) và danh sách phòng/nhóm thiết bị (`deviceGroups`).
 * - Ai gọi / Nơi sử dụng:
 *   + `store/useVitalStore.ts` & `store/index.ts`: Gom và re-export ra toàn ứng dụng.
 *   + `store/useAuthStore.ts`: Cập nhật thông tin nhà/camera mặc định và gọi
 *     `fetchDevicesFromBackend()` khi đăng nhập, hoặc `resetDeviceStore()` khi đăng xuất.
 *   + `features/devices/screens/*` (`DevicesScreen`, `AddDeviceScreen`, `AlgoConfigScreen`,
 *     `CreateGroupScreen`, `SmartbandDetailScreen`), `features/livestream/*` (`CameraViewer`,
 *     `useCameraConnection`, `CameraDetailScreen`, `MultiViewScreen`), `HomeScreen`,
 *     `AlertsListScreen.helpers`, `AlertDetailModal`, `AlertWindowChart`, `IncidentAlertCard`,
 *     `MedicationReminderScreen`: Đọc/cập nhật thiết bị, nhóm phòng và trạng thái camera.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Các hành động thay đổi (đổi chế độ nhà, ngủ/bảo vệ camera, xóa thiết bị, tạo/sửa/xóa
 *      nhóm) cập nhật Optimistic UI ngay trong RAM rồi đồng bộ ngầm xuống `houseApi`,
 *      `devicesApi`, `deviceGroupApi`.
 *   2. `addIoTDevice()` thêm tạm thiết bị -> gọi `devicesApi.createDevice()` -> nếu server
 *      chấp nhận thì thay bằng bản ghi canonical (kèm UUID), nếu trả lỗi 400/403/409 thì
 *      hoàn tác khỏi state và ném lỗi lên UI.
 *   3. `syncAllWithBackend()` tải song song nhà, nhóm và thiết bị; chỉ xóa dữ liệu nhà
 *      khi server xác nhận HTTP 404 (chưa thuộc nhà nào), lỗi mạng vẫn giữ nguyên cache.
 * ============================================================================
 */
import { Platform } from "react-native";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  houseApi,
  deviceGroupApi,
  devicesApi,
} from "../services/deviceService";

/**
 * Xác định URL luồng video mặc định (port 8080) dựa theo nền tảng đang chạy (Android dùng IP EC2, Web dùng hostname hiện tại).
 */
// Trả về URL luồng video mặc định theo nền tảng Android hoặc Web
const getDefaultStreamUrl = () => {
  if (Platform.OS === "android") {
    return "http://16.178.128.42:8080";
  }
  if (
    Platform.OS === "web" &&
    typeof window !== "undefined" &&
    window.location
  ) {
    return `http://${window.location.hostname || "localhost"}:8080`;
  }
  return "http://localhost:8080";
};
/** Ánh xạ giá trị mặc định (mô tả phụ, loại UI, icon Ionicons, màu nhấn) cho từng dòng phần cứng ngoại vi (DRY & O(1) Lookup). */
const DEVICE_TYPE_DEFAULTS: Record<
  string,
  { sub: string; type: string; icon: string; color: string }
> = {
  CAMERA: {
    sub: "Camera góc rộng • 2K Super HD • Đàm thoại 2 chiều",
    type: "camera",
    icon: "videocam",
    color: "#FF7A00",
  },
  SMARTBAND: {
    sub: "Nhịp tim • SpO₂ • Gia tốc kế phát hiện va đập",
    type: "watch",
    icon: "watch",
    color: "#10B981",
  },
  EDGE_HUB: {
    sub: "Bộ xử lý biên AI tại chỗ",
    type: "hub",
    icon: "server",
    color: "#F59E0B",
  },
  SENSOR: {
    sub: "Cảm biến an toàn",
    type: "sensor",
    icon: "hardware-chip",
    color: "#0EA5E9",
  },
};
/** Tra cứu ID (UUID) của nhóm thiết bị theo tên từ backend (tách logic lặp lại — Rule DRY). */
const getGroupIdByName = async (name: string): Promise<string | null> => {
  // Truy vấn danh sách nhóm thiết bị từ backend để tìm ID theo tên, trả về null khi lỗi mạng
  try {
    const res = await deviceGroupApi.listGroups();
    const target = name.trim().toLowerCase();
    const found = res.data?.find((g) => g.name.trim().toLowerCase() === target);
    return found?.id ?? null;
  } catch (err) {
    console.log("[DeviceStore] Không thể tra cứu nhóm backend:", err);
    return null;
  }
};
// ---- Types ----
/** Thông tin tóm tắt của thiết bị đang được chọn theo dõi (`activeDevice`). */
export interface Device {
  /** ID bản ghi trong cơ sở dữ liệu (UUID). */
  id: string;
  /** Mã thiết bị phần cứng (ví dụ: `'CAM_001'`, `'BLE_BAND_001'`). */
  device_id: string;
  /** Tên hiển thị do người dùng đặt cho thiết bị. */
  name: string;
  /** Tên phòng hoặc vị trí lắp đặt thiết bị. */
  location: string;
  /** Cờ trạng thái thiết bị có đang trực tuyến hay không. */
  is_online: boolean;
}
/** Thông tin ngôi nhà / hộ gia đình đang được giám sát. */
export interface HouseInfo {
  /** UUID ngôi nhà từ backend. */
  id?: string;
  /** Tên ngôi nhà (ví dụ: `'Nhà của tôi'`, `'Nhà nội'`). */
  name: string;
  /** Địa chỉ nhà dùng khi hiển thị hoặc gửi cứu hộ khẩn cấp. */
  address: string;
  /** Số lượng thành viên đang tham gia căn nhà. */
  membersCount: number;
  /** Chế độ an ninh hiện tại của căn nhà (`'AWAY' | 'HOME' | 'NIGHT' | 'DISARM' | 'ALARM' | 'PRIVACY'`). */
  currentMode: "AWAY" | "HOME" | "NIGHT" | "DISARM" | "ALARM" | "PRIVACY";
  /** Cờ xác nhận tài khoản đã sở hữu/tham gia căn nhà hợp lệ hay chưa. */
  hasHouse?: boolean;
}
/** Trạng thái chi tiết của Camera AI chính đang xem trên giao diện Livestream / Trang chủ. */
export interface CameraDevice {
  /** ID bản ghi Camera trong hệ thống. */
  id: string;
  /** Tên hiển thị của Camera. */
  name: string;
  /** Phòng lắp đặt camera (ví dụ: `'Phòng khách'`). */
  room: string;
  /** Trạng thái kết nối trực tuyến của camera. */
  isOnline: boolean;
  /** Cờ chế độ ngủ / riêng tư (tạm tắt ghi hình). */
  isSleep: boolean;
  /** Cờ bật/tắt thuật toán AI phát hiện té ngã trên camera. */
  isAIProtect: boolean;
  /** Độ phân giải luồng video hiện tại. */
  resolution: "HD" | "BASIC" | "2K" | "FHD" | "SD";
  /** Trạng thái thẻ nhớ cục bộ trên camera. */
  sdCardStatus: "NO_CARD" | "NO_CARD";
  /** Cường độ sóng Wi-Fi của camera (%). */
  wifiStrength: number;
  /** Đường dẫn phát video trực tiếp (MJPEG / HLS / RTSP proxy). */
  streamUrl: string;
}
/** Mô hình dữ liệu chuẩn hóa của một thiết bị IoT hiển thị trên danh sách quản lý thiết bị. */
export interface IoTDeviceItem {
  /** ID chính của thiết bị (UUID chuỗi). */
  id: string;
  /** Mã phần cứng gốc của thiết bị (nếu khác `id`). */
  deviceId?: string;
  /** Tên hiển thị của thiết bị. */
  name: string;
  /** Mô tả phụ hiển thị dưới tên (tự ánh xạ từ `DEVICE_TYPE_DEFAULTS` nếu server chưa có). */
  sub: string;
  /** Loại thiết bị đã chuẩn hóa cho UI (`'camera' | 'watch' | 'hub' | 'sensor'`). */
  type: string;
  /** Chuỗi trạng thái hiển thị (`'Trực tuyến'` hoặc `'Ngoại tuyến'`). */
  status: string;
  /** Cờ trạng thái kết nối mạng hiện tại. */
  isOnline: boolean;
  /** Tên icon Ionicons đại diện cho loại thiết bị. */
  icon: string;
  /** Mã màu HEX đại diện cho loại thiết bị. */
  color: string;
  /** Tên nhóm/phòng mà thiết bị thuộc về (mặc định `'Chưa nhóm'`). */
  location?: string;
  /** Đường dẫn luồng video (chỉ có với Camera). */
  streamUrl?: string;
  /** Địa chỉ MAC phần cứng (Bluetooth / Wi-Fi). */
  macAddress?: string;
  /** Địa chỉ IP nội bộ của thiết bị (nếu có). */
  ipAddress?: string;
  /** ID người cao tuổi đang đeo thiết bị này (áp dụng cho vòng đeo tay Smartband). */
  elderly_id?: string | number;
  /** Tên người cao tuổi đang đeo thiết bị. */
  wearer_name?: string;
  /** ID ngôi nhà sở hữu thiết bị. */
  house_id?: string;
  /** Loại thiết bị thô từ backend (`'CAMERA' | 'SMARTBAND' | 'EDGE_HUB' | 'SENSOR'`). */
  device_type?: string;
  /** Cấu hình JSON mở rộng từ server (như `stream_url`, `is_sleep`, `is_ai_protect`, `resolution`). */
  config?: any;
}
/** Định nghĩa toàn bộ State và Actions của `useDeviceStore`. */
interface DeviceState {
  /** Thiết bị đang được chọn làm thiết bị chính để đọc chỉ số. */
  activeDevice: Device | null;
  /** Thông tin ngôi nhà và chế độ an ninh hiện tại. */
  house: HouseInfo;
  /** Thông tin & trạng thái camera AI mặc định. */
  camera: CameraDevice;
  /** Danh sách toàn bộ thiết bị IoT thuộc căn nhà. */
  iotDevices: IoTDeviceItem[];
  /** Danh sách tên các phòng / nhóm thiết bị trong nhà. */
  deviceGroups: string[];
  /** Cờ báo đang chạy `syncAllWithBackend()` (không lưu vào AsyncStorage). */
  isLoadingDevices: boolean;
  // Actions
  /** Chọn thiết bị đang kích hoạt (`activeDevice`). */
  setActiveDevice: (device: Device | null) => void;
  /** Cập nhật cục bộ một phần thông tin `house`. */
  setHouseInfo: (info: Partial<HouseInfo>) => void;
  /** Đổi chế độ an ninh nhà (Optimistic UI + gọi `houseApi.updateHouseMode`). */
  setHouseMode: (mode: HouseInfo["currentMode"]) => void;
  /** Cập nhật địa chỉ nhà (Optimistic UI + gọi `houseApi.updateHouse`). */
  updateHouseAddress: (address: string) => void;
  /** Cập nhật tên hoặc địa chỉ nhà (Optimistic UI + gọi `houseApi.updateHouse`). */
  updateHouseInfo: (data: { name?: string; address?: string }) => void;
  /** Bật/tắt chế độ ngủ của camera mặc định và đồng bộ cấu hình xuống server. */
  toggleCameraSleep: () => void;
  /** Bật/tắt chế độ AI Protect phát hiện té ngã của camera mặc định và đồng bộ server. */
  toggleCameraAIProtect: () => void;
  /** Cập nhật trạng thái `isSleep` / `isAIProtect` cho đúng camera theo `cameraId` ở cả `camera` lẫn `iotDevices`. */
  setCameraStatus: (cameraId: string | undefined, status: Partial<Pick<CameraDevice, 'isSleep' | 'isAIProtect'>>) => void;
  /** Thay đổi độ phân giải hiển thị của camera mặc định. */
  setCameraResolution: (res: CameraDevice["resolution"]) => void;
  /** Cập nhật một phần thông tin của camera mặc định. */
  setCameraDefault: (cameraData: Partial<CameraDevice>) => void;
  /** Thêm thiết bị IoT mới (Optimistic + gọi API đăng ký; tự hoàn tác nếu server trả lỗi 400/403/409). */
  addIoTDevice: (device: IoTDeviceItem) => Promise<string | undefined>;
  /** Gỡ thiết bị (cả bộ nếu thuộc bộ) trên máy chủ rồi mới bỏ khỏi danh sách; ném lỗi nếu máy chủ từ chối. */
  removeIoTDevice: (deviceId: string) => Promise<void>;
  /** Tạo nhóm/phòng mới (hoặc gán thiết bị vào nhóm đã có) và đồng bộ lại từ backend. */
  addDeviceGroup: (groupName: string, deviceIds?: string[]) => Promise<void>;
  /** Đổi tên nhóm và/hoặc cập nhật danh sách thiết bị thuộc nhóm lên backend. */
  updateDeviceGroup: (
    oldName: string,
    newName: string,
    deviceIds?: string[],
  ) => Promise<void>;
  /** Xóa nhóm thiết bị (đưa các thiết bị trong nhóm về `'Chưa nhóm'`) và xóa trên backend. */
  removeDeviceGroup: (groupName: string) => void;
  /** Gán danh sách thiết bị vào một nhóm/phòng chỉ định và đồng bộ UUID lên backend. */
  assignDevicesToGroup: (deviceIds: string[], groupName: string) => void;
  /** Tải thông tin ngôi nhà hiện tại từ backend (chỉ reset store nếu server trả HTTP 404). */
  fetchHouseFromBackend: () => Promise<void>;
  /** Tải danh sách tên nhóm thiết bị từ backend (giữ cache nếu lỗi mạng). */
  fetchGroupsFromBackend: () => Promise<void>;
  /** Tải danh sách thiết bị IoT từ backend, ánh xạ model UI và chọn camera/activeDevice mặc định. */
  fetchDevicesFromBackend: () => Promise<void>;
  /** Chạy đồng thời `fetchHouseFromBackend`, `fetchGroupsFromBackend`, `fetchDevicesFromBackend`. */
  syncAllWithBackend: () => Promise<void>;
  /** Xóa toàn bộ dữ liệu nhà, camera, thiết bị và nhóm về trạng thái rỗng ban đầu. */
  resetDeviceStore: () => void;
}
/**
 * Store Zustand quản lý toàn bộ trạng thái nhà, camera, thiết bị IoT và nhóm thiết bị (có persist vào AsyncStorage).
 */
export const useDeviceStore = create<DeviceState>()(
  persist(
    (set, get) => ({
      /** Thiết bị đang được chọn mặc định là null. */
      activeDevice: null,
      /** Thông tin ngôi nhà mặc định khi chưa có nhà. */
      house: {
        id: "",
        name: "",
        address: "",
        membersCount: 0,
        currentMode: "HOME",
        hasHouse: false,
      },
      /** Thông tin camera AI mặc định khi chưa kết nối camera nào. */
      camera: {
        id: "",
        name: "",
        room: "",
        isOnline: false,
        isSleep: false,
        isAIProtect: false,
        resolution: "2K",
        sdCardStatus: "NO_CARD",
        wifiStrength: 0,
        streamUrl: "",
      },
      /** Danh sách thiết bị IoT ban đầu rỗng. */
      iotDevices: [],
      /** Danh sách tên phòng/nhóm thiết bị ban đầu rỗng. */
      deviceGroups: [],
      /** Cờ báo trạng thái đang tải đồng bộ thiết bị. */
      isLoadingDevices: false,
      /** Đặt thiết bị đang được chọn theo dõi (`activeDevice`). */
      setActiveDevice: (device) => set({ activeDevice: device }),
      /** Cập nhật cục bộ thông tin ngôi nhà trong store. */
      setHouseInfo: (info) =>
        set((state) => ({
          house: {
            ...state.house,
            ...info,
          },
        })),
      /** Thay đổi chế độ an ninh nhà trong RAM và gửi đồng bộ lên backend. */
      setHouseMode: (mode) => {
        set((state) => ({ house: { ...state.house, currentMode: mode } }));
        houseApi
          .updateHouseMode(mode)
          .catch((err) =>
            console.log(
              "[DeviceStore] Không thể đồng bộ chế độ nhà lên backend:",
              err,
            ),
          );
      },
      /** Cập nhật địa chỉ căn nhà trong RAM và gửi đồng bộ lên backend. */
      updateHouseAddress: (address) => {
        set((state) => ({ house: { ...state.house, address } }));
        houseApi
          .updateHouse({ address })
          .catch((err) =>
            console.log(
              "[DeviceStore] Không thể đồng bộ địa chỉ nhà lên backend:",
              err,
            ),
          );
      },
      /** Cập nhật tên hoặc địa chỉ căn nhà trong RAM và gửi đồng bộ lên backend. */
      updateHouseInfo: (data) => {
        set((state) => ({ house: { ...state.house, ...data } }));
        houseApi
          .updateHouse(data)
          .catch((err) =>
            console.log(
              "[DeviceStore] Không thể đồng bộ thông tin nhà lên backend:",
              err,
            ),
          );
      },
      /** Đảo trạng thái ngủ của camera mặc định và gọi `devicesApi.updateDeviceConfig` đồng bộ xuống server. */
      toggleCameraSleep: () => {
        const nextVal = !get().camera.isSleep;
        set((state) => ({ camera: { ...state.camera, isSleep: nextVal } }));
        devicesApi
          .updateDeviceConfig(get().camera.id, { is_sleep: nextVal })
          .catch((err) =>
            console.log(
              "[DeviceStore] Không thể đồng bộ trạng thái ngủ camera lên backend:",
              err,
            ),
          );
      },
      /** Đảo trạng thái AI Protect (bật/tắt phát hiện té ngã) của camera mặc định và đồng bộ server. */
      toggleCameraAIProtect: () => {
        const nextVal = !get().camera.isAIProtect;
        set((state) => ({ camera: { ...state.camera, isAIProtect: nextVal } }));
        devicesApi
          .updateDeviceConfig(get().camera.id, { is_ai_protect: nextVal })
          .catch((err) =>
            console.log(
              "[DeviceStore] Không thể đồng bộ AI Protect camera lên backend:",
              err,
            ),
          );
      },
      /**
       * Cập nhật đồng bộ trạng thái `isSleep` / `isAIProtect` cho một camera theo `cameraId`
       * trên cả đối tượng `camera` (nếu đang chọn) lẫn danh sách `iotDevices`.
       */
      setCameraStatus: (cameraId, status) =>
        set((state) => {
          // So khớp ID hoặc deviceId dạng chuỗi để xác định đúng camera đang chọn và các thiết bị IoT cần cập nhật trạng thái
          const matches = (id?: string) => Boolean(cameraId && id && String(id) === String(cameraId));
          const isSelectedCamera = matches(state.camera.id) || matches((state.camera as any).deviceId);
          return {
            ...(isSelectedCamera ? { camera: { ...state.camera, ...status } } : {}),
            iotDevices: state.iotDevices.map((device) =>
              matches(device.id) || matches(device.deviceId)
                ? {
                    ...device,
                    config: {
                      ...(device.config || {}),
                      ...(status.isSleep !== undefined ? { is_sleep: status.isSleep } : {}),
                      ...(status.isAIProtect !== undefined ? { is_ai_protect: status.isAIProtect } : {}),
                    },
                  }
                : device,
            ),
          };
        }),
      /** Cập nhật độ phân giải hiển thị của camera mặc định. */
      setCameraResolution: (res) =>
        set((state) => ({ camera: { ...state.camera, resolution: res } })),
      /** Cập nhật một phần cấu hình/thông tin cho camera mặc định. */
      setCameraDefault: (cameraData) =>
        set((state) => ({ camera: { ...state.camera, ...cameraData } })),
      /**
       * Thêm một thiết bị IoT mới:
       * 1. Chèn tạm vào đầu `iotDevices` để UI phản hồi tức thì.
       * 2. Gọi `devicesApi.createDevice()` đăng ký với backend; nếu thành công thay thế bằng bản ghi canonical (có UUID).
       * 3. Nếu server từ chối (400/403/409, ví dụ trùng MAC/ID hoặc thiếu quyền), tự hoàn tác (rollback) và ném Error.
       */
      addIoTDevice: async (device) => {
        set((state) => ({ iotDevices: [device, ...state.iotDevices] }));
        const isCam = device.type === "camera";
        const targetHouseId =
          (device as any).house_id ||
          (device as any).houseId ||
          get().house?.id ||
          undefined;
        // Gọi API đăng ký thiết bị IoT mới lên hệ thống, cập nhật UUID chuẩn hoặc hoàn tác nếu server từ chối
        try {
          const res = await devicesApi.createDevice({
            device_id: device.id,
            house_id: targetHouseId,
            name: device.name,
            sub_title: device.sub,
            device_type: isCam ? "CAMERA" : "SMARTBAND",
            location: device.location || "Phòng khách",
            ip_address: (device as any).ipAddress,
            mac_address: (device as any).macAddress,
            config: isCam && device.streamUrl ? { stream_url: device.streamUrl } : undefined,
          });
          if (res?.data?.id) {
            const dev = res.data;
            const def = DEVICE_TYPE_DEFAULTS[dev.device_type] || DEVICE_TYPE_DEFAULTS.SENSOR;
            const canonical: IoTDeviceItem = {
              id: String(dev.id),
              deviceId: dev.device_id || dev.id,
              name: dev.name,
              sub: dev.sub_title || def.sub,
              type: def.type,
              status: dev.status_text || (dev.is_online ? "Trực tuyến" : "Ngoại tuyến"),
              isOnline: Boolean(dev.is_online),
              icon: def.icon,
              color: def.color,
              location: dev.location || "Chưa nhóm",
              streamUrl: dev.config?.stream_url || undefined,
              macAddress: dev.mac_address || undefined,
              house_id: dev.house_id || targetHouseId,
              config: dev.config || null,
            };
            set((state) => ({
              iotDevices: state.iotDevices.map((d) => (d.id === device.id ? canonical : d)),
            }));
            return String(dev.id);
          }
        } catch (err: any) {
          const status = err?.response?.status;
          const detail = err?.response?.data?.detail;
          console.log(
            "[DeviceStore] Lỗi đăng ký thiết bị:",
            status,
            detail || err?.message,
          );
          // Hoàn tác thiết bị đã thêm tạm vào state và ném lỗi khi API trả mã 400, 403 hoặc 409 trùng lặp
          if (status === 409 || status === 403 || status === 400) {
            // Hoàn tác thiết bị đã thêm tạm vào local state
            set((state) => ({
              iotDevices: state.iotDevices.filter((d) => d.id !== device.id),
            }));
            throw new Error(detail || "Không thể đăng ký thiết bị trên hệ thống.");
          }
          return undefined;
        }
        return device.id;
      },
      /**
       * Xóa thiết bị theo `deviceId` (so khớp cả `id` và `deviceId`):
       * - Nếu thiết bị bị xóa chính là camera đang chọn -> tự chuyển sang camera khác còn lại (hoặc reset rỗng).
       * - Chỉ cập nhật sau khi `devicesApi.deleteDevice(deviceId)` thành công.
       */
      removeIoTDevice: async (deviceId) => {
        const removed = [deviceId];
        try {
          const res = await devicesApi.deleteDevice(deviceId);
          removed.push(...(res?.data?.removed_ids || []));
        } catch (err: any) {
          // 404: thiết bị không còn trên máy chủ, chỉ cần dọn khỏi danh sách trong máy.
          if (err?.response?.status !== 404) throw err;
        }
        set((state) => {
          const nextIot = state.iotDevices.filter(
            (d) => !removed.includes(d.id) && !removed.includes((d as any).deviceId),
          );
          const isCurrentCam =
            removed.includes(state.camera?.id) ||
            removed.includes((state.camera as any)?.deviceId);
          const remainingCam = nextIot.find((d) => d.type === "camera");
          return {
            iotDevices: nextIot,
            camera: isCurrentCam
              ? remainingCam
                ? {
                    ...state.camera,
                    id: remainingCam.id,
                    name: remainingCam.name,
                    room: remainingCam.location || "Phòng khách",
                    streamUrl: remainingCam.streamUrl || "",
                    isOnline: remainingCam.isOnline,
                  }
                : {
                    id: "",
                    name: "",
                    room: "",
                    isOnline: false,
                    isSleep: false,
                    isAIProtect: false,
                    resolution: "2K",
                    sdCardStatus: "NO_CARD",
                    wifiStrength: 0,
                    streamUrl: "",
                  }
              : state.camera,
          };
        });
      },
      /**
       * Tạo nhóm/phòng thiết bị mới (hoặc gán danh sách thiết bị có UUID hợp lệ vào nhóm đã tồn tại)
       * rồi tải đồng bộ lại danh sách nhóm & thiết bị từ backend.
       */
      addDeviceGroup: async (groupName, deviceIds?) => {
        const trimmed = groupName.trim();
        if (!trimmed) return;
        const exists = get().deviceGroups.some(
          (g) => g.trim().toLowerCase() === trimmed.toLowerCase(),
        );
        const validUuids = (deviceIds || []).filter((id) =>
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
        );
        set((state) => ({
          deviceGroups: exists ? state.deviceGroups : [...state.deviceGroups, trimmed],
          iotDevices:
            deviceIds && deviceIds.length > 0
              ? state.iotDevices.map((dev) =>
                  deviceIds.includes(dev.id) ? { ...dev, location: trimmed } : dev,
                )
              : state.iotDevices,
        }));
        // Tạo nhóm mới hoặc gán danh sách UUID thiết bị vào nhóm trên backend rồi đồng bộ lại dữ liệu
        try {
          if (!exists) {
            await deviceGroupApi.createGroup({
              name: trimmed,
              device_ids: validUuids.length > 0 ? validUuids : undefined,
            });
          } else if (validUuids.length > 0) {
            const groupId = await getGroupIdByName(trimmed);
            if (groupId) {
              await deviceGroupApi.assignDevices(validUuids, groupId);
            }
          }
          await Promise.allSettled([
            get().fetchGroupsFromBackend(),
            get().fetchDevicesFromBackend(),
          ]);
        } catch (err) {
          console.log("[DeviceStore] Tạo/gán nhóm backend failed:", err);
          throw err;
        }
      },
      /**
       * Cập nhật tên nhóm (và danh sách thiết bị thuộc nhóm nếu truyền `deviceIds`)
       * trong local state trước rồi đồng bộ lên `deviceGroupApi.updateGroup()`.
       */
      updateDeviceGroup: async (oldName, newName, deviceIds?) => {
        const trimmedNew = newName.trim();
        const trimmedOld = oldName.trim();
        if (!trimmedNew || !trimmedOld) return;
        const updatedGroups = get().deviceGroups.map((g) =>
          g.trim().toLowerCase() === trimmedOld.toLowerCase() ? trimmedNew : g,
        );
        let updatedDevices = get().iotDevices;
        if (deviceIds) {
          updatedDevices = updatedDevices.map((dev) => {
            if (deviceIds.includes(dev.id))
              return { ...dev, location: trimmedNew };
            if (dev.location?.trim().toLowerCase() === trimmedOld.toLowerCase())
              return { ...dev, location: "Chưa nhóm" };
            return dev;
          });
        } else if (trimmedOld.toLowerCase() !== trimmedNew.toLowerCase()) {
          updatedDevices = updatedDevices.map((dev) =>
            dev.location?.trim().toLowerCase() === trimmedOld.toLowerCase()
              ? { ...dev, location: trimmedNew }
              : dev,
          );
        }
        set({ deviceGroups: updatedGroups, iotDevices: updatedDevices });
        // Tìm ID nhóm theo tên cũ hoặc mới để cập nhật tên và thành viên nhóm lên backend, ghi log nếu lỗi
        try {
          const groupId =
            (await getGroupIdByName(trimmedOld)) ||
            (await getGroupIdByName(trimmedNew));
          if (groupId) {
            const validUuids = deviceIds?.filter((id) =>
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
            );
            await deviceGroupApi.updateGroup(groupId, {
              name: trimmedNew,
              device_ids: validUuids,
            });
            await Promise.allSettled([
              get().fetchGroupsFromBackend(),
              get().fetchDevicesFromBackend(),
            ]);
          }
        } catch (err) {
          console.log("[DeviceStore] Cập nhật nhóm backend failed:", err);
        }
      },
      /**
       * Xóa nhóm theo tên: gỡ tên nhóm khỏi `deviceGroups`, chuyển `location` của các thiết bị
       * trong nhóm về `'Chưa nhóm'`, rồi gọi bất đồng bộ `deviceGroupApi.deleteGroup()`.
       */
      removeDeviceGroup: (groupName) => {
        const target = groupName.trim();
        if (!target) return;
        set((state) => ({
          deviceGroups: state.deviceGroups.filter(
            (g) => g.trim().toLowerCase() !== target.toLowerCase(),
          ),
          iotDevices: state.iotDevices.map((dev) =>
            dev.location?.trim().toLowerCase() === target.toLowerCase()
              ? { ...dev, location: "Chưa nhóm" }
              : dev,
          ),
        }));
        (async () => {
          const groupId = await getGroupIdByName(target);
          if (groupId) {
            await deviceGroupApi.deleteGroup(groupId);
          }
        })().catch((err) =>
          console.log("[DeviceStore] Xóa nhóm backend failed:", err),
        );
      },
      /**
       * Gán danh sách `deviceIds` vào nhóm `groupName` trên giao diện trước,
       * sau đó lọc các ID chuẩn UUID và gửi `deviceGroupApi.assignDevices()` lên backend.
       */
      assignDevicesToGroup: (deviceIds, groupName) => {
        const target = groupName.trim();
        if (!target) return;
        set((state) => ({
          iotDevices: state.iotDevices.map((dev) =>
            deviceIds.includes(dev.id) ? { ...dev, location: target } : dev,
          ),
        }));
        (async () => {
          const validUuids = deviceIds.filter((id) =>
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
          );
          if (validUuids.length === 0) return;
          const groupId = await getGroupIdByName(target);
          if (groupId) {
            await deviceGroupApi.assignDevices(validUuids, groupId);
          }
        })().catch((err) =>
          console.log(
            "[DeviceStore] Gán thiết bị vào nhóm backend failed:",
            err,
          ),
        );
      },
      /**
       * Lấy thông tin căn nhà hiện tại từ `houseApi.getCurrentHouse()`:
       * - Nếu có nhà -> cập nhật `house` và vá lại `household_id` cho `useAuthStore` nếu bị thiếu.
       * - Nếu backend trả HTTP 404 -> xóa sạch nhà, camera, thiết bị và gọi `clearHouseData` / `resetHealthStore`.
       * - Nếu lỗi mạng/timeout -> giữ nguyên dữ liệu cache để không nhấp nháy màn hình trống.
       */
      fetchHouseFromBackend: async () => {
        // Lấy thông tin căn nhà hiện tại từ backend để cập nhật DeviceStore và xử lý riêng mã lỗi 404 hoặc lỗi mạng
        try {
          const res = await houseApi.getCurrentHouse();
          if (res.data && res.data.id) {
            set((state) => ({
              house: {
                ...state.house,
                id: res.data.id,
                name: res.data.name || "Căn nhà gia đình",
                address: res.data.address || "",
                currentMode: res.data.current_mode || "HOME",
                hasHouse: true,
              },
            }));
            // Bổ sung household_id và has_house ngược lại cho AuthStore nếu bị thiếu sau khi tải thông tin nhà từ backend
            try {
              const auth = require('./useAuthStore').useAuthStore;
              if (auth && (!auth.getState().household_id || !auth.getState().has_house)) {
                auth.setState({
                  household_id: res.data.id,
                  has_house: true,
                  assigned_house: res.data.name || "Căn nhà gia đình",
                });
              }
            } catch {}
          }
        } catch (err: any) {
          // Chỉ xóa dữ liệu nhà khi server trả về mã HTTP 404 (chưa tham gia nhà hoặc đã bị gỡ)
          // Lỗi mạng hoặc timeout phải giữ nguyên cache để tránh nhấp nháy màn hình trống
          const status = err?.response?.status;
          // Xóa sạch thông tin nhà, camera và thiết bị trong DeviceStore chỉ khi API trả HTTP 404 xác nhận chưa có nhà
          if (status === 404) {
            set({
              house: {
                id: "",
                name: "",
                address: "",
                membersCount: 0,
                currentMode: "HOME",
                hasHouse: false,
              },
              activeDevice: null,
              iotDevices: [],
              deviceGroups: [],
              camera: {
                id: "",
                name: "",
                room: "",
                isOnline: false,
                isSleep: false,
                isAIProtect: false,
                resolution: "2K",
                sdCardStatus: "NO_CARD",
                wifiStrength: 0,
                streamUrl: "",
              },
            });
            // Gọi xóa dữ liệu nhà ở AuthStore và reset HealthStore khi backend trả 404, bỏ qua lỗi nếu store chưa nạp
            try {
              const { useAuthStore } = require('./useAuthStore');
              useAuthStore.getState().clearHouseData?.();
            } catch {}
            // Reset HealthStore khi nhà trả về 404 và bỏ qua lỗi import nhằm giữ an toàn trong lúc dọn dẹp state
            try {
              const { useHealthStore } = require('./useHealthStore');
              useHealthStore.getState().resetHealthStore?.();
            } catch {}
          } else {
            console.log("[DeviceStore] fetchHouseFromBackend giữ nguyên cache, lỗi mạng:", err?.message || err);
          }
        }
      },
      /**
       * Tải danh sách tên các nhóm/phòng thiết bị từ `deviceGroupApi.listGroups()`.
       * Giữ nguyên cache cũ nếu gọi API thất bại.
       */
      fetchGroupsFromBackend: async () => {
        // Tải danh sách tên nhóm thiết bị từ backend và giữ nguyên cache cục bộ khi mất mạng hoặc API lỗi
        try {
          const res = await deviceGroupApi.listGroups();
          if (res.data && Array.isArray(res.data)) {
            set({ deviceGroups: res.data.map((g: any) => g.name) });
          }
        } catch {
          console.log("[DeviceStore] fetchGroupsFromBackend fallback to cache");
        }
      },
      /**
       * Tải danh sách thiết bị từ `devicesApi.listDevices()`:
       * - Ánh xạ từng thiết bị qua `DEVICE_TYPE_DEFAULTS` thành `IoTDeviceItem[]`.
       * - Tự động chọn `activeDevice` (ưu tiên thiết bị online đầu tiên) nếu chưa có.
       * - Tự động cập nhật `camera` mặc định theo camera đầu tiên tìm thấy.
       */
      fetchDevicesFromBackend: async () => {
        // Lấy danh sách thiết bị từ API và ánh xạ loại thiết bị sang cấu hình giao diện mặc định trong store
        try {
          const res = await devicesApi.listDevices();
          if (res.data && Array.isArray(res.data)) {
            const mapped: IoTDeviceItem[] = res.data.map((dev: any) => {
              const rawType = String(dev.device_type || "").toUpperCase();
              const def =
                DEVICE_TYPE_DEFAULTS[rawType] ||
                DEVICE_TYPE_DEFAULTS.SENSOR;
              return {
                id: String(dev.id || dev.device_id),
                deviceId: dev.device_id || dev.id,
                name: dev.name,
                sub: dev.sub_title || def.sub,
                type: def.type,
                device_type: rawType,
                status:
                  dev.status_text ||
                  (dev.is_online ? "Trực tuyến" : "Ngoại tuyến"),
                isOnline: Boolean(dev.is_online),
                icon: def.icon,
                color: def.color,
                location: dev.location || "Chưa nhóm",
                streamUrl: dev.config?.stream_url || undefined,
                macAddress: dev.mac_address || undefined,
                elderly_id: dev.elderly_id,
                wearer_name: dev.wearer_name,
                house_id: dev.house_id || undefined,
                config: dev.config || null,
              };
            });
            set({ iotDevices: mapped });
            if (mapped.length > 0) {
              if (!get().activeDevice) {
                const firstOnline =
                  res.data.find((d: any) => d.is_online) || res.data[0];
                set({
                  activeDevice: {
                    id: firstOnline.id,
                    device_id: firstOnline.device_id,
                    name: firstOnline.name,
                    location: firstOnline.location || "Phòng khách",
                    is_online: firstOnline.is_online,
                  },
                });
              }
            } else {
              set({ activeDevice: null });
            }
            const firstCam = res.data.find(
              (d: any) => d.device_type === "CAMERA",
            );
            if (firstCam) {
              set((state) => ({
                camera: {
                  ...state.camera,
                  id: String(firstCam.id),
                  deviceId: firstCam.device_id || firstCam.id,
                  name: firstCam.name,
                  room: firstCam.location || "Phòng khách",
                  isOnline: firstCam.is_online,
                  isSleep: Boolean(firstCam.config?.is_sleep),
                  isAIProtect: Boolean(firstCam.config?.is_ai_protect ?? true),
                  resolution:
                    (firstCam.config
                      ?.resolution as CameraDevice["resolution"]) || "2K",
                  streamUrl:
                    firstCam.config?.stream_url || state.camera.streamUrl,
                },
              }));
            } else {
              set((state) => ({
                camera: {
                  ...state.camera,
                  id: "",
                  name: "",
                  room: "",
                  isOnline: false,
                  streamUrl: "",
                },
              }));
            }
          }
        } catch (e) {
          console.log(
            "[DeviceStore] fetchDevicesFromBackend fallback to cache",
          );
          if (!get().house?.hasHouse) {
            set({ iotDevices: [], activeDevice: null });
          }
        }
      },
      /**
       * Chạy đồng bộ toàn diện (nhà + nhóm + thiết bị) song song bằng `Promise.allSettled`,
       * bảo đảm luôn tắt `isLoadingDevices` trong khối `finally`.
       */
      syncAllWithBackend: async () => {
        set({ isLoadingDevices: true });
        // Đồng bộ song song nhà, nhóm và thiết bị với Promise.allSettled rồi luôn tắt cờ isLoadingDevices trong finally
        try {
          await Promise.allSettled([
            get().fetchHouseFromBackend(),
            get().fetchGroupsFromBackend(),
            get().fetchDevicesFromBackend(),
          ]);
        } finally {
          set({ isLoadingDevices: false });
        }
      },
      /** Xóa toàn bộ dữ liệu nhà, camera, thiết bị và nhóm trong store về trạng thái mặc định ban đầu. */
      resetDeviceStore: () =>
        set({
          activeDevice: null,
          house: {
            id: "",
            name: "",
            address: "",
            membersCount: 0,
            currentMode: "HOME",
            hasHouse: false,
          },
          camera: {
            id: "",
            name: "",
            room: "",
            isOnline: false,
            isSleep: false,
            isAIProtect: false,
            resolution: "2K",
            sdCardStatus: "NO_CARD",
            wifiStrength: 0,
            streamUrl: "",
          },
          iotDevices: [],
          deviceGroups: [],
          isLoadingDevices: false,
        }),
    }),
    {
      name: "device-store",
      storage: createJSONStorage(() => AsyncStorage),
      // Chỉ persist những field cần thiết, không persist loading states
      partialize: (state) => ({
        house: state.house,
        camera: state.camera,
        iotDevices: state.iotDevices,
        deviceGroups: state.deviceGroups,
        activeDevice: state.activeDevice,
      }),
    },
  ),
);
