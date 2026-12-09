"""TỔNG QUAN FILE: Bộ kiểm thử đơn vị cho tầng mật mã Xiaomi (`huami_token/mi_crypto.py`).

Vai trò:
    Xác minh độ chính xác của thuật toán RC4-drop[1024], dẫn xuất khóa SHA-256, tạo nonce,
    cắt tiền tố đường dẫn ký `compute_signing_path`, mã hóa `mi_encrypt_params` và giải mã
    `mi_decrypt_params` / `mi_decrypt_response` bằng cách đối chiếu với traffic thật đã thu thập.

Ai gọi / Nơi sử dụng:
    - Chạy qua `pytest` trong chu trình CI/CD hoặc phát triển cục bộ.
    - Kiểm thử trực tiếp các hàm trong `huami_token/mi_crypto.py`.

Luồng dữ liệu / Cách hoạt động:
    Sử dụng cặp `SSECURITY` và `nonce` lấy từ gói tin thực tế của ứng dụng Mi Fitness:
    1. Giải mã body phản hồi và tham số request đã bắt được -> đối chiếu chuỗi JSON plaintext.
    2. Mã hóa lại plaintext bằng `mi_encrypt_params` -> kiểm tra `data` và `rc4_hash__` khớp
       chính xác từng byte với traffic bắt được.
    3. Kiểm tra quy tắc tách `pathPrefix` (`healthapp/`, `""`, `cgi-op/api/v1/miwear/`).
"""
from urllib.parse import unquote

from huami_token.mi_crypto import (
    compute_signing_path,
    generate_nonce,
    mi_decrypt_params,
    mi_decrypt_response,
    mi_encrypt_params,
)

# Khóa bí mật phiên mẫu (Base64) trích xuất từ một phiên bắt gói tin Mi Fitness thật
SSECURITY = "YrTdzxpoL2f5MVGlER9E8w=="


def test_decrypt_response() -> None:
    """Kiểm thử `mi_decrypt_response` giải mã đúng body RC4+Base64 từ phản hồi thật thành JSON hợp lệ."""
    # Giải mã URL-encoding trên nonce trước khi truyền vào bộ giải mã RC4-drop[1024]
    nonce = unquote("R42d%2B0k3e1wBv42r")
    body = "DPGjfdGeLhOcEauyRBJHKM845nz2j9E2TTStMnWkp4bRnqLLUVfXnpEn7jHaRzCqyjNaNaKWbETueJbGRFA="
    result = mi_decrypt_response(body, nonce, SSECURITY)
    assert result == '{"code":0,"message":"ok","result":{"datas":null,"last_id":-1}}'


def test_decrypt_params() -> None:
    """Kiểm thử `mi_decrypt_params` giải mã đúng cặp tham số `data` và `rc4_hash__` đã bắt được."""
    nonce = unquote("R42d%2B0k3e1wBv42r")
    decrypted = mi_decrypt_params(
        {
            "data": unquote(
                "DPGke9HZNgvUVOiwTAhDLMkvmyekkJg4Q3q%2BJHKOopbRnunFF1rKkotx9mWdG3Ckh"
                "TBfM7qsJxruJt6BUE5lyIr%2BqsjYUDgvkGZinSG8hS97q4Y6VMZso%2BA%3D"
            ),
            "rc4_hash__": unquote("QPhJ2ehekyhADdflTzZv3o7f0qeW0%2BRdOZSFjA%3D%3D"),
        },
        nonce,
        SSECURITY,
    )
    assert decrypted["data"] == (
        '{"did":"xiaomiwear_app","last_id":0,"limit":20,'
        '"module":"device_setting","update_time":0}'
    )


def test_encrypt_matches_captured_traffic() -> None:
    """Kiểm thử kết quả mã hóa của `mi_encrypt_params` khớp chính xác từng byte với traffic thật."""
    nonce = unquote("R42d%2B0k3e1wBv42r")

    # Lưu ý đường dẫn ký đã được cắt bỏ tiền tố "healthapp/" theo quy tắc của SettingItemService
    result = mi_encrypt_params(
        "POST",
        "/setting/get_user_device_settings",
        {
            "data": (
                '{"did":"xiaomiwear_app","last_id":0,"limit":20,'
                '"module":"device_setting","update_time":0}'
            )
        },
        nonce,
        SSECURITY,
    )

    captured_data = unquote(
        "DPGke9HZNgvUVOiwTAhDLMkvmyekkJg4Q3q%2BJHKOopbRnunFF1rKkotx9mWdG3Ckh"
        "TBfM7qsJxruJt6BUE5lyIr%2BqsjYUDgvkGZinSG8hS97q4Y6VMZso%2BA%3D"
    )
    captured_rc4_hash = unquote("QPhJ2ehekyhADdflTzZv3o7f0qeW0%2BRdOZSFjA%3D%3D")

    assert result["data"] == captured_data
    assert result["rc4_hash__"] == captured_rc4_hash


def test_encrypt_decrypt_roundtrip() -> None:
    """Kiểm thử vòng lặp mã hóa rồi giải mã lại với `generate_nonce()` ngẫu nhiên trả về đúng dữ liệu gốc."""
    nonce = generate_nonce()
    plaintext = {"data": '{"test":"value","num":42}'}

    encrypted = mi_encrypt_params("POST", "/setting/get_x", plaintext, nonce, SSECURITY)

    # Tách signature và _nonce ra trước khi đưa vào mi_decrypt_params (chỉ giữ tham số đã mã hóa RC4)
    enc_only = {k: v for k, v in encrypted.items() if k not in ("signature", "_nonce")}
    decrypted = mi_decrypt_params(enc_only, nonce, SSECURITY)

    assert decrypted["data"] == plaintext["data"]


def test_compute_signing_path() -> None:
    """Kiểm thử `compute_signing_path` tách đúng `pathPrefix` theo từng nhóm API Xiaomi."""
    assert (
        compute_signing_path("/healthapp/setting/get_user_device_settings", "healthapp/")
        == "/setting/get_user_device_settings"
    )
    assert (
        compute_signing_path("/healthapp/privacy/get_privacy_change", "healthapp/")
        == "/privacy/get_privacy_change"
    )
    assert (
        compute_signing_path("/app/v1/source/get_source_list", "")
        == "/app/v1/source/get_source_list"
    )
    assert (
        compute_signing_path("/cgi-op/api/v1/miwear/sports/list", "cgi-op/api/v1/miwear/")
        == "/sports/list"
    )


def test_signing_path_with_captured_get_source_list() -> None:
    """Kiểm thử quy tắc `pathPrefix=''` giữ nguyên đường dẫn đầy đủ `/app/v1/source/get_source_list` khớp traffic thật."""
    nonce = unquote("WJLZldGzqgEBv42r")

    # Giải mã tham số bắt được từ gói tin POST /app/v1/source/get_source_list
    decrypted = mi_decrypt_params(
        {
            "data": unquote("13wc21mXVNlEBm1V6377FO82qjYB0rMbnvH/"),
            "rc4_hash__": unquote("iEb0n3F4yHV8uK5wr8PlxmaMwhKqVO+++pa8Sg=="),
        },
        nonce,
        SSECURITY,
    )

    # Mã hóa lại với cùng nonce và pathPrefix="" rồi đối chiếu từng byte với dữ liệu đã bắt
    signing_path = compute_signing_path("/app/v1/source/get_source_list", "")
    data_only = {k: v for k, v in decrypted.items() if k != "rc4_hash__"}
    result = mi_encrypt_params("POST", signing_path, data_only, nonce, SSECURITY)

    captured_data = unquote("13wc21mXVNlEBm1V6377FO82qjYB0rMbnvH/")
    captured_rc4_hash = unquote("iEb0n3F4yHV8uK5wr8PlxmaMwhKqVO+++pa8Sg==")

    assert result["data"] == captured_data
    assert result["rc4_hash__"] == captured_rc4_hash
