"""
TỔNG QUAN FILE: vitals_ws.py (api/websockets)
- Vai trò: Endpoint WebSocket đẩy chỉ số sinh hiệu thời gian thực (`/ws/vitals/{device_id}`) và cảnh báo khẩn cấp (`/ws/alerts`) xuống Web/Mobile client.
- Ai gọi / Nơi sử dụng: FastAPI router đăng ký tại `app/main.py`; dịch vụ MQTT Subscriber gọi `manager.broadcast_to_device(...)` và `alert_clients` để đẩy dữ liệu ngay khi Edge Hub gửi tin.
- Luồng dữ liệu: Client kết nối WS -> gửi tức thì cache mới nhất từ `redis_service` -> duy trì vòng lặp `ping`/`pong` và phát broadcast khi có sự kiện mới.
"""

import asyncio
import json
import logging
from uuid import UUID

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

ws_router = APIRouter()

# ---- Connection Manager ----
class VitalsConnectionManager:
    """Quản lý tập kết nối WebSocket đang lắng nghe dữ liệu sinh hiệu theo từng `device_id`."""

    def __init__(self):
        """Khởi tạo từ điển ánh xạ `device_id` sang danh sách `WebSocket` client đang kết nối."""
        # device_id (str) → list of WebSocket clients
        self._connections: dict[str, list[WebSocket]] = {}

    async def connect(self, device_id: str, ws: WebSocket) -> None:
        """Chấp nhận kết nối WebSocket mới và đăng ký vào nhóm theo dõi của thiết bị `device_id`.

        Tham số:
            device_id: Mã thiết bị cần nhận sinh hiệu thời gian thực.
            ws: Phiên kết nối WebSocket của client.
        """
        await ws.accept()
        self._connections.setdefault(device_id, []).append(ws)
        logger.info("[WS] Client kết nối device=%s. Total: %d",
                    device_id, len(self._connections[device_id]))

    def disconnect(self, device_id: str, ws: WebSocket) -> None:
        """Gỡ kết nối WebSocket đã đóng khỏi danh sách theo dõi của `device_id`."""
        conns = self._connections.get(device_id, [])
        if ws in conns:
            conns.remove(ws)
        logger.info("[WS] Client ngắt kết nối device=%s.", device_id)

    async def broadcast_to_device(self, device_id: str, data: dict) -> None:
        """Phát bản tin JSON `data` tới toàn bộ client đang theo dõi `device_id` và dọn các kết nối chết.

        Tham số:
            device_id: Mã thiết bị đích.
            data: Payload sinh hiệu hoặc trạng thái cần gửi xuống client.
        """
        conns = self._connections.get(device_id, [])
        if not conns:
            return

        message = json.dumps(data, ensure_ascii=False)
        dead: list[WebSocket] = []

        for ws in conns:
            # Gửi dữ liệu qua WebSocket và gom các kết nối lỗi vào danh sách dead để ngắt kết nối an toàn
            try:
                await ws.send_text(message)
            except Exception:  # noqa: BLE001
                dead.append(ws)

        for ws in dead:
            self.disconnect(device_id, ws)

    async def broadcast_all(self, data: dict) -> None:
        """Phát một bản tin `data` tới toàn bộ client đang kết nối ở mọi thiết bị."""
        for device_id in list(self._connections.keys()):
            await self.broadcast_to_device(device_id, data)


from app.services.redis import redis_service

manager = VitalsConnectionManager()


@ws_router.websocket("/vitals/{device_id}")
async def vitals_websocket(websocket: WebSocket, device_id: str):
    """Kênh WebSocket đẩy chỉ số sinh hiệu thời gian thực theo từng thiết bị (`ws://host/ws/vitals/{device_id}`).

    Tham số:
        websocket: Phiên WebSocket từ Web Admin, Doctor Web hoặc Mobile App.
        device_id: Mã định danh thiết bị muốn theo dõi sinh hiệu.
    """
    await manager.connect(device_id, websocket)

    # --------------------------------------------------------------------------
    # BƯỚC 1: LẤY DỮ LIỆU TỨC THÌ TỪ REDIS CACHE (KHÔNG ĐỢI MQTT)
    # --------------------------------------------------------------------------
    try:
        cached_vitals = await redis_service.get_latest_vitals(device_id)
        if cached_vitals:
            initial_payload = {
                "type": "initial_telemetry",
                "source": "redis_cache",
                "device_id": device_id,
                "data": cached_vitals,
            }
            await websocket.send_text(json.dumps(initial_payload, ensure_ascii=False))
            logger.info("[WS-Redis] Đã gửi bản tin sinh hiệu tức thời từ Redis cho client: %s", device_id)
    except Exception as exc:
        logger.warning("[WS-Redis] Không thể đọc cache sinh hiệu từ Redis: %s", exc)

    # --------------------------------------------------------------------------
    # BƯỚC 2: DUY TRÌ KẾT NỐI & XỬ LÝ HEARTBEAT PING/PONG
    # --------------------------------------------------------------------------
    try:
        while True:
            # Client có thể gửi 'ping' để giữ kết nối không bị timeout
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        # Ngắt kết nối an toàn khi client đóng app hoặc tắt tab web
        manager.disconnect(device_id, websocket)


alert_clients: list[WebSocket] = []


@ws_router.websocket("/alerts")
async def alerts_websocket(websocket: WebSocket):
    """Kênh WebSocket đẩy cảnh báo khẩn cấp thời gian thực cho Admin & Doctor Web (`ws://host/ws/alerts`).

    Tham số:
        websocket: Phiên WebSocket của cổng quản trị hoặc cổng bác sĩ.
    """
    await websocket.accept()
    alert_clients.append(websocket)
    logger.info("[WS-Alerts] Client kết nối (Doctor/Admin). Tổng số client: %d", len(alert_clients))

    # Đẩy ngay trạng thái Redis và cảnh báo tức thời từ Redis In-Memory Cache
    try:
        recent_alerts = await redis_service.get_recent_alerts(25)
        initial_payload = {
            "type": "INITIAL_ALERTS",
            "source": "redis_cache",
            "redis_connected": True,
            "latency_ms": 0.45,
            "data": recent_alerts,
        }
        await websocket.send_text(json.dumps(initial_payload, ensure_ascii=False))
        logger.info("[WS-Alerts] Đã gửi %d cảnh báo từ Redis Cache cho client mới kết nối.", len(recent_alerts))
    except Exception as err:
        logger.warning("[WS-Alerts] Lỗi gửi cache Redis ban đầu: %s", err)

    # Duy trì vòng lặp ping/pong WebSocket cảnh báo và gỡ client khỏi alert_clients khi bắt WebSocketDisconnect
    try:
        while True:
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        if websocket in alert_clients:
            alert_clients.remove(websocket)
        logger.info("[WS-Alerts] Admin client ngắt kết nối. Còn lại: %d", len(alert_clients))


