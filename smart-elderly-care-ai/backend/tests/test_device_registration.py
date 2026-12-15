"""
TỔNG QUAN FILE: test_device_registration.py

- Vai trò:
  Kiểm thử đơn vị (unit test) luồng đăng ký thiết bị mới (camera/hub) từ ứng dụng di động,
  bao gồm tự tạo nhà mặc định cho thiết bị đầu tiên, phân quyền thành viên khi gắn vào nhà,
  chống đăng ký trùng lặp (409 Conflict) qua cả Serial Number lẫn địa chỉ MAC, di chuyển thiết bị
  giữa các nhà cùng chủ sở hữu và cập nhật cấu hình thiết bị.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Hàm & lớp mục tiêu: `register_device` (`app.api.rest.endpoints.care.devices`),
    `crud_device` (`update_config`), schema `DeviceCreate`, `DeviceConfigBase`, `DeviceConfigUpdate`.
  + Mock sử dụng: `unittest.mock.AsyncMock` và `patch.object` thay thế các phương thức truy vấn
    `crud_device` và `crud_house`; `SimpleNamespace` giả lập user, house và bản ghi thiết bị.

- Các nhóm test case chính:
  1. Thiết bị đầu tiên: tự động tạo hộ gia đình (`House`) mới và gán người dùng làm chủ sở hữu.
  2. Phân quyền: thành viên thiếu `can_manage_devices` bị chặn 403 khi gắn thiết bị vào nhà khác.
  3. Chống trùng lặp / chiếm quyền (409): quét lại thiết bị cùng nhà (có hoặc không có `config`),
     quét thiết bị thuộc nhà khác, và đối soát chéo khi người khác quét trùng địa chỉ MAC.
  4. Di chuyển & cấu hình: chủ sở hữu chuyển thiết bị từ nhà cũ sang nhà mới và hàm `update_config`
     nhận đa dạng kiểu dữ liệu (`DeviceConfigBase`, `DeviceConfigUpdate`, `dict`).
"""

# Bộ kiểm thử đơn vị luồng đăng ký thiết bị trên mobile: tự tạo nhà mặc định, chặn 403 thiếu quyền và xung đột 409.
import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.rest.endpoints.care.devices import register_device
from app.crud.crud_device import crud_device
from app.crud.crud_house import crud_house
from app.schemas.device import DeviceConfigBase, DeviceConfigUpdate, DeviceCreate
from app.services import device_kits


@pytest.fixture(autouse=True)
def no_kit():
    """Các test trong file này dùng thiết bị lẻ, không thuộc bộ thiết bị nào."""
    with patch.object(device_kits, "find_kit", AsyncMock(return_value=None)):
        yield


# Kiểm tra đăng ký thiết bị đầu tiên tự tạo nhà và gán quyền chủ.
def test_first_device_creates_house_and_owner_membership():
    """Kiểm thử khi người dùng chưa có nhà mà đăng ký thiết bị đầu tiên, hệ thống tự tạo nhà mới làm chủ."""
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    payload = DeviceCreate(device_id="TAPO_SN_22550A3009164", name="Tapo C200C")
    created_device = object()

    with (
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=None)),
        patch.object(crud_house, "get_or_create_default_house", AsyncMock(return_value=None)),
        patch.object(crud_house, "create", AsyncMock(return_value=house)) as create_house,
        patch.object(crud_device, "create", AsyncMock(return_value=created_device)) as create_device,
    ):
        result = asyncio.run(register_device(payload, user, AsyncMock()))

    # Xác nhận thiết bị được gán vào house vừa tạo và owner_id đều trỏ tới user hiện tại
    assert result is created_device
    assert payload.house_id == house.id
    assert create_house.await_args.kwargs["owner_id"] == user.id
    assert create_device.await_args.kwargs["owner_id"] == user.id


# Kiểm tra thành viên thiếu quyền bị chặn 403 khi gắn thiết bị vào nhà khác.
def test_member_without_permission_cannot_claim_another_house():
    """Kiểm thử thành viên không có quyền `can_manage_devices` bị từ chối 403 khi thêm thiết bị vào nhà."""
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=uuid4())
    payload = DeviceCreate(device_id="TAPO_SN_OTHER", name="Tapo C200C", house_id=house.id)

    with (
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=None)),
        patch.object(crud_house, "get_by_id", AsyncMock(return_value=house)),
        patch.object(crud_house, "get_user_permissions", AsyncMock(return_value={"can_manage_devices": False})),
        patch.object(crud_device, "create", AsyncMock()) as create_device,
    ):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(register_device(payload, user, AsyncMock()))

    assert exc_info.value.status_code == 403
    # Không được phép tạo bản ghi thiết bị khi kiểm tra quyền thất bại
    create_device.assert_not_awaited()


# Kiểm tra quét lại thiết bị đã có trong cùng nhà trả lỗi xung đột 409.
def test_rescan_device_in_same_house_raises_conflict():
    """Kiểm thử quét lại một thiết bị đã đăng ký trong cùng nhà phải trả 409 và không ghi đè."""
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    existing_dev = SimpleNamespace(
        id=uuid4(),
        device_id="TAPO_SN_EXISTING",
        name="Tapo Old Name",
        sub_title="Sub",
        location="Living room",
        ip_address="192.168.1.50",
        mac_address="0C:EF:15:15:80:C5",
        house_id=house.id,
        owner_id=user.id,
        config=None,
    )
    payload = DeviceCreate(
        device_id="TAPO_SN_EXISTING",
        name="Tapo New Name",
        house_id=house.id,
    )

    with (
        patch.object(crud_house, "get_by_id", AsyncMock(return_value=house)),
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=existing_dev)),
        patch.object(crud_device, "update", AsyncMock()) as update_device,
    ):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(register_device(payload, user, AsyncMock()))

    assert exc_info.value.status_code == 409
    update_device.assert_not_awaited()


# Kiểm tra quét thiết bị thuộc nhà khác báo lỗi xung đột 409 kèm tên nhà.
def test_scan_device_belonging_to_another_house_raises_conflict():
    """Kiểm thử quét thiết bị đang thuộc nhà khác trả 409 kèm tên ngôi nhà đang sở hữu để báo người dùng."""
    user = SimpleNamespace(id=uuid4(), role="member")
    my_house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    other_house = SimpleNamespace(id=uuid4(), owner_id=uuid4(), name="Nhà Cụ An")
    existing_dev = SimpleNamespace(
        id=uuid4(),
        device_id="TAPO_SN_OTHER_HOUSE",
        name="Tapo C200",
        house_id=other_house.id,
        owner_id=other_house.owner_id,
        mac_address="0C:EF:15:15:80:C5",
    )
    payload = DeviceCreate(
        device_id="TAPO_SN_OTHER_HOUSE",
        name="Tapo C200",
        house_id=my_house.id,
    )

    with (
        patch.object(crud_house, "get_by_id", AsyncMock(side_effect=lambda db, id: my_house if id == my_house.id else other_house)),
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=existing_dev)),
        patch.object(crud_house, "get_member_by_user", AsyncMock(return_value=None)),
    ):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(register_device(payload, user, AsyncMock()))

    assert exc_info.value.status_code == 409
    assert "Nhà Cụ An" in exc_info.value.detail


def test_scan_device_by_mac_matches_existing_sn_device_and_raises_conflict():
    """Kiểm tra đối soát chéo: người A quét S/N, người B quét MAC cùng 1 thiết bị phải báo 409 kèm tên nhà."""
    user = SimpleNamespace(id=uuid4(), role="member")
    my_house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    other_house = SimpleNamespace(id=uuid4(), owner_id=uuid4(), name="Nhà Cụ An")
    # Camera đã đăng ký trước đó với S/N và có lưu MAC
    existing_dev = SimpleNamespace(
        id=uuid4(),
        device_id="CAM_SN_3097772888773",
        name="Tapo C200",
        house_id=other_house.id,
        owner_id=other_house.owner_id,
        mac_address="0C:EF:15:15:80:C5",
    )
    # Người B quét trúng mã MAC
    payload = DeviceCreate(
        device_id="CAM_MAC_0CEF151580C5",
        name="Tapo C200",
        house_id=my_house.id,
        mac_address="0C:EF:15:15:80:C5",
    )

    with (
        patch.object(crud_house, "get_by_id", AsyncMock(side_effect=lambda db, id: my_house if id == my_house.id else other_house)),
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=existing_dev)),
        patch.object(crud_house, "get_member_by_user", AsyncMock(return_value=None)),
    ):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(register_device(payload, user, AsyncMock()))

    assert exc_info.value.status_code == 409
    assert "Nhà Cụ An" in exc_info.value.detail


def test_rescan_device_in_same_house_with_config_raises_conflict():
    """Kiểm thử quét lại thiết bị cùng nhà kèm `config` cũng bị chặn 409 và không gọi `update_config`."""
    user = SimpleNamespace(id=uuid4(), role="member")
    house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    existing_dev = SimpleNamespace(
        id=uuid4(),
        device_id="TAPO_SN_EXISTING",
        name="Tapo Old Name",
        sub_title="Sub",
        location="Living room",
        ip_address="192.168.1.50",
        mac_address="0C:EF:15:15:80:C5",
        house_id=house.id,
        owner_id=user.id,
        config=None,
    )
    config_in = DeviceConfigBase(stream_url="rtsp://admin:123@192.168.1.50:554/live", resolution="FHD")
    payload = DeviceCreate(
        device_id="TAPO_SN_EXISTING",
        name="Tapo New Name",
        house_id=house.id,
        ip_address="192.168.1.51",
        config=config_in,
    )

    with (
        patch.object(crud_house, "get_by_id", AsyncMock(return_value=house)),
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=existing_dev)),
        patch.object(crud_device, "update_config", AsyncMock()) as update_config,
        patch.object(crud_device, "update", AsyncMock()) as update_device,
    ):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(register_device(payload, user, AsyncMock()))

    assert exc_info.value.status_code == 409
    update_config.assert_not_awaited()
    update_device.assert_not_awaited()


def test_move_device_from_old_house_owned_by_user_with_config():
    """Kiểm thử chuyển thiết bị cùng chủ sở hữu từ nhà cũ sang nhà mới, cập nhật vị trí/IP/trạng thái và config."""
    user = SimpleNamespace(id=uuid4(), role="member")
    new_house = SimpleNamespace(id=uuid4(), owner_id=user.id)
    old_house = SimpleNamespace(id=uuid4(), owner_id=user.id, name="Nhà Cũ")
    existing_dev = SimpleNamespace(
        id=uuid4(),
        device_id="CAM_MOVE_001",
        name="Camera Cu",
        sub_title="Sub",
        location="Phong ngu",
        ip_address="192.168.1.80",
        mac_address="0C:EF:15:15:80:D0",
        house_id=old_house.id,
        owner_id=user.id,
        config=None,
        is_online=False,
        status_text="Ngoại tuyến",
    )
    config_in = DeviceConfigBase(stream_url="rtsp://new_stream", resolution="2K")
    payload = DeviceCreate(
        device_id="CAM_MOVE_001",
        name="Camera Moi",
        house_id=new_house.id,
        location="San vuon",
        ip_address="192.168.1.99",
        config=config_in,
    )
    refreshed_dev = SimpleNamespace(id=existing_dev.id, name="Camera Moi", house_id=new_house.id)

    db_mock = AsyncMock()
    with (
        patch.object(crud_house, "get_by_id", AsyncMock(side_effect=lambda db, id: new_house if id == new_house.id else old_house)),
        patch.object(crud_device, "get_by_device_id_or_mac", AsyncMock(return_value=existing_dev)),
        patch.object(crud_device, "update_config", AsyncMock()) as update_config,
        patch.object(crud_device, "get_by_id", AsyncMock(return_value=refreshed_dev)),
    ):
        result = asyncio.run(register_device(payload, user, db_mock))

    # Xác nhận thiết bị đã chuyển house_id sang nhà mới, bật trực tuyến và gọi update_config
    assert result is refreshed_dev
    assert existing_dev.house_id == new_house.id
    assert existing_dev.name == "Camera Moi"
    assert existing_dev.location == "San vuon"
    assert existing_dev.ip_address == "192.168.1.99"
    assert existing_dev.is_online is True
    update_config.assert_awaited_once_with(db_mock, device=existing_dev, config_in=config_in)


def test_crud_device_update_config_handles_base_update_and_dict():
    """Kiểm thử `crud_device.update_config` xử lý đồng nhất cả `DeviceConfigBase`, `DeviceConfigUpdate` và `dict`."""
    config_obj = SimpleNamespace(
        stream_url=None,
        resolution="2K",
        is_sleep=False,
        is_ai_protect=True,
    )
    device: Any = SimpleNamespace(id=uuid4(), config=config_obj)
    db: Any = AsyncMock()

    # 1. DeviceConfigBase: ghi đè stream_url và resolution
    base_cfg = DeviceConfigBase(stream_url="rtsp://test/live", resolution="FHD")
    res1 = asyncio.run(crud_device.update_config(db, device, base_cfg))
    assert res1.stream_url == "rtsp://test/live"
    assert res1.resolution == "FHD"

    # 2. DeviceConfigUpdate: cập nhật từng phần (chỉ bật chế độ ngủ)
    update_cfg = DeviceConfigUpdate(is_sleep=True)
    res2 = asyncio.run(crud_device.update_config(db, device, update_cfg))
    assert res2.is_sleep is True

    # 3. dict: truyền trực tiếp từ điển cấu hình thuần
    dict_cfg = {"stream_url": "rtsp://dict/live", "is_ai_protect": False}
    res3 = asyncio.run(crud_device.update_config(db, device, dict_cfg))
    assert res3.stream_url == "rtsp://dict/live"
    assert res3.is_ai_protect is False



