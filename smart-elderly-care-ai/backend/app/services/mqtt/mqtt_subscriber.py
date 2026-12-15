"""
TỔNG QUAN FILE: mqtt_subscriber.py (services/mqtt)
- Vai trò: Dịch vụ chạy nền kết nối EMQX MQTT Broker bằng `paho-mqtt`, lắng nghe các topic telemetry, alert và heartbeat từ Edge Hub rồi điều phối sang handler xử lý.
- Ai gọi / Nơi sử dụng: Khởi tạo và start/stop trong `app/main.py` lifespan.
- Luồng dữ liệu: Broker EMQX (`care/+/telemetry`, `care/+/alert`, `care/+/heartbeat`) -> thread riêng `MQTTSubscriber` -> tự động reconnect mỗi 5s nếu mất mạng -> kích hoạt `_telemetry_handlers` / `_alert_handlers`.
"""

import json
import logging
import os
import threading
import time
import uuid
from typing import Callable

logger = logging.getLogger(__name__)


class MQTTSubscriber:
    """
    Background MQTT listener chạy trong thread riêng.

    Nhận:
    - care/+/telemetry  → Lưu DB + broadcast WebSocket
    - care/+/alert      → Gửi FCM + lưu Incident vào DB
    - care/+/heartbeat  → Cập nhật device online status
    """

    def __init__(self):
        """Nạp cấu hình MQTT broker từ `settings` và tạo `client_id` duy nhất theo PID để tránh xung đột khi reload/đa worker."""
        from app.core.config import settings
        self.broker_host = settings.MQTT_BROKER_HOST
        self.broker_port = settings.MQTT_BROKER_PORT
        self.username    = settings.MQTT_USERNAME
        self.password    = settings.MQTT_PASSWORD
        base_client_id   = settings.MQTT_CLIENT_ID or "backend-fastapi"
        # Bổ sung PID và hậu tố ngẫu nhiên để tránh xung đột Client ID khi chạy đa tiến trình hoặc auto-reload
        self.client_id   = f"{base_client_id}-{os.getpid()}-{uuid.uuid4().hex[:4]}"

        self._client     = None
        self._thread     = None
        self._running    = False

        # Pluggable handlers
        self._telemetry_handlers: list[Callable] = []
        self._alert_handlers:     list[Callable] = []
        self._heartbeat_handlers: list[Callable] = []

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def start(self) -> None:
        """Khởi chạy vòng lắng nghe MQTT trong một daemon thread riêng biệt."""
        self._running = True
        self._thread = threading.Thread(
            target=self._run, daemon=True, name="MQTTSubscriber"
        )
        self._thread.start()
        logger.info("[MQTTSub] Subscriber thread started.")

    def stop(self) -> None:
        """Dừng vòng lặp MQTT và đóng kết nối broker an toàn khi server shutdown."""
        self._running = False
        if self._client:
            # Dừng vòng lặp và ngắt kết nối MQTT client an toàn khi tắt service, bỏ qua lỗi ngắt kết nối.
            try:
                self._client.loop_stop()
                self._client.disconnect()
            except Exception:
                pass
        logger.info("[MQTTSub] Subscriber stopped.")

    # ------------------------------------------------------------------
    # Handler Registration
    # ------------------------------------------------------------------

    def on_telemetry(self, handler: Callable) -> None:
        """Đăng ký hàm callback xử lý mỗi khi nhận được bản tin sinh hiệu `telemetry`."""
        self._telemetry_handlers.append(handler)

    def on_alert(self, handler: Callable) -> None:
        """Đăng ký hàm callback xử lý mỗi khi nhận được bản tin cảnh báo `alert`."""
        self._alert_handlers.append(handler)

    def on_heartbeat(self, handler: Callable) -> None:
        """Đăng ký hàm callback xử lý mỗi khi nhận được bản tin trạng thái `heartbeat`."""
        self._heartbeat_handlers.append(handler)

    # ------------------------------------------------------------------
    # Internal
    # ------------------------------------------------------------------

    def _run(self) -> None:
        while self._running:
            # Giữ kết nối MQTT bền bỉ bằng cách bắt lỗi mạng, ghi log và tự kết nối lại sau 5 giây.
            try:
                self._connect_and_loop()
            except Exception as exc:  # noqa: BLE001
                logger.error("[MQTTSub] Lỗi: %s. Reconnect sau 5s...", exc)
                time.sleep(5)

    def _connect_and_loop(self) -> None:
        """Khởi tạo đối tượng `paho.mqtt.client`, gắn callback kết nối/nhận tin và chạy vòng lặp giữ kết nối broker."""
        import paho.mqtt.client as mqtt  # type: ignore

        client = mqtt.Client(client_id=self.client_id, clean_session=True)
        client.username_pw_set(self.username, self.password)
        client.on_connect    = self._on_connect
        client.on_message    = self._on_message
        client.on_disconnect = self._on_disconnect
        self._client = client

        client.connect(self.broker_host, self.broker_port, keepalive=60)
        client.loop_forever()

    # Đăng ký nhận các topic telemetry, alert và heartbeat khi kết nối MQTT thành công.
    def _on_connect(self, client, userdata, flags, rc):
        if rc == 0:
            logger.info("[MQTTSub] Kết nối thành công đến broker.")
            client.subscribe("care/+/telemetry", qos=1)
            client.subscribe("care/+/alert",     qos=2)
            client.subscribe("care/+/heartbeat", qos=0)
        else:
            logger.error("[MQTTSub] Kết nối thất bại rc=%d", rc)

    # Ghi log cảnh báo hoặc thông báo khi kết nối tới broker MQTT bị ngắt.
    def _on_disconnect(self, client, userdata, rc):
        if rc != 0:
            logger.warning("[MQTTSub] Mất kết nối rc=%d (sẽ tự động kết nối lại...)", rc)
        else:
            logger.info("[MQTTSub] Đã ngắt kết nối an toàn.")

    # Giải mã JSON từ MQTT message và điều phối đến handler theo loại topic.
    def _on_message(self, client, userdata, message):
        topic   = message.topic
        # Giải mã payload MQTT từ UTF-8 sang JSON và loại bỏ message hỏng định dạng để tránh lỗi xử lý.
        try:
            payload = json.loads(message.payload.decode("utf-8"))
        except json.JSONDecodeError:
            logger.warning("[MQTTSub] Invalid JSON: %s", message.payload[:100])
            return

        # Xác định loại message từ topic
        parts = topic.split("/")
        if len(parts) < 3:
            return

        msg_type = parts[2]  # telemetry | alert | heartbeat

        if msg_type == "telemetry":
            for handler in self._telemetry_handlers:
                # Chạy từng telemetry handler đã đăng ký và cô lập lỗi từng handler để không làm gián đoạn handler khác.
                try:
                    handler(payload)
                except Exception as exc:  # noqa: BLE001
                    logger.error("[MQTTSub] Telemetry handler error: %s", exc)

        elif msg_type == "alert":
            logger.warning("[MQTTSub] ALERT nhận: %s", payload)
            for handler in self._alert_handlers:
                # Chạy từng alert handler đã đăng ký và cô lập lỗi để các bộ xử lý cảnh báo còn lại vẫn chạy.
                try:
                    handler(payload)
                except Exception as exc:  # noqa: BLE001
                    logger.error("[MQTTSub] Alert handler error: %s", exc)

        elif msg_type == "heartbeat":
            device_id = payload.get("device_id")
            logger.debug("[MQTTSub] Heartbeat từ %s", device_id)
            for handler in self._heartbeat_handlers:
                try:
                    handler(payload)
                except Exception as exc:  # noqa: BLE001
                    logger.error("[MQTTSub] Heartbeat handler error: %s", exc)
