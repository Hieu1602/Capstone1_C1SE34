"""Kiểm thử chính sách phân quyền kích hoạt cảnh báo khẩn cấp SOS theo vai trò người dùng."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services.emergency_policy import ensure_can_trigger_emergency


# Kiểm tra vai trò bác sĩ bị chặn kích hoạt SOS với mã lỗi 403.
def test_doctor_cannot_trigger_sos():
    with pytest.raises(HTTPException) as exc:
        ensure_can_trigger_emergency(SimpleNamespace(role="doctor"))
    assert exc.value.status_code == 403


# Kiểm tra các vai trò trong hộ gia đình và quản trị viên được phép kích hoạt SOS.
@pytest.mark.parametrize("role", ["owner", "member", "caregiver", "admin"])
def test_family_roles_can_trigger_sos(role):
    ensure_can_trigger_emergency(SimpleNamespace(role=role))
