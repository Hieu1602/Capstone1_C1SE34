"""
TỔNG QUAN FILE: main.py (edge/src)
- Vai trò: Điểm khởi chạy (entry point) tối giản của Edge Gateway.
- Ai gọi / Nơi sử dụng: Chạy trực tiếp `python -m src.main` hoặc `python src/main.py` trên Orange Pi 5 / Docker.
- Luồng dữ liệu: Nạp `config/config.yaml` + ghi đè biến môi trường MQTT (`load_config`) -> khởi tạo `EdgeApp(config)` và gắn signal shutdown (`main`).
"""

import asyncio
import logging
import os
import signal
import sys
from pathlib import Path

# Thêm thư mục gốc của edge vào sys.path để hỗ trợ chạy trực tiếp trên mọi OS
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import yaml

from src.app import EdgeApp

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("EdgeGateway")


# ---------------------------------------------------------------------------
# Config Loader
# ---------------------------------------------------------------------------

def load_config(path: str = "config/config.yaml") -> dict:
    """Load YAML config và override bằng environment variables nhạy cảm."""
    config_path = Path(__file__).parent.parent / path
    with open(config_path, "r", encoding="utf-8") as f:
        loaded = yaml.safe_load(f)
    cfg: dict = loaded if isinstance(loaded, dict) else {}

    mqtt_cfg = cfg.setdefault("mqtt", {})
    if isinstance(mqtt_cfg, dict):
        mqtt_cfg["password"] = os.environ.get("MQTT_PASSWORD", mqtt_cfg.get("password", ""))
        mqtt_cfg["username"] = os.environ.get("MQTT_USERNAME", mqtt_cfg.get("username", ""))

    return cfg


# ---------------------------------------------------------------------------
# Entry Point
# ---------------------------------------------------------------------------

async def main() -> None:
    """Đọc cấu hình, khởi chạy `EdgeApp` bất đồng bộ và xử lý tín hiệu dừng an toàn (SIGINT/SIGTERM/KeyboardInterrupt)."""
    config = load_config()
    app = EdgeApp(config)

    # Graceful shutdown (Unix: SIGINT/SIGTERM | Windows: KeyboardInterrupt)
    loop = asyncio.get_event_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        # Đăng ký xử lý tín hiệu dừng hệ thống và bỏ qua NotImplementedError trên nền tảng Windows không hỗ trợ
        try:
            loop.add_signal_handler(sig, lambda: asyncio.ensure_future(app.stop()))
        except (NotImplementedError, AttributeError):
            pass

    # Chạy vòng đời Edge Gateway bất đồng bộ và bắt KeyboardInterrupt để thực hiện tắt sạch các dịch vụ
    try:
        await app.start()
    except KeyboardInterrupt:
        await app.stop()


if __name__ == "__main__":
    asyncio.run(main())
