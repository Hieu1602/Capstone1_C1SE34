"""
TỔNG QUAN FILE: emergency_policy.py (backend/app/services/emergency_policy.py)
- Vai trò: Quy định chính sách phân quyền kích hoạt SOS / gọi cấp cứu trong hệ thống.
- Quy tắc cốt lõi: Bác sĩ quản lý nhiều bệnh nhân từ xa nên KHÔNG được kích hoạt SOS hoặc gọi cấp cứu thay gia đình;
  thao tác này thuộc về người thân / người chăm sóc tại chỗ.
- Ai gọi: Endpoint `/emergency/sos` (`emergency.py`) và các xử lý sự cố khẩn cấp (`incidents.py`).
"""

from fastapi import HTTPException, status

DOCTOR_SOS_FORBIDDEN_DETAIL = (
    "Tài khoản bác sĩ không được kích hoạt SOS hay gọi cấp cứu. "
    "Việc gọi cấp cứu do người nhà/người chăm sóc tại chỗ thực hiện."
)


def is_doctor(user) -> bool:
    """
    Kiểm tra đối tượng người dùng có mang vai trò `'doctor'` hay không (không phân biệt hoa/thường).

    - user: Object tài khoản người dùng (hoặc `None`).
    Trả về: `True` nếu là bác sĩ, ngược lại `False`.
    """
    return bool(user) and str(getattr(user, "role", "") or "").lower() == "doctor"


def ensure_can_trigger_emergency(user) -> None:
    """
    Chặn tài khoản bác sĩ kích hoạt SOS khẩn cấp bằng ngoại lệ `HTTPException 403 Forbidden`.

    - user: Người dùng đang thực hiện yêu cầu SOS.
    """
    if is_doctor(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=DOCTOR_SOS_FORBIDDEN_DETAIL)
