# Cài đặt luồng đăng nhập Xiaomi Mi Account qua mật khẩu hoặc QR và client gọi API sức khỏe có mã hóa.
from __future__ import annotations

import base64
import hashlib
import json
import urllib.parse
from typing import Any

import requests
from loguru import logger

from .constants import XIAOMI_HEADERS, XIAOMI_URLS
from .errors import AuthenticationError
from .mi_crypto import (
    compute_signing_path,
    generate_nonce,
    mi_decrypt_response,
    mi_encrypt_params,
)


def _parse_xiaomi_json(text: str) -> dict[str, Any]:
    """Parse Xiaomi JSON response, stripping the '&&&START&&&' prefix if present."""
    prefix = "&&&START&&&"
    if text.startswith(prefix):
        text = text[len(prefix) :]
    return json.loads(text)


def _generate_device_id(seed: str) -> str:
    """Generate a device ID in the format 'an_<md5_hex>' from a seed string."""
    return "an_" + hashlib.md5(seed.encode()).hexdigest()


class XiaomiSession:
    """Xiaomi Mi Account authentication session.

    Implements the 3-step login flow:
    1. GET serviceLogin — obtain _sign, qs, callback
    2. POST serviceLoginAuth2 — authenticate, get ssecurity, nonce, location
    3. GET location — follow redirect to obtain serviceToken cookie
    """

    # Khởi tạo phiên đăng nhập Xiaomi với thông tin tài khoản, device_id và token rỗng
    def __init__(self, username: str, password: str) -> None:
        self.username: str = username
        self.password: str = password
        self.device_id: str = _generate_device_id(username)

        self._ssecurity: str | None = None
        self._service_token: str | None = None
        self._user_id: str | None = None
        self._c_user_id: str | None = None
        self._nonce: int | None = None
        self._location: str | None = None
        self._pass_token: str | None = None
        self._http: Any = None
        self._time_diff: int = 0

    # Thuộc tính trả về mã ssecurity hoặc báo lỗi AuthenticationError nếu chưa đăng nhập
    @property
    def ssecurity(self) -> str:
        # Chặn truy cập ssecurity khi phiên Xiaomi chưa đăng nhập thành công bằng cách ném ngoại lệ AuthenticationError.
        if self._ssecurity is None:
            raise AuthenticationError(message="Not logged in — no ssecurity available")
        return self._ssecurity

    # Thuộc tính trả về service_token hoặc báo lỗi AuthenticationError nếu chưa đăng nhập
    @property
    def service_token(self) -> str:
        # Chặn truy cập service_token khi chưa hoàn tất lấy cookie xác thực Xiaomi bằng ngoại lệ AuthenticationError.
        if self._service_token is None:
            raise AuthenticationError(message="Not logged in — no service_token available")
        return self._service_token

    # Thuộc tính trả về user_id Xiaomi hoặc báo lỗi AuthenticationError nếu chưa đăng nhập
    @property
    def user_id(self) -> str:
        # Kiểm tra user_id đã được gán sau đăng nhập Xiaomi chưa nhằm tránh gửi yêu cầu API thiếu định danh người dùng.
        if self._user_id is None:
            raise AuthenticationError(message="Not logged in — no user_id available")
        return self._user_id

    # Thuộc tính trả về c_user_id hoặc báo lỗi AuthenticationError nếu chưa đăng nhập
    @property
    def c_user_id(self) -> str:
        # Kiểm tra c_user_id đã tồn tại chưa trước khi tạo cookie gọi API sức khỏe Xiaomi, báo lỗi nếu chưa đăng nhập.
        if self._c_user_id is None:
            raise AuthenticationError(message="Not logged in — no c_user_id available")
        return self._c_user_id

    # Thực hiện quy trình đăng nhập Xiaomi gồm lấy tham số, xác thực và lấy service token
    def login(self) -> None:
        logger.info("Logging in to Xiaomi...")
        sign, qs, callback = self._get_login_page_params()
        self._authenticate(sign, qs, callback)
        self._get_service_token()
        logger.info(f"Logged in! User id: {self._user_id}")

    def login_qr(self) -> None:
        """Authenticate via Xiaomi Long-Polling / QR Login URL (bypasses 2FA blocks)."""
        import time

        http = requests.Session()
        _, qs, callback = self._get_login_page_params()
        lp_params = {
            "_qrsize": "480",
            "qs": qs,
            "callback": callback,
            "_hasLogo": "false",
            "sid": "miothealth",
            "serviceParam": "",
            "_locale": "en_US",
            "_dc": str(int(time.time() * 1000)),
        }
        resp = http.get("https://account.xiaomi.com/longPolling/loginUrl", params=lp_params)
        data = _parse_xiaomi_json(resp.text)
        login_url = data.get("loginUrl")
        lp_url = data.get("lp")
        timeout_sec = int(data.get("timeout", 180))
        # Kiểm tra phản hồi khởi tạo QR từ Xiaomi có đủ đường dẫn đăng nhập và long-polling hay không, tránh kẹt luồng chờ.
        if not login_url or not lp_url:
            raise AuthenticationError(code="qr-init-failed", message="Could not obtain loginUrl from Xiaomi")

        print("\n" + "=" * 72, flush=True)
        print("🔑 XÁC NHẬN ĐĂNG NHẬP XIAOMI CLOUD (1 CLICK TRÊN TRÌNH DUYỆT)", flush=True)
        print("=" * 72, flush=True)
        print("👉 Bấm vào đường link dưới đây và nhấn nút 'Confirm / Xác nhận':", flush=True)
        print(f"\n   {login_url}\n", flush=True)
        print("⏳ Hệ thống đang tự động chờ bạn bấm xác nhận...", flush=True)

        start = time.time()
        lp_resp = None
        while time.time() - start < timeout_sec:
            # Gọi long-polling Xiaomi kèm bắt lỗi Timeout để tiếp tục vòng lặp và xử lý lỗi mạng tạm thời bằng cách chờ 1 giây.
            try:
                r = http.get(lp_url, timeout=12)
                # Kiểm tra phản hồi HTTP 200 hợp lệ từ long-polling và thoát vòng chờ ngay khi nhận đủ ssecurity cùng location.
                if r.status_code == 200 and r.text:
                    lp_resp = _parse_xiaomi_json(r.text)
                    if lp_resp.get("ssecurity") and lp_resp.get("location"):
                        break
            except requests.exceptions.Timeout:
                continue
            except Exception as exc:
                logger.debug(f"Long polling retry: {exc}")
                time.sleep(1)

        # Phát hiện quá thời gian chờ xác nhận QR Xiaomi trên trình duyệt khi thiếu ssecurity và báo lỗi qr-timeout.
        if not lp_resp or not lp_resp.get("ssecurity"):
            raise AuthenticationError(code="qr-timeout", message="Timed out waiting for Xiaomi browser confirmation")

        self._ssecurity = lp_resp.get("ssecurity")
        self._nonce = lp_resp.get("nonce")
        self._user_id = str(lp_resp.get("userId", ""))
        self._c_user_id = lp_resp.get("cUserId")
        self._location = lp_resp.get("location")
        self._pass_token = lp_resp.get("passToken")
        self._http = http
        # Ghi cache phản hồi long-polling vào tệp cục bộ và bỏ qua lỗi ghi đĩa để không gián đoạn quá trình lấy serviceToken.
        try:
            with open(".xiaomi_lp_cache.json", "w", encoding="utf-8") as cf:
                json.dump(lp_resp, cf)
        except Exception:
            pass
        logger.info(f"QR confirmed! userId={self._user_id}, location={self._location}")
        self._get_service_token()
        logger.info(f"Logged in via QR/Link! User id: {self._user_id}")

    def _get_login_page_params(self) -> tuple[str, str, str]:
        """Step 1: GET serviceLogin to obtain _sign, qs, and callback parameters."""
        params = {
            "_json": "true",
            "sid": "miothealth",
            "_locale": "en_US",
        }
        cookies = {
            "userId": self.username,
            "deviceId": self.device_id,
        }
        response = requests.get(
            XIAOMI_URLS.SERVICE_LOGIN.value,
            params=params,
            headers=XIAOMI_HEADERS.SERVICE_LOGIN.value,
            cookies=cookies,
        )
        # Chặn phản hồi HTTP khác 200 ở bước serviceLogin Xiaomi nhằm tránh giải mã JSON lỗi từ máy chủ xác thực.
        if response.status_code != 200:
            raise AuthenticationError(
                code="service-login-failed",
                message=f"serviceLogin request failed with status {response.status_code}",
            )

        data = _parse_xiaomi_json(response.text)
        sign = data.get("_sign")
        qs = data.get("qs")
        callback = data.get("callback")
        # Kiểm tra thiếu tham số _sign, qs hoặc callback từ serviceLogin để báo lỗi sớm trước khi gửi mật khẩu đăng nhập.
        if not sign or not qs or not callback:
            raise AuthenticationError(
                code="missing-login-params",
                message=f"Missing _sign/qs/callback in serviceLogin response: {list(data.keys())}",
            )
        logger.debug(f"Got login page params: qs={qs}")
        return sign, qs, callback

    def _authenticate(self, sign: str, qs: str, callback: str) -> None:
        """Step 2: POST serviceLoginAuth2 with credentials."""
        password_hash = hashlib.md5(self.password.encode()).hexdigest().upper()

        payload = {
            "qs": qs,
            "callback": callback,
            "_json": "true",
            "_sign": sign,
            "user": self.username,
            "hash": password_hash,
            "sid": "miothealth",
            "_locale": "en_US",
        }
        cookies = {
            "deviceId": self.device_id,
        }
        response = requests.post(
            XIAOMI_URLS.SERVICE_LOGIN_AUTH2.value,
            data=payload,
            headers=XIAOMI_HEADERS.SERVICE_LOGIN_AUTH2.value,
            cookies=cookies,
        )
        # Kiểm tra mã HTTP khác 200 khi gọi serviceLoginAuth2 để phát hiện lỗi kết nối hoặc từ chối từ cổng xác thực Xiaomi.
        if response.status_code != 200:
            raise AuthenticationError(
                code="auth-request-failed",
                message=f"serviceLoginAuth2 failed with status {response.status_code}",
            )

        data = _parse_xiaomi_json(response.text)
        # Chặn đăng nhập khi API Xiaomi trả về mã lỗi khác 0 như sai mật khẩu hoặc tài khoản bị từ chối.
        if data.get("code") != 0:
            raise AuthenticationError(
                code="auth-failed",
                message=f"Authentication failed: {data.get('description', data.get('code'))}",
            )

        if (not data.get("ssecurity") or not data.get("location")) and "notificationUrl" in data:
            notif_url = data["notificationUrl"]
            logger.info("Xiaomi yêu cầu xác minh danh tính 2 bước (2FA)...")
            print("\n" + "=" * 70)
            print("🔐 XIAOMI YÊU CẦU XÁC MINH DANH TÍNH (2FA)")
            print("=" * 70)
            print("Vui lòng mở liên kết sau trên trình duyệt để xác thực danh tính:")
            print(f"👉 {notif_url}\n")
            # Chờ người dùng nhấn Enter sau khi hoàn tất 2FA trên web và bỏ qua EOFError nếu chạy ở môi trường không tương tác.
            try:
                input("Sau khi hoàn tất xác minh trên trang web, nhấn [Enter] tại đây để tiếp tục...")
            except EOFError:
                pass

            # Thử lại xác thực sau khi người dùng đã xác nhận trên web
            response = requests.post(
                XIAOMI_URLS.SERVICE_LOGIN_AUTH2.value,
                data=payload,
                headers=XIAOMI_HEADERS.SERVICE_LOGIN_AUTH2.value,
                cookies=cookies,
            )
            data = _parse_xiaomi_json(response.text)

        self._ssecurity = data.get("ssecurity")
        self._nonce = data.get("nonce")
        self._user_id = str(data.get("userId", ""))
        self._c_user_id = data.get("cUserId")
        location = data.get("location")

        # Kiểm tra thiếu ssecurity hoặc URL location sau xác thực Xiaomi để ngăn bước lấy serviceToken tiếp theo bị lỗi.
        if not self._ssecurity or not location:
            raise AuthenticationError(
                code="missing-auth-data",
                message="Missing ssecurity or location in auth response",
            )
        logger.debug(f"Authenticated, userId={self._user_id}")

        self._location = location

    def _get_service_token(self) -> None:
        """Step 3: Follow location URL to obtain serviceToken from cookies."""
        import time

        location = self._location
        # Xác nhận URL location tồn tại trước khi ký clientSign và gửi yêu cầu lấy cookie serviceToken từ Xiaomi.
        if not location:
            raise AuthenticationError(
                code="missing-location",
                message="No location URL from authentication step",
            )

        nonce = self._nonce
        if nonce is not None:
            nonce_str = str(nonce)
            sign_input = f"nonce={nonce_str}&{self._ssecurity}"
            client_sign = base64.b64encode(
                hashlib.sha1(sign_input.encode()).digest()
            ).decode()
            url = location + "&clientSign=" + urllib.parse.quote(client_sign)
        else:
            url = location

        headers = XIAOMI_HEADERS.SERVICE_LOGIN.value
        service_token = None
        for attempt in range(4):
            # Thử gửi yêu cầu lấy cookie serviceToken tối đa 4 lần và bắt RequestException để thử lại sau khi mạng ổn định.
            try:
                response = requests.get(url, headers=headers, allow_redirects=False, timeout=10)
                service_token = response.cookies.get("serviceToken")
                # Thử gọi lại URL location cho phép tự chuyển hướng khi lần gọi không redirect chưa trả về cookie serviceToken.
                if not service_token:
                    response = requests.get(url, headers=headers, timeout=10)
                    service_token = response.cookies.get("serviceToken")
                break
            except requests.RequestException as exc:
                logger.warning(f"Attempt {attempt+1} to fetch serviceToken failed: {exc}")
                time.sleep(1.0)

        # Kiểm tra cookie serviceToken đã lấy được sau các lần thử lại chưa và báo lỗi AuthenticationError nếu vẫn rỗng.
        if not service_token:
            raise AuthenticationError(
                code="no-service-token",
                message="serviceToken not found in response cookies",
            )
        self._service_token = service_token
        logger.debug("Got service token")


class XiaomiClient:
    """Client for making authenticated API requests to Xiaomi health servers."""

    # Khởi tạo HTTP client Xiaomi gắn với phiên đăng nhập và mã vùng máy chủ
    def __init__(self, session: XiaomiSession, region: str = "ru") -> None:
        self.session = session
        self.region = region

    def request(
        self,
        method: str,
        url: str,
        params: dict[str, str] | None = None,
        path_prefix: str = "",
        extra_query: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Make an encrypted API request.

        Args:
            method: HTTP method ("GET" or "POST").
            url: Full URL (e.g. "https://ru.hlth.io.mi.com/healthapp/...").
            params: Dict of plaintext parameters to encrypt.
            path_prefix: The pathPrefix for signing path computation.
            extra_query: Unencrypted params added alongside encrypted ones
                         (filterSignatureKeys like locale).
        """
        parsed = urllib.parse.urlparse(url)
        full_path = parsed.path
        signing_path = compute_signing_path(full_path, path_prefix)

        nonce_b64 = generate_nonce(self.session._time_diff)

        encrypted = mi_encrypt_params(
            method=method,
            signing_path=signing_path,
            params=params or {},
            nonce_b64=nonce_b64,
            ssecurity_b64=self.session.ssecurity,
        )

        if extra_query:
            encrypted = {**extra_query, **encrypted}

        cookies = self._build_cookies()
        headers = self._build_headers()

        if method.upper() == "GET":
            response = requests.get(url, params=encrypted, cookies=cookies, headers=headers, timeout=10)
        else:
            response = requests.post(url, data=encrypted, cookies=cookies, headers=headers, timeout=10)

        body = response.text
        decrypted = mi_decrypt_response(body, nonce_b64, self.session.ssecurity)
        return json.loads(decrypted)

    def get_config_info_by_category(
        self,
        category: str = "wearable,other_device,equipment",
        app_version: str = "9.8.348i",
    ) -> dict[str, Any]:
        """Fetch product config info by category (device catalog with BT keys, etc.)."""
        url = f"https://{self.region}.hlth.io.mi.com/app/v1/product/get_config_info_by_category"
        data = json.dumps(
            {
                "category": category,
                "app_platform": 0,
                "app_version": app_version,
                "last_modify_time": 0,
            },
            separators=(",", ":"),
        )
        return self.request(
            "GET", url,
            params={"data": data},
            path_prefix="",
            extra_query={"locale": "en_us"},
        )

    def get_source_list(self, page_size: int = 50, status: int = 1) -> dict[str, Any]:
        """Fetch bound device list (contains auth_key, mac, etc.).

        Status values:
            1 — bound wearable devices (with auth_key in detail)
            2 — active sources (phone, app, manual entry)

        Note: Device data lives on the base domain (hlth.io.mi.com),
        not on regional subdomains.
        """
        url = "https://hlth.io.mi.com/app/v1/source/get_source_list"
        data = json.dumps(
            {"page_size": page_size, "status": status},
            separators=(",", ":"),
        )
        return self.request(
            "POST", url,
            params={"data": data},
            path_prefix="",
        )

    # Tạo từ điển cookie xác thực gồm cUserId, serviceToken và locale cho request Xiaomi
    def _build_cookies(self) -> dict[str, str]:
        return {
            "cUserId": self.session.c_user_id,
            "serviceToken": self.session.service_token,
            "locale": "en_us",
        }

    # Tạo HTTP header cho client Xiaomi kèm User-Agent, nén gzip và thẻ vùng
    def _build_headers(self) -> dict[str, str]:
        return {
            "User-Agent": (
                "Android-12-9.8.348i-google-Pixel 4"
            ),
            "Accept-Encoding": "gzip",
            "region_tag": self.region,
        }
