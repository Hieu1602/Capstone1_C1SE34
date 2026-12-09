# Copyright (c) 2025 Kirill Snezhko
# MIT License

"""TỔNG QUAN FILE: Định nghĩa hệ thống ngoại lệ (Exception) riêng cho công cụ huami-token.

Vai trò:
    Cung cấp lớp ngoại lệ cơ sở `HuamiTokenError` và các lớp lỗi chuyên biệt cho từng
    giai đoạn (xác thực đăng nhập, đăng xuất, truy vấn thiết bị và tính năng đang phát triển).

Ai gọi / Nơi sử dụng:
    - `huami_token/zepp.py` và `huami_token/xiaomi.py` ném các ngoại lệ này khi API báo lỗi.
    - `huami_token/cli.py` bắt `HuamiTokenError` ở tầng cao nhất để in thông báo gọn gàng
      ra `stderr` và trả về mã thoát `1`.
    - Các unit test (`tests/test_session.py`, `tests/test_client.py`, `tests/test_xiaomi.py`)
      kiểm tra đúng loại ngoại lệ và thông báo lỗi được ném ra.

Luồng dữ liệu / Cách hoạt động:
    Mỗi ngoại lệ lưu `code` (mã lỗi ngắn giúp phân biệt nguyên nhân theo ngữ cảnh) và
    `message` (mô tả dễ hiểu), rồi truyền `self.message` lên lớp `Exception` chuẩn của Python.
"""

from __future__ import annotations


class MigrationInProgressError(Exception):
    """Ngoại lệ báo hiệu tính năng được gọi chưa hoàn tất quá trình dịch ngược giao thức."""

    def __init__(self, message: str | None = None):
        """Khởi tạo ngoại lệ với thông báo tùy chỉnh hoặc liên kết theo dõi tiến độ mặc định."""
        # Nếu caller không truyền message riêng, dùng mô tả mặc định kèm link issue trên Codeberg
        self.message = message or (
            "This feature is not yet reverse-engineered. "
            "Track progress here: https://codeberg.org/argrento/huami-token/issues/119"
        )
        super().__init__(self.message)


class HuamiTokenError(Exception):
    """Lớp ngoại lệ gốc cho toàn bộ lỗi nghiệp vụ trong package Zepp/Amazfit và Xiaomi."""

    pass


class AuthenticationError(HuamiTokenError):
    """Ngoại lệ ném ra khi đăng nhập thất bại, thiếu token hoặc truy cập phiên chưa đăng nhập."""

    def __init__(self, code: str | None = None, message: str | None = None):
        """Lưu mã lỗi xác thực `code` và tạo thông báo chi tiết truyền cho `Exception`."""
        # Mã lỗi ngắn (ví dụ: "no-redirect", "auth-failed", "qr-timeout")
        self.code = code
        # Tạo thông báo mặc định kèm mã lỗi nếu không có mô tả chi tiết
        self.message = message or f"Authentication failed (code={code})"
        super().__init__(self.message)


class LogoutError(HuamiTokenError):
    """Ngoại lệ ném ra khi API đăng xuất Zepp trả về mã HTTP lỗi hoặc `result != 'ok'`."""

    def __init__(self, code: str | None = None, message: str | None = None):
        """Lưu mã lỗi đăng xuất `code` và khởi tạo thông báo lỗi."""
        # Mã lỗi đăng xuất (ví dụ: "logout-failed", "logout-error")
        self.code = code
        self.message = message or f"Logout failed (code={code})"
        super().__init__(self.message)


class DeviceError(HuamiTokenError):
    """Ngoại lệ ném ra khi lấy danh sách thiết bị hoặc tải tệp GPS từ Zepp gặp sự cố."""

    def __init__(self, code: str | None = None, message: str | None = None):
        """Lưu mã lỗi thiết bị `code` (như `no-devices`, `get-gps-failed`) và thông báo."""
        # Mã lỗi liên quan đến thiết bị hoặc dữ liệu AGPS
        self.code = code
        self.message = message or f"Device error (code={code})"
        super().__init__(self.message)
