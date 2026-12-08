/**
 * TỔNG QUAN FILE: browserNotification.ts (apps/doctor-web/src/utils)
 * - Vai trò: Quản lý Desktop Notifications (Web Notification API) và phát còi báo động y tế 2 tông tần số qua Web Audio API cho bác sĩ.
 * - Ai gọi / Nơi sử dụng: Root layout / Navbar và trình nghe sự kiện cảnh báo WebSocket trong `doctor-web`.
 * - Luồng dữ liệu: Xin quyền trình duyệt (`requestBrowserNotificationPermission`), bắn pop-up hệ thống (`showBrowserNotification`) và phát chuông cảnh báo (`playEmergencyAlarmSound`).
 */

/** Cấu hình nội dung và hành động khi click cho thông báo đẩy Desktop. */
export interface BrowserNotificationOptions {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  url?: string;
  requireInteraction?: boolean;
  onClick?: () => void;
}

let sharedAudioCtx: AudioContext | null = null;
let activeAlarmTimeout: any = null;

/** Khởi tạo hoặc đánh thức `AudioContext` dùng chung để phát âm thanh còi báo động lâm sàng. */
function getAudioContext(): AudioContext | null {
  // Bắt lỗi khởi tạo Web AudioContext trên trình duyệt bị chặn hoặc không hỗ trợ, trả về null an toàn.
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    // Dừng tạo AudioContext và trả về null khi trình duyệt không hỗ trợ Web Audio API.
    if (!AudioContextClass) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioContextClass();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Kiểm tra trình duyệt có hỗ trợ Notification API không
 */
export function isBrowserNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/**
 * Lấy trạng thái quyền hiện tại ('granted' | 'denied' | 'default' | 'unsupported')
 */
export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

/**
 * Xin quyền hiển thị thông báo Desktop từ người dùng
 */
export async function requestBrowserNotificationPermission(): Promise<boolean> {
  if (!isBrowserNotificationSupported()) return false;
  // Bắt lỗi khi trình duyệt từ chối hoặc chặn hộp thoại xin quyền thông báo, fallback trả về false.
  try {
    const permission = await Notification.requestPermission();
    return permission === 'granted';
  } catch (err) {
    console.warn('[BrowserNotification] Lỗi xin quyền thông báo:', err);
    return false;
  }
}

/**
 * Bắn thông báo đẩy Desktop lên hệ điều hành (Notification Center của Windows / macOS)
 * Ngay cả khi bác sĩ đang làm việc ở tab khác hoặc Chrome đang minimize
 */
export function showBrowserNotification(options: BrowserNotificationOptions): Notification | null {
  // Ngừng hiển thị thông báo desktop nếu môi trường hoặc trình duyệt không hỗ trợ Notification API.
  if (!isBrowserNotificationSupported()) return null;
  // Chặn gửi thông báo hệ thống khi bác sĩ chưa cấp quyền để tránh ngoại lệ trình duyệt.
  if (Notification.permission !== 'granted') return null;

  // Bắt lỗi khởi tạo Notification API của hệ điều hành khi hiển thị cảnh báo desktop cho bác sĩ.
  try {
    const { title, body, icon = '/vite.svg', tag = 'seca-alert', url = '/notifications', requireInteraction = true, onClick } = options;

    const notif = new Notification(title, {
      body,
      icon,
      tag,
      requireInteraction, // Giữ thông báo trên màn hình cho đến khi bác sĩ bấm vào hoặc tắt
      silent: false,
    });

    notif.onclick = () => {
      // Bỏ qua lỗi window.focus() bị trình duyệt chặn khi người dùng bấm vào thông báo đẩy.
      try {
        window.focus();
      } catch {}
      if (onClick) {
        onClick();
      } else if (url) {
        if (window.location.pathname !== url) {
          window.location.href = url;
        }
      }
      notif.close();
    };

    return notif;
  } catch (err) {
    console.warn('[BrowserNotification] Lỗi hiển thị Desktop Notification:', err);
    return null;
  }
}

/**
 * Phát âm thanh còi báo động khẩn cấp y tế (Two-Tone Medical Alert Beep) qua Web Audio API thuần
 * Tần số: 880Hz (La) và 659Hz (Mi) xen kẽ nhau báo hiệu cấp cứu
 */
export function playEmergencyAlarmSound(durationSeconds = 6): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  // Dừng timeout cũ nếu đang chạy
  if (activeAlarmTimeout) {
    clearTimeout(activeAlarmTimeout);
    activeAlarmTimeout = null;
  }

  const startTime = ctx.currentTime;
  const cycleCount = Math.min(10, Math.floor(durationSeconds * 2));

  for (let i = 0; i < cycleCount; i++) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    // Xen kẽ 880Hz (cao) và 659Hz (trung)
    osc.frequency.setValueAtTime(i % 2 === 0 ? 880 : 659, startTime + i * 0.3);

    // Fade in / Fade out để tránh tiếng click âm thanh
    gain.gain.setValueAtTime(0.01, startTime + i * 0.3);
    gain.gain.exponentialRampToValueAtTime(0.35, startTime + i * 0.3 + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.01, startTime + i * 0.3 + 0.28);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime + i * 0.3);
    osc.stop(startTime + i * 0.3 + 0.28);
  }

  activeAlarmTimeout = setTimeout(() => {
    activeAlarmTimeout = null;
  }, durationSeconds * 1000);
}
