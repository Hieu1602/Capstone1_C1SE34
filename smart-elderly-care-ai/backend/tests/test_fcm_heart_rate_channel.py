"""Nhịp tim chưa tới mức khẩn cấp phải đi kênh thông báo thường, mức khẩn cấp mới đi kênh hú còi."""

import sys
from unittest.mock import MagicMock, patch

import pytest

from app.services.notification.fcm_service import FCMService


@pytest.mark.parametrize("alert_type,level,channel", [
    ("HIGH_HEART_RATE", "HIGH", "smartcare_normal_v6"),
    ("HIGH_HEART_RATE", "CRITICAL", "emergency_alerts_v6"),
    ("HIGH_HEART_RATE", "", "emergency_alerts_v6"),
    ("SUDDEN_HR_SPIKE", "HIGH", "smartcare_normal_v6"),
    ("LOW_SPO2", "CRITICAL", "emergency_alerts_v6"),
])
def test_heart_rate_channel_follows_level(alert_type, level, channel):
    firebase = MagicMock()
    service = FCMService()
    with patch.dict(sys.modules, {"firebase_admin": firebase}), patch.object(service, "_initialized", True):
        service.send_alert(["t"], "Nhịp tim", "x", data={"alert_type": alert_type, "alert_level": level})
    assert firebase.messaging.AndroidNotification.call_args.kwargs["channel_id"] == channel
