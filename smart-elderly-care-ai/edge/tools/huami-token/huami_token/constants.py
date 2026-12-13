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

"""TỔNG QUAN FILE: Tập hợp các hằng số giao thức HTTP, URL, header và khóa mã hóa cho Zepp và Xiaomi.

Vai trò:
    Lưu trữ tập trung toàn bộ cấu hình giao thức mạng giả lập ứng dụng di động Zepp (Amazfit)
    và cổng xác thực tài khoản Xiaomi Mi Account.

Ai gọi / Nơi sử dụng:
    - `huami_token/zepp.py` sử dụng `ZEPP_ENCRYPTION_PARAMS`, `URLS`, `PAYLOADS`, `HEADERS`, `URL_PARAMS`.
    - `huami_token/xiaomi.py` sử dụng `XIAOMI_URLS`, `XIAOMI_HEADERS`.

Luồng dữ liệu / Cách hoạt động:
    Các module khác đọc trực tiếp giá trị `.value` từ từng Enum, sao chép bản mẫu dict
    (`.copy()`) rồi điền các thông tin động theo phiên như `emailOrPhone`, `password`,
    `code`, `userid`, `apptoken` hoặc `x-request-id` trước khi gửi HTTP request.
"""

from enum import Enum


class ZEPP_ENCRYPTION_PARAMS(bytes, Enum):
    """Cặp khóa và vector khởi tạo cố định cho thuật toán AES-128-CBC của giao thức đăng nhập Zepp."""

    # Khóa AES 16 byte (128-bit) trích xuất từ ứng dụng Zepp để mã hóa payload đăng nhập
    KEY = b"xeNtBVqzDc6tuNTh"
    # Vector khởi tạo (IV) 16 byte cố định đi kèm khóa KEY khi mã hóa AES-CBC
    IV = b"MAAAYAAAAAAAAABg"


class MAGIC(str, Enum):
    """Các hằng số định danh kênh kết nối đặc trưng của ứng dụng Zepp."""

    # Mã kênh (channel) mặc định của bản dựng ứng dụng Zepp trên Android
    ZEPP_CHANNEL = "a100900101016"


class URLS(str, Enum):
    """Danh sách endpoint API của máy chủ Zepp (đăng nhập, đăng xuất, lấy thiết bị và tải AGPS)."""

    # Endpoint bước 1: nhận payload mã hóa AES-CBC và trả về chuyển hướng 303 chứa access/refresh token
    ZEPP_TOKENS = "https://api-user-us2.zepp.com/v2/registrations/tokens"
    # Endpoint bước 2: đổi access token lấy cặp login_token, app_token và user_id
    ZEPP_LOGIN = "https://api-mifit-us2.zepp.com/v2/client/login"
    # Endpoint đăng xuất phiên hiện tại bằng login_token
    ZEPP_LOGOUT = "https://api-mifit-us2.zepp.com/v1/client/logout"
    # Endpoint lấy danh sách thiết bị đeo đã ghép đôi (chứa auth_key); cần format {user_id}
    ZEPP_DEVICES = "https://api-mifit.zepp.com/users/{user_id}/devices"
    # Endpoint lấy URL tải gói dữ liệu vệ tinh AGPS/EPO/LLE; cần format {file_type}
    ZEPP_GPS = "https://api-mifit-us2.zepp.com/apps/com.xiaomi.hm.health/fileTypes/{file_type}/files"


class PAYLOADS(dict, Enum):  # type: ignore[misc]
    """Mẫu dữ liệu form (payload) mặc định cho hai bước xác thực tài khoản Zepp."""

    # Payload bước 1 (sẽ được URL-encode và mã hóa AES-CBC trước khi POST lên ZEPP_TOKENS)
    ZEPP_TOKENS = {
        "emailOrPhone": None,  # Email hoặc số điện thoại đăng nhập (điền lúc chạy)
        "state": "REDIRECTION",
        "client_id": "HuaMi",
        "password": None,  # Mật khẩu tài khoản Zepp (điền lúc chạy)
        "redirect_uri": "https://s3-us-west-2.amazonaws.com/hm-registration/successsignin.html",
        "region": "us-west-2",
        "token": ["access", "refresh"],  # Yêu cầu server cấp cả access token và refresh token
        "country_code": "US",
    }
    # Payload bước 2 gửi dạng form thường tới ZEPP_LOGIN để đổi code lấy app_token
    ZEPP_LOGIN = {
        "code": None,  # Gán bằng access_token thu được ở bước 1
        "device_id": None,  # UUID v4 ngẫu nhiên đại diện cho thiết bị di động giả lập
        "device_model": "android_phone",
        "app_version": "9.12.5",
        # Danh sách tên miền dịch vụ Zepp cần cấp quyền truy cập
        "dn": "api-mifit.zepp.com,api-user.zepp.com,api-mifit.zepp.com,api-watch.zepp.com,app-analytics.zepp.com,auth.zepp.com,api-analytics.zepp.com",
        "third_name": "huami",
        "source": "com.huami.watch.hmwatchmanager:9.12.5:151689",
        "app_name": "com.huami.midong",
        "country_code": "US",
        "grant_type": "access_token",
        "allow_registration": "false",
        "lang": "en",
        "countryState": "US-NY",
    }


class HEADERS(dict, Enum):  # type: ignore[misc]
    """Tập HTTP header giả lập ứng dụng Zepp Android và trình duyệt web cho từng API Zepp."""

    # Header bước 1: cờ x-hm-ekv=1 báo hiệu cho máy chủ biết body đã được mã hóa AES-CBC
    ZEPP_TOKENS = {
        "app_name": "com.huami.midong",
        "appname": "com.huami.midong",
        "cv": "151689_9.12.5",  # Mã phiên bản kết hợp build và version name của Zepp
        "v": "2.0",
        "appplatform": "android_phone",
        "vb": "202509151347",
        "vn": "9.12.5",
        "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
        "x-hm-ekv": "1",
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "accept-encoding": "gzip",
    }

    # Header bước 2: giả lập luồng đăng nhập OAuth từ cổng web user.zepp.com
    ZEPP_LOGIN = {
        "app_name": "com.huami.webapp",
        "appname": "com.huami.webapp",
        "origin": "https://user.zepp.com",
        "referer": "https://user.zepp.com/",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "accept": "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.5",
    }

    # Header khi gọi API lấy danh sách thiết bị (bắt buộc điền x-request-id và apptoken)
    ZEPP_DEVICES = {
        "hm-privacy-diagnostics": "false",
        "country": "US",
        "appplatform": "android_phone",
        "hm-privacy-ceip": "true",
        "x-request-id": None,  # UUID định danh mỗi lần gọi API
        "timezone": "Europe/London",
        "channel": MAGIC.ZEPP_CHANNEL.value,
        "vb": "202509151347",
        "cv": "151689_9.12.5",
        "appname": "com.huami.midong",
        "v": "2.0",
        "vn": "9.12.5",
        "apptoken": None,  # Token phiên ứng dụng nhận được sau bước ZEPP_LOGIN
        "lang": "en_US",
        "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
        "accept-encoding": "gzip",
    }

    # Header dành cho API truy vấn dữ liệu GPS (tương tự ZEPP_DEVICES nhưng tắt ceip)
    ZEPP_GPS = {
        "hm-privacy-diagnostics": "false",
        "country": "US",
        "appplatform": "android_phone",
        "hm-privacy-ceip": "false",
        "x-request-id": None,
        "timezone": "Europe/London",
        "channel": MAGIC.ZEPP_CHANNEL.value,
        "vb": "202509151347",
        "cv": "151689_9.12.5",
        "appname": "com.huami.midong",
        "v": "2.0",
        "vn": "9.12.5",
        "apptoken": None,
        "lang": "en_US",
        "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
        "accept-encoding": "gzip",
    }

    # Header gửi kèm yêu cầu đăng xuất phiên Zepp
    ZEPP_LOGOUT = {
        "app_name": "com.huami.midong",
        "hm-privacy-ceip": "false",
        "accept-language": "en-US",
        "appname": "com.huami.midong",
        "cv": "151689_9.12.5",
        "v": "2.0",
        "appplatform": "android_phone",
        "vb": "202509151347",
        "vn": "9.12.5",
        "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    }


class XIAOMI_URLS(str, Enum):
    """Các endpoint đăng nhập chính thức của máy chủ Xiaomi Mi Account."""

    # Bước 1: lấy tham số ký phiên (_sign, qs, callback) trước khi gửi mật khẩu
    SERVICE_LOGIN = "https://account.xiaomi.com/pass/serviceLogin"
    # Bước 2: gửi tài khoản và mật khẩu băm MD5 để nhận ssecurity, nonce và location
    SERVICE_LOGIN_AUTH2 = "https://account.xiaomi.com/pass/serviceLoginAuth2"


class XIAOMI_HEADERS(dict, Enum):  # type: ignore[misc]
    """HTTP header giả lập WebView trên Android khi tương tác với cổng đăng nhập Xiaomi."""

    # Header cho yêu cầu GET serviceLogin và GET location lấy serviceToken
    SERVICE_LOGIN = {
        "User-Agent": (
            "Mozilla/5.0 (Linux; Android 12; Pixel 4 Build/SP1A.210812.016.C1;"
            " wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0"
            " Chrome/131.0.6778.200 Mobile Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
    }

    # Header cho yêu cầu POST form đăng nhập serviceLoginAuth2
    SERVICE_LOGIN_AUTH2 = {
        "User-Agent": (
            "Mozilla/5.0 (Linux; Android 12; Pixel 4 Build/SP1A.210812.016.C1;"
            " wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0"
            " Chrome/131.0.6778.200 Mobile Safari/537.36"
        ),
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
    }


class URL_PARAMS(dict, Enum):  # type: ignore[misc]
    """Mẫu query parameter gắn trên URL cho các yêu cầu GET thiết bị và GPS của Zepp."""

    # Query params cho API lấy danh sách thiết bị (các khóa None sẽ được điền lúc chạy)
    ZEPP_DEVICES = {
        "r": None,  # Tham số UUID ngẫu nhiên; app Zepp thực tế truyền lặp lại 2 lần trong query
        "enableMultiDeviceOnMultiType": ["true", "true"],  # Cho phép nhiều thiết bị cùng loại
        "userid": None,
        "appid": None,  # Chuỗi số ngẫu nhiên 64-bit giả lập ID phiên ứng dụng
        "channel": MAGIC.ZEPP_CHANNEL.value,
        "country": "US",
        "cv": "151689_9.12.5",
        "device": "android_32",
        "device_type": "android_phone",
        "enableMultiDevice": "true",
        "lang": "en_US",
        "timezone": "Europe/London",
        "v": "2.0",
    }

    # Query params cho API lấy danh sách đường dẫn tải tệp AGPS/LLE/EPO/LTO
    ZEPP_GPS = {
        "r": None,  # Tham số UUID ngẫu nhiên (cũng được lặp lại 2 lần giống app gốc)
        "userid": None,
        "appid": None,
        "channel": MAGIC.ZEPP_CHANNEL.value,
        "country": "US",
        "cv": "151689_9.12.5",
        "device": "android_32",
        "device_type": "android_phone",
        "lang": "en_US",
        "timezone": "Europe/Berlin",
        "v": "2.0",
    }
