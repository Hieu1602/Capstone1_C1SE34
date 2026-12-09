"""
TỔNG QUAN FILE: test_emergency_policy.py

- Vai trò:
  Kiểm thử chính sách phân quyền (RBAC) cho tính năng kích hoạt cảnh báo khẩn cấp SOS.
  Đảm bảo chỉ các vai trò thuộc hộ gia đình hoặc quản trị viên mới được phát tín hiệu SOS,
  còn tài khoản bác sĩ không có quyền kích hoạt SOS thay cho hộ gia đình.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Hàm mục tiêu: `ensure_can_trigger_emergency` từ `app.services.emergency_policy`.
  + Mock sử dụng: `types.SimpleNamespace(role=...)` giả lập đối tượng người dùng hiện tại,
    không cần kết nối cơ sở dữ liệu hay FastAPI app.

- Các nhóm test case chính:
  1. `test_doctor_cannot_trigger_sos`: Vai trò `doctor` bị từ chối với `HTTPException(403)`.
  2. `test_family_roles_can_trigger_sos`: Các vai trò `owner`, `member`, `caregiver`, `admin`
     được phép kích hoạt SOS mà không ném ngoại lệ.
"""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services.emergency_policy import ensure_can_trigger_emergency


# Kiểm tra vai trò bác sĩ bị chặn kích hoạt SOS với mã lỗi 403.
def test_doctor_cannot_trigger_sos():
    """
    Kiểm thử bác sĩ không được phép kích hoạt SOS khẩn cấp.

    Các bước thực hiện:
    1. Truyền một user giả lập có `role="doctor"` vào `ensure_can_trigger_emergency`.
    2. Kỳ vọng hệ thống ném `HTTPException` với mã HTTP 403 (Forbidden).
    """
    # Gọi hàm kiểm tra quyền với user vai trò bác sĩ và bắt ngoại lệ HTTPException
    with pytest.raises(HTTPException) as exc:
        ensure_can_trigger_emergency(SimpleNamespace(role="doctor"))
    # Xác nhận mã lỗi trả về đúng 403 (không đủ quyền thực hiện hành động SOS)
    assert exc.value.status_code == 403


# Kiểm tra các vai trò trong hộ gia đình và quản trị viên được phép kích hoạt SOS.
@pytest.mark.parametrize("role", ["owner", "member", "caregiver", "admin"])
def test_family_roles_can_trigger_sos(role):
    """
    Kiểm thử các vai trò hợp lệ trong gia đình và admin đều được phép gọi SOS.

    Tham số hóa qua `@pytest.mark.parametrize`:
    - `owner`: Chủ hộ gia đình.
    - `member`: Thành viên gia đình.
    - `caregiver`: Người chăm sóc trực tiếp.
    - `admin`: Quản trị viên hệ thống.
    """
    # Gọi hàm kiểm tra quyền; nếu không ném ngoại lệ nghĩa là vai trò được phép
    ensure_can_trigger_emergency(SimpleNamespace(role=role))
