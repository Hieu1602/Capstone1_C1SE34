#!/usr/bin/env python3
"""TỔNG QUAN FILE: Giao diện dòng lệnh (CLI) chính của công cụ huami-token.

Vai trò:
    Cung cấp điểm điều phối tương tác dòng lệnh giúp người dùng đăng nhập vào tài khoản
    Amazfit (Zepp) hoặc Xiaomi Mi Fitness để lấy khóa xác thực Bluetooth (`auth_key`) của
    vòng đeo tay/đồng hồ thông minh và tải dữ liệu hỗ trợ định vị GPS (AGPS).

Ai gọi / Nơi sử dụng:
    - `main.py` gọi trực tiếp `main()` khi chạy `python main.py ...`.
    - Điểm thực thi script `huami-token = "huami_token.cli:main"` được khai báo trong
      `pyproject.toml` khi cài đặt package.

Luồng dữ liệu / Cách hoạt động:
    Đọc tham số CLI bằng `argparse` (`-m/--method`, `-e/--email`, `-p/--password`,
    `-b/--bt_keys`, `-g/--gps`, `-n/--no_logout`) -> nếu thiếu mật khẩu thì nhắc nhập ẩn
    qua `getpass` -> rẽ nhánh theo phương thức `amazfit` (dùng `ZeppSession`/`ZeppClient`)
    hoặc `xiaomi` (dùng `XiaomiSession`/`XiaomiClient`) -> hiển thị MAC/Key hoặc tải GPS,
    sau đó đăng xuất (trừ khi bật `-n`) -> bắt `HuamiTokenError` và trả về mã thoát `0`/`1`.
"""

import argparse
import getpass
import sys
from pathlib import Path

from .errors import HuamiTokenError, LogoutError
from .helpers import build_gps_uihh
from .xiaomi import XiaomiClient, XiaomiSession
from .zepp import ZeppClient, ZeppSession


def main() -> int:
    """Phân tích tham số dòng lệnh, thực thi luồng đăng nhập Zepp/Xiaomi và trả về mã thoát."""
    # Khởi tạo bộ phân tích tham số dòng lệnh chuẩn argparse
    parser = argparse.ArgumentParser(
        description="Obtain Bluetooth Auth key from Amazfit (Zepp) or Xiaomi Mi Fitness."
    )
    parser.add_argument(
        "-m",
        "--method",
        choices=["amazfit", "xiaomi"],
        default="amazfit",
        required=True,
        help="Login method. Chose Amazfit for Zepp.",
    )
    parser.add_argument("-e", "--email", required=False, help="Account e-mail address")
    parser.add_argument("-p", "--password", required=False, help="Account Password")
    parser.add_argument(
        "-b",
        "--bt_keys",
        required=False,
        action="store_true",
        help="Get bluetooth tokens of paired devices",
    )
    parser.add_argument(
        "-g",
        "--gps",
        required=False,
        action="store_true",
        help="Download GPS files (AGPS_ALM, AGPSZIP, LLE, etc.)",
    )
    parser.add_argument(
        "-n",
        "--no_logout",
        required=False,
        action="store_true",
        help="Do not logout, keep active session and "
        "display app token and access token",
    )

    args = parser.parse_args()

    # Bọc luồng đăng nhập Zepp hoặc Xiaomi và trích xuất khóa thiết bị để bắt HuamiTokenError và trả về mã thoát 1.
    try:
        match args.method:
            case "amazfit":
                # Nhập mật khẩu ẩn trên terminal nếu người dùng không truyền cờ -p/--password
                if args.password is None:
                    args.password = getpass.getpass()
                # Bước 1: Tạo phiên Zepp và thực hiện quy trình đăng nhập 2 bước
                session = ZeppSession(username=args.email, password=args.password)
                session.login()
                client = ZeppClient(session)

                # Bước 2 (tùy chọn -b): Lấy danh sách thiết bị và in địa chỉ MAC + auth_key dạng hex
                if args.bt_keys:
                    devices = client.get_devices()
                    for i, device in enumerate(devices):
                        active = "Yes" if device.active else "No"
                        print(f"Device {i}:")
                        print(f"  MAC: {device.mac}, Active: {active}")
                        print(f"  Key: 0x{device.auth_key}")

                # Bước 3 (tùy chọn -g): Tải các gói AGPS vào thư mục hiện tại và đóng gói thành gps_uihh.bin
                if args.gps:
                    output_dir = Path.cwd()
                    client.download_gps_data(output_dir)
                    build_gps_uihh(base_folder=output_dir)

                # Kiểm tra cờ giữ phiên Zepp để in app_token và login_token ra màn hình thay vì tự động đăng xuất ngay.
                if args.no_logout:
                    print("\nNo logout!")
                    print(f"app_token={session.app_token}\nlogin_token={session.login_token}")
                else:
                    # Bọc thao tác gọi API đăng xuất Zepp để bắt lỗi LogoutError và thông báo mà không làm sập tiến trình CLI.
                    try:
                        session.logout()
                        print("\nLogged out.")
                    except LogoutError:
                        print("\nError logging out.")

            case "xiaomi":
                # Nhập mật khẩu ẩn nếu thiếu -p/--password
                if args.password is None:
                    args.password = getpass.getpass()
                # Bước 1: Đăng nhập tài khoản Xiaomi Mi Account (lấy ssecurity và serviceToken)
                xi_session = XiaomiSession(username=args.email, password=args.password)
                xi_session.login()

                # Bước 2 (tùy chọn -b): Gọi API sức khỏe đã mã hóa RC4 để lấy danh sách thiết bị đeo đã ghép đôi
                if args.bt_keys:
                    xi_client = XiaomiClient(xi_session)
                    result = xi_client.get_source_list()
                    sources = result.get("result", {}).get("list") or []
                    if not sources:
                        print("No bound devices found.")
                    for i, source in enumerate(sources):
                        name = source.get("name", "Unknown").strip()
                        detail = source.get("detail", {})
                        # Trường detail của API Xiaomi có thể trả về dạng chuỗi JSON thay vì object
                        if isinstance(detail, str):
                            import json
                            detail = json.loads(detail)
                        mac = detail.get("mac", source.get("mac", "??:??:??:??:??:??"))
                        auth_key = detail.get("auth_key", "")
                        print(f"Device {i}: {name}")
                        print(f"  MAC: {mac}")
                        if auth_key:
                            print(f"  Key: 0x{auth_key}")
                        else:
                            print("  Key: (not available)")

                # Kiểm tra cờ giữ phiên Xiaomi để xuất toàn bộ ssecurity, service_token và user_id phục vụ tái sử dụng token sau này.
                if args.no_logout:
                    print("\nNo logout!")
                    print(f"ssecurity={xi_session.ssecurity}")
                    print(f"service_token={xi_session.service_token}")
                    print(f"user_id={xi_session.user_id}")
                    print(f"c_user_id={xi_session.c_user_id}")
                else:
                    print("\nLogged in successfully.")
                    print(f"user_id={xi_session.user_id}")

    except HuamiTokenError as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1

    return 0


# Hỗ trợ chạy trực tiếp module bằng `python -m huami_token.cli`
if __name__ == "__main__":
    sys.exit(main())
