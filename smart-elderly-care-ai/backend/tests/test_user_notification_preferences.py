"""
TỔNG QUAN FILE:
- Vai trò: Kiểm thử schema Pydantic và các endpoint đọc/cập nhật tùy chọn thông báo của người dùng (`notifications_enabled`, `alert_sound_enabled`, `critical_alert_enabled`).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử trực tiếp schema `UserUpdate`, `NotificationPreferenceUpdate` và các hàm endpoint `users.update_notification_preferences`, `users.get_my_notification_preferences`; dùng `SimpleNamespace` giả lập `User`, `object()` cho `AsyncSession` và `monkeypatch.setattr` để thay thế `users_profile.crud_user`.
- Các nhóm test case:
  1. Kiểm tra validate schema `UserUpdate` với đầy đủ các cờ thông báo.
  2. Kiểm tra `NotificationPreferenceUpdate` hỗ trợ cập nhật từng phần (trường không gửi giữ là `None`).
  3. Kiểm tra endpoint cập nhật và endpoint lấy tùy chọn thông báo hiện tại của người dùng.
"""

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


def test_user_notification_preferences_in_user_update():
    """Kiểm tra schema `UserUpdate` nhận và validate đúng cả 3 cờ tùy chọn thông báo."""
    # Gọi model_validate với từ điển chứa đủ 3 trường bật/tắt thông báo.
    payload = UserUpdate.model_validate({
        "notifications_enabled": False,
        "alert_sound_enabled": True,
        "critical_alert_enabled": False,
    })

    # Khẳng định giá trị từng trường sau khi parse khớp chính xác với đầu vào.
    assert payload.notifications_enabled is False
    assert payload.alert_sound_enabled is True
    assert payload.critical_alert_enabled is False


def test_notification_preference_update_partial():
    """Kiểm tra `NotificationPreferenceUpdate` hỗ trợ cập nhật từng phần (các trường không truyền phải mang giá trị `None`)."""
    # Chỉ gửi duy nhất notifications_enabled=False.
    payload = NotificationPreferenceUpdate.model_validate({
        "notifications_enabled": False,
    })
    # Khẳng định notifications_enabled nhận giá trị False, còn hai trường chưa gửi mặc định là None.
    assert payload.notifications_enabled is False
    assert payload.alert_sound_enabled is None
    assert payload.critical_alert_enabled is None


def test_update_notification_preferences_endpoint(monkeypatch):
    """Kiểm tra endpoint cập nhật tùy chọn thông báo gọi `crud_user.update` và lưu đúng giá trị mới."""
    # Chuẩn bị đối tượng người dùng giả lập đang bật sẵn cả 3 tùy chọn thông báo.
    fake_user = SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001",
        full_name="Ngô Lê Vĩnh",
        phone="0382694409",
        notifications_enabled=True,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
    )
    fake_db = object()

    async def fake_update(db, db_obj, obj_in):
        """Hàm giả lập `crud_user.update` gán trực tiếp các trường trong `obj_in` lên `db_obj`."""
        for k, v in obj_in.items():
            setattr(db_obj, k, v)
        return db_obj

    # Thay thế crud_user trong module users_profile bằng bản giả lập.
    fake_crud_user = SimpleNamespace(update=fake_update)
    monkeypatch.setattr(users_profile, "crud_user", fake_crud_user)

    # Tạo payload cập nhật mới và gọi endpoint bất đồng bộ qua asyncio.run.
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

    # Khẳng định đối tượng trả về phản ánh đầy đủ 3 giá trị vừa cập nhật.
    assert result.notifications_enabled is False
    assert result.alert_sound_enabled is False
    assert result.critical_alert_enabled is True


def test_get_notification_preferences_endpoint():
    """Kiểm tra endpoint lấy tùy chọn thông báo hiện tại trả về đúng từ điển cấu hình của người dùng."""
    # Tạo người dùng giả lập với cấu hình thông báo cụ thể.
    fake_user = SimpleNamespace(
        notifications_enabled=False,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
    )

    # Gọi trực tiếp endpoint get_my_notification_preferences.
    result = asyncio.run(
        users.get_my_notification_preferences(
            current_user=cast(User, fake_user),
        )
    )

    # Khẳng định dict trả về chứa đúng 3 cờ khớp với fake_user.
    assert result["notifications_enabled"] is False
    assert result["alert_sound_enabled"] is True
    assert result["critical_alert_enabled"] is True

