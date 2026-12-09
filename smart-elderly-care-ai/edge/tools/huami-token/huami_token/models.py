"""TỔNG QUAN FILE: Mô hình dữ liệu đại diện cho thiết bị đeo tay/đồng hồ thông minh Huami.

Vai trò:
    Định nghĩa dataclass `Device` chuẩn hóa thông tin thiết bị trả về từ API Zepp/Huami,
    trọng tâm là địa chỉ MAC Bluetooth, trạng thái hoạt động và khóa xác thực `auth_key`.

Ai gọi / Nơi sử dụng:
    - `huami_token/zepp.py` (`ZeppClient.get_devices`) gọi `Device.from_api_response()` cho từng
      phần tử trong danh sách thiết bị trả về.
    - `huami_token/cli.py` và `edge/scripts/stream_xiaomi_band7.py` đọc các thuộc tính
      `mac`, `active`, `auth_key` từ đối tượng `Device`.
    - `tests/test_client.py` kiểm tra kiểu và giá trị các trường của `Device`.

Luồng dữ liệu / Cách hoạt động:
    Nhận dictionary JSON thô từ API `/users/{user_id}/devices` -> giải mã chuỗi JSON lồng
    trong trường `additionalInfo` -> trích xuất `auth_key` -> trả về thực thể `Device`.
"""

from __future__ import annotations

import json
from dataclasses import dataclass


@dataclass
class Device:
    """Dataclass lưu thông tin cơ bản của một thiết bị đeo Huami/Zepp đã ghép đôi."""

    # Địa chỉ MAC Bluetooth của vòng đeo hoặc đồng hồ (ví dụ: "AA:BB:CC:DD:EE:FF")
    mac: str
    # Trạng thái thiết bị có đang kích hoạt trên tài khoản hay không (True/False)
    active: bool
    # Khóa bí mật 16-byte dạng hex dùng để bắt tay xác thực kết nối BLE với vòng đeo
    auth_key: str

    @classmethod
    def from_api_response(cls, data: dict) -> Device:
        """Tạo đối tượng `Device` từ một phần tử JSON thô trong mảng `items` của API Zepp."""
        # Lấy địa chỉ MAC; fallback về chuỗi dấu hỏi nếu thiếu trường macAddress
        mac = data.get("macAddress", "??:??:??:??:??:??")
        # API trả về activeStatus dạng số (0 hoặc 1), ép kiểu sang bool để dễ kiểm tra
        active = bool(data.get("activeStatus", 0))
        # Trường additionalInfo từ Zepp thường là một chuỗi JSON lồng bên trong JSON chính
        additional_info_str = data.get("additionalInfo", "{}")
        additional_info = json.loads(additional_info_str) if additional_info_str else {}
        # Trích xuất khóa xác thực Bluetooth (auth_key) dùng cho quá trình ghép nối BLE
        auth_key = additional_info.get("auth_key", "??")
        return cls(mac=mac, active=active, auth_key=auth_key)
