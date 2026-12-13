/**
 * TỔNG QUAN FILE: websocket.ts (apps/doctor-web/src/services)
 * - Vai trò: WebSocket client toàn cục (`doctorWebSocket`) duy trì kết nối liên tục nhận cảnh báo sinh hiệu, té ngã và lịch khám cho cổng Bác sĩ.
 * - Ai gọi / Nơi sử dụng: Root layout khi đăng nhập và `useDoctorAuthStore.logout` khi đăng xuất.
 * - Luồng dữ liệu: Tự nối token vào query `/ws/alerts`, parse sự kiện JSON phát tới mọi listener đăng ký (`subscribe`) và tự reconnect sau 5 giây.
 */

type AlertCallback = (event: any) => void;

/**
 * Lớp quản lý kết nối WebSocket toàn cục nhận cảnh báo thời gian thực cho bác sĩ.
 */
class DoctorWebSocketClient {
  private ws: WebSocket | null = null;
  private listeners: Set<AlertCallback> = new Set();
  private isConnecting = false;
  private reconnectTimer: any = null;
  private shouldStayConnected = false;

  /** Thiết lập kết nối WebSocket với token xác thực nếu chưa kết nối và bật cờ duy trì tự kết nối lại. */
  connect() {
    this.shouldStayConnected = true;

    // Nếu đã mở hoặc đang kết nối, không tạo kết nối mới
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (this.isConnecting) {
      return;
    }

    let wsUrl = import.meta.env.VITE_WS_URL;
    if (!wsUrl) {
      const host = typeof window !== 'undefined' ? window.location.hostname || 'localhost' : 'localhost';
      const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${protocol}//${host}:8000/ws/alerts`;
    }

    const token = typeof window !== 'undefined' ? localStorage.getItem('seca_doctor_token') : null;
    const finalUrl = `${wsUrl}${token ? (wsUrl.includes('?') ? `&token=${encodeURIComponent(token)}` : `?token=${encodeURIComponent(token)}`) : ''}`;

    this.isConnecting = true;
    // Khởi tạo kết nối WebSocket thời gian thực và bắt ngoại lệ tạo socket hỏng để tránh sập luồng kết nối toàn cục.
    try {
      this.ws = new WebSocket(finalUrl);

      this.ws.onopen = () => {
        if (import.meta.env.DEV) {
          console.log('[Doctor WS] Kết nối WebSocket Real-time thành công (Global)');
        }
        this.isConnecting = false;
      };

      this.ws.onmessage = (event) => {
        // Phân tích dữ liệu JSON từ tin nhắn WebSocket đến các listener và bỏ qua gói tin lỗi định dạng để tránh crash.
        try {
          const data = JSON.parse(event.data);
          this.listeners.forEach((callback) => callback(data));
        } catch {
          // Ignore parse errors
        }
      };

      this.ws.onclose = () => {
        this.isConnecting = false;
        if (this.shouldStayConnected) {
          this.scheduleReconnect();
        }
      };

      this.ws.onerror = () => {
        this.isConnecting = false;
      };
    } catch {
      this.isConnecting = false;
      if (this.shouldStayConnected) {
        this.scheduleReconnect();
      }
    }
  }

  /** Hẹn giờ tự động kết nối lại WebSocket sau 5 giây nếu vẫn ở trạng thái cần duy trì kết nối. */
  private scheduleReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (!this.shouldStayConnected) return;

    this.reconnectTimer = setTimeout(() => {
      if (this.shouldStayConnected) {
        this.connect();
      }
    }, 5000);
  }

  /** Đăng ký hàm callback lắng nghe sự kiện WebSocket và trả về hàm hủy đăng ký tương ứng. */
  subscribe(callback: AlertCallback) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /** Đóng kết nối WebSocket hiện tại và xóa bộ đếm hẹn giờ tự kết nối lại. */
  disconnect() {
    this.shouldStayConnected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      // Đóng kết nối WebSocket an toàn trong try/catch để bỏ qua lỗi nếu socket đã đóng sẵn trước khi giải phóng biến.
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.isConnecting = false;
  }
}

export const doctorWebSocket = new DoctorWebSocketClient();
