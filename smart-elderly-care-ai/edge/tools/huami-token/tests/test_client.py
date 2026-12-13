"""TỔNG QUAN FILE: Bộ kiểm thử đơn vị cho lớp `ZeppClient` (lấy thiết bị và tải dữ liệu GPS).

Vai trò:
    Kiểm chứng hành vi của `ZeppClient.get_devices()` và `ZeppClient.download_gps_data()`
    trong môi trường ngoại tuyến bằng cách giả lập (mock) `huami_token.zepp.requests.get`.

Ai gọi / Nơi sử dụng:
    - Chạy qua `pytest` (ví dụ `pytest -m "not integration"`) khi kiểm tra CI hoặc phát triển cục bộ.
    - Kiểm tra trực tiếp mã nguồn tại `huami_token/zepp.py` (`ZeppClient`) và `huami_token/models.py` (`Device`).

Luồng dữ liệu / Cách hoạt động:
    Tạo `ZeppSession` giả lập đã điền sẵn token nội bộ qua `_make_logged_in_session()` ->
    dùng `@patch("huami_token.zepp.requests.get")` thay thế phản hồi HTTP thật ->
    xác minh dữ liệu `Device` trích xuất, ngoại lệ `DeviceError` khi rỗng và tệp GPS ghi ra `tmp_path`.
"""
import json
from unittest.mock import MagicMock, patch

import pytest

from huami_token.errors import DeviceError
from huami_token.models import Device
from huami_token.zepp import ZeppClient, ZeppSession


def _make_logged_in_session() -> ZeppSession:
    """Hàm phụ trợ tạo `ZeppSession` đã điền sẵn các token giả lập như sau khi đăng nhập thành công."""
    session = ZeppSession(username="test@test.com", password="pass")
    # Gán trực tiếp các thuộc tính nội bộ để bỏ qua bước gọi HTTP đăng nhập
    session._access_token = "acc"
    session._refresh_token = "ref"
    session._login_token = "lt"
    session._app_token = "at"
    session._user_id = "12345"
    return session


class TestGetDevices:
    """Nhóm kiểm thử chức năng lấy và phân tích danh sách thiết bị của `ZeppClient.get_devices()`."""

    @patch("huami_token.zepp.requests.get")
    def test_get_devices(self, mock_get: MagicMock) -> None:
        """Kiểm thử `get_devices()` chuyển đổi đúng JSON lồng `additionalInfo` thành danh sách `Device`."""
        # Giả lập HTTP 200 trả về 2 thiết bị (một đang kích hoạt, một không kích hoạt)
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = {
            "items": [
                {
                    "macAddress": "AA:BB:CC:DD:EE:FF",
                    "activeStatus": 1,
                    "additionalInfo": json.dumps({"auth_key": "deadbeef"}),
                },
                {
                    "macAddress": "11:22:33:44:55:66",
                    "activeStatus": 0,
                    "additionalInfo": json.dumps({"auth_key": "cafebabe"}),
                },
            ]
        }
        mock_get.return_value = resp

        client = ZeppClient(_make_logged_in_session())
        devices = client.get_devices()

        assert len(devices) == 2
        assert isinstance(devices[0], Device)
        assert devices[0].mac == "AA:BB:CC:DD:EE:FF"
        assert devices[0].active is True
        assert devices[0].auth_key == "deadbeef"
        assert devices[1].active is False

    @patch("huami_token.zepp.requests.get")
    def test_get_devices_empty(self, mock_get: MagicMock) -> None:
        """Kiểm thử `get_devices()` ném `DeviceError` khi API trả về mảng `items` rỗng."""
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = {"items": []}
        mock_get.return_value = resp

        client = ZeppClient(_make_logged_in_session())
        with pytest.raises(DeviceError, match="No devices found"):
            client.get_devices()


class TestDownloadGps:
    """Nhóm kiểm thử chức năng tải 6 loại tệp dữ liệu vệ tinh AGPS của `ZeppClient.download_gps_data()`."""

    @patch("huami_token.zepp.requests.get")
    def test_download_gps(self, mock_get: MagicMock, tmp_path: MagicMock) -> None:
        """Kiểm thử `download_gps_data()` gọi lấy `fileUrl` rồi tải nội dung stream xuống thư mục tạm."""
        # Giả lập phản hồi metadata JSON trả về link CDN của từng loại tệp AGPS
        meta_resp = MagicMock()
        meta_resp.status_code = 200
        meta_resp.json.return_value = [{"fileUrl": "https://cdn.example.com/gps_data.zip"}]

        # Giả lập phản hồi tải tệp dạng context manager (`with requests.get(...) as ...`)
        download_resp = MagicMock()
        download_resp.__enter__ = MagicMock(return_value=download_resp)
        download_resp.__exit__ = MagicMock(return_value=False)
        download_resp.raise_for_status = MagicMock()
        download_resp.iter_content = MagicMock(return_value=[b"fake-gps-data"])

        # Lặp lại cặp [metadata, download] 6 lần tương ứng 6 loại tệp GPS trong ZeppClient
        mock_get.side_effect = [meta_resp, download_resp] * 6  # 6 file types

        client = ZeppClient(_make_logged_in_session())
        client.download_gps_data(tmp_path)

        assert (tmp_path / "gps_data.zip").exists()
        assert (tmp_path / "gps_data.zip").read_bytes() == b"fake-gps-data"
