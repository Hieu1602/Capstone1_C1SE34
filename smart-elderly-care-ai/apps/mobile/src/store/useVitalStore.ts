/**
 * ==============================================================================
 * TỔNG QUAN FILE: useVitalStore.ts
 * ==============================================================================
 * - Tác giả: Phan Nguyễn Giáng My
 * - Phân hệ: Zustand Store Tổng hợp (Facade Store) quản lý Sinh hiệu, Cảnh báo, Thiết bị, Bệnh nhân & Giao diện.
 * - Vai trò:
 *     Toàn bộ state của ứng dụng đã được tách thành các Domain Stores chuyên biệt (Single Responsibility):
 *       1. `useHealthStore`  -> Dữ liệu sinh hiệu (Nhịp tim, SpO2, Thân nhiệt, Huyết áp), ngưỡng cảnh báo AI.
 *       2. `useAlertStore`   -> Danh sách sự cố khẩn cấp (Incidents), Tạm tắt chuông (Snooze), Còi hú (Siren).
 *       3. `useDeviceStore`  -> Thiết bị IoT, Trạng thái Camera AI, Nhóm thiết bị, Chế độ an ninh ngôi nhà (House Mode).
 *       4. `usePatientStore` -> Hồ sơ bệnh án điện tử, Lịch nhắc uống thuốc, Đăng ký khuôn mặt ArcFace.
 *       5. `useThemeStore`   -> Chế độ Sáng/Tối (Dark Mode bridge).
 *     File này đóng vai trò Facade/Aggregator (tương thích ngược - backward compatibility) nối cả 5 store lại
 *     để các màn hình cũ hoặc màn hình cần nhiều domain có thể truy xuất từ một hook duy nhất.
 * - Ai gọi / Nơi sử dụng:
 *     - Các màn hình & modal Mobile như `HomeScreen.tsx`, `AlertsListScreen.tsx`, `CriticalEscalationModal.tsx`,
 *       và `store/index.ts`.
 * - Luồng dữ liệu & Lưu ý cho người mới:
 *     - Khi gọi `useVitalStore()` trong React component, component sẽ subscribe vào cả 5 store.
 *       Khi một store con thay đổi, component dùng `useVitalStore()` sẽ re-render theo. Vì vậy với code mới,
 *       khuyến nghị import trực tiếp domain store cần dùng (ví dụ `useHealthStore((s) => s.currentVitals)`).
 *     - Khi dùng ngoài React component (trong helper, callback, WebSocket handler), dùng `useVitalStore.getState()`
 *       để lấy snapshot tức thời thông qua hàm `getVitalState()`.
 * ==============================================================================
 */

import { useHealthStore } from './useHealthStore';
import { useAlertStore } from './useAlertStore';
import { useDeviceStore } from './useDeviceStore';
import { usePatientStore } from './usePatientStore';
import { useThemeStore } from './useThemeStore';

// Re-export các kiểu dữ liệu (types) từ các Domain Stores con để code cũ import từ `useVitalStore` không bị gãy.
export type { VitalData } from './useHealthStore';
export type { Incident, AlarmSnoozeInfo } from './useAlertStore';
export type { Device, HouseInfo, CameraDevice, IoTDeviceItem } from './useDeviceStore';
export type {
  PatientMedicalRecord,
  RemindersData,
  ReminderItem,
  MedicalConditionItem,
} from './usePatientStore';

/**
 * Hàm đọc snapshot không đăng ký theo dõi (non-reactive) từ cả 5 Domain Stores.
 * Được gán thành `useVitalStore.getState` bên dưới để mô phỏng API `.getState()` của một Zustand store chuẩn.
 */
function getVitalState() {
  const health  = useHealthStore.getState();
  const alerts  = useAlertStore.getState();
  const devices = useDeviceStore.getState();
  const patient = usePatientStore.getState();
  const theme   = useThemeStore.getState();

  return {
    // --- Nhóm Sinh hiệu & Ngưỡng AI từ useHealthStore ---
    currentVitals:       health.currentVitals,
    isConnected:         health.isConnected,
    selectedDate:        health.selectedDate,
    algoSettings:        health.algoSettings,
    isLoadingVitals:     health.isLoadingVitals,
    isLoadingMode:       health.isLoadingMode,
    fetchVitals:         health.fetchVitals,
    fetchSystemMode:     health.fetchSystemMode,
    setVitals:           health.setVitals,
    setConnected:        health.setConnected,
    setSelectedDate:     health.setSelectedDate,
    updateAlgoSettings:  health.updateAlgoSettings,
    fetchThresholds:     health.fetchThresholds,
    applyServerThresholds: health.applyServerThresholds,

    // --- Nhóm Cảnh báo & Còi báo động từ useAlertStore ---
    incidents:           alerts.incidents,
    alarmSnooze:         alerts.alarmSnooze,
    sirenActive:         alerts.sirenActive,
    fetchNotifications:  alerts.fetchNotifications,
    setIncidents:        alerts.setIncidents,
    addIncident:         alerts.addIncident,
    acknowledgeIncident: alerts.acknowledgeIncident,
    setAlarmSnooze:      alerts.setAlarmSnooze,
    cancelAlarmSnooze:   alerts.cancelAlarmSnooze,
    setSirenActive:      alerts.setSirenActive,

    // --- Nhóm Thiết bị, Camera & Ngôi nhà từ useDeviceStore ---
    activeDevice:           devices.activeDevice,
    house:                  devices.house,
    camera:                 devices.camera,
    iotDevices:             devices.iotDevices,
    deviceGroups:           devices.deviceGroups,
    isLoadingDevices:       devices.isLoadingDevices,
    setActiveDevice:        devices.setActiveDevice,
    setHouseMode:           devices.setHouseMode,
    updateHouseAddress:     devices.updateHouseAddress,
    updateHouseInfo:        devices.updateHouseInfo,
    toggleCameraSleep:      devices.toggleCameraSleep,
    toggleCameraAIProtect:  devices.toggleCameraAIProtect,
    setCameraStatus:        devices.setCameraStatus,
    setCameraResolution:    devices.setCameraResolution,
    setCameraDefault:       devices.setCameraDefault,
    addIoTDevice:           devices.addIoTDevice,
    removeIoTDevice:        devices.removeIoTDevice,
    addDeviceGroup:         devices.addDeviceGroup,
    updateDeviceGroup:      devices.updateDeviceGroup,
    removeDeviceGroup:      devices.removeDeviceGroup,
    assignDevicesToGroup:   devices.assignDevicesToGroup,
    fetchHouseFromBackend:  devices.fetchHouseFromBackend,
    fetchGroupsFromBackend: devices.fetchGroupsFromBackend,
    fetchDevicesFromBackend: devices.fetchDevicesFromBackend,
    syncAllWithBackend:     devices.syncAllWithBackend,
    resetDeviceStore:       devices.resetDeviceStore,

    // --- Nhóm Hồ sơ Bệnh nhân & Nhắc uống thuốc từ usePatientStore ---
    patientRecord:       patient.patientRecord,
    patientsList:        patient.patientsList,
    activePatientId:     patient.activePatientId,
    todayReminders:      patient.todayReminders,
    isLoadingReminders:  patient.isLoadingReminders,
    isLoadingPatient:    patient.isLoadingPatient,
    isLoadingList:       patient.isLoadingList,
    fetchReminders:      patient.fetchReminders,
    markMedicationTaken: patient.markMedicationTaken,
    snoozeMedication:    patient.snoozeMedication,
    fetchPatientsList:   patient.fetchPatientsList,
    setActivePatientId:  patient.setActivePatientId,
    createPatient:       patient.createPatient,
    deletePatient:       patient.deletePatient,
    fetchPatientRecord:  patient.fetchPatientRecord,
    updatePatientRecord: patient.updatePatientRecord,
    enrollPatientFace:   patient.enrollPatientFace,

    // --- Cầu nối Chế độ Sáng/Tối từ useThemeStore ---
    isDarkMode:     theme.isDarkMode,
    toggleDarkMode: theme.toggleTheme,
    setDarkMode:    theme.setDarkMode,
  };
}

/**
 * React Hook tổng hợp state từ 5 Domain Stores để duy trì khả năng tương thích ngược (backward compatibility).
 * @deprecated Khuyến nghị sử dụng trực tiếp các domain stores chuyên biệt (`useHealthStore`, `useAlertStore`, `useDeviceStore`, `usePatientStore`, `useThemeStore`) thay thế để tối ưu hiệu năng re-render.
 */
export function useVitalStore() {
  // Gọi các hook store con để component tự động cập nhật khi bất kỳ phần state nào thay đổi.
  const health  = useHealthStore();
  const alerts  = useAlertStore();
  const devices = useDeviceStore();
  const patient = usePatientStore();
  const theme   = useThemeStore();

  return {
    // --- từ useHealthStore ---
    currentVitals:       health.currentVitals,
    isConnected:         health.isConnected,
    selectedDate:        health.selectedDate,
    algoSettings:        health.algoSettings,
    isLoadingVitals:     health.isLoadingVitals,
    isLoadingMode:       health.isLoadingMode,
    fetchVitals:         health.fetchVitals,
    fetchSystemMode:     health.fetchSystemMode,
    setVitals:           health.setVitals,
    setConnected:        health.setConnected,
    setSelectedDate:     health.setSelectedDate,
    updateAlgoSettings:  health.updateAlgoSettings,
    fetchThresholds:     health.fetchThresholds,
    applyServerThresholds: health.applyServerThresholds,

    // --- từ useAlertStore ---
    incidents:           alerts.incidents,
    alarmSnooze:         alerts.alarmSnooze,
    sirenActive:         alerts.sirenActive,
    fetchNotifications:  alerts.fetchNotifications,
    setIncidents:        alerts.setIncidents,
    addIncident:         alerts.addIncident,
    acknowledgeIncident: alerts.acknowledgeIncident,
    setAlarmSnooze:      alerts.setAlarmSnooze,
    cancelAlarmSnooze:   alerts.cancelAlarmSnooze,
    setSirenActive:      alerts.setSirenActive,

    // --- từ useDeviceStore ---
    activeDevice:           devices.activeDevice,
    house:                  devices.house,
    camera:                 devices.camera,
    iotDevices:             devices.iotDevices,
    deviceGroups:           devices.deviceGroups,
    isLoadingDevices:       devices.isLoadingDevices,
    setActiveDevice:        devices.setActiveDevice,
    setHouseMode:           devices.setHouseMode,
    updateHouseAddress:     devices.updateHouseAddress,
    updateHouseInfo:        devices.updateHouseInfo,
    toggleCameraSleep:      devices.toggleCameraSleep,
    toggleCameraAIProtect:  devices.toggleCameraAIProtect,
    setCameraStatus:        devices.setCameraStatus,
    setCameraResolution:    devices.setCameraResolution,
    setCameraDefault:       devices.setCameraDefault,
    addIoTDevice:           devices.addIoTDevice,
    removeIoTDevice:        devices.removeIoTDevice,
    addDeviceGroup:         devices.addDeviceGroup,
    updateDeviceGroup:      devices.updateDeviceGroup,
    removeDeviceGroup:      devices.removeDeviceGroup,
    assignDevicesToGroup:   devices.assignDevicesToGroup,
    fetchHouseFromBackend:  devices.fetchHouseFromBackend,
    fetchGroupsFromBackend: devices.fetchGroupsFromBackend,
    fetchDevicesFromBackend: devices.fetchDevicesFromBackend,
    syncAllWithBackend:     devices.syncAllWithBackend,
    resetDeviceStore:       devices.resetDeviceStore,

    // --- từ usePatientStore ---
    patientRecord:       patient.patientRecord,
    patientsList:        patient.patientsList,
    activePatientId:     patient.activePatientId,
    todayReminders:      patient.todayReminders,
    isLoadingReminders:  patient.isLoadingReminders,
    isLoadingPatient:    patient.isLoadingPatient,
    isLoadingList:       patient.isLoadingList,
    fetchReminders:      patient.fetchReminders,
    markMedicationTaken: patient.markMedicationTaken,
    snoozeMedication:    patient.snoozeMedication,
    fetchPatientsList:   patient.fetchPatientsList,
    setActivePatientId:  patient.setActivePatientId,
    createPatient:       patient.createPatient,
    deletePatient:       patient.deletePatient,
    fetchPatientRecord:  patient.fetchPatientRecord,
    updatePatientRecord: patient.updatePatientRecord,
    enrollPatientFace:   patient.enrollPatientFace,

    // --- từ useThemeStore (bridge) ---
    isDarkMode:     theme.isDarkMode,
    toggleDarkMode: theme.toggleTheme,
    setDarkMode:    theme.setDarkMode,
  };
}

// Gắn phương thức tĩnh `getState` lên hàm `useVitalStore` để tương thích chuẩn API Zustand.
useVitalStore.getState = getVitalState;

// ---- Auth Store (lưu trữ bền vững trên thiết bị & tách biệt vòng đời khỏi dữ liệu y tế) ----
export { useAuthStore } from './useAuthStore';
export type { AuthStoreState } from './useAuthStore';
