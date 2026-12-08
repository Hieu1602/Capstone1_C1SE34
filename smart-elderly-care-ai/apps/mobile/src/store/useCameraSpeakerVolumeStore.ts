/**
 * TỔNG QUAN FILE: useCameraSpeakerVolumeStore.ts (apps/mobile/src/store/useCameraSpeakerVolumeStore.ts)
 * - Vai trò: Kho lưu trữ Zustand trong bộ nhớ tạm cho mức âm lượng (0..100) và trạng thái bật/tắt loa đàm thoại theo từng camera.
 * - Nơi sử dụng: Màn hình xem trực tiếp camera (`CameraViewer`, `CameraLandscapeView`,...) trên `apps/mobile`.
 * - Luồng dữ liệu: Đọc/ghi theo khóa `cameraSpeakerVolumeKey(cameraId)` -> tự động giới hạn âm lượng về `[0, 100]` khi gọi `setVolume`.
 */
import { create } from "zustand";

/** Cấu trúc state lưu trữ âm lượng và trạng thái loa theo từng mã camera. */
interface CameraSpeakerVolumeState {
    /** Bản đồ ánh xạ mã camera -> mức âm lượng (0..100). */
    volumes: Record<string, number>;
    /** Bản đồ ánh xạ mã camera -> trạng thái đang bật loa hay tắt tiếng. */
    enabledByCamera: Record<string, boolean>;
    /** Cập nhật mức âm lượng cho một camera (tự động làm tròn và giới hạn trong 0..100). */
    setVolume: (cameraId: string | undefined, volume: number) => void;
    /** Bật hoặc tắt loa cho một camera cụ thể. */
    setEnabled: (cameraId: string | undefined, enabled: boolean) => void;
}

/**
 * Chuẩn hóa khóa lưu trữ trong store theo `cameraId` (trả về khóa mặc định nếu chưa có ID).
 *
 * @param cameraId Mã định danh camera (tùy chọn).
 * @returns Chuỗi khóa duy nhất dùng tra cứu trong `volumes` và `enabledByCamera`.
 */
export const cameraSpeakerVolumeKey = (cameraId?: string) => cameraId || "__default_camera__";

/**
 * Store Zustand chia sẻ trạng thái âm lượng và bật/tắt loa camera giữa chế độ dọc và toàn màn hình.
 */
export const useCameraSpeakerVolumeStore = create<CameraSpeakerVolumeState>((set) => ({
    volumes: {},
    enabledByCamera: {},
    setVolume: (cameraId, volume) => {
        const clamped = Math.max(0, Math.min(100, Math.round(volume)));
        const key = cameraSpeakerVolumeKey(cameraId);
        set((state) => ({ volumes: { ...state.volumes, [key]: clamped } }));
    },
    setEnabled: (cameraId, enabled) => {
        const key = cameraSpeakerVolumeKey(cameraId);
        set((state) => ({ enabledByCamera: { ...state.enabledByCamera, [key]: enabled } }));
    },
}));