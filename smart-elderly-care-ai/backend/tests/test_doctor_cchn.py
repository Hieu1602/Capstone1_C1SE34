"""
TỔNG QUAN FILE: test_doctor_cchn.py

- Vai trò:
  Kiểm thử đơn vị (unit test) cho module xác minh Chứng chỉ hành nghề (CCHN) của bác sĩ,
  bao gồm chuẩn hóa họ tên tiếng Việt, kiểm tra trạng thái hiệu lực CCHN và tra cứu mã CCHN.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Các hàm mục tiêu trong `app.services.doctor.verification`:
    `normalize_vietnamese_name`, `is_name_matched`, `is_license_active`, `verify_doctor_cchn`.
  + Không sử dụng mock ngoài (kiểm thử trực tiếp logic chuẩn hóa chuỗi và dữ liệu CCHN nội bộ).

- Các nhóm test case chính:
  1. `test_normalize_vietnamese_name`: Loại bỏ học hàm/danh xưng (`BS.`, `Bác sĩ`, `ThS. BS.`, `Dr.`)
     và đưa tên về dạng chữ thường chuẩn.
  2. `test_is_license_active`: Phân biệt trạng thái CCHN đang hoạt động vs đình chỉ/thu hồi.
  3. `test_verify_doctor_cchn_empty_inputs`: Từ chối mã CCHN rỗng.
  4. `test_verify_doctor_cchn_capstone_flexible_name`: Chấp nhận mã CCHN hợp lệ trong môi trường Capstone
     mà không ép trùng khớp tên tài khoản đăng ký.
  5. `test_verify_doctor_cchn_non_existent`: Báo không hợp lệ khi mã CCHN không tồn tại.
"""

# Bộ kiểm thử xác minh chứng chỉ hành nghề bác sĩ: chuẩn hóa tên tiếng Việt, kiểm tra trạng thái hoạt động và mã CCHN.
import pytest
from app.services.doctor.verification import (
    normalize_vietnamese_name,
    is_name_matched,
    is_license_active,
    verify_doctor_cchn,
)

# Kiểm tra hàm chuẩn hóa tên loại bỏ danh xưng bác sĩ và chuyển chữ thường.
def test_normalize_vietnamese_name():
    """Kiểm thử bỏ tiền tố danh xưng y khoa và chuyển họ tên về chữ thường."""
    # Kiểm tra các tiền tố phổ biến như "BS.", "Bác sĩ", "ThS. BS." và "Dr."
    assert normalize_vietnamese_name("BS. Trần Văn Minh") == "trần văn minh"
    assert normalize_vietnamese_name("Bác sĩ Nguyễn Văn A") == "nguyễn văn a"
    assert normalize_vietnamese_name("ThS. BS. Lê Thị B") == "lê thị b"
    assert normalize_vietnamese_name("Dr. Tran Van C") == "tran van c"

# Kiểm tra hàm phân biệt chứng chỉ hành nghề đang hoạt động hay bị thu hồi.
def test_is_license_active():
    """Kiểm thử hàm nhận diện trạng thái hiệu lực của chứng chỉ hành nghề."""
    # Chuỗi chứa trạng thái hoạt động hợp lệ phải trả về True
    assert is_license_active("Đang hoạt động")
    assert is_license_active("Hoạt động")
    # Chuỗi đình chỉ hoặc thu hồi phải trả về False
    assert not is_license_active("Đã đình chỉ hoạt động")
    assert not is_license_active("Bị thu hồi chứng chỉ")

# Kiểm tra xác minh chứng chỉ hành nghề trả về lỗi khi đầu vào rỗng.
@pytest.mark.anyio
async def test_verify_doctor_cchn_empty_inputs():
    """Kiểm thử từ chối xác minh khi mã CCHN truyền vào là chuỗi rỗng."""
    res1 = await verify_doctor_cchn("")
    # Kỳ vọng valid=False và thông báo nhắc không được để trống
    assert res1["valid"] is False
    assert "trống" in res1["message"]

# Kiểm tra xác minh chứng chỉ hành nghề hợp lệ không ép trùng tên đăng ký.
@pytest.mark.anyio
async def test_verify_doctor_cchn_capstone_flexible_name():
    """Kiểm thử mã CCHN hợp lệ vẫn được chấp nhận khi tên đăng ký khác tên trên CCHN."""
    # Trong môi trường Capstone, không ép buộc trùng tên đăng ký với chủ sở hữu CCHN
    res = await verify_doctor_cchn("000996/HCM-CCHN", "Sinh Viên Báo Cáo Capstone")
    # Xác nhận mã hợp lệ, trạng thái Hoạt động và nguồn từ Sở Y tế
    assert res["valid"] is True
    assert res["cchn"] == "000996/HCM-CCHN"
    assert res["status"] == "Hoạt động"
    assert "Sở Y tế" in res["source"]

# Kiểm tra xác minh trả về không hợp lệ khi mã chứng chỉ không tồn tại.
@pytest.mark.anyio
async def test_verify_doctor_cchn_non_existent():
    """Kiểm thử mã CCHN không có trong danh mục tra cứu phải trả về `valid=False`."""
    # CCHN không tồn tại trên hệ thống
    res = await verify_doctor_cchn("999999/KHONG-TON-TAI", "Test User")
    assert res["valid"] is False
    assert "không tìm thấy" in res["message"]
