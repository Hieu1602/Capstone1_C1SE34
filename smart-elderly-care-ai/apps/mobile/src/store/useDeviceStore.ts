/**
 * useDeviceStore.ts
 * Domain Store: IoT Devices, Camera AI, House & Device Groups
 * Người làm: DuongVanHieu
 * Nghiệp vụ: Quản lý tập trung trạng thái thiết bị ngoại vi, đồng bộ hai chiều (Client Cache + Backend FastAPI)
 * và tự động chuyển đổi thông số phần cứng thành model giao diện.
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
/** Ánh xạ giá trị mặc định cho từng dòng phần cứng ngoại vi (DRY & O(1) Lookup) */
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
/** Tra cứu ID của nhóm theo tên từ backend (Tách logic lặp lại từ lần 3 - Rule DRY) */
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
export interface Device {
  id: string;
  device_id: string;
  name: string;
  location: string;
  is_online: boolean;
}
export interface HouseInfo {
  id?: string;
  name: string;
  address: string;
  membersCount: number;
  currentMode: "AWAY" | "HOME" | "NIGHT" | "DISARM" | "ALARM" | "PRIVACY";
  hasHouse?: boolean;
}
export interface CameraDevice {
  id: string;
  name: string;
  room: string;
  isOnline: boolean;
  isSleep: boolean;
  isAIProtect: boolean;
  resolution: "HD" | "BASIC" | "2K" | "FHD" | "SD";
  sdCardStatus: "NO_CARD" | "NO_CARD";
  wifiStrength: number;
  streamUrl: string;
}
export interface IoTDeviceItem {
  id: string;
  deviceId?: string;
  name: string;
  sub: string;
  type: string;
  status: string;
  isOnline: boolean;
  icon: string;
  color: string;
  location?: string;
  streamUrl?: string;
  macAddress?: string;
  ipAddress?: string;
  elderly_id?: string | number;
  wearer_name?: string;
  house_id?: string;
  device_type?: string;
  config?: any;
}
interface DeviceState {
  activeDevice: Device | null;
  house: HouseInfo;
  camera: CameraDevice;
  iotDevices: IoTDeviceItem[];
  deviceGroups: string[];
  isLoadingDevices: boolean;
  // Actions
  setActiveDevice: (device: Device | null) => void;
  setHouseInfo: (info: Partial<HouseInfo>) => void;
  setHouseMode: (mode: HouseInfo["currentMode"]) => void;
  updateHouseAddress: (address: string) => void;
  updateHouseInfo: (data: { name?: string; address?: string }) => void;
  toggleCameraSleep: () => void;
  toggleCameraAIProtect: () => void;
  setCameraStatus: (cameraId: string | undefined, status: Partial<Pick<CameraDevice, 'isSleep' | 'isAIProtect'>>) => void;
  setCameraResolution: (res: CameraDevice["resolution"]) => void;
  setCameraDefault: (cameraData: Partial<CameraDevice>) => void;
  addIoTDevice: (device: IoTDeviceItem) => Promise<string | undefined>;
  removeIoTDevice: (deviceId: string) => void;
  addDeviceGroup: (groupName: string, deviceIds?: string[]) => Promise<void>;
  updateDeviceGroup: (
    oldName: string,
    newName: string,
    deviceIds?: string[],
  ) => Promise<void>;
  removeDeviceGroup: (groupName: string) => void;
  assignDevicesToGroup: (deviceIds: string[], groupName: string) => void;
  fetchHouseFromBackend: () => Promise<void>;
  fetchGroupsFromBackend: () => Promise<void>;
  fetchDevicesFromBackend: () => Promise<void>;
  syncAllWithBackend: () => Promise<void>;
  resetDeviceStore: () => void;
}
export const useDeviceStore = create<DeviceState>()(
  persist(
    (set, get) => ({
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
      setActiveDevice: (device) => set({ activeDevice: device }),
      setHouseInfo: (info) =>
        set((state) => ({
          house: {
            ...state.house,
            ...info,
          },
        })),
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
      setCameraResolution: (res) =>
        set((state) => ({ camera: { ...state.camera, resolution: res } })),
      setCameraDefault: (cameraData) =>
        set((state) => ({ camera: { ...state.camera, ...cameraData } })),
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
      removeIoTDevice: (deviceId) => {
        set((state) => {
          const nextIot = state.iotDevices.filter(
            (d) => d.id !== deviceId && (d as any).deviceId !== deviceId,
          );
          const isCurrentCam =
            state.camera?.id === deviceId ||
            (state.camera as any)?.deviceId === deviceId;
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
        devicesApi
          .deleteDevice(deviceId)
          .catch((err) =>
            console.log("[DeviceStore] Xóa thiết bị backend failed:", err),
          );
      },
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
