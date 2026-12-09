"""
TỔNG QUAN FILE:
- Vai trò: Kiểm thử chức năng cập nhật và xóa ảnh đại diện (`avatar_url`) của tài khoản người dùng đang đăng nhập.
- Đối tượng kiểm thử / Mock sử dụng: Gọi trực tiếp hai endpoint `users.upload_my_avatar` và `users.delete_my_avatar` bằng `asyncio.run(...)`; sử dụng `SimpleNamespace` giả lập `User`, `Request` (`content-type: application/json`) và `AsyncSession` với `commit`/`refresh` là `AsyncMock`.
- Các nhóm test case:
  1. Tải lên / cập nhật ảnh đại diện thông qua JSON payload chứa `avatar_url`.
  2. Xóa ảnh đại diện đưa `avatar_url` về `None` và lưu thay đổi vào CSDL.
"""

import asyncio
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.rest.endpoints.admin import users
from app.models.user import User


def test_upload_my_avatar_with_base64_json():
    """Kiểm tra tải lên ảnh đại diện qua payload JSON lưu đúng `avatar_url` và gọi `commit` một lần."""
    # Tạo người dùng giả lập chưa có ảnh đại diện và phiên DB giả lập với commit/refresh bất đồng bộ.
    fake_user = SimpleNamespace(
        id=uuid.uuid4(),
        full_name="Ngô Lê Vĩnh",
        phone="+84382694409",
        role="user",
        avatar_url=None,
    )
    fake_db = SimpleNamespace(
        commit=AsyncMock(),
        refresh=AsyncMock(),
    )

    # Giả lập HTTP Request có header JSON và thân yêu cầu chứa trường avatar_url.
    fake_request = SimpleNamespace(
        headers={"content-type": "application/json"},
        json=AsyncMock(return_value={
            "avatar_url": "https://example.com/avatar.jpg"
        })
    )

    # Gọi trực tiếp endpoint upload_my_avatar qua asyncio.run.
    result = asyncio.run(
        users.upload_my_avatar(
            request=cast(Any, fake_request),
            current_user=cast(User, fake_user),
            db=cast(AsyncSession, fake_db),
        )
    )

    # Khẳng định avatar_url đã được cập nhật đúng và phiên DB đã commit một lần.
    assert result.avatar_url == "https://example.com/avatar.jpg"
    fake_db.commit.assert_awaited_once()


def test_delete_my_avatar_resets_url():
    """Kiểm tra xóa ảnh đại diện đặt lại `avatar_url` về `None` và commit thay đổi xuống CSDL."""
    # Tạo người dùng giả lập đang có sẵn đường dẫn ảnh đại diện.
    fake_user = SimpleNamespace(
        id=uuid.uuid4(),
        full_name="Ngô Lê Vĩnh",
        phone="+84382694409",
        role="user",
        avatar_url="/static/avatars/user_test.jpg",
    )
    fake_db = SimpleNamespace(
        commit=AsyncMock(),
        refresh=AsyncMock(),
    )

    # Gọi endpoint delete_my_avatar để xóa ảnh đại diện của người dùng hiện tại.
    result = asyncio.run(
        users.delete_my_avatar(
            current_user=cast(User, fake_user),
            db=cast(AsyncSession, fake_db),
        )
    )

    # Khẳng định avatar_url đã trở về None và DB đã gọi commit một lần.
    assert result.avatar_url is None
    fake_db.commit.assert_awaited_once()
