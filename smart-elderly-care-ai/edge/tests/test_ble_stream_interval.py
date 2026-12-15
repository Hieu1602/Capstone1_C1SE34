"""Kiểm thử cấu hình và bộ điều tiết chu kỳ đo/gửi sinh hiệu 1-2s trong `stream_xiaomi_band7.py`."""

import sys
import unittest
from pathlib import Path

EDGE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = EDGE_ROOT.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from edge.scripts.stream_xiaomi_band7 import (  # noqa: E402
    DEFAULT_BLE_POLL_INTERVAL_SEC,
    load_config,
    resolve_poll_interval,
    should_emit_telemetry,
)


class BleStreamIntervalTests(unittest.TestCase):
    """Đảm bảo chu kỳ BLE mặc định 1-2s và ưu tiên đúng giữa CLI, config.yaml và fallback."""

    def test_default_config_sets_fast_poll_interval(self):
        cfg = load_config()
        poll_sec = float(cfg["ble"]["poll_interval_sec"])
        self.assertGreaterEqual(poll_sec, 1.0)
        self.assertLessEqual(poll_sec, 2.0)
        self.assertEqual(DEFAULT_BLE_POLL_INTERVAL_SEC, 1.0)

    def test_resolve_poll_interval_priority_and_floor(self):
        # Không truyền --interval -> đọc từ config.yaml
        self.assertEqual(resolve_poll_interval(None, {"poll_interval_sec": 1.0}), 1.0)
        self.assertEqual(resolve_poll_interval(None, {"poll_interval_sec": 1.5}), 1.5)
        # Thiếu trong config -> fallback mặc định 1.0s
        self.assertEqual(resolve_poll_interval(None, {}), 1.0)
        # Có --interval -> ghi đè config và không thấp hơn 0.5s
        self.assertEqual(resolve_poll_interval(2.0, {"poll_interval_sec": 1.0}), 2.0)
        self.assertEqual(resolve_poll_interval(0.1, {"poll_interval_sec": 1.0}), 0.5)

    def test_should_emit_telemetry_cadence(self):
        # Đã qua >= 1.0s -> cho phép emit (phù hợp luồng 1-2s/lần)
        self.assertFalse(should_emit_telemetry(100.8, 100.0, 1.0))
        self.assertTrue(should_emit_telemetry(101.0, 100.0, 1.0))
        self.assertTrue(should_emit_telemetry(101.5, 100.0, 1.0))
        # Khẩn cấp / force luôn emit ngay không chờ throttle
        self.assertTrue(should_emit_telemetry(100.1, 100.0, 1.0, is_emergency=True))
        self.assertTrue(should_emit_telemetry(100.1, 100.0, 1.0, force=True))


if __name__ == "__main__":
    unittest.main()
