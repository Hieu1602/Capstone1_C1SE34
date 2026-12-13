"""
================================================================================
TỔNG QUAN FILE: sync_ec2_env.py (smart-elderly-care-ai/)
================================================================================
- Vai trò: Script vận hành (DevOps/Deployment helper) tự động đồng bộ và chuẩn hóa
  các biến môi trường kết nối AWS RDS PostgreSQL, Camera Service và cổng gửi tin nhắn
  OTP eSMS vào tệp `.env` nằm cùng thư mục trên máy chủ EC2.
- Ai gọi / Nơi sử dụng:
    - Chạy thủ công trên server EC2 (hoặc từ script deploy) bằng lệnh:
      `python sync_ec2_env.py` tại thư mục `smart-elderly-care-ai/`.
- Luồng xử lý dữ liệu:
    1. Xác định đường dẫn tệp `.env` cùng cấp với script.
    2. Nếu `.env` đã tồn tại: đọc từng dòng, giữ nguyên comment và các biến khác,
       LOẠI BỎ các biến cũ bắt đầu bằng `SUPABASE_` (do dự án đã chuyển hẳn sang AWS RDS),
       GIỮ NGUYÊN `CAMERA_SERVICE_URL` hiện có (tránh ghi đè URL tunnel đang chạy thực tế),
       và cập nhật lại giá trị cho các khóa nằm trong `REQUIRED_VARS`.
    3. Bổ sung các khóa trong `REQUIRED_VARS` nếu chưa từng xuất hiện trong `.env`.
    4. Ghi đè toàn bộ danh sách dòng mới xuống tệp `.env`.
================================================================================
"""
from pathlib import Path

# Đường dẫn tuyệt đối tới file `.env` nằm cùng thư mục gốc với script này.
env_file = Path(__file__).resolve().parent / ".env"

# Chuỗi kết nối PostgreSQL trên AWS RDS (dùng driver bất đồng bộ asyncpg và bắt buộc SSL).
AWS_RDS_DATABASE_URL = "postgresql+asyncpg://postgres:Seca2026@seca.cdeea4mcuj3h.ap-southeast-2.rds.amazonaws.com:5432/postgres?ssl=require"

# Từ điển các biến môi trường bắt buộc cho môi trường Production/EC2:
# - DATABASE_URL: Chuỗi kết nối AWS RDS chính.
# - CAMERA_*: Địa chỉ service camera nội bộ Docker (host.docker.internal:8090) & tài khoản xem luồng HTTP.
# - OTP_MODE & ESMS_*: Cấu hình dịch vụ gửi SMS OTP thật qua nhà cung cấp eSMS.
REQUIRED_VARS = {
    "DATABASE_URL": AWS_RDS_DATABASE_URL,
    "CAMERA_SERVICE_URL": "http://host.docker.internal:8090",
    "CAMERA_INTERCOM_URL": "http://host.docker.internal:8090",
    "CAMERA_HTTP_USERNAME": "viewer",
    "CAMERA_HTTP_PASSWORD": "123456",
    "OTP_MODE": "esms",
    "ESMS_API_KEY": "33071FCC017F6B71E3CD85E57E9D42",
    "ESMS_SECRET_KEY": "FE6A70755A9DC8C802FCC389E5DDA9",
    "ESMS_SMS_TYPE": "2",
    "ESMS_BRANDNAME": "Baotrixemay",
    "ESMS_SANDBOX": "0",
}


def main():
    """
    Đọc file `.env` hiện tại, lọc bỏ biến Supabase cũ, cập nhật/bổ sung `REQUIRED_VARS`
    (nhưng bảo toàn `CAMERA_SERVICE_URL` nếu đã có) rồi ghi lại xuống đĩa.
    """
    lines = []
    # Lưu tập hợp các tên biến đã được xử lý trong file `.env` cũ để tránh ghi trùng ở bước sau.
    existing_keys = set()
    if env_file.exists():
        with open(env_file, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                stripped = line.strip()
                # Chỉ phân tích các dòng gán biến `KEY=VALUE` hợp lệ (bỏ qua dòng trống và dòng comment `#`).
                if "=" in stripped and not stripped.startswith("#"):
                    k = stripped.split("=", 1)[0].strip()
                    # Xóa bỏ các biến cấu hình Supabase cũ không còn sử dụng.
                    if k.startswith("SUPABASE_"):
                        continue
                    if k == "CAMERA_SERVICE_URL":
                        # Giữ nguyên URL tunnel hiện tại đã cấu hình trong .env
                        lines.append(line)
                        existing_keys.add(k)
                        continue
                    if k in REQUIRED_VARS:
                        # Ghi đè giá trị mới theo bảng `REQUIRED_VARS`.
                        lines.append(f"{k}={REQUIRED_VARS[k]}\n")
                        existing_keys.add(k)
                        continue
                # Giữ nguyên comment, dòng trống hoặc các biến môi trường khác ngoài `REQUIRED_VARS`.
                lines.append(line)

    # Thêm vào cuối file những biến bắt buộc chưa tồn tại trong `.env` ban đầu.
    for k, v in REQUIRED_VARS.items():
        if k not in existing_keys:
            lines.append(f"{k}={v}\n")

    # Ghi toàn bộ nội dung đã hợp nhất trở lại file `.env`.
    with open(env_file, "w", encoding="utf-8") as f:
        f.writelines(lines)
    print("✅ Đã đồng bộ cấu hình AWS RDS & eSMS vào .env thành công!")


# Cho phép chạy trực tiếp như một CLI script độc lập.
if __name__ == "__main__":
    main()
