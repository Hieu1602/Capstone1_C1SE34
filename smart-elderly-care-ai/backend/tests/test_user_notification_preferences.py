"""Kiểm thử schema và endpoint đọc/cập nhật tùy chọn thông báo của người dùng."""

import asyncio
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.rest.endpoints.admin import users
from app.api.rest.endpoints.admin.users import profile as users_profile
from app.models.user import User
from app.schemas.user import NotificationPreferenceUpdate, UserUpdate


# Kiểm tra schema UserUpdate nhận đúng các cờ tùy chọn thông báo.
def test_user_notification_preferences_in_user_update():
    payload = UserUpdate.model_validate({
        "notifications_enabled": False,
        "alert_sound_enabled": True,
        "critical_alert_enabled": False,
    })

    assert payload.notifications_enabled is False
    assert payload.alert_sound_enabled is True
    assert payload.critical_alert_enabled is False


# Kiểm tra NotificationPreferenceUpdate hỗ trợ cập nhật từng phần (trường không gửi là None).
def test_notification_preference_update_partial():
    payload = NotificationPreferenceUpdate.model_validate({
        "notifications_enabled": False,
    })
    assert payload.notifications_enabled is False
    assert payload.alert_sound_enabled is None
    assert payload.critical_alert_enabled is None


# Kiểm tra endpoint cập nhật tùy chọn thông báo lưu giá trị mới qua crud_user.update.
def test_update_notification_preferences_endpoint(monkeypatch):
    fake_user = SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001",
        full_name="Ngô Lê Vĩnh",
        phone="0382694409",
        notifications_enabled=True,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
    )
    fake_db = object()

    # Giả lập hàm cập nhật người dùng để gán trực tiếp các tùy chọn thông báo mới lên đối tượng kiểm thử.
    async def fake_update(db, db_obj, obj_in):
        for k, v in obj_in.items():
            setattr(db_obj, k, v)
        return db_obj

    fake_crud_user = SimpleNamespace(update=fake_update)
    monkeypatch.setattr(users_profile, "crud_user", fake_crud_user)

    payload = NotificationPreferenceUpdate(
        notifications_enabled=False,
        alert_sound_enabled=False,
        critical_alert_enabled=True,
    )

    result = asyncio.run(
        users.update_notification_preferences(
            payload,
            current_user=cast(User, fake_user),
            db=cast(AsyncSession, fake_db),
        )
    )

    assert result.notifications_enabled is False
    assert result.alert_sound_enabled is False
    assert result.critical_alert_enabled is True


# Kiểm tra endpoint lấy tùy chọn thông báo hiện tại của người dùng đang đăng nhập.
def test_get_notification_preferences_endpoint():
    fake_user = SimpleNamespace(
        notifications_enabled=False,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
    )

    result = asyncio.run(
        users.get_my_notification_preferences(
            current_user=cast(User, fake_user),
        )
    )

    assert result["notifications_enabled"] is False
    assert result["alert_sound_enabled"] is True
    assert result["critical_alert_enabled"] is True

