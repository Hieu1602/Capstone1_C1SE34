#!/usr/bin/env python3
"""TỔNG QUAN FILE: Điểm khởi chạy dòng lệnh (entry point) trực tiếp của huami-token.

Vai trò:
    Cho phép người dùng chạy công cụ trực tiếp bằng lệnh `python main.py ...` tại thư mục
    `edge/tools/huami-token` mà không cần cài đặt package `huami_token` vào môi trường Python.

Ai gọi / Nơi sử dụng:
    - Người dùng hoặc script gọi trực tiếp qua Python interpreter (`python main.py -m ...`).
    - Chuyển tiếp toàn bộ quyền điều khiển sang hàm `huami_token.cli.main()`.

Luồng dữ liệu / Cách hoạt động:
    Import hàm `main` từ `huami_token.cli` -> gọi `main()` để phân tích tham số dòng lệnh,
    đăng nhập Zepp/Xiaomi và in kết quả -> truyền mã thoát (`0` hoặc `1`) cho `sys.exit()`.
"""
import sys
from huami_token.cli import main

# Chỉ thực thi CLI khi tệp được chạy trực tiếp như một script chính
if __name__ == "__main__":
    sys.exit(main())
