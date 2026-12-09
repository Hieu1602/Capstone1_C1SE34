# Copyright (c) 2025 Kirill Snezhko

# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:

# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.

# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

"""TỔNG QUAN FILE: Quản lý phiên đăng nhập và client gọi API Zepp (Amazfit).

Vai trò:
    Thực hiện xác thực tài khoản Amazfit/Zepp (2 bước), đăng xuất phiên làm việc, truy vấn
    danh sách thiết bị đeo đã ghép đôi (để lấy Bluetooth `auth_key`) và tải dữ liệu AGPS.

Ai gọi / Nơi sử dụng:
    - `huami_token/cli.py` sử dụng khi người dùng chạy với tham số `--method amazfit`.
    - `edge/scripts/stream_xiaomi_band7.py` (`fetch_huami_tokens`) dùng `ZeppSession` và
      `ZeppClient` để lấy `auth_key` tự động cho vòng đeo tay.
    - `tests/test_session.py`, `tests/test_client.py` và `tests/test_integration.py` kiểm thử
      các luồng đăng nhập, đăng xuất, lấy thiết bị và tải GPS.

Luồng dữ liệu / Cách hoạt động:
    1. `ZeppSession.login()`:
       - Bước 1 (`_get_refresh_and_access_tokens`): Mã hóa email/password bằng AES-128-CBC rồi
         POST tới `URLS.ZEPP_TOKENS` -> chặn HTTP 303 Redirect và tách `access`/`refresh` từ URL `Location`.
       - Bước 2 (`_login`): Gửi `access_token` kèm `device_id` (UUID4) tới `URLS.ZEPP_LOGIN` ->
         nhận JSON `token_info` chứa `login_token`, `app_token`, `user_id`.
    2. `ZeppClient`: Gắn `app_token` vào header `apptoken` để gọi `get_devices()` (trả về `list[Device]`)
       hoặc `download_gps_data()` tải lần lượt 6 loại gói quỹ đạo vệ tinh AGPS.
"""

from __future__ import annotations

import secrets
import urllib.parse
import uuid
from pathlib import Path
from typing import Any

import requests
from loguru import logger

from .constants import HEADERS, PAYLOADS, URL_PARAMS, URLS, ZEPP_ENCRYPTION_PARAMS
from .errors import AuthenticationError, DeviceError, LogoutError
from .helpers import zepp_encrypt_payload
from .models import Device


class ZeppSession:
    """Quản lý vòng đời phiên xác thực Zepp/Amazfit (đăng nhập, lưu token, đăng xuất)."""

    def __init__(self, username: str, password: str) -> None:
        """Khởi tạo phiên Zepp với email/tài khoản, mật khẩu và các token ban đầu là `None`."""
        self.username: str = username
        self.password: str = password

        # Các token nội bộ sẽ được điền lần lượt qua 2 bước của hàm login()
        self._access_token: str | None = None
        self._refresh_token: str | None = None
        self._login_token: str | None = None
        self._app_token: str | None = None
        self._user_id: str | None = None

    @property
    def app_token(self) -> str:
        """Trả về `app_token` dùng trong header `apptoken` của các API thiết bị, hoặc báo lỗi nếu chưa đăng nhập."""
        # Chặn truy cập app_token khi phiên Zepp chưa đăng nhập bằng cách ném ngoại lệ AuthenticationError.
        if self._app_token is None:
            raise AuthenticationError(message="Not logged in — no app_token available")
        return self._app_token

    @property
    def user_id(self) -> str:
        """Trả về `user_id` của tài khoản Zepp sau đăng nhập, hoặc báo lỗi `AuthenticationError`."""
        # Chặn truy cập user_id khi phiên Zepp chưa xác thực nhằm ngăn các API tiếp theo gửi thiếu mã người dùng.
        if self._user_id is None:
            raise AuthenticationError(message="Not logged in — no user_id available")
        return self._user_id

    @property
    def login_token(self) -> str:
        """Trả về `login_token` cần thiết để gọi API đăng xuất, hoặc báo lỗi nếu chưa đăng nhập."""
        # Chặn đọc login_token trước khi đăng nhập Zepp hoàn tất bằng ngoại lệ AuthenticationError để tránh gửi token rỗng khi đăng xuất.
        if self._login_token is None:
            raise AuthenticationError(message="Not logged in — no login_token available")
        return self._login_token

    def login(self) -> None:
        """Thực hiện trọn vẹn quy trình đăng nhập Zepp gồm 2 bước: lấy token OAuth và đổi lấy `app_token`."""
        logger.info("Logging in...")
        self._get_refresh_and_access_tokens()
        self._login()
        logger.info(f"Logged in! User id: {self._user_id}")

    def _get_refresh_and_access_tokens(self) -> None:
        """Bước 1: Gửi thông tin tài khoản đã mã hóa AES-CBC để nhận `refresh_token` và `access_token`.

        Nếu email và mật khẩu hợp lệ, máy chủ Zepp trả về mã chuyển hướng HTTP `303` kèm
        hai token nằm trong query parameter của header `Location`.
        """
        payload = PAYLOADS.ZEPP_TOKENS.value.copy()
        payload["emailOrPhone"] = self.username
        payload["password"] = self.password
        # Tuần tự hóa dict thành query string (doseq=True giữ danh sách token=["access","refresh"])
        encoded_payload = urllib.parse.urlencode(payload, doseq=True).encode()
        logger.debug(f"{encoded_payload=}")
        # Mã hóa toàn bộ payload bằng cặp KEY/IV AES-128-CBC cố định của ứng dụng Zepp
        encrypted_payload = zepp_encrypt_payload(
            encoded_payload,
            key=ZEPP_ENCRYPTION_PARAMS.KEY.value,
            iv=ZEPP_ENCRYPTION_PARAMS.IV.value,
        )
        # Đặt allow_redirects=False để tự bắt header Location từ phản hồi 303 thay vì để requests tự chuyển hướng
        response = requests.post(
            URLS.ZEPP_TOKENS.value,
            data=encrypted_payload,
            headers=HEADERS.ZEPP_TOKENS.value,
            allow_redirects=False,
        )
        # Xác minh API lấy token Zepp trả về HTTP 303 chuyển hướng để chặn sớm các lỗi xác thực sai thông tin tài khoản.
        if response.status_code != 303:
            raise AuthenticationError(
                code="no-redirect",
                message=f"No redirect after token request, status code is {response.status_code} instead of 303",
            )

        redirect_location = response.headers.get("Location")
        # Kiểm tra header Location trong phản hồi 303 từ Zepp nhằm tránh lỗi phân tích URL khi máy chủ không trả về đích chuyển hướng.
        if not redirect_location:
            raise AuthenticationError(
                code="no-location",
                message="No redirect location found in the response headers",
            )
        logger.debug(f"Redirect location: {redirect_location}")

        # Tách query string trong URL callback để lấy refresh và access token
        parsed_redirect_url = urllib.parse.urlparse(redirect_location)
        query_params = urllib.parse.parse_qs(parsed_redirect_url.query)

        self._refresh_token = query_params.get("refresh", [None])[0]
        logger.debug(f"Refresh token: {self._refresh_token}")
        self._access_token = query_params.get("access", [None])[0]
        logger.debug(f"Access token: {self._access_token}")
        # Xác nhận đã trích xuất đủ refresh_token và access_token từ query chuyển hướng trước khi thực hiện bước đăng nhập Zepp tiếp theo.
        if not self._refresh_token or not self._access_token:
            raise AuthenticationError(
                code="no-tokens",
                message="No refresh or access token found in the redirect URL",
            )
        logger.info("Received access and refresh tokens successfully")

    def _login(self) -> None:
        """Bước 2: Dùng `access_token` thu được ở bước 1 để đổi lấy `login_token`, `app_token` và `user_id`."""
        payload = PAYLOADS.ZEPP_LOGIN.value.copy()
        payload["code"] = self._access_token
        payload["device_id"] = str(uuid.uuid4())

        response = requests.post(
            URLS.ZEPP_LOGIN.value,
            data=payload,
            headers=HEADERS.ZEPP_LOGIN.value,
        )
        # Chặn phản hồi HTTP khác 200 từ API đăng nhập Zepp để tránh đọc JSON lỗi và báo AuthenticationError rõ ràng.
        if response.status_code != 200:
            raise AuthenticationError(
                code="login-failed",
                message=f"Login request failed with status code {response.status_code}",
            )
        response_data = response.json()

        # Trích xuất bộ token phiên từ đối tượng token_info do máy chủ trả về
        token_info = response_data.get("token_info", {})
        self._login_token = token_info.get("login_token")
        logger.debug(f"Login token: {self._login_token}")
        self._app_token = token_info.get("app_token")
        logger.debug(f"App token: {self._app_token}")
        # Kiểm tra phản hồi đăng nhập Zepp có đủ login_token và app_token hay không trước khi lưu trạng thái phiên.
        if not self._login_token or not self._app_token:
            raise AuthenticationError(
                code="no-login-tokens",
                message="No login_token or app_token found in the login response",
            )

        self._user_id = token_info.get("user_id")
        # Đảm bảo user_id tồn tại trong dữ liệu token_info sau đăng nhập Zepp để các lệnh gọi thiết bị sau hoạt động đúng.
        if not self._user_id:
            raise AuthenticationError(
                code="no-user-id",
                message="No user_id found in the login response",
            )

    def logout(self) -> None:
        """Đăng xuất khỏi tài khoản Zepp để thu hồi phiên hiện tại; ném `LogoutError` nếu thất bại."""
        # Lưu ý: Giao thức API gốc của Zepp dùng khóa gõ nhầm "os_verison" (không sửa thành os_version)
        payload = {"login_token": self.login_token, "os_verison": "vnull"}
        response = requests.post(
            URLS.ZEPP_LOGOUT.value,
            data=payload,
            headers=HEADERS.ZEPP_LOGOUT.value,
        )
        # Kiểm tra mã trạng thái HTTP khác 200 khi đăng xuất Zepp nhằm phát hiện lỗi máy chủ và ném ngoại lệ LogoutError.
        if response.status_code != 200:
            raise LogoutError(
                code="logout-failed",
                message=f"Logout request failed with status code {response.status_code}",
            )

        response_data = response.json()
        # Xác minh trường result từ API đăng xuất Zepp phải bằng ok, nếu không sẽ báo lỗi LogoutError với nội dung phản hồi.
        if response_data.get("result") != "ok":
            raise LogoutError(
                code="logout-error",
                message=f"Logout failed with response: {response_data}",
            )
        logger.info("Logged out.")


class ZeppClient:
    """Client gọi các API nghiệp vụ Zepp (lấy khóa Bluetooth thiết bị và tải tệp GPS) dựa trên `ZeppSession`."""

    def __init__(self, session: ZeppSession) -> None:
        """Gắn `ZeppClient` với một `ZeppSession` đã đăng nhập hợp lệ."""
        self.session = session

    def get_devices(self) -> list[Device]:
        """Lấy danh sách các thiết bị đeo đang liên kết với tài khoản Zepp (kèm `auth_key`)."""
        logger.info("Getting linked devices...")

        # Chuẩn bị query params với r lặp lại 2 lần và appid ngẫu nhiên 64-bit giống app Zepp thật
        params: dict[str, Any] = URL_PARAMS.ZEPP_DEVICES.value.copy()
        params["r"] = [str(uuid.uuid4())] * 2
        params["userid"] = self.session.user_id
        params["appid"] = str(secrets.randbits(64))

        # Gắn mã phiên app_token và UUID truy vết yêu cầu vào header
        headers = HEADERS.ZEPP_DEVICES.value.copy()
        headers["x-request-id"] = str(uuid.uuid4())
        headers["apptoken"] = self.session.app_token

        response = requests.get(
            URLS.ZEPP_DEVICES.value.format(user_id=self.session.user_id),
            params=params,
            headers=headers,
        )
        # Chặn phản hồi HTTP khác 200 khi lấy danh sách thiết bị Zepp nhằm báo lỗi DeviceError thay vì phân tích dữ liệu hỏng.
        if response.status_code != 200:
            raise DeviceError(
                code="get-devices-failed",
                message=f"Get devices request failed with status code {response.status_code}",
            )
        response_data = response.json()
        items = response_data.get("items", [])
        # Kiểm tra danh sách thiết bị trả về từ Zepp có rỗng không để báo lỗi no-devices cho người dùng.
        if not items:
            raise DeviceError(
                code="no-devices",
                message="No devices found in the response",
            )

        # Chuyển đổi từng JSON thô thành đối tượng Device chuẩn hóa
        return [Device.from_api_response(item) for item in items]

    def download_gps_data(self, output_dir: Path) -> None:
        """Tải toàn bộ 6 loại tệp dữ liệu vệ tinh AGPS/EPO/LLE từ máy chủ Zepp vào thư mục `output_dir`."""
        logger.info("Downloading GPS data...")
        output_dir.mkdir(parents=True, exist_ok=True)

        params: dict[str, Any] = URL_PARAMS.ZEPP_GPS.value.copy()
        params["r"] = [str(uuid.uuid4())] * 2
        params["userid"] = self.session.user_id
        params["appid"] = str(secrets.randbits(64))

        headers = HEADERS.ZEPP_DEVICES.value.copy()
        headers["x-request-id"] = str(uuid.uuid4())
        headers["apptoken"] = self.session.app_token

        # Lặp qua 6 loại dữ liệu định vị vệ tinh được hỗ trợ trên đồng hồ/vòng đeo Huami
        for file_type in ["AGPS_ALM", "AGPSZIP", "LLE", "AGPS", "EPO", "LTO"]:
            response = requests.get(
                URLS.ZEPP_GPS.value.format(file_type=file_type),
                params=params,
                headers=headers,
            )
            # Chặn mã HTTP khác 200 khi yêu cầu tệp dữ liệu GPS Zepp để tránh tải nhầm liên kết hỏng và báo DeviceError.
            if response.status_code != 200:
                raise DeviceError(
                    code="get-gps-failed",
                    message=f"Get GPS data failed with status code {response.status_code}",
                )
            response_data = response.json()
            # Nếu loại tệp có URL tải về trên CDN, tải dạng stream từng khối 8KB xuống đĩa
            if file_url := response_data[0].get("fileUrl"):
                file_name = file_url.split("/")[-1]

                with requests.get(
                    file_url, stream=True, timeout=10, headers=headers
                ) as file_download_response:
                    file_download_response.raise_for_status()
                    dest = output_dir / file_name
                    with open(dest, "wb") as gps_file:
                        logger.info(f"Downloading {file_type} to {dest}...")
                        for chunk in file_download_response.iter_content(8192):
                            if chunk:
                                gps_file.write(chunk)
