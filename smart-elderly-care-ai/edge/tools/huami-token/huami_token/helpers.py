"""TỔNG QUAN FILE: Các hàm tiện ích mã hóa AES-CBC cho Zepp và đóng gói dữ liệu AGPS định dạng UIHH.

Vai trò:
    Cung cấp các thao tác nhị phân và mật mã dùng chung trong luồng Zepp:
    1. Chuyển đổi số nguyên 32-bit sang chuỗi 4 byte little-endian (`encode_uint32`).
    2. Mã hóa và giải mã payload đăng nhập Zepp bằng AES-128-CBC + đệm PKCS#7.
    3. Đóng gói các gói quỹ đạo vệ tinh AGPS/LLE tải về thành tệp nhị phân `gps_uihh.bin`.

Ai gọi / Nơi sử dụng:
    - `huami_token/zepp.py` gọi `zepp_encrypt_payload` để mã hóa form trước khi gửi tới `URLS.ZEPP_TOKENS`.
    - `huami_token/cli.py` gọi `build_gps_uihh` khi người dùng bật cờ `-g/--gps`.
    - `tests/test_encrypt.py` kiểm thử chéo `zepp_encrypt_payload` và `zepp_decrypt_payload`
      với dữ liệu mạng thực tế đã thu thập.

Luồng dữ liệu / Cách hoạt động:
    - Luồng AES: `bytes` gốc -> đệm PKCS#7 đủ bội số 16 byte -> AES-CBC (`KEY`, `IV`) -> ciphertext.
    - Luồng UIHH: đọc 7 tệp nhị phân từ `*cep_7days.zip` và `*lle_1week.zip` -> gắn header từng tệp
      (cờ phiên bản, mã loại vệ tinh, kích thước, mã kiểm tra CRC32) -> gắn header tổng `UIHH` -> ghi đĩa.
"""

import zipfile
import zlib
from pathlib import Path

from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad
from loguru import logger


def encode_uint32(value: int) -> bytes:
    """Chuyển số nguyên không dấu 32-bit thành chuỗi 4 byte theo thứ tự little-endian (byte thấp đứng trước)."""
    # Tách lần lượt từng byte từ thấp đến cao (bits 0..7, 8..15, 16..23, 24..31)
    return (
        bytes([value & 0xFF])
        + bytes([(value >> 8) & 0xFF])
        + bytes([(value >> 16) & 0xFF])
        + bytes([(value >> 24) & 0xFF])
    )


def zepp_encrypt_payload(data: bytes, key: bytes, iv: bytes) -> bytes:
    """Mã hóa payload byte bằng thuật toán AES-128-CBC kèm đệm chuẩn PKCS#7 theo giao thức Zepp."""
    # Khởi tạo bộ mã hóa AES chế độ CBC với khóa 16 byte và vector khởi tạo IV 16 byte
    cipher = AES.new(key, AES.MODE_CBC, iv=iv)
    # Đệm dữ liệu đầu vào sao cho độ dài chia hết cho block size (16 byte) rồi mới mã hóa
    encrypted = cipher.encrypt(pad(data, AES.block_size))
    return encrypted


def zepp_decrypt_payload(encrypted: bytes, key: bytes, iv: bytes) -> bytes:
    """Giải mã dữ liệu AES-128-CBC của Zepp và loại bỏ phần đệm PKCS#7 để khôi phục dữ liệu gốc."""
    # Dùng cùng cặp khóa/IV để giải mã từng khối 16 byte, sau đó gỡ phần đệm PKCS#7 ở cuối
    cipher = AES.new(key, AES.MODE_CBC, iv=iv)
    decrypted = unpad(cipher.decrypt(encrypted), AES.block_size)
    return decrypted


def build_gps_uihh(base_folder: Path) -> None:
    """Đóng gói 7 tệp dữ liệu vệ tinh AGPS/LLE từ hai file nén thành một tệp nhị phân `gps_uihh.bin`."""
    logger.info("Preparing gps uihh file...")
    # Bảng ánh xạ tên tệp trong file nén -> mã định danh loại dữ liệu vệ tinh trong định dạng UIHH
    d = {
        "gps_alm.bin": 0x05,  # Lịch thiên văn (Almanac) GPS từ gói CEP
        "gln_alm.bin": 0x0F,  # Lịch thiên văn GLONASS từ gói CEP
        "lle_bds.lle": 0x86,  # Dữ liệu quỹ đạo dự báo (LLE) hệ BeiDou
        "lle_gps.lle": 0x87,  # Dữ liệu LLE hệ GPS
        "lle_glo.lle": 0x88,  # Dữ liệu LLE hệ GLONASS
        "lle_gal.lle": 0x89,  # Dữ liệu LLE hệ Galileo
        "lle_qzss.lle": 0x8A,  # Dữ liệu LLE hệ QZSS
    }

    # Tìm hai gói nén AGPS vừa tải về trong thư mục đích
    cep_7days = next(base_folder.glob("*cep_7days.zip"))
    lle_1week = next(base_folder.glob("*lle_1week.zip"))

    with (
        zipfile.ZipFile(cep_7days, "r") as cep_archive,
        zipfile.ZipFile(lle_1week, "r") as lle_archive,
        open("gps_uihh.bin", "wb") as uihh_file,
    ):
        content = bytes()

        for key, value in d.items():
            # Mã >= 0x86 là các tệp LLE nằm trong lle_1week.zip; mã nhỏ hơn lấy từ cep_7days.zip
            if value >= 0x86:
                file_content = lle_archive.read(key)
            else:
                file_content = cep_archive.read(key)

            # Header riêng của từng tệp con: [1 byte version=1] + [1 byte mã loại] + [4 byte độ dài] + [4 byte CRC32]
            file_header = (
                bytes([1])
                + bytes([value])
                + encode_uint32(len(file_content))
                + encode_uint32(zlib.crc32(file_content) & 0xFFFFFFFF)
            )
            content += file_header + file_content

        # Header tổng của file nhị phân UIHH:
        # Magic "UIHH" (4B) + cờ phiên bản cố định (8B) + CRC32 toàn phần content (4B)
        # + đệm 6 byte 0x00 + độ dài phần content (4B) + đệm 6 byte 0x00
        header = (
            b"UIHH"
            + bytes([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01])
            + encode_uint32(zlib.crc32(content) & 0xFFFFFFFF)
            + bytes([0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
            + encode_uint32(len(content))
            + bytes([0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
        )

        # Ghép header tổng vào đầu khối dữ liệu rồi ghi toàn bộ xuống tệp gps_uihh.bin
        content = header + content
        uihh_file.write(content)
