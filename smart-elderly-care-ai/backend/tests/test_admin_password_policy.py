# -*- coding: utf-8 -*-
"""Kiểm thử chính sách cấm Admin chỉnh sửa hoặc đặt lại mật khẩu người dùng qua PATCH /users/{user_id}."""

import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.api.rest.endpoints.admin.users import admin as admin_ep  # noqa: E402
from app.models.user import UserStatus  # noqa: E402


class _FakeDB:
    async def commit(self):
        return None

    async def refresh(self, obj):
        return None


def _make_user(uid: uuid.UUID, full_name: str = "User Test", role: str = "user"):
    return SimpleNamespace(
        id=uid,
        phone="0905123456",
        full_name=full_name,
        role=role,
        is_active=True,
        status=UserStatus.ACTIVE,
        preferred_language="vi",
        font_size_mode="system",
        created_at=datetime.now(timezone.utc),
        last_login_at=None,
        dormancy_level="NORMAL",
        can_delete=True,
        cannot_delete_reason=None,
        avatar_url=None,
    )


@pytest.mark.asyncio
async def test_admin_patch_rejects_password_change(monkeypatch):
    """Admin gửi payload có password khác rỗng phải bị chặn 403 Forbidden."""
    target_id = uuid.uuid4()
    admin_user = SimpleNamespace(id=uuid.uuid4(), full_name="Admin SECA", role="admin")

    async def fake_get_by_id(db, uid):
        raise AssertionError("crud_user.get_by_id không được phép chạy khi payload có password")

    monkeypatch.setattr(admin_ep.crud_user, "get_by_id", fake_get_by_id)

    with pytest.raises(HTTPException) as exc_info:
        await admin_ep.update_user_by_admin(
            user_id=str(target_id),
            update_data={"full_name": "Changed", "password": "NewPassword123"},
            db=_FakeDB(),
            current_user=admin_user,
        )
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_admin_patch_rejects_hashed_password_override(monkeypatch):
    """Admin gửi trực tiếp hashed_password cũng phải bị chặn 403 Forbidden."""
    target_id = uuid.uuid4()
    admin_user = SimpleNamespace(id=uuid.uuid4(), full_name="Admin SECA", role="admin")

    with pytest.raises(HTTPException) as exc_info:
        await admin_ep.update_user_by_admin(
            user_id=str(target_id),
            update_data={"hashed_password": "fake_bcrypt_hash"},
            db=_FakeDB(),
            current_user=admin_user,
        )
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_admin_patch_strips_empty_password_and_updates_profile(monkeypatch):
    """Admin cập nhật thông tin kèm password rỗng vẫn thành công và không truyền password xuống crud_user.update."""
    target_id = uuid.uuid4()
    admin_user = SimpleNamespace(id=uuid.uuid4(), full_name="Admin SECA", role="admin")
    target_user = _make_user(target_id)
    captured = {}

    async def fake_get_by_id(db, uid):
        return target_user

    async def fake_update(db, db_obj, obj_in):
        captured["obj_in"] = dict(obj_in)
        db_obj.full_name = obj_in.get("full_name", db_obj.full_name)
        return db_obj

    async def fake_audit(**kwargs):
        captured["action"] = kwargs.get("action")

    monkeypatch.setattr(admin_ep.crud_user, "get_by_id", fake_get_by_id)
    monkeypatch.setattr(admin_ep.crud_user, "update", fake_update)
    monkeypatch.setattr(admin_ep, "record_audit_log", fake_audit)

    res = await admin_ep.update_user_by_admin(
        user_id=str(target_id),
        update_data={"full_name": "Updated Name", "password": "", "assigned_house": "Nhà Huế"},
        db=_FakeDB(),
        current_user=admin_user,
    )
    assert res.full_name == "Updated Name"
    assert "password" not in captured["obj_in"]
    assert "hashed_password" not in captured["obj_in"]
    assert captured["action"] == "UPDATE_USER"
