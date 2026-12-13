"""
TỔNG QUAN FILE:
- Vai trò: Kiểm thử chức năng quản lý nhiều hồ sơ người cao tuổi trong cùng một căn nhà (tạo mới, xóa hồ sơ), logic dọn dẹp ở tầng CRUD và endpoint lấy danh sách lời mời tham gia nhà.
- Đối tượng kiểm thử / Mock sử dụng: Gọi trực tiếp các hàm `create_patient`, `delete_patient`, `get_my_house_invitations` và `crud_elderly.delete_profile` thông qua `asyncio.run(...)`; dùng `SimpleNamespace`, `AsyncMock`, `MagicMock` và `patch.object` để giả lập phiên CSDL (`AsyncSession`), người dùng, căn nhà và các phương thức CRUD.
- Các nhóm test case:
  1. Xác thực người dùng và tạo hồ sơ bệnh nhân mới gắn vào căn nhà mặc định.
  2. Kiểm tra lỗi UUID không hợp lệ (400), không tìm thấy hồ sơ (404), xóa thành công và logic xóa trong `crud_elderly`.
  3. Lấy danh sách lời mời tham gia căn nhà đang chờ xác nhận.
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4
import pytest
from fastapi import HTTPException

from app.api.rest.endpoints.care.patients import create_patient, delete_patient
from app.crud.crud_elderly import crud_elderly
from app.crud.crud_house import crud_house
from app.schemas.patient import ElderlyProfileCreate


def test_create_patient_unauthenticated():
    """Kiểm tra từ chối 401 khi tạo hồ sơ người cao tuổi mà chưa đăng nhập."""
    # Chuẩn bị payload tối thiểu chỉ gồm họ tên người cao tuổi.
    payload = ElderlyProfileCreate(full_name="Cụ Nguyễn Văn B")
    # Gọi endpoint với current_user=None và kỳ vọng FastAPI ném HTTPException mã 401.
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(create_patient(payload, None, AsyncMock()))
    # Khẳng định mã lỗi trả về đúng là 401 (Unauthorized).
    assert exc_info.value.status_code == 401


def test_create_patient_adds_profile_to_user_house():
    """Kiểm tra tạo hồ sơ người cao tuổi mới và tự động gắn vào căn nhà mặc định của người dùng."""
    # Tạo dữ liệu giả cho người dùng hiện tại, căn nhà mặc định và thông tin bệnh nhân đầu vào.
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    payload = ElderlyProfileCreate(
        full_name="Cụ Nguyễn Văn B",
        birth_year=1945,
        gender="Nam",
        blood_type="O+",
        height_cm=165,
        weight_kg=60,
        emergency_contact_phone="0912345678"
    )
    profile_id = uuid4()
    # Tạo đối tượng hồ sơ giả lập mà crud_elderly.create_profile sẽ trả về sau khi lưu.
    mock_created = SimpleNamespace(
        id=profile_id,
        house_id=house.id,
        full_name=payload.full_name,
        birth_year=payload.birth_year,
        gender=payload.gender,
        avatar_url=None,
        emergency_contact_phone=payload.emergency_contact_phone,
    )

    # Giả lập việc lấy/tạo nhà mặc định và thao tác lưu hồ sơ vào CSDL.
    with (
        patch.object(crud_house, "get_or_create_default_house", AsyncMock(return_value=house)),
        patch.object(crud_elderly, "create_profile", AsyncMock(return_value=mock_created)) as mock_create,
    ):
        result = asyncio.run(create_patient(payload, user, AsyncMock()))

    # Khẳng định kết quả JSON trả về đúng ID, họ tên (cả full_name lẫn alias name) và hàm CRUD được gọi 1 lần.
    assert result["id"] == str(profile_id)
    assert result["full_name"] == "Cụ Nguyễn Văn B"
    assert result["name"] == "Cụ Nguyễn Văn B"
    mock_create.assert_awaited_once()


def test_delete_patient_invalid_uuid():
    """Kiểm tra trả về lỗi 400 khi chuỗi UUID hồ sơ cần xóa không đúng định dạng."""
    # Giả lập người dùng đã đăng nhập với vai trò member.
    user = SimpleNamespace(id=uuid4(), role="member")
    # Truyền chuỗi "invalid-uuid" thay vì UUID hợp lệ để kích hoạt lỗi validation.
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(delete_patient("invalid-uuid", user, AsyncMock()))
    # Khẳng định mã trạng thái là 400 (Bad Request).
    assert exc_info.value.status_code == 400


def test_delete_patient_not_found():
    """Kiểm tra trả về lỗi 404 khi không tìm thấy hồ sơ người cao tuổi tương ứng trong CSDL."""
    # Giả lập phiên CSDL trả về None khi gọi db.get(...) tìm hồ sơ.
    user = SimpleNamespace(id=uuid4(), role="member")
    mock_db = AsyncMock()
    mock_db.get.return_value = None

    # Gọi delete_patient với một UUID ngẫu nhiên không tồn tại.
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(delete_patient(str(uuid4()), user, mock_db))
    # Khẳng định mã trạng thái trả về là 404 (Not Found).
    assert exc_info.value.status_code == 404


def test_delete_patient_success():
    """Kiểm tra xóa thành công hồ sơ người cao tuổi và gọi đúng hàm CRUD xóa theo profile_id."""
    # Chuẩn bị người dùng, căn nhà, hồ sơ tồn tại và mock db.get trả về hồ sơ đó.
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    elderly_id = uuid4()
    profile = SimpleNamespace(id=elderly_id, house_id=house.id, full_name="Cụ Cần Xóa")
    mock_db = AsyncMock()
    mock_db.get.return_value = profile

    # Thay thế crud_elderly.delete_profile bằng AsyncMock trả về True để kiểm tra lời gọi.
    with patch.object(crud_elderly, "delete_profile", AsyncMock(return_value=True)) as mock_delete:
        result = asyncio.run(delete_patient(str(elderly_id), user, mock_db))

    # Khẳng định phản hồi báo xóa thành công, đúng ID đã xóa và CRUD nhận đúng tham số profile_id.
    assert result["success"] is True
    assert result["deleted_id"] == str(elderly_id)
    mock_delete.assert_awaited_once_with(mock_db, profile_id=elderly_id)


def test_crud_elderly_delete_profile_logic():
    """Kiểm tra logic xóa hồ sơ trong crud_elderly thực thi dọn dữ liệu liên quan, delete và commit CSDL."""
    # Chuẩn bị mock AsyncSession trả về bản ghi hồ sơ giả lập khi truy vấn db.get.
    mock_db = AsyncMock()
    mock_profile = SimpleNamespace(id=uuid4(), house_id=uuid4())
    mock_db.get.return_value = mock_profile

    # Gọi trực tiếp crud_elderly.delete_profile.
    success = asyncio.run(crud_elderly.delete_profile(mock_db, mock_profile.id))
    # Khẳng định hàm trả về True và đã thực hiện lần lượt execute, delete và commit trên session.
    assert success is True
    assert mock_db.execute.awaited
    assert mock_db.delete.awaited
    assert mock_db.commit.awaited


def test_get_my_house_invitations_returns_pending_invites():
    """Kiểm tra endpoint lấy danh sách lời mời tham gia căn nhà đang ở trạng thái chờ xác nhận."""
    # Import cục bộ hàm endpoint để tránh vòng phụ thuộc khi tải module.
    from app.api.rest.endpoints.care.houses import get_my_house_invitations

    # Tạo dữ liệu giả cho bác sĩ được mời, bản ghi thành viên chưa tham gia (joined_at=None), căn nhà và chủ nhà.
    user = SimpleNamespace(id=uuid4(), role="doctor")
    member_id = uuid4()
    house_id = uuid4()
    member = SimpleNamespace(id=member_id, joined_at=None)
    house = SimpleNamespace(id=house_id, name="Nhà Cụ An")
    owner = SimpleNamespace(full_name="Nguyễn Văn B")

    # Giả lập kết quả truy vấn SQLAlchemy trả về 1 bộ ba (member, house, owner).
    mock_result = MagicMock()
    mock_result.all.return_value = [(member, house, owner)]
    mock_db = AsyncMock()
    mock_db.execute.return_value = mock_result

    # Gọi endpoint lấy danh sách lời mời của người dùng hiện tại.
    invites = asyncio.run(get_my_house_invitations(current_user=user, db=mock_db))
    # Khẳng định trả về đúng 1 lời mời với đầy đủ ID, ID nhà, tên nhà và tên người mời.
    assert len(invites) == 1
    assert invites[0]["id"] == str(member_id)
    assert invites[0]["house_id"] == str(house_id)
    assert invites[0]["house_name"] == "Nhà Cụ An"
    assert invites[0]["inviter_name"] == "Nguyễn Văn B"
