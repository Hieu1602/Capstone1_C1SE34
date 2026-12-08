import { create } from "zustand";

interface CameraSpeakerVolumeState {
    volumes: Record<string, number>;
    setVolume: (cameraId: string | undefined, volume: number) => void;
}

// Tạo khóa lưu trữ âm lượng loa camera theo mã camera hoặc mặc định
export const cameraSpeakerVolumeKey = (cameraId?: string) => cameraId || "__default_camera__";

/** Shared in-app cache for the persisted camera speaker volume. */
export const useCameraSpeakerVolumeStore = create<CameraSpeakerVolumeState>((set) => ({
    volumes: {},
    setVolume: (cameraId, volume) => {
        const clamped = Math.max(0, Math.min(100, Math.round(volume)));
        const key = cameraSpeakerVolumeKey(cameraId);
        set((state) => ({ volumes: { ...state.volumes, [key]: clamped } }));
    },
}));