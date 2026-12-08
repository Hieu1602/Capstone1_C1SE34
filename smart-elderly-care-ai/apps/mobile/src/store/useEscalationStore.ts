// Store Zustand quản lý cấu hình tự động gọi khẩn cấp và trạng thái modal đếm ngược leo thang sự cố
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isDoctorSession } from '../services/emergency';

const AUTO_ESCALATION_KEY = '@seca_auto_escalation_enabled';
const AUTO_ESCALATION_DELAY_KEY = '@seca_auto_escalation_delay';

export interface ActiveEscalation {
  incidentId: string;
  alertType: string;
  patientName: string;
  location: string;
  message: string;
  thumbnailUrl?: string | null;
  delaySeconds: number;
  status: 'COUNTDOWN' | 'ESCALATED';
  createdAt: string;
}

interface EscalationStoreState {
  autoCallEnabled: boolean;
  autoCallDelaySec: number;
  activeEscalation: ActiveEscalation | null;
  isLoaded: boolean;
  loadSettings: () => Promise<void>;
  setAutoCallEnabled: (enabled: boolean) => Promise<void>;
  setAutoCallDelaySec: (seconds: number) => Promise<void>;
  triggerEscalation: (payload: Omit<ActiveEscalation, 'delaySeconds' | 'status'> & { delaySeconds?: number }) => void;
  markEscalated: (incidentId: string) => void;
  clearEscalation: (incidentId?: string) => void;
}

export const useEscalationStore = create<EscalationStoreState>((set, get) => ({
  autoCallEnabled: true,
  autoCallDelaySec: 30,
  activeEscalation: null,
  isLoaded: false,

  loadSettings: async () => {
    // Đọc cấu hình bật tắt và thời gian trễ tự gọi khẩn cấp từ AsyncStorage, fallback về mặc định nếu lỗi đọc
    try {
      const [enabledStr, delayStr] = await Promise.all([
        AsyncStorage.getItem(AUTO_ESCALATION_KEY),
        AsyncStorage.getItem(AUTO_ESCALATION_DELAY_KEY),
      ]);
      set({
        autoCallEnabled: enabledStr === null ? true : enabledStr === 'true',
        autoCallDelaySec: delayStr ? Math.max(10, Number(delayStr) || 30) : 30,
        isLoaded: true,
      });
    } catch {
      set({ isLoaded: true });
    }
  },

  setAutoCallEnabled: async (enabled: boolean) => {
    set({ autoCallEnabled: enabled });
    // Lưu trạng thái bật hoặc tắt tự gọi khẩn cấp xuống AsyncStorage và bỏ qua lỗi ghi bộ nhớ cục bộ
    try {
      await AsyncStorage.setItem(AUTO_ESCALATION_KEY, String(enabled));
    } catch {}
  },

  setAutoCallDelaySec: async (seconds: number) => {
    const valid = Math.max(10, Math.min(300, seconds));
    set({ autoCallDelaySec: valid });
    // Lưu thời gian trễ đếm ngược tự gọi khẩn cấp đã giới hạn 10-300 giây xuống AsyncStorage, bỏ qua lỗi bộ nhớ
    try {
      await AsyncStorage.setItem(AUTO_ESCALATION_DELAY_KEY, String(valid));
    } catch {}
  },

  triggerEscalation: (payload) => {
    // Máy bác sĩ không hiện đếm ngược tự gọi 115 (bác sĩ không gọi SOS thay gia đình)
    if (isDoctorSession()) return;
    const { autoCallDelaySec, activeEscalation } = get();
    // Tránh mở đè nếu đang hiển thị đúng incidentId này
    if (activeEscalation && activeEscalation.incidentId === payload.incidentId) {
      return;
    }
    set({
      activeEscalation: {
        ...payload,
        delaySeconds: payload.delaySeconds || autoCallDelaySec || 15,
        status: 'COUNTDOWN',
      },
    });
  },

  markEscalated: (incidentId: string) => {
    set((state) => {
      if (!state.activeEscalation || state.activeEscalation.incidentId !== incidentId) {
        return state;
      }
      return {
        activeEscalation: {
          ...state.activeEscalation,
          status: 'ESCALATED',
        },
      };
    });
  },

  clearEscalation: (incidentId?: string) => {
    set((state) => {
      if (!state.activeEscalation) return state;
      if (incidentId && state.activeEscalation.incidentId !== incidentId) return state;
      return { activeEscalation: null };
    });
  },
}));
