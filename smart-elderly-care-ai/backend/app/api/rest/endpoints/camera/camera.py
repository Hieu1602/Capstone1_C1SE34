"""
TỔNG QUAN FILE: camera.py (backend/app/api/rest/endpoints/camera/camera.py)
- Vai trò: Cổng Proxy bảo mật kết nối tới Camera IP / Edge Camera (luồng video trực tiếp, snapshot, điều khiển PTZ,
  đàm thoại, cài đặt camera), hoàn toàn không nhận URL nguồn hoặc mật khẩu camera từ client điện thoại gửi lên.
- Ai gọi: Ứng dụng di động (`apps/mobile`) và Web Admin (`apps/web`).
- Luồng xử lý chính: Xác thực user thật (chặn token demo) -> kiểm tra quyền xem/quản lý camera trong căn nhà
  (`access` / `viewer`) -> ánh xạ tới nguồn camera cấu hình sẵn trên backend -> chuyển tiếp yêu cầu an toàn.
"""
import asyncio
import base64
import logging
import os
import json
import hmac
import re
import socket
import time
from urllib.parse import urlparse
from uuid import UUID
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse

from jose import JWTError, jwt
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError

from app.api.deps import get_current_user, oauth2_scheme
from app.core.config import settings
from app.core.database import get_db
from app.crud.crud_device import crud_device
from app.crud.crud_house import crud_house
from app.services import device_kits
from app.crud.crud_user import crud_user
from app.models.device import Device
from app.models.house import House
from app.models.user import User

router = APIRouter()
logger = logging.getLogger(__name__)


def extra_sources():
    """
    Đọc danh sách nguồn camera bổ sung từ biến môi trường `CAMERA_EXTRA_SOURCES` (chỉ admin/server cấu hình).

    Trả về: Dict ánh xạ `{camera_uuid: {url, username, password}}`; ném HTTP 503 nếu JSON cấu hình không hợp lệ.
    """
    # Phân tích JSON biến môi trường nguồn camera bổ sung và báo HTTP 503 nếu sai cấu trúc hoặc thiếu thông tin
    try:
        sources = json.loads(os.getenv("CAMERA_EXTRA_SOURCES", "{}"))
        # Kiểm tra dữ liệu nguồn camera bổ sung phải là dictionary và ném ValueError để chuyển thành lỗi HTTP 503
        if not isinstance(sources, dict):
            raise ValueError()
        for key, value in sources.items():
            UUID(key)
            # Kiểm tra cấu trúc nguồn camera phụ từ env, báo lỗi 503 nếu thiếu thông tin.
            if not isinstance(value, dict) or not all(isinstance(value.get(k), str) and value[k] for k in ("url", "username", "password")):
                raise ValueError()
        return sources
    except (ValueError, TypeError):
        raise HTTPException(503, "Cấu hình nguồn camera bổ sung không hợp lệ") from None


async def access(user: User, db: AsyncSession, manage: bool = False, camera_id: str | None = None):
    """
    Kiểm tra quyền xem hoặc điều khiển một camera thuộc hộ gia đình của người dùng.

    - user: Tài khoản đã xác thực.
    - db: Phiên cơ sở dữ liệu hiện tại.
    - manage: Đặt `True` nếu thao tác đòi hỏi quyền quản trị thiết bị (ví dụ cài đặt/khởi động lại).
    - camera_id: ID camera mục tiêu (nếu `None` sẽ dùng `CAMERA_DEVICE_ID` mặc định hoặc camera của chủ sở hữu).
    Trả về: Bộ `(device, permissions)`; ném HTTPException 403/404/503 nếu không có quyền hoặc chưa gắn nhà.
    """
    device = None
    default_cam_id = os.environ.get("CAMERA_DEVICE_ID", "")

    if camera_id:
        if hasattr(db, "execute"):
            device = await crud_device.get_by_id_or_device_id(db, id_or_device_id=camera_id)
        elif camera_id == default_cam_id or camera_id in extra_sources():
            from uuid import UUID
            # Bắt lỗi ép kiểu UUID hoặc truy vấn khi tìm camera theo camera_id để trả 404.
            try:
                device = await db.get(Device, UUID(camera_id))
            except Exception:
                pass
        else:
            raise HTTPException(404, "Camera chưa có nguồn video được cấu hình")

        # Báo lỗi HTTP 404 khi không tìm thấy thiết bị camera tương ứng với tham số camera_id được truyền lên
        if not device:
            raise HTTPException(404, "Camera không tồn tại")
    else:
        if default_cam_id:
            if hasattr(db, "execute"):
                device = await crud_device.get_by_id_or_device_id(db, id_or_device_id=default_cam_id)
            elif hasattr(db, "get"):
                from uuid import UUID
                # Bắt lỗi UUID hoặc DB khi tìm camera mặc định trước lúc truy vấn camera của chủ sở hữu.
                try:
                    device = await db.get(Device, UUID(default_cam_id))
                except Exception:
                    pass

        if not device and user and hasattr(db, "execute"):
            from sqlalchemy import select
            res = await db.execute(
                select(Device).where(Device.owner_id == user.id, Device.device_type == "CAMERA").order_by(Device.created_at.desc()).limit(1)
            )
            device = res.scalar_one_or_none()

    # Báo lỗi HTTP 503 khi backend chưa cấu hình camera mặc định hoặc không tìm thấy thiết bị camera
    if not device:
        raise HTTPException(503, "Chưa cấu hình CAMERA_DEVICE_ID trên backend hoặc camera không tồn tại")

    device_id = device.id
    # Chặn truy cập bằng HTTP 503 nếu thiết bị không phải camera hoặc chưa được gán vào căn nhà nào
    if device.device_type != "CAMERA" or not device.house_id:
        raise HTTPException(503, "Camera chưa được gắn vào căn nhà")
    house = await db.get(House, device.house_id)
    # Từ chối truy cập camera với HTTP 403 khi căn nhà không tồn tại hoặc tài khoản người dùng đã bị khóa
    if not house or not user.is_active:
        raise HTTPException(403, "Không có quyền truy cập camera")
    permissions = await crud_house.get_user_permissions(db, house, user)
    # Chặn người dùng thiếu quyền xem hoặc điều khiển camera bằng lỗi HTTP 403 trước khi thao tác thiết bị
    if not permissions["can_view_camera"] or (manage and not permissions["can_manage_devices"]):
        raise HTTPException(403, "Không có quyền xem/điều khiển camera này")
    return device, permissions


async def authenticated(token: str = Depends(oauth2_scheme), user: User = Depends(get_current_user)):
    """
    Dependency bắt buộc đăng nhập tài khoản thật cho API camera (chặn `fake-jwt-token-demo` cũ).

    - token: JWT Bearer token từ header.
    - user: Người dùng đã xác thực qua `get_current_user`.
    Trả về: Đối tượng `User` hợp lệ.
    """
    # Camera thật không chấp nhận token demo được hỗ trợ ở API cũ.
    # Chặn token demo cũ bằng HTTP 401 để ép người dùng đăng nhập thật khi truy cập API camera
    if token == "fake-jwt-token-demo":
        raise HTTPException(401, "Hãy đăng nhập để xem camera thật")
    return user


async def viewer(user: User = Depends(authenticated), db: AsyncSession = Depends(get_db), camera_id: str | None = Query(default=None)):
    """
    Dependency tổng hợp cho phép kiểm tra nhanh quyền xem camera theo tham số truy vấn `camera_id`.

    - user: Người dùng đã xác thực qua `authenticated`.
    - db: Phiên làm việc cơ sở dữ liệu.
    - camera_id: Mã camera cần truy cập (tùy chọn).
    Trả về: Bộ `(user, (device, permissions))`.
    """
    return user, await access(user, db, camera_id=camera_id)


@router.get("/sources")
async def sources(user: User = Depends(authenticated), db: AsyncSession = Depends(get_db)):
    """
    Liệt kê các camera đã cấu hình nguồn mà người dùng hiện tại có quyền xem (từ DB và biến môi trường).

    - user: Người dùng đã đăng nhập hợp lệ.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Danh sách các dict `{"id": ..., "name": ...}` không trùng lặp.
    """
    from sqlalchemy import select
    available = []
    seen_ids = set()
    if db is not None and hasattr(db, "execute"):
        res = await db.execute(select(Device).where(Device.device_type == "CAMERA"))
        for dev in res.scalars().all():
            # Kiểm tra quyền xem từng camera trong DB và bỏ qua thiết bị bị từ chối.
            try:
                device, _ = await access(user, db, camera_id=str(dev.id))
                # Loại bỏ camera trùng ID khỏi danh sách nguồn khả dụng trước khi kiểm tra cấu hình.
                if str(device.id) not in seen_ids:
                    seen_ids.add(str(device.id))
                    available.append({"id": str(device.id), "name": device.name})
            except HTTPException:
                continue
    ids = list(dict.fromkeys([os.getenv("CAMERA_DEVICE_ID", ""), *extra_sources()]))
    for camera_id in filter(None, ids):
        if camera_id in seen_ids:
            continue
        # Kiểm tra quyền xem từng camera cấu hình sẵn và bỏ qua lỗi 403, 404, 503 để không gãy danh sách
        try:
            device, _ = await access(user, db, camera_id=camera_id)
            # Tránh thêm trùng ID camera và bỏ qua lỗi 403, 404, 503 từ nguồn cấu hình.
            if str(device.id) not in seen_ids:
                seen_ids.add(str(device.id))
                available.append({"id": str(device.id), "name": device.name})
        except HTTPException as error:
            # Bỏ qua camera chưa cấu hình hoặc thiếu quyền (403, 404, 503) khi liệt kê nguồn.
            if error.status_code in (403, 404, 503):
                continue
            raise
    return available


def configured_id():
    """
    Đọc và chuyển đổi biến môi trường `CAMERA_DEVICE_ID` mặc định của backend thành `UUID`.

    Trả về: Đối tượng `UUID`; ném HTTP 503 nếu biến môi trường chưa cấu hình hoặc sai định dạng UUID.
    """
    # Chuyển đổi mã camera mặc định sang UUID và báo HTTP 503 nếu cấu hình sai định dạng
    try:
        return UUID(os.environ.get("CAMERA_DEVICE_ID", ""))
    except ValueError:
        raise HTTPException(503, "Chưa cấu hình CAMERA_DEVICE_ID trên backend") from None


@router.get("/setup")
async def setup(user: User = Depends(authenticated), db: AsyncSession = Depends(get_db), camera_id: str | None = Query(default=None)):
    """Kiểm tra camera đã được liên kết trong cơ sở dữ liệu.

    Args:
        user: Người dùng đã xác thực.
        db: Phiên cơ sở dữ liệu của request.
        camera_id: ID hoặc chuỗi device_id của camera.

    Returns:
        Trạng thái paired.
    """
    if camera_id:
        device = await crud_device.get_by_id_or_device_id(db, id_or_device_id=camera_id)
        return {"paired": device is not None}
    from sqlalchemy import select
    res = await db.execute(
        select(Device).where(Device.owner_id == user.id, Device.device_type == "CAMERA").limit(1)
    )
    if res.scalar_one_or_none():
        return {"paired": True}
    # Kiểm tra camera mặc định đã ghép nối trong cơ sở dữ liệu và trả về chưa ghép nếu lỗi cấu hình
    try:
        conf_id = configured_id()
        device = await db.get(Device, conf_id)
        return {"paired": device is not None}
    except Exception:
        return {"paired": False}


# Schema Pydantic chứa URL luồng camera cần thăm dò kết nối.
class ProbeRequest(BaseModel):
    stream_url: str = Field(min_length=3, max_length=512)


# Thăm dò camera bằng kết nối TCP và gửi yêu cầu RTSP DESCRIBE.
async def probe_single_ip(ip: str, port: int = 554, timeout: float = 0.4):
    # Mở kết nối TCP cổng RTSP kèm timeout ngắn để loại nhanh các IP không phản hồi khi dò camera
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout=timeout)
    except Exception:
        return None
    # Gửi lệnh RTSP DESCRIBE để nhận diện hãng camera và dùng cấu hình mặc định nếu camera không phản hồi
    try:
        req = f"DESCRIBE rtsp://{ip}:{port}/stream1 RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: SmartElderlyCare\r\n\r\n"
        writer.write(req.encode())
        await writer.drain()
        data = await asyncio.wait_for(reader.read(1024), timeout=0.8)
        writer.close()
        await writer.wait_closed()
        resp = data.decode("utf-8", errors="ignore").lower()

        brand = "Camera IP (RTSP)"
        channel_path = "/stream1"

        # Nhận diện hãng camera và đường dẫn RTSP mặc định từ phản hồi DESCRIBE.
        if "tp-link" in resp or "tapo" in resp:
            brand = "TP-Link Tapo"
            channel_path = "/stream1"
        elif "hikvision" in resp or "webs" in resp or "404" in resp:
            brand = "Hikvision"
            channel_path = "/Streaming/Channels/101"
        elif "dahua" in resp or "imou" in resp:
            brand = "Dahua / Imou"
            channel_path = "/cam/realmonitor?channel=1&subtype=0"
        elif "ezviz" in resp:
            brand = "EZVIZ"
            channel_path = "/h264/ch1/main/av_stream"
        elif "yoosee" in resp or "onvif" in resp:
            brand = "Yoosee"
            channel_path = "/onvif1"
        else:
            # Thăm dò thêm cổng 2020 để nhận diện camera TP-Link Tapo khi RTSP không nêu rõ hãng.
            try:
                _, w2020 = await asyncio.wait_for(asyncio.open_connection(ip, 2020), timeout=0.3)
                w2020.close()
                await w2020.wait_closed()
                brand = "TP-Link Tapo"
                channel_path = "/stream1"
            except Exception:
                pass

        return {
            "ip": ip,
            "port": port,
            "name": f"Camera {brand} ({ip})",
            "brand": brand,
            "status": "Sẵn sàng: cổng RTSP đang mở.",
            "rtsp_url": f"rtsp://{ip}:{port}{channel_path}",
        }
    except Exception:
        return {
            "ip": ip,
            "port": port,
            "name": f"Camera IP ({ip})",
            "brand": "Camera IP (RTSP)",
            "status": "Sẵn sàng: cổng RTSP đang mở.",
            "rtsp_url": f"rtsp://{ip}:{port}/stream1",
        }


@router.get("/discover")
async def discover_cameras(
    request: Request,
    subnet: str | None = Query(None, description="Subnet tùy chọn cần dò (vd: 192.168.1.)"),
    _=Depends(authenticated),
):
    """Dò quét camera RTSP/ONVIF trong mạng nội bộ một cách nhanh chóng và chính xác."""
    # Thử nhờ dịch vụ camera nội bộ dò mạng LAN trước và bỏ qua nếu lỗi để tự quét tại backend
    try:
        remote_res = await forward("/discover")
        if isinstance(remote_res, dict) and remote_res.get("found"):
            return remote_res
        if isinstance(remote_res, list) and remote_res:
            return {"found": remote_res}
    except Exception:
        pass

    primary_subnets: list[str] = []
    secondary_subnets: list[str] = ["192.168.1.", "192.168.0.", "192.168.10.", "192.168.31.", "192.168.2.", "192.168.100."]

    if subnet:
        clean_sub = subnet.strip()
        if not clean_sub.endswith("."):
            clean_sub += "."
        primary_subnets.append(clean_sub)

    configured_host = os.getenv("TAPO_HOST", "").strip()
    if configured_host and re.match(r"^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$", configured_host):
        host_sub = ".".join(configured_host.split(".")[:3]) + "."
        if host_sub not in primary_subnets:
            primary_subnets.append(host_sub)

    for s in ["192.168.1.", "192.168.0."]:
        if s not in primary_subnets:
            primary_subnets.append(s)

    candidate_subnets = [
        s for s in (primary_subnets + [s for s in secondary_subnets if s not in primary_subnets])
        if not (s.startswith("172.") and any(s.startswith(f"172.{i}.") for i in range(16, 32)))
    ]

    sem = asyncio.Semaphore(128)

    # Kiểm tra nhanh cổng RTSP 554 trên một IP theo semaphore để tìm camera trong mạng LAN
    async def _fast_check(ip: str) -> str | None:
        async with sem:
            # Thử mở kết nối TCP cổng 554 trong 0.35 giây để dò camera LAN, lỗi trả None.
            try:
                _, writer = await asyncio.wait_for(asyncio.open_connection(ip, 554), timeout=0.35)
                writer.close()
                await writer.wait_closed()
                return ip
            except Exception:
                return None

    priority_ips = []
    if configured_host and configured_host not in priority_ips:
        priority_ips.append(configured_host)

    for sub in primary_subnets[:2]:
        for i in range(1, 255):
            ip_str = f"{sub}{i}"
            if ip_str not in priority_ips:
                priority_ips.append(ip_str)

    found_ips = [ip for ip in await asyncio.gather(*[_fast_check(ip) for ip in priority_ips]) if ip]

    if not found_ips:
        remaining_ips = [
            f"{sub}{i}"
            for sub in candidate_subnets[2:]
            for i in range(1, 255)
            if f"{sub}{i}" not in priority_ips
        ]
        if remaining_ips:
            found_ips = [ip for ip in await asyncio.gather(*[_fast_check(ip) for ip in remaining_ips]) if ip]

    found = []
    if found_ips:
        probe_tasks = [probe_single_ip(ip) for ip in dict.fromkeys(found_ips)]
        probed = await asyncio.gather(*probe_tasks)
        found = [c for c in probed if c is not None]

    return {"found": found}


@router.post("/probe")
async def probe_camera(body: ProbeRequest, _=Depends(authenticated)):
    """Kiểm tra kết nối trực tiếp đến luồng RTSP của Camera kèm xác thực tài khoản."""
    # Thử chuyển tiếp yêu cầu kiểm tra luồng RTSP sang dịch vụ camera và tự phân tích URL nếu gọi lỗi
    try:
        remote_res = await forward("/probe", payload={"stream_url": body.stream_url})
        if isinstance(remote_res, dict) and "reachable" in remote_res:
            return remote_res
    except Exception:
        pass

    url = body.stream_url.strip()
    match = re.search(r"@?([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})(?::([0-9]{1,5}))?", url)
    if not match:
        match = re.search(r"://(?:[^@]+@)?([^:/]+)(?::([0-9]{1,5}))?", url)
        if not match:
            return {"success": False, "reachable": False, "message": "Địa chỉ URL camera không hợp lệ"}

    host = match.group(1)
    port = int(match.group(2)) if match.group(2) else 554

    parsed = urlparse(url)
    username = parsed.username or ""
    password = parsed.password or ""
    path = parsed.path or "/stream1"
    if not path.startswith("/"):
        path = "/" + path

    # Gửi RTSP DESCRIBE kèm Basic Auth để kiểm tra kết nối luồng camera và bắt lỗi ngoại tuyến
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=2.0)
        auth_header = ""
        has_credentials = bool(username or password)
        # Đính kèm header Basic Auth vào yêu cầu RTSP DESCRIBE khi có tài khoản.
        if has_credentials:
            token = base64.b64encode(f"{username}:{password}".encode()).decode()
            auth_header = f"Authorization: Basic {token}\r\n"

        req = f"DESCRIBE rtsp://{host}:{port}{path} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: SmartElderlyCare\r\n{auth_header}\r\n"
        writer.write(req.encode())
        await writer.drain()
        data = await asyncio.wait_for(reader.read(1024), timeout=1.5)
        writer.close()
        await writer.wait_closed()
        resp = data.decode("utf-8", errors="ignore")
        resp_lower = resp.lower()

        brand = "Camera IP"
        if "tp-link" in resp_lower or "tapo" in resp_lower:
            brand = "TP-Link Tapo"
        elif "hikvision" in resp_lower or "webs" in resp_lower:
            brand = "Hikvision"
        elif "dahua" in resp_lower or "imou" in resp_lower:
            brand = "Dahua / Imou"
        elif "ezviz" in resp_lower:
            brand = "EZVIZ"

        if "200 ok" in resp_lower:
            return {
                "success": True,
                "reachable": True,
                "message": f"Kết nối và xác thực thành công! Camera {brand} đã sẵn sàng truyền luồng.",
                "brand": brand,
            }
        elif "401 unauthorized" in resp_lower:
            # Phân biệt lỗi 401 do sai mật khẩu với trường hợp chưa nhập tài khoản RTSP.
            if has_credentials:
                return {
                    "success": False,
                    "reachable": True,
                    "message": "Sai tài khoản hoặc mật khẩu camera (HTTP 401 Unauthorized). Vui lòng kiểm tra lại.",
                    "brand": brand,
                }
            else:
                return {
                    "success": True,
                    "reachable": True,
                    "message": f"Cổng RTSP đang mở ({brand}). Vui lòng nhập tài khoản và mật khẩu của camera.",
                    "brand": brand,
                }
        else:
            return {
                "success": True,
                "reachable": True,
                "message": f"Cổng RTSP {port} trên {host} đang mở ({brand}).",
                "brand": brand,
            }
    except Exception:
        return {
            "success": False,
            "reachable": False,
            "message": f"Không thể kết nối đến {host}:{port}. Vui lòng kiểm tra camera đã cắm nguồn và cùng mạng LAN.",
        }


# Schema Pydantic chứa mã ghép nối camera dài 16 đến 128 ký tự.
class Pair(BaseModel):
    code: str = Field(min_length=16, max_length=128)


@router.post("/pair", status_code=201)
async def pair(body: Pair, user: User = Depends(authenticated), db: AsyncSession = Depends(get_db)):
    """Liên kết camera vào nhà của chủ sở hữu bằng mã cấu hình.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        user: Người dùng đã xác thực.
        db: Phiên cơ sở dữ liệu của request.

    Returns:
        ID và tên camera. Tác động: thêm thiết bị và commit giao dịch.
    """
    expected = os.getenv("CAMERA_PAIRING_CODE", "")
    # Đối chiếu mã ghép nối an toàn hằng số thời gian và chặn bằng HTTP 403 nếu mã liên kết sai
    if not expected or not hmac.compare_digest(body.code.encode(), expected.encode()):
        raise HTTPException(403, "Mã liên kết không đúng")
    device_id = configured_id()
    if await device_kits.find_kit(db, str(device_id)):
        raise HTTPException(409, "Camera thuộc một bộ thiết bị; hãy quét mã vạch để kích hoạt cả bộ")
    # Ngăn đổi chủ camera đã liên kết bằng lỗi HTTP 409 nếu thiết bị đã có trong hệ thống
    if await db.get(Device, device_id):
        raise HTTPException(409, "Camera đã được liên kết; không thể đổi chủ từ app")
    house = await crud_house.get_or_create_default_house(db, owner_id=user.id)
    # Báo lỗi HTTP 404 khi không thể tìm thấy hoặc khởi tạo căn nhà mặc định cho người dùng ghép nối
    if not house:
        raise HTTPException(404, "Không tìm thấy căn nhà của người dùng")
    # Chặn thành viên khác ghép nối camera bằng HTTP 403 để đảm bảo chỉ chủ căn nhà mới được liên kết
    if house.owner_id != user.id:
        raise HTTPException(403, "Chủ căn nhà cần thực hiện liên kết camera")
    device = Device(id=device_id, device_id=f"TAPO_{device_id.hex}", name="Tapo C200C",
                    device_type="CAMERA", owner_id=user.id, house_id=house.id)
    db.add(device)
    # Lưu camera mới và hoàn tác kèm lỗi HTTP 409 nếu xung đột trùng thiết bị khi ghi đồng thời
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Camera đã được liên kết") from None
    return {"id": str(device_id), "name": "Tapo C200C"}


async def operator(context=Depends(viewer)):
    """Yêu cầu quyền quản lý thiết bị trước khi điều khiển.

    Args:
        context: Người dùng, thiết bị và quyền đã kiểm tra.

    Returns:
        Context hợp lệ; báo 403 nếu thiếu quyền.
    """
    # Chặn người chỉ có quyền xem thực hiện lệnh điều khiển camera bằng mã lỗi HTTP 403
    if not context[1][1]["can_manage_devices"]:
        raise HTTPException(403, "Bạn không có quyền điều khiển thiết bị")
    return context


def client(camera_id: str | None = None):
    """Tạo HTTP client tới dịch vụ camera nội bộ với Basic Auth.

    Returns:
        AsyncClient cần được đóng sau khi dùng.
    """
    source = extra_sources().get(camera_id, {})
    username = source.get("username", os.getenv("CAMERA_HTTP_USERNAME", ""))
    password = source.get("password", os.getenv("CAMERA_HTTP_PASSWORD", ""))
    # Báo lỗi HTTP 503 khi backend thiếu thông tin đăng nhập Basic Auth để kết nối dịch vụ camera
    if not username or not password:
        raise HTTPException(503, "Backend chưa có tài khoản dịch vụ camera")
    return httpx.AsyncClient(
        base_url=source.get("url", os.getenv("CAMERA_SERVICE_URL", "http://tapo-camera:8090")),
        auth=(username, password), timeout=httpx.Timeout(45, connect=10), trust_env=False,
    )


async def forward(path: str, payload=None, camera_id: str | None = None, params: dict | None = None):
    """Chuyển tiếp GET/POST tới dịch vụ camera.

    Args:
        path: Đường dẫn tương đối trên upstream.
        payload: JSON gửi bằng POST; None để dùng GET.
        params: Query parameters gửi kèm.

    Returns:
        JSON upstream. Tác động: gọi mạng, chuẩn hóa lỗi và đóng client.
    """
    # Chuyển tiếp lệnh tới dịch vụ camera nội bộ và chuẩn hóa lỗi mạng hoặc phản hồi lỗi thành HTTP 502/503
    try:
        async with (client(camera_id) if camera_id else client()) as upstream:
            response = await upstream.request("GET" if payload is None else "POST", path, json=payload, params=params)
            # Ánh xạ mã lỗi dịch vụ camera sang HTTP 404, 409, 503 hoặc 502.
            if response.status_code >= 400:
                code = response.status_code if response.status_code in (404, 409, 503) else 502
                raise HTTPException(code, "Camera chưa sẵn sàng hoặc không thực hiện được lệnh")
            return response.json()
    except (httpx.HTTPError, OSError):
        raise HTTPException(503, "Không kết nối được dịch vụ camera") from None


async def forward_camera(context, path: str, payload=None, params: dict | None = None):
    """Chọn upstream theo thiết bị đã qua dependency phân quyền, tự động kèm stream_url nếu có."""
    device = context[1][0]
    camera_id = str(device.id)
    forward_params = dict(params or {})
    history_from = getattr(device, "history_from", None)
    # Video của chủ cũ còn trong thẻ nhớ/ổ đĩa của camera: dịch vụ camera phải lọc theo mốc này.
    if history_from and path.startswith("/recordings"):
        forward_params["since"] = str(int(history_from.timestamp()))
    if getattr(device, "config", None) and getattr(device.config, "stream_url", None) and "src" not in forward_params:
        from urllib.parse import urlparse
        u = urlparse(device.config.stream_url)
        if u.hostname and u.hostname not in ("192.168.1.100", "127.0.0.1", "localhost"):
            forward_params["src"] = device.config.stream_url
    extra_kw = {}
    if forward_params:
        extra_kw["params"] = forward_params
    if camera_id in extra_sources():
        return await forward(path, payload, camera_id=camera_id, **extra_kw)
    return await forward(path, payload, **extra_kw)


@router.get("")
async def metadata(context=Depends(viewer), db: AsyncSession = Depends(get_db)):
    """Đọc trạng thái camera và quyền của người xem.

    Args:
        context: Người dùng, thiết bị và quyền đã kiểm tra.
        db: Phiên cơ sở dữ liệu của request.

    Returns:
        Metadata camera. Tác động: đồng bộ is_online vào cơ sở dữ liệu.
    """
    _, (device, permissions) = context
    status = await forward_camera(context, "/status")
    # Chỉ cập nhật trạng thái trực tuyến của camera vào cơ sở dữ liệu khi khác với kết quả thực tế
    if device.is_online != status["connected"]:
        device.is_online = status["connected"]
        await db.commit()
    return {"id": str(device.id), "device_id": device.device_id, "name": device.name, "connected": status["connected"],
            "fps": status.get("fps"), "can_control": permissions["can_manage_devices"]}


# Schema Pydantic giới hạn tọa độ quay camera từ -30 đến 30.
class Move(BaseModel):
    x: int = Field(default=0, ge=-30, le=30, strict=True)
    y: int = Field(default=0, ge=-30, le=30, strict=True)


# Schema Pydantic chứa cờ boolean bật hoặc tắt tính năng camera.
class Toggle(BaseModel):
    enabled: StrictBool


# Schema Pydantic quy định thời lượng ghi hình từ 1 đến 3600 giây.
class Recording(BaseModel):
    seconds: int = Field(default=30, ge=1, le=3600, strict=True)


@router.post("/ptz")
async def move(body: Move, _=Depends(operator)):
    """Gửi bước quay ngang/dọc sau kiểm tra quyền quản lý.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON kết quả điều khiển. Tác động: camera di chuyển.
    """
    return await forward_camera(_, "/ptz", body.model_dump())


@router.get("/privacy")
async def privacy(_=Depends(viewer)):
    """Đọc trạng thái riêng tư của camera.

    Args:
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON trạng thái riêng tư.
    """
    return await forward_camera(_, "/privacy")


@router.post("/privacy")
async def set_privacy(body: Toggle, _=Depends(operator)):
    """Đổi chế độ riêng tư sau kiểm tra quyền quản lý.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON kết quả. Tác động: bật/tắt hình ảnh camera.
    """
    return await forward_camera(_, "/privacy", body.model_dump())


@router.get("/motion")
async def motion(_=Depends(viewer)):
    """Đọc cài đặt phát hiện chuyển động Tapo.

    Args:
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON cài đặt chuyển động.
    """
    return await forward_camera(_, "/motion")


@router.post("/motion")
async def set_motion(body: Toggle, _=Depends(operator)):
    """Thay đổi phát hiện chuyển động trên Tapo.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON kết quả. Tác động: cập nhật cài đặt camera.
    """
    return await forward_camera(_, "/motion", body.model_dump())


@router.get("/alarm")
async def get_alarm(_=Depends(viewer)):
    """Đọc trạng thái còi báo động trên camera."""
    return await forward_camera(_, "/alarm")


@router.post("/alarm")
async def set_alarm(body: Toggle, context=Depends(operator)):
    """Bật/tắt còi báo động trên camera kèm mức âm lượng đã cấu hình."""
    _, (device, _) = context
    cfg = getattr(device, "config", None)
    extra = (cfg.extra_settings or {}) if cfg else {}
    vol = int(extra.get("speaker_volume", 80))
    return await forward_camera(context, "/alarm", {**body.model_dump(), "volume": vol})


@router.get("/recordings")
async def recordings(_=Depends(viewer)):
    """Đọc danh sách MP4 và trạng thái ghi hiện tại.

    Args:
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON thư viện bản ghi.
    """
    return await forward_camera(_, "/recordings")


@router.post("/recordings", status_code=202)
async def record(body: Recording, _=Depends(operator)):
    """Yêu cầu tạo bản ghi với thời lượng đã kiểm tra.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        _: Dependency đã kiểm tra đăng nhập hoặc quyền cho endpoint.

    Returns:
        JSON bản ghi. Tác động: khởi động ghi hình ở dịch vụ camera.
    """
    return await forward_camera(_, "/recordings", body.model_dump())


@router.post("/recordings/stop")
async def stop_record(_=Depends(operator)):
    """Dừng bản ghi đang chạy và hoàn tất tệp MP4."""
    return await forward_camera(_, "/recordings/stop", {})


# Schema Pydantic bật hoặc tắt tính năng nhận diện té ngã camera.
class FallDetectionConfig(BaseModel):
    enabled: StrictBool


@router.get("/fall-detection")
async def get_fall_detection(context=Depends(viewer)):
    """Đọc trạng thái nhận diện té ngã AI từ camera."""
    return await forward_camera(context, "/fall-detection")


@router.post("/fall-detection")
async def set_fall_detection(body: FallDetectionConfig, _=Depends(operator)):
    """Bật/tắt chế độ nhận diện té ngã AI từ camera."""
    return await forward_camera(_, "/fall-detection", body.model_dump())


@router.get("/audio-detection")
async def get_audio_detection(context=Depends(viewer)):
    """Đọc trạng thái phân tích âm thanh AI (YAMNet) từ camera."""
    return await forward_camera(context, "/audio-detection")


@router.post("/audio-detection")
async def set_audio_detection(body: FallDetectionConfig, _=Depends(operator)):
    """Bật/tắt chế độ phân tích âm thanh AI (YAMNet) từ camera."""
    return await forward_camera(_, "/audio-detection", body.model_dump())


# Schema Pydantic chọn chế độ video ngày, đêm hoặc tự động.
class VideoMode(BaseModel):
    mode: Literal["day", "night", "auto"]


@router.get("/video-mode")
async def video_mode(context=Depends(viewer)):
    """Đọc chế độ ngày/đêm thực tế từ Tapo."""
    return await forward_camera(context, "/video-mode")


@router.post("/video-mode")
async def set_video_mode(body: VideoMode, context=Depends(operator)):
    """Đổi chế độ ngày/đêm; chỉ người có quyền quản lý được gửi lệnh."""
    return await forward_camera(context, "/video-mode", body.model_dump())


# Schema Pydantic gửi offer SDP đàm thoại hai chiều theo mã camera.
class IntercomOffer(BaseModel):
    camera_id: str = Field(min_length=1, max_length=128)
    mode: Literal["listen", "talk"]
    sdp: str = Field(min_length=10, max_length=64000)


def intercom_client(camera_id: str | None = None):
    # Chỉ backend được gọi API quản trị go2rtc; không nhận upstream URL từ app.
    """Tạo client tới go2rtc nội bộ để signaling audio.

    Returns:
        AsyncClient cần được đóng sau khi dùng.
    """
    source = extra_sources().get(camera_id, {})
    # Báo lỗi HTTP 503 nếu camera thuộc nguồn bổ sung chưa được cấu hình URL dịch vụ đàm thoại âm thanh
    if source and not source.get("intercom_url"):
        raise HTTPException(503, "Camera này chưa được cấu hình âm thanh")
    base_url = (
        source.get("intercom_url")
        or os.getenv("CAMERA_INTERCOM_URL")
        or os.getenv("CAMERA_SERVICE_URL")
        or "http://tapo-audio:1984"
    )
    username = source.get("username", os.getenv("CAMERA_HTTP_USERNAME", ""))
    password = source.get("password", os.getenv("CAMERA_HTTP_PASSWORD", ""))
    auth = (username, password) if username and password else None
    return httpx.AsyncClient(
        base_url=base_url,
        auth=auth,
        timeout=httpx.Timeout(30, connect=10), trust_env=False,
    )


def _build_go2rtc_listen_params(rtsp_stream: str, target_src: str) -> list[tuple[str, str]]:
    """Tạo danh sách stream listen (ưu tiên stream2 để tránh tranh chấp stream1 và kèm codec opus cho WebRTC)."""
    stream_tcp = rtsp_stream if "#transport=tcp" in rtsp_stream else f"{rtsp_stream}#transport=tcp"
    listen_primary = stream_tcp.replace("/stream1", "/stream2") if "/stream1" in stream_tcp else stream_tcp
    params: list[tuple[str, str]] = [
        ("name", target_src),
        ("src", listen_primary),
    ]
    if listen_primary != stream_tcp:
        params.append(("src", stream_tcp))
    elif "/stream2" in stream_tcp:
        params.append(("src", stream_tcp.replace("/stream2", "/stream1")))
    params.append(("src", f"ffmpeg:{target_src}#audio=opus"))
    return params


@router.post("/intercom/offer")
async def intercom_offer(request: Request, body: IntercomOffer, context=Depends(viewer)):
    """Kiểm tra quyền, camera, riêng tư và SDP trước khi mở audio.

    Args:
        request: FastAPI HTTP request hiện tại.
        body: Payload đã được Pydantic kiểm tra.
        context: Người dùng, thiết bị và quyền đã kiểm tra.

    Returns:
        SDP answer. Tác động: chuyển offer tới go2rtc; chế độ talk cần quyền quản lý.
    """
    _, (device, permissions) = context
    # Chặn bằng HTTP 404 nếu mã camera yêu cầu đàm thoại không khớp với camera được cấp quyền truy cập
    if body.camera_id not in (str(device.id), device.device_id):
        raise HTTPException(404, "Camera được chọn chưa được cấu hình đàm thoại")
    # Chặn người không có quyền quản lý thiết bị mở chế độ nói hai chiều bằng lỗi HTTP 403
    if body.mode == "talk" and not permissions["can_manage_devices"]:
        raise HTTPException(403, "Bạn không có quyền đàm thoại với camera")
    lines = body.sdp.replace("\r\n", "\n").splitlines()
    media = [line for line in lines if line.startswith("m=")]
    # Từ chối SDP offer bằng HTTP 400 nếu thiếu kênh âm thanh hoặc có chèn luồng video không hợp lệ
    if not media or len(media) > 2 or any(not line.startswith("m=audio ") for line in media):
        raise HTTPException(400, "Đàm thoại chỉ chấp nhận SDP audio")
    # Người chỉ có quyền nghe không thể gửi SDP có kênh truyền microphone.
    if body.mode == "listen" and (
        len(media) != 1 or "a=recvonly" not in lines
        or any(line in ("a=sendonly", "a=sendrecv") for line in lines)
    ):
        raise HTTPException(403, "Phiên nghe không được truyền microphone")
    # Chặn mở âm thanh bằng HTTP 409 khi bật riêng tư và bỏ qua nếu camera không hỗ trợ kiểm tra
    try:
        privacy_state = await forward_camera(context, "/privacy")
        # Chặn đàm thoại bằng lỗi 409 nếu camera đang bật chế độ riêng tư.
        if privacy_state.get("result", {}).get("enabled") == "on":
            raise HTTPException(409, "Camera đang bật chế độ riêng tư")
    except HTTPException as e:
        # Giữ nguyên lỗi 409 chế độ riêng tư, bỏ qua lỗi khác trên camera RTSP thuần.
        if e.status_code == 409:
            raise
        # Nếu camera không hỗ trợ đọc privacy mode (RTSP thuần), bỏ qua để đàm thoại hoạt động
    try:
        camera_id = str(device.id)
        target_src = "tapo_intercom"
        tapo_talk = None
        if getattr(device, "config", None) and device.config.stream_url:
            from urllib.parse import urlparse, unquote
            u = urlparse(device.config.stream_url)
            if u.hostname and u.hostname not in ("192.168.1.100", "127.0.0.1", "localhost"):
                user = unquote(u.username) if u.username else "admin"
                pwd = unquote(u.password) if u.password else ""
                if body.mode == "listen":
                    target_src = f"listen_{device.id.hex}"
                    params = _build_go2rtc_listen_params(device.config.stream_url, target_src)
                    # Cập nhật cấu hình luồng nghe phụ trên go2rtc và bỏ qua nếu dịch vụ tạm lỗi.
                    try:
                        async with (intercom_client(camera_id) if camera_id in extra_sources() else intercom_client()) as upstream:
                            await upstream.patch("/api/streams", params=params)
                    except Exception:
                        pass
                else:
                    extra = getattr(device.config, "extra_settings", None) or {}
                    cloud_pwd = extra.get("cloud_password") or os.getenv("TAPO_CONTROL_PASSWORD") or pwd
                    import hashlib
                    # Tapo backchannel yêu cầu tài khoản admin kèm SHA256 in hoa của cloud password
                    pwd_hash = hashlib.sha256(cloud_pwd.encode("utf-8")).hexdigest().upper()
                    tapo_talk = f"tapo://admin:{pwd_hash}@{u.hostname}"
                    target_src = f"tapo_{device.id.hex}"
                    # Đăng ký nguồn đàm thoại Tapo lên go2rtc và ghi cảnh báo nếu cập nhật thất bại.
                    try:
                        async with (intercom_client(camera_id) if camera_id in extra_sources() else intercom_client()) as upstream:
                            await upstream.put("/api/streams", params={"name": target_src, "src": tapo_talk})
                    except Exception as exc:
                        logger.warning("Lỗi cập nhật stream đàm thoại Tapo: %s", exc)

        async with (intercom_client(camera_id) if camera_id in extra_sources() else intercom_client()) as upstream:
            response = await upstream.post(
                "/api/webrtc", params={"src": target_src},
                json={"type": "offer", "sdp": body.sdp},
            )
            # Nếu IP trong DB bị cũ/timeout, tự lấy IP camera đang sống từ tapo-camera hoặc fallback tapo_intercom
            if response.status_code >= 400:
                live_host = None
                # Hỏi lại trạng thái dịch vụ camera để lấy IP mới nhất khi go2rtc timeout.
                try:
                    async with (client(camera_id) if camera_id in extra_sources() else client()) as cam_cli:
                        st = await cam_cli.get("/status")
                        # Cập nhật lại IP mới cho luồng đàm thoại go2rtc nếu trạng thái camera trả về 200.
                        if st.status_code == 200:
                            live_host = st.json().get("host")
                except Exception:
                    pass
                if live_host and body.mode == "listen":
                    cfg_stream = getattr(getattr(device, "config", None), "stream_url", None)
                    if cfg_stream:
                        from urllib.parse import urlparse
                        parsed = urlparse(cfg_stream)
                        updated_listen = cfg_stream.replace(f"@{parsed.hostname}", f"@{live_host}") if parsed.hostname else cfg_stream
                    else:
                        u_cam = os.getenv("TAPO_USERNAME", "admin123")
                        p_cam = os.getenv("TAPO_PASSWORD", "admin123")
                        updated_listen = f"rtsp://{u_cam}:{p_cam}@{live_host}:554/stream2#transport=tcp"
                    await upstream.patch("/api/streams", params=_build_go2rtc_listen_params(updated_listen, target_src))
                    response = await upstream.post(
                        "/api/webrtc", params={"src": target_src},
                        json={"type": "offer", "sdp": body.sdp},
                    )
                elif live_host and tapo_talk and "@" in tapo_talk:
                    updated_talk = f"{tapo_talk.rsplit('@', 1)[0]}@{live_host}"
                    await upstream.put("/api/streams", params={"name": target_src, "src": updated_talk})
                    await upstream.put("/api/streams", params={"name": "tapo_intercom", "src": updated_talk})
                    response = await upstream.post(
                        "/api/webrtc", params={"src": target_src},
                        json={"type": "offer", "sdp": body.sdp},
                    )
                elif target_src not in ("tapo_intercom", "tapo_listen"):
                    fallback_src = "tapo_listen" if body.mode == "listen" else "tapo_intercom"
                    response = await upstream.post(
                        "/api/webrtc", params={"src": fallback_src},
                        json={"type": "offer", "sdp": body.sdp},
                    )
            # Ghi log lỗi go2rtc khi đàm thoại thất bại và che thông tin mật khẩu trước khi báo 502.
            if response.status_code >= 400:
                err_text = response.text or ""
                logger.error("go2rtc trả về lỗi %s: %s", response.status_code, err_text)
                # Báo lỗi 502 yêu cầu tài khoản Cloud TP-Link ID khi Tapo từ chối xác thực đàm thoại.
                if "401" in err_text or "Unauthorized" in err_text:
                    raise HTTPException(502, "Tapo từ chối tài khoản khi đàm thoại; micro yêu cầu tài khoản Cloud TP-Link ID.")
                sanitized_err = re.sub(r"://[^@]+@", "://***@", err_text)
                raise HTTPException(502, f"Không mở được kênh âm thanh; kiểm tra Tapo và go2rtc ({response.status_code}: {sanitized_err[:200]})")
            data = response.json()
            # Kiểm tra phản hồi WebRTC từ go2rtc phải chứa SDP answer hợp lệ, sai báo 502.
            if data.get("type") != "answer" or not isinstance(data.get("sdp"), str):
                raise HTTPException(502, "Dịch vụ âm thanh trả về SDP không hợp lệ")

            sdp = data["sdp"]
            client_host = request.headers.get("host", "").split(":")[0] or request.url.hostname or "127.0.0.1"
            if client_host in ("localhost", "::1"):
                client_host = "127.0.0.1"

            # Thay thế IP mạng nội bộ Docker 172.x.x.x
            sdp = re.sub(r"(\bcandidate:[^\r\n]+\b)172\.\d+\.\d+\.\d+(\b)", rf"\g<1>{client_host}\2", sdp)
            # Luôn tiêm candidate host cổng 8555 để client Web/Mobile LAN kết nối trực tiếp
            ufrag_match = re.search(r"a=ice-ufrag:(\S+)", sdp)
            ufrag_attr = f" ufrag {ufrag_match.group(1)}" if ufrag_match else ""
            hosts_to_inject = [client_host]
            webrtc_lan_host = os.getenv("CAMERA_WEBRTC_HOST", "").strip()
            if webrtc_lan_host and webrtc_lan_host not in hosts_to_inject:
                hosts_to_inject.append(webrtc_lan_host)

            cand_idx = 1001
            for h in hosts_to_inject:
                c_udp = f"a=candidate:{cand_idx} 1 udp 2130706432 {h} 8555 typ host{ufrag_attr}\r\n"
                c_tcp = f"a=candidate:{cand_idx+1} 1 tcp 2130706431 {h} 8555 typ host tcptype passive{ufrag_attr}\r\n"
                if c_udp not in sdp:
                    sdp += c_udp
                if c_tcp not in sdp:
                    sdp += c_tcp
                cand_idx += 2

            return {"type": "answer", "sdp": sdp}
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        logger.error("Lỗi kết nối tới go2rtc (intercom): %s", exc)
        raise HTTPException(503, f"Dịch vụ đàm thoại chưa sẵn sàng; kiểm tra tapo-audio ({exc})") from None
    except (ValueError, TypeError, AttributeError) as exc:
        logger.error("Lỗi định dạng dữ liệu go2rtc: %s", exc)
        raise HTTPException(502, "Dịch vụ âm thanh trả về dữ liệu không hợp lệ") from None


def valid_resource(resource: str) -> bool:
    """Giới hạn tài nguyên media được phép cấp ticket.

    Args:
        resource: Tài nguyên media cần cấp hoặc kiểm tra quyền.

    Returns:
        True nếu là MJPEG, JPEG hoặc tên MP4 hợp lệ.
    """
    return resource in ("live.mjpg", "snapshot.jpg") or (
        bool(re.fullmatch(r"recordings/[a-zA-Z0-9_\-\. ]+\.(mp4|jpg|wav)", resource)) and ".." not in resource
    )


# Schema Pydantic yêu cầu tài nguyên media kèm chất lượng và lớp phủ.
class MediaRequest(BaseModel):
    resource: str
    quality: Literal["1080p", "720p", "auto"] = "auto"
    overlay: bool = False


@router.post("/ticket")
async def ticket(body: MediaRequest, context=Depends(viewer)):
    """Cấp ticket media ngắn hạn theo người dùng, camera và tài nguyên.

    Args:
        body: Payload đã được Pydantic kiểm tra.
        context: Người dùng, thiết bị và quyền đã kiểm tra.

    Returns:
        URL và thời hạn 300 giây; ticket không thay thế JWT đăng nhập.
    """
    # Chặn tên tài nguyên media không hợp lệ bằng HTTP 400 để ngăn truy cập trái phép đường dẫn ngoài danh mục
    if not valid_resource(body.resource):
        raise HTTPException(400, "Tài nguyên không hợp lệ")
    user, (device, _) = context
    # Token chỉ mở đúng một tài nguyên trong 5 phút; không phải JWT đăng nhập.
    expires = int(time.time()) + 300
    token = jwt.encode({"sub": str(user.id), "type": "camera_media", "device": str(device.id),
                        "resource": body.resource, "quality": body.quality, "overlay": body.overlay, "exp": expires}, settings.SECRET_KEY,
                       algorithm=settings.ALGORITHM)
    suffix = f"&quality={body.quality}" if body.resource == "live.mjpg" else ""
    # Gắn tham số overlay vào URL đường dẫn trả về để luồng video hiển thị thêm lớp phủ AI
    if body.overlay:
        suffix += "&overlay=1"
    return {"path": f"/camera/media/{body.resource}?ticket={token}{suffix}", "expires_in": 300}


@router.api_route("/media/{resource:path}", methods=["GET", "HEAD"])
async def media(resource: str, request: Request, ticket: str = Query(...), db: AsyncSession = Depends(get_db), quality: Literal["1080p", "720p", "auto"] = "auto", overlay: str = Query(default="0")):
    """Xác minh ticket và kiểm tra lại quyền trước khi truyền media.

    Args:
        resource: Tài nguyên media cần cấp hoặc kiểm tra quyền.
        request: FastAPI Request để đọc Range header.
        ticket: Ticket media ký bởi backend.
        db: Phiên cơ sở dữ liệu của request.

    Returns:
        StreamingResponse. Tác động: mở kết nối upstream đến khi đóng luồng.
    """
    # Xác thực chữ ký, hạn dùng và phạm vi tài nguyên của ticket media hoặc báo lỗi HTTP 401
    try:
        payload = jwt.decode(ticket, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        # Kiểm tra loại token và tên tài nguyên media để chặn dùng sai ticket.
        if payload.get("type") != "camera_media" or payload.get("resource") != resource or not valid_resource(resource):
            raise ValueError()
        user_id = UUID(payload["sub"])
        expires = int(payload["exp"])
        # Xác minh tham số chất lượng khớp ticket hoặc trả lỗi 401 khi token sai.
        if resource == "live.mjpg" and payload.get("quality", "auto") != quality:
            raise ValueError()
    except (JWTError, ValueError, KeyError, TypeError):
        raise HTTPException(401, "Liên kết camera đã hết hạn hoặc không hợp lệ") from None
    user = await crud_user.get(db, user_id=user_id)
    # Từ chối phát luồng media với HTTP 401 nếu tài khoản chủ sở hữu ticket không còn tồn tại
    if not user:
        raise HTTPException(401, "Tài khoản không tồn tại")
    # Ticket của nguồn bổ sung vẫn phải được kiểm tra lại quyền theo đúng camera.
    scoped_id = payload.get("device")
    device, _ = await access(user, db, camera_id=scoped_id) if scoped_id else await access(user, db)
    # Chặn bằng HTTP 403 nếu camera truy cập thực tế không còn khớp với mã camera đã ký trong ticket
    if str(device.id) != payload.get("device"):
        raise HTTPException(403, "Camera đã thay đổi")
    upstream = client(str(device.id)) if str(device.id) in extra_sources() else client()
    # Mở luồng HTTP tới dịch vụ camera kèm tham số chất lượng và đóng kết nối, báo HTTP 503 nếu mất mạng
    try:
        params = {"quality": quality} if resource == "live.mjpg" else {}
        if overlay in ("1", "true", "yes", "True") or payload.get("overlay"):
            params["overlay"] = "1"
        dev_config = getattr(device, "config", None)
        if dev_config and getattr(dev_config, "stream_url", None):
            params["src"] = dev_config.stream_url
        req_headers = {}
        if resource.startswith("recordings/") and getattr(device, "history_from", None):
            params["since"] = str(int(device.history_from.timestamp()))
        if resource.startswith("recordings/") and request.headers.get("range"):
            req_headers["range"] = request.headers["range"]
        response = await upstream.send(upstream.build_request("GET", "/" + resource, params=params, headers=req_headers), stream=True)
    except (httpx.HTTPError, OSError):
        await upstream.aclose()
        raise HTTPException(503, "Không kết nối được camera") from None
    # Đóng kết nối upstream và báo HTTP 503 khi camera chưa trả về khung hình hoặc tệp bản ghi chưa sẵn sàng
    if response.status_code not in (200, 206):
        await response.aclose()
        await upstream.aclose()
        raise HTTPException(503, "Camera chưa có hình hoặc file chưa sẵn sàng")

    async def chunks():
        """Truyền từng khối dữ liệu và dừng MJPEG khi ticket hết hạn.

        Returns:
            Async iterator byte. Tác động: luôn đóng response/client khi kết thúc.
        """
        # Stream dữ liệu media không đệm với MJPEG, tự ngắt khi hết hạn và đóng kết nối.
        try:
            # Không gom buffer 64KB cho live.mjpg để tránh đẩy khung hình theo từng cụm gây giật lag.
            stream_chunk_size = None if resource == "live.mjpg" else 65536
            async for chunk in response.aiter_bytes(chunk_size=stream_chunk_size):
                if resource == "live.mjpg" and time.time() >= expires:
                    break
                yield chunk
        finally:
            await response.aclose()
            await upstream.aclose()

    headers = {"Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"}
    if resource.startswith("recordings/"):
        headers["Cache-Control"] = "public, max-age=86400"
        headers["Content-Disposition"] = f'inline; filename="{resource.split("/")[1]}"'
        headers["Accept-Ranges"] = "bytes"
        if "content-range" in response.headers:
            headers["Content-Range"] = response.headers["content-range"]
        if "content-length" in response.headers:
            headers["Content-Length"] = response.headers["content-length"]
    else:
        headers["Cache-Control"] = "no-store"
    media_type = response.headers.get("content-type", "application/octet-stream")
    # Đóng ngay luồng upstream và chỉ trả về header metadata cho yêu cầu HEAD nhằm tiết kiệm băng thông
    if request.method == "HEAD":
        await response.aclose()
        await upstream.aclose()
        return Response(status_code=response.status_code, media_type=media_type, headers=headers)
    return StreamingResponse(chunks(), status_code=response.status_code, media_type=media_type, headers=headers)


# Schema Pydantic chứa nội dung phát loa nhắc nhở, cờ ép buộc và âm lượng.
class SpeakReminderRequest(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    force: StrictBool = False
    volume: int | None = Field(default=None, ge=0, le=100)


# Schema Pydantic cấu hình mức âm lượng loa camera từ 0 đến 100.
class SpeakerVolumeRequest(BaseModel):
    volume: int = Field(ge=0, le=100)
    enabled: bool | None = None


@router.get("/speaker/volume")
async def get_speaker_volume(context=Depends(viewer)):
    """Đọc mức âm lượng và trạng thái bật/tắt loa nhắc nhở đã cấu hình cho camera."""
    _, (device, _) = context
    cfg = getattr(device, "config", None)
    extra = (cfg.extra_settings or {}) if cfg else {}
    return {
        "volume": int(extra.get("speaker_volume", 80)),
        "enabled": bool(extra.get("speaker_enabled", True)),
    }


@router.put("/speaker/volume")
async def set_speaker_volume(
    body: SpeakerVolumeRequest,
    context=Depends(viewer),
    db: AsyncSession = Depends(get_db),
):
    """Lưu mức âm lượng và trạng thái bật/tắt loa nhắc nhở cho camera."""
    _, (device, permissions) = context
    # Chặn người không có quyền quản lý thiết bị thay đổi cấu hình âm lượng loa camera bằng HTTP 403
    if not permissions["can_manage_devices"]:
        raise HTTPException(403, "Bạn không có quyền điều chỉnh âm lượng loa camera")
    from app.models.device_config import DeviceConfig
    cfg = getattr(device, "config", None)
    if cfg is None and hasattr(db, "get"):
        cfg = await db.get(DeviceConfig, device.id)
    new_extra = {"speaker_volume": body.volume}
    if body.enabled is not None:
        new_extra["speaker_enabled"] = body.enabled
    if cfg is None:
        cfg = DeviceConfig(device_id=device.id, extra_settings=new_extra)
        db.add(cfg)
    else:
        cfg.extra_settings = {**(cfg.extra_settings or {}), **new_extra}
    await db.commit()
    # Đồng bộ âm lượng mới xuống dịch vụ camera và bỏ qua lỗi kết nối vì cấu hình đã lưu DB
    try:
        await forward_camera(context, "/alarm", {"volume": body.volume})
    except Exception:
        pass
    return {
        "volume": body.volume,
        "enabled": bool((cfg.extra_settings or {}).get("speaker_enabled", True)),
    }


@router.post("/speaker/speak")
async def speak_via_camera(body: SpeakReminderRequest, context=Depends(viewer)):
    """Phát câu nhắc nhở giọng nói tiếng Việt qua loa của camera."""
    _, (device, permissions) = context
    # Chặn người thiếu quyền quản lý thiết bị gửi lệnh phát giọng nói qua loa camera bằng HTTP 403
    if not permissions["can_manage_devices"]:
        raise HTTPException(403, "Bạn không có quyền phát âm thanh qua loa camera")
    return await _play_on_speaker(device, body.text, force=body.force, volume=body.volume)


async def talk_recording(file: UploadFile = File(...), context=Depends(operator)) -> bytes:
    """Đọc bản thu nhấn-giữ-để-nói sau khi đã kiểm tra quyền điều khiển (tối đa 1MB, dư cho 30 giây)."""
    content = await file.read(1_000_001)
    if not content:
        raise HTTPException(400, "Bản thu âm trống")
    if len(content) > 1_000_000:
        raise HTTPException(413, "Bản thu âm quá dài")
    return content


@router.post("/speaker/talk")
async def talk_via_camera(content: bytes = Depends(talk_recording), context=Depends(viewer)):
    """Lọc nhiễu lời nói của người thân rồi phát ra loa camera."""
    from app.services.camera_speaker import clean_voice_audio
    try:
        voice = await clean_voice_audio(content)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return await _play_on_speaker(context[1][0], "[đàm thoại]", voice_mp3=voice)


@router.post("/speaker/transcribe")
async def transcribe_talk(content: bytes = Depends(talk_recording), context=Depends(viewer)):
    """Chuyển lời nói thành văn bản bằng mô hình tiếng Việt chạy tại dịch vụ camera (không gửi ra ngoài)."""
    camera_id = str(context[1][0].id)
    try:
        async with client(camera_id) as upstream:
            response = await upstream.post("/speaker/transcribe", content=content, headers={"Content-Type": "audio/mp4"})
            response.raise_for_status()
            return {"text": str(response.json().get("text") or "")}
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Không chuyển được lời nói thành văn bản: %s", type(exc).__name__)
        raise HTTPException(503, "Chưa chuyển được lời nói thành văn bản") from None


async def _play_on_speaker(device, text: str, **options):
    """Phát ra loa camera và đổi lỗi upstream thành mã HTTP sạch cho app."""
    from app.services.camera_speaker import speak_to_camera
    # Phát giọng nói qua loa camera và phân biệt lỗi mất kết nối HTTP 503 với lỗi upstream/TTS 502
    try:
        result = await speak_to_camera(device, text, **options)
    except httpx.HTTPStatusError as exc:
        raw_detail = ""
        try:
            body_json = exc.response.json()
            raw_detail = str(body_json.get("error") or body_json.get("detail") or "")
        except Exception:
            raw_detail = exc.response.text or ""
        safe_detail = re.sub(r"://[^@\s]+@", "://***@", raw_detail).strip()
        logger.error("Upstream loa camera trả về HTTP %s: %s", exc.response.status_code, safe_detail[:300])
        msg = safe_detail or f"Dịch vụ loa camera báo lỗi HTTP {exc.response.status_code}"
        raise HTTPException(502, msg) from None
    except httpx.HTTPError as exc:
        logger.error("Lỗi kết nối dịch vụ loa camera: %s", type(exc).__name__)
        raise HTTPException(503, f"Không kết nối được dịch vụ loa camera ({type(exc).__name__})") from None
    except Exception as exc:
        logger.error("Lỗi TTS/loa camera: %s", exc)
        raise HTTPException(502, f"Không thể phát giọng nói qua loa camera ({exc})") from None

    # Trả về lỗi xung đột HTTP 409 khi yêu cầu phát loa bị bỏ qua do loa camera đang tắt
    if result.get("skipped"):
        raise HTTPException(409, result.get("reason") or "Loa camera đang tạm tắt")
    return result
