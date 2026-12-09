"""TỔNG QUAN FILE: Tầng mật mã mã hóa, ký và giải mã API Xiaomi Mi Fitness (`hlth.io.mi.com`).

Vai trò:
    Cài đặt đầy đủ lược đồ bảo mật giao tiếp tầng ứng dụng của Xiaomi Mi Fitness gồm:
    - Bộ mã hóa dòng RC4-drop[1024] (bỏ 1024 byte đầu của keystream để chống lộ khóa).
    - Dẫn xuất khóa phiên theo từng request: `SHA256(base64Decode(ssecurity) || base64Decode(nonce))`.
    - Ký xác thực toàn vẹn thông điệp bằng SHA-1 (chế độ mã hóa `i42.c`) và HMAC-SHA256
      (chế độ chỉ ký `i42.d`).
    - Chuẩn hóa đường dẫn ký `compute_signing_path` khớp với logic `CloudInterceptor.subpath()`.

Ai gọi / Nơi sử dụng:
    - `huami_token/xiaomi.py` (`XiaomiClient.request`) gọi `compute_signing_path`,
      `generate_nonce`, `mi_encrypt_params` và `mi_decrypt_response` cho mọi API Xiaomi.
    - `tests/test_mi_crypto.py` đối chiếu từng byte mã hóa/giải mã với lưu lượng mạng thực tế.

Luồng dữ liệu / Cách hoạt động:
    - Hai chế độ request:
      1. Mã hóa (`i42.c`): Tính `rc4_hash__` bằng SHA-1 trên tham số gốc -> chèn `rc4_hash__`
         -> mã hóa RC4-drop[1024] + Base64 từng tham số theo thứ tự khóa -> tính `signature` SHA-1
         trên tham số đã mã hóa -> gửi kèm `_nonce`.
      2. Chỉ ký (`i42.d`): Giữ nguyên tham số dạng rõ -> ký HMAC-SHA256 chuỗi `path&rc4_key&nonce&params`.
    - Quy tắc cắt tiền tố đường dẫn (`pathPrefix` từ annotation `@Secret` của app Xiaomi):
      * `""`: `DeviceApiService`, `GlobalConfigService`
      * `"healthapp/"`: `SettingItemService`, `PrivacyService`, `RegionService`
      * `"app/v1/"`: `ScaleService`
      * `"cgi-op/api/v1/miwear/"`: `SportsRecordApiService`, `BannerService`, `HabitService`
"""

from __future__ import annotations

import base64
import hashlib
import hmac as hmac_mod
import secrets
import struct
import time


class RC4:
    """Bộ mã hóa dòng đối xứng RC4 (Rivest Cipher 4) tự cài đặt bằng Python thuần."""

    def __init__(self, key: bytes) -> None:
        """Giai đoạn KSA (Key-Scheduling Algorithm): xáo trộn mảng hoán vị S-box 256 byte từ `key`."""
        # Khởi tạo mảng S tăng dần từ 0 đến 255
        self.S = list(range(256))
        j = 0
        # Hoán vị các phần tử trong S dựa trên từng byte lặp lại của khóa đầu vào
        for i in range(256):
            j = (j + self.S[i] + key[i % len(key)]) & 0xFF
            self.S[i], self.S[j] = self.S[j], self.S[i]
        # Hai con trỏ trạng thái dùng cho giai đoạn sinh luồng khóa (PRGA)
        self.i = 0
        self.j = 0

    def crypt(self, data: bytes) -> bytes:
        """Giai đoạn PRGA: sinh từng byte luồng khóa và XOR với `data` (dùng chung cho mã hóa & giải mã)."""
        out = bytearray(len(data))
        for idx, b in enumerate(data):
            self.i = (self.i + 1) & 0xFF
            self.j = (self.j + self.S[self.i]) & 0xFF
            # Hoán đổi S[i] và S[j] trước khi chọn byte khóa từ tổng (S[i] + S[j]) mod 256
            self.S[self.i], self.S[self.j] = self.S[self.j], self.S[self.i]
            out[idx] = b ^ self.S[(self.S[self.i] + self.S[self.j]) & 0xFF]
        return bytes(out)


def _make_rc4(key_b64: str) -> RC4:
    """Tạo bộ mã hóa RC4-drop[1024] từ khóa Base64 bằng cách vứt bỏ 1024 byte keystream đầu tiên."""
    key_bytes = base64.b64decode(key_b64)
    rc4 = RC4(key_bytes)
    # RC4 chuẩn có điểm yếu thống kê ở những byte đầu, nên giao thức Xiaomi bỏ qua 1024 byte đầu
    rc4.crypt(b"\x00" * 1024)
    return rc4


def derive_rc4_key(ssecurity_b64: str, nonce_b64: str) -> str:
    """Dẫn xuất khóa RC4 dùng một lần cho mỗi request: `base64(SHA256(ssecurity_bytes || nonce_bytes))`."""
    # Nối byte thô của bí mật phiên (ssecurity) với nonce của request hiện tại rồi băm SHA-256
    combined = base64.b64decode(ssecurity_b64) + base64.b64decode(nonce_b64)
    return base64.b64encode(hashlib.sha256(combined).digest()).decode()


def generate_nonce(time_diff_ms: int = 0) -> str:
    """Tạo chuỗi nonce 12 byte Base64 gồm 8 byte ngẫu nhiên và 4 byte timestamp theo phút."""
    # 8 byte ngẫu nhiên chống trùng lặp nonce giữa các request trong cùng một phút
    random_part = secrets.token_bytes(8)
    # 4 byte số nguyên 32-bit có dấu big-endian (>i) biểu diễn số phút kể từ Unix epoch (có bù lệch đồng hồ)
    time_minutes = int((int(time.time() * 1000) + time_diff_ms) / 60000)
    time_part = struct.pack(">i", time_minutes)
    return base64.b64encode(random_part + time_part).decode()


def compute_signing_path(full_path: str, path_prefix: str = "") -> str:
    """Loại bỏ `pathPrefix` khỏi đường dẫn URL đầy đủ để khớp hàm `CloudInterceptor.subpath()`.

    Nếu `pathPrefix` rỗng: cắt từ dấu `/` đầu tiên (trả về nguyên vẹn nếu đường dẫn đã bắt đầu bằng `/`).
    Nếu tìm thấy `pathPrefix` trong `full_path`: bỏ tiền tố này và thêm `/` ở đầu nếu cần.
    """
    if not path_prefix:
        idx = full_path.find("/")
        return full_path[idx:] if idx >= 0 else full_path

    idx = full_path.find(path_prefix)
    if idx < 0:
        return full_path

    # Lấy phần đường dẫn phía sau path_prefix và đảm bảo luôn bắt đầu bằng dấu "/"
    result = full_path[idx + len(path_prefix) :]
    if not result.startswith("/"):
        result = "/" + result
    return result


def _sha1_sign(method: str, url_path: str, params: dict[str, str], rc4_key_b64: str) -> str:
    """Tạo chữ ký SHA-1 theo công thức `base64(SHA1("METHOD&path&k1=v1&k2=v2&rc4_key"))`."""
    parts: list[str] = []
    if method:
        parts.append(method.upper())
    if url_path:
        parts.append(url_path)
    # Các cặp tham số bắt buộc phải sắp xếp theo khóa tăng dần để khớp với phía máy chủ Xiaomi
    if params:
        for k in sorted(params.keys()):
            parts.append(f"{k}={params[k]}")
    # Luôn nối khóa RC4 (dạng chuỗi Base64) ở cuối cùng trước khi băm SHA-1
    parts.append(rc4_key_b64)

    signing_string = "&".join(parts)
    digest = hashlib.sha1(signing_string.encode("utf-8")).digest()
    return base64.b64encode(digest).decode()


def _hmac_sign(message: str, rc4_key_b64: str) -> str:
    """Tính chữ ký `HMAC-SHA256(rc4_key_bytes, message_bytes)` và trả về chuỗi Base64."""
    key_bytes = base64.b64decode(rc4_key_b64)
    sig = hmac_mod.new(key_bytes, message.encode(), hashlib.sha256).digest()
    return base64.b64encode(sig).decode()


def mi_encrypt_params(
    method: str,
    signing_path: str,
    params: dict[str, str],
    nonce_b64: str,
    ssecurity_b64: str,
) -> dict[str, str]:
    """Mã hóa toàn bộ tham số request theo chế độ bảo mật `i42.c` (RC4-drop[1024] + SHA-1).

    Args:
        method: Phương thức HTTP (`"GET"` hoặc `"POST"`).
        signing_path: Đường dẫn URL sau khi cắt `pathPrefix` qua `compute_signing_path`.
        params: Dict tham số dạng rõ cần mã hóa (ví dụ `{"data": '{"key":"val"}'}`).
        nonce_b64: Nonce của request dạng Base64.
        ssecurity_b64: Khóa bí mật phiên `ssecurity` dạng Base64 thu được khi đăng nhập.

    Returns:
        Dict chứa các tham số đã mã hóa Base64 cùng `signature` và `_nonce`.
    """
    # Bước 1: Dẫn xuất khóa RC4 riêng cho cặp (ssecurity, nonce) này
    rc4_key_b64 = derive_rc4_key(ssecurity_b64, nonce_b64)

    # Bước 2: Ký SHA-1 lên các tham số plaintext đã sắp xếp để tạo trường kiểm tra toàn vẹn rc4_hash__
    plaintext_sorted = dict(sorted(params.items()))
    rc4_hash = _sha1_sign(method, signing_path, plaintext_sorted, rc4_key_b64)

    # Bước 3: Chèn rc4_hash__ vào danh sách tham số và sắp xếp lại khóa để đồng bộ thứ tự mã hóa
    plaintext_sorted["rc4_hash__"] = rc4_hash
    plaintext_sorted = dict(sorted(plaintext_sorted.items()))

    # Bước 4: Dùng MỘT stream RC4-drop[1024] duy nhất mã hóa tuần tự từng giá trị theo khóa tăng dần
    rc4 = _make_rc4(rc4_key_b64)
    encrypted_sorted: dict[str, str] = {}
    for k in sorted(plaintext_sorted.keys()):
        encrypted_bytes = rc4.crypt(plaintext_sorted[k].encode("utf-8"))
        encrypted_sorted[k] = base64.b64encode(encrypted_bytes).decode()

    # Bước 5: Tính chữ ký SHA-1 thứ hai lên tập tham số ĐÃ mã hóa
    signature = _sha1_sign(method, signing_path, encrypted_sorted, rc4_key_b64)

    # Bước 6: Đóng gói kết quả kèm signature và _nonce gửi lên server
    output = dict(encrypted_sorted)
    output["signature"] = signature
    output["_nonce"] = nonce_b64
    return output


def mi_sign_params(
    signing_path: str,
    params: dict[str, str],
    nonce_b64: str,
    ssecurity_b64: str,
) -> dict[str, str]:
    """Ký xác thực tham số không mã hóa nội dung theo chế độ `i42.d` (HMAC-SHA256).

    Chuỗi đầu vào để ký có dạng: `path&rc4_key&nonce&k1=v1&k2=v2`.
    """
    rc4_key_b64 = derive_rc4_key(ssecurity_b64, nonce_b64)

    # Ghép tiền tố đường dẫn, khóa RC4 và nonce vào chuỗi cần ký
    parts: list[str] = []
    if signing_path:
        parts.append(signing_path)
    parts.append(rc4_key_b64)
    parts.append(nonce_b64)

    # Nếu không có tham số nào thì giao thức Xiaomi mặc định chèn "data=" vào chuỗi ký
    sorted_params = dict(sorted(params.items())) if params else {}
    if sorted_params:
        for k, v in sorted_params.items():
            parts.append(f"{k}={v}")
    else:
        parts.append("data=")

    message = "&".join(parts)
    signature = _hmac_sign(message, rc4_key_b64)

    # Giữ nguyên tham số dạng rõ, chỉ bổ sung chữ ký và _nonce
    output: dict[str, str] = {"signature": signature, "_nonce": nonce_b64}
    if params:
        output.update(params)
    return output


def mi_decrypt_response(body_b64: str, nonce_b64: str, ssecurity_b64: str) -> str:
    """Giải mã phần thân (body) phản hồi từ máy chủ Xiaomi được mã hóa RC4-drop[1024] + Base64."""
    # Server dùng lại đúng nonce và ssecurity của request để mã hóa phản hồi trả về
    rc4_key_b64 = derive_rc4_key(ssecurity_b64, nonce_b64)
    rc4 = _make_rc4(rc4_key_b64)
    return rc4.crypt(base64.b64decode(body_b64)).decode("utf-8")


def mi_decrypt_params(
    encrypted_params: dict[str, str], nonce_b64: str, ssecurity_b64: str
) -> dict[str, str]:
    """Giải mã từ điển tham số request đã mã hóa RC4-drop[1024] (phục vụ kiểm tra và đối chiếu traffic)."""
    rc4_key_b64 = derive_rc4_key(ssecurity_b64, nonce_b64)
    rc4 = _make_rc4(rc4_key_b64)
    result: dict[str, str] = {}
    # Bắt buộc duyệt theo khóa đã sắp xếp giống lúc mã hóa để khớp vị trí trong luồng khóa RC4
    for k in sorted(encrypted_params.keys()):
        # Bỏ qua signature và _nonce vì hai trường này không đi qua luồng mã hóa RC4
        if k in ("signature", "_nonce"):
            continue
        pt = rc4.crypt(base64.b64decode(encrypted_params[k]))
        result[k] = pt.decode("utf-8")
    return result
