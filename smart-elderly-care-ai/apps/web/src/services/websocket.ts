// src/services/websocket.ts - WebSocket client for real-time alerts

type AlertCallback = (event: any) => void;

// Lớp quản lý kết nối WebSocket nhận cảnh báo thời gian thực cho quản trị
class AdminWebSocketClient {
  private ws: WebSocket | null = null;
  private listeners: Set<AlertCallback> = new Set();
  private isConnecting = false;
  private reconnectInterval = 5000;

  // Phương thức thiết lập kết nối WebSocket cảnh báo và tự động kết nối lại
  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const explicitWs = import.meta.env.VITE_WS_URL;
    const apiBase = import.meta.env.VITE_API_URL;
    let wsBase = explicitWs;
    if (!wsBase && apiBase && /^https?:\/\//i.test(apiBase)) {
      wsBase = apiBase.replace(/^http/i, 'ws').replace(/\/api\/v1\/?$/i, '');
    }
    if (!wsBase) {
      const host = window.location.hostname || 'localhost';
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsBase = `${protocol}//${host}:8000`;
    }
    const token = typeof window !== 'undefined' ? localStorage.getItem('seca_admin_token') : null;
    const wsUrl = `${wsBase.replace(/\/+$/, '')}/ws/alerts${token ? `?token=${encodeURIComponent(token)}` : ''}`;

    this.isConnecting = true;
    // Khởi tạo kết nối WebSocket cảnh báo thời gian thực và tự động lên lịch kết nối lại nếu khởi tạo lỗi.
    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        if (import.meta.env.DEV) {
          console.log('[Admin WS] Kết nối WebSocket Real-time Alerts thành công');
        }
        this.isConnecting = false;
      };

      this.ws.onmessage = (event) => {
        // Parse dữ liệu JSON từ tin nhắn WebSocket để phát cho listener và bỏ qua chuỗi pong không phải JSON.
        try {
          if (event.data === 'pong') return;
          const data = JSON.parse(event.data);
          this.listeners.forEach((cb) => cb(data));
        } catch {
          // ignore plain text ping/pong
        }
      };

      this.ws.onclose = () => {
        this.isConnecting = false;
        setTimeout(() => this.connect(), this.reconnectInterval);
      };

      this.ws.onerror = (err) => {
        console.warn('[Admin WS] Lỗi kết nối WebSocket:', err);
        this.ws?.close();
      };
    } catch (e) {
      this.isConnecting = false;
      setTimeout(() => this.connect(), this.reconnectInterval);
    }
  }

  // Phương thức đăng ký callback nhận sự kiện và trả về hàm hủy đăng ký
  subscribe(callback: AlertCallback) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }
}

export const adminWebSocket = new AdminWebSocketClient();

