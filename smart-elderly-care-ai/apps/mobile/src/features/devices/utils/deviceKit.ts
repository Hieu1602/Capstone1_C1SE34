/**
 * TỔNG QUAN FILE: deviceKit.ts (features/devices/utils)
 * - Vai trò: Kích hoạt cả bộ thiết bị (camera + đồng hồ + E-Hub) bằng một mã vạch và gỡ thiết bị, kèm thông báo kết quả cho người dùng.
 * - Nơi sử dụng: `DevicesScreen`, `AddDeviceScreen` (sau khi quét mã); `SmartbandDetailScreen`, `CameraDetailScreen` (khi gỡ).
 * - Luồng dữ liệu: mã đã quét -> `POST /devices/claim` -> tải lại quyền, nhà và danh sách thiết bị.
 */
import { LocalizedAlert } from '../../../i18n/LocalizedComponents';
import { devicesApi } from '../../../services/deviceService';
import { useAuthStore } from '../../../store/useAuthStore';
import { useDeviceStore } from '../../../store/useDeviceStore';

/** Kết quả quét: đã nhận bộ, bị từ chối (đã báo lý do), hoặc mã không thuộc bộ nào nên đi tiếp luồng thêm thiết bị lẻ. */
export type KitClaimResult = 'claimed' | 'refused' | 'not_kit';

/** Thử kích hoạt bộ thiết bị bằng mã vừa quét và hiện thông báo tương ứng. */
export const claimKitByCode = async (code: string): Promise<KitClaimResult> => {
  let devices: { name: string }[];
  try {
    devices = (await devicesApi.claimKit(code)).data.devices;
  } catch (err: any) {
    const status = err?.response?.status;
    // 404: mã không thuộc bộ nào; 405: máy chủ chưa cập nhật tính năng bộ thiết bị.
    if (status === 404 || status === 405) return 'not_kit';
    const detail = err?.response?.data?.detail;
    LocalizedAlert.alert(
      'Không thể kích hoạt thiết bị',
      typeof detail === 'string' ? detail : 'Không kết nối được máy chủ. Vui lòng thử lại.'
    );
    return 'refused';
  }
  // Người quét có thể vừa trở thành chủ nhà: tải lại quyền trước rồi mới tải nhà và thiết bị.
  await useAuthStore.getState().fetchMyPermissions?.();
  await useDeviceStore.getState().syncAllWithBackend();
  LocalizedAlert.alert('Kích hoạt thành công', devices.map((d) => `• ${d.name}`).join('\n'));
  return 'claimed';
};

/** Gỡ thiết bị (cả bộ nếu thuộc một bộ); trả về `false` và báo lý do nếu máy chủ từ chối. */
export const removeDeviceWithAlert = async (deviceId: string): Promise<boolean> => {
  try {
    await useDeviceStore.getState().removeIoTDevice(deviceId);
    return true;
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    LocalizedAlert.alert(
      'Không thể gỡ thiết bị',
      typeof detail === 'string' ? detail : 'Không kết nối được máy chủ. Vui lòng thử lại.'
    );
    return false;
  }
};
