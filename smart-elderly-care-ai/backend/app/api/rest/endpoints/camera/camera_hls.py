"""
TỔNG QUAN FILE: camera_hls.py (backend/app/api/rest/endpoints/camera/camera_hls.py)
- Vai trò: Tạo và phục vụ phiên phát lại video HLS (M3U8 + các đoạn `.ts`) có giới hạn cửa sổ tối đa 30 phút
  và kiểm tra quyền truy cập camera theo từng hộ gia đình.
- Ai gọi: Trình phát lại lịch sử camera trên Mobile App (`ArchivePlayer`) thông qua `/api/v1/camera/archive/hls`.
- Luồng xử lý chính: Thử mở phiên trực tiếp từ thẻ nhớ MicroSD trên camera upstream -> nếu camera offline thì lấy phân đoạn
  từ DB + S3 (`recordings`), cấp JWT ticket (`type="camera_hls"`), dựng playlist `.m3u8` và cache phân đoạn trên RAM.
"""
import asyncio
import hashlib
import math
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from jose import JWTError, jwt
from pydantic import AwareDatetime
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.rest.endpoints.camera.camera import access, viewer
from app.core.config import settings
from app.core.database import get_db
from app.crud.crud_user import crud_user
from app.models.camera_recording import CameraRecording
from app.services.storage import video_storage

router = APIRouter()
media_slots = asyncio.Semaphore(12)
PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}
SEGMENT_HEADERS = {"Cache-Control": "private, max-age=3600", "Referrer-Policy": "no-referrer"}

_segment_cache = OrderedDict()
_segment_lock = threading.Lock()
_SEGMENT_CACHE_MAX = 512
_inflight_segments: dict[tuple, threading.Event] = {}

_session_cache = OrderedDict()
_session_lock = threading.Lock()
_SESSION_CACHE_MAX = 32
_edge_unreachable_until: dict[str, float] = {}


async def recordings(db, device_id, start, end):
    """
    Truy vấn tối đa 1800 phân đoạn ghi hình (`kind == 'segment'`) của một camera trong khoảng `[start, end)`.

    - db: Phiên làm việc cơ sở dữ liệu.
    - device_id: UUID camera cần lấy danh sách phân đoạn.
    - start, end: Mốc thời gian bắt đầu và kết thúc (có múi giờ).
    Trả về: Danh sách `CameraRecording` đã sắp xếp theo thời gian; ném HTTP 400 nếu vượt quá 1800 phân đoạn.
    """
    result = await db.execute(select(CameraRecording).where(
        CameraRecording.device_id == device_id, CameraRecording.kind == "segment",
        CameraRecording.started_at >= start, CameraRecording.started_at < end,
    ).order_by(CameraRecording.started_at, CameraRecording.id).limit(1801))
    rows = list(result.scalars())
    # Giới hạn tối đa 1800 phân đoạn mỗi phiên phát lại và báo lỗi 400 nếu vượt ngưỡng.
    if len(rows) > 1800:
        raise HTTPException(400, "Choose a smaller playback window")
    return rows


def fingerprint(rows):
    """
    Tính mã băm SHA-256 đại diện cho tập hợp các phân đoạn ghi hình để phát hiện thay đổi archive giữa lúc phát.

    - rows: Danh sách đối tượng `CameraRecording`.
    Trả về: Chuỗi hex SHA-256.
    """
    return hashlib.sha256("\n".join(str(row.id) for row in rows).encode()).hexdigest()


async def session_context(ticket: str = Query(...), db: AsyncSession = Depends(get_db)):
    """
    Giải mã JWT `ticket` của phiên phát lại HLS, kiểm tra hạn dùng, mục đích `camera_hls` và quyền xem camera.

    - ticket: Chuỗi JWT token truyền qua query string của `.m3u8` và `.ts`.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Bộ `(claims, device_id, start, end)`; ném HTTP 401/403 nếu ticket hết hạn hoặc quyền đã đổi.
    """
    # Giải mã, kiểm tra tính hợp lệ ticket HLS và trả lỗi 401 nếu token hết hạn hoặc sai.
    try:
        claims = jwt.decode(ticket, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        # Loại bỏ token sai mục đích bằng ValueError nếu trường type không phải là camera_hls.
        if claims["type"] != "camera_hls":
            raise ValueError()
        user_id, device_id = UUID(claims["sub"]), UUID(claims["device"])
        start, end = datetime.fromisoformat(claims["start"]), datetime.fromisoformat(claims["end"])
        # Kiểm tra mốc thời gian trong ticket phải có múi giờ và không vượt quá 30 phút.
        if start.tzinfo is None or end.tzinfo is None or not timedelta(0) < end - start <= timedelta(minutes=30):
            raise ValueError()
    except (JWTError, ValueError, KeyError, TypeError):
        raise HTTPException(401, "Playback session expired or invalid") from None
    user = await crud_user.get(db, user_id=user_id)
    # Từ chối phiên phát lại bằng lỗi 401 nếu tài khoản trong ticket không còn tồn tại.
    if not user:
        raise HTTPException(401, "Account not found")
    device, _ = await access(user, db, camera_id=str(device_id))
    # Chặn truy cập bằng lỗi 403 nếu quyền camera của người dùng đã đổi khác ticket.
    if device.id != device_id:
        raise HTTPException(403, "Camera changed")
    return claims, device_id, start, end


@router.get("")
async def create_session(start: AwareDatetime, end: AwareDatetime, response: Response, context=Depends(viewer), db: AsyncSession = Depends(get_db)):
    """
    Khởi tạo phiên phát lại video cho khoảng thời gian `[start, end)` (tối đa 30 phút).
    Ưu tiên lấy bản ghi từ thẻ nhớ camera; nếu camera ngoại tuyến thì dựng phiên HLS từ S3 + ticket JWT.

    - start, end: Khoảng thời gian phát lại (tối đa 30 phút).
    - response: Đối tượng Response dùng gắn header chống cache riêng tư (`PRIVATE_HEADERS`).
    - context, db: Ngữ cảnh camera đã kiểm tra quyền xem và phiên DB.
    Trả về: Dict gồm `path` (URL phát), `expires_at` và danh sách `items` phân đoạn.
    """
    response.headers.update(PRIVATE_HEADERS)
    # Kiểm tra khoảng thời gian phát lại hợp lệ tối đa 30 phút, trả lỗi 400 nếu vượt quá.
    if not timedelta(0) < end - start <= timedelta(minutes=30):
        raise HTTPException(400, "Use a playback window up to 30 minutes")
    user, (device, _) = context
    # Thẻ nhớ có thể còn video của chủ cũ: chỉ phát từ lúc chủ hiện tại nhận thiết bị.
    history_from = getattr(device, "history_from", None)
    if history_from:
        start = max(start, history_from)
        if end <= start:
            raise HTTPException(404, "No recordings in this window")

    # Ưu tiên trích xuất phiên phát lại trực tiếp từ thẻ nhớ MicroSD qua camera upstream
    cam_key = str(device.id)
    if time.monotonic() >= _edge_unreachable_until.get(cam_key, 0.0):
        # Thử tạo phiên phát lại từ thẻ nhớ camera trước khi chuyển sang luồng HLS trên S3.
        try:
            from app.api.rest.endpoints.camera.camera import forward_camera
            res = await forward_camera(context, "/archive/session", params={"start": start.isoformat(), "end": end.isoformat()})
            # Camera có thể trả về đoạn gần nhất nằm trước mốc cho phép; bỏ qua đoạn đó.
            allowed = not history_from or (isinstance(res, dict) and res.get("started_at")
                                           and datetime.fromisoformat(res["started_at"]) >= history_from)
            if isinstance(res, dict) and "file" in res and allowed:
                _edge_unreachable_until.pop(cam_key, None)
                file_name = res["file"]
                started_at = res.get("started_at", start.isoformat())
                dur = float(res.get("duration", 30))
                now_sec = int(time.time())
                expires = ((now_sec + 3600) // 300) * 300
                token = jwt.encode({"sub": str(user.id), "type": "camera_media", "device": str(device.id),
                                    "resource": f"recordings/{file_name}", "quality": "auto", "overlay": False, "exp": expires},
                                   settings.SECRET_KEY, algorithm=settings.ALGORITHM)
                return {
                    "path": f"/camera/media/recordings/{file_name}?ticket={token}",
                    "expires_at": expires,
                    "items": [{"id": file_name, "started_at": started_at, "duration": dur}],
                }
        except HTTPException as exc:
            # Đặt thời gian chờ 15 giây khi camera trả 503 để tránh lặp lại gọi thiết bị ngoại tuyến.
            if exc.status_code == 503 and "Không kết nối được" in str(exc.detail):
                _edge_unreachable_until[cam_key] = time.monotonic() + 15.0
            import logging
            logging.getLogger(__name__).warning("[HLS Session] Error forward archive session: %s", exc)
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning("[HLS Session] Error forward archive session: %s", exc)

    rows = await recordings(db, device.id, start, end)
    # Trả lỗi 404 khi không có phân đoạn video nào trong khoảng thời gian yêu cầu.
    if not rows:
        raise HTTPException(404, "No recordings in this window")
    end = min(end, rows[-1].started_at + timedelta(seconds=rows[-1].duration))
    expires = int(time.time()) + 3600
    ticket = jwt.encode({"sub": str(user.id), "device": str(device.id), "type": "camera_hls",
                         "start": start.isoformat(), "end": end.isoformat(), "exp": expires,
                         "fingerprint": fingerprint(rows)}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return {"path": f"/camera/archive/hls/manifest.m3u8?ticket={ticket}", "expires_at": expires,
            "items": [{"id": str(row.id), "started_at": row.started_at, "duration": row.duration} for row in rows]}


@router.get("/manifest.m3u8")
async def manifest(ticket: str, context=Depends(session_context), db: AsyncSession = Depends(get_db)):
    """
    Sinh nội dung tệp danh sách phát chuẩn HLS (`manifest.m3u8`) kèm thẻ `#EXT-X-DISCONTINUITY` và lưu cache offset.

    - ticket: JWT ticket của phiên phát lại HLS.
    - context, db: Kết quả xác thực ticket từ `session_context` và phiên DB.
    Trả về: `Response` định dạng `application/vnd.apple.mpegurl`; ném HTTP 409 nếu dữ liệu archive đã thay đổi.
    """
    claims, device_id, start, end = context
    rows = await recordings(db, device_id, start, end)
    fp = fingerprint(rows)
    # Báo lỗi 409 yêu cầu mở lại phiên nếu danh sách bản ghi đã thay đổi so với ticket.
    if fp != claims["fingerprint"]:
        raise HTTPException(409, "Archive changed; reopen playback")
    offsets = {}
    current_offset = 0
    for item in rows:
        offsets[item.id] = current_offset
        current_offset += item.duration
    with _session_lock:
        _session_cache[fp] = (rows, offsets, time.time() + 3600)
        if len(_session_cache) > _SESSION_CACHE_MAX:
            _session_cache.popitem(last=False)
    lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD",
             f"#EXT-X-TARGETDURATION:{max(1, math.ceil(max(row.duration for row in rows)))}",
             "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-INDEPENDENT-SEGMENTS"]
    for index, row in enumerate(rows):
        # Each independently encoded file has its own timestamp/codec sequence.
        if index:
            lines.append("#EXT-X-DISCONTINUITY")
        lines.extend([f"#EXT-X-PROGRAM-DATE-TIME:{row.started_at.isoformat()}",
                      f"#EXTINF:{row.duration:.6f},", f"{row.id}.ts?ticket={ticket}"])
    lines.append("#EXT-X-ENDLIST")
    return Response("\n".join(lines) + "\n", media_type="application/vnd.apple.mpegurl", headers=PRIVATE_HEADERS)


def transport_stream(key, expected_size, offset=0):
    """
    Tải phân đoạn video từ S3, chuẩn hóa timestamp bằng FFmpeg (nếu cần) và lưu cache LRU trong bộ nhớ RAM.
    Có cơ chế gộp yêu cầu trùng lặp (`_inflight_segments`) để nhiều request cùng lúc chỉ tải 1 lần từ S3.

    - key: Đường dẫn object key trên S3.
    - expected_size: Kích thước dự kiến theo bytes của phân đoạn.
    - offset: Độ lệch thời gian bắt đầu (giây) để đồng bộ mốc phát lại.
    """
    cache_key = (key, offset, expected_size)
    leader = False
    event = None
    with _segment_lock:
        if cache_key in _segment_cache:
            _segment_cache.move_to_end(cache_key)
            return _segment_cache[cache_key]
        event = _inflight_segments.get(cache_key)
        if event is None:
            event = threading.Event()
            _inflight_segments[cache_key] = event
            leader = True
    # Chờ tối đa 25 giây luồng dẫn đầu xử lý xong để lấy phân đoạn từ cache, tránh tải trùng.
    if not leader:
        event.wait(timeout=25)
        with _segment_lock:
            if cache_key in _segment_cache:
                _segment_cache.move_to_end(cache_key)
                return _segment_cache[cache_key]

    # Tải, chuẩn hóa phân đoạn video vào cache và luôn giải phóng khóa chờ cho các luồng khác.
    try:
        result = video_storage.client().get_object(Bucket=video_storage.bucket(), Key=key)
        body = result["Body"]
        # Đọc đủ kích thước byte hợp lệ từ S3 dưới 100MB và luôn đóng luồng đọc.
        try:
            # Chặn đọc file rỗng, vượt 100MB hoặc lệch ContentLength từ S3 bằng ValueError.
            if not 0 < expected_size <= 100 * 1024**2 or result["ContentLength"] != expected_size:
                raise ValueError("Invalid recording size")
            data = body.read(expected_size + 1)
            # Phát hiện dữ liệu S3 bị thiếu hoặc dư byte so với kích thước kỳ vọng để báo lỗi.
            if len(data) != expected_size:
                raise ValueError("Incomplete recording")
        finally:
            body.close()
        # Normalize timestamps to playlist time; independent files otherwise reset PTS.
        if key.endswith(".ts"):
            output = subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                "-f", "mpegts", "-i", "pipe:0", "-map", "0:v:0", "-an", "-c:v", "copy",
                "-bsf:v", "h264_mp4toannexb", "-output_ts_offset", str(offset),
                "-muxdelay", "0", "-muxpreload", "0", "-f", "mpegts", "pipe:1",
            ], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=20).stdout
        else:
            with tempfile.TemporaryDirectory(prefix="camera-hls-") as directory:
                source = Path(directory) / "source.mp4"
                source.write_bytes(data)
                output = subprocess.run([
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                    "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:v:0", "-an", "-c:v", "copy",
                    "-bsf:v", "h264_mp4toannexb", "-output_ts_offset", str(offset),
                    "-muxdelay", "0", "-muxpreload", "0", "-f", "mpegts", "pipe:1",
                ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=20).stdout
        with _segment_lock:
            _segment_cache[cache_key] = output
            if len(_segment_cache) > _SEGMENT_CACHE_MAX:
                _segment_cache.popitem(last=False)
        return output
    finally:
        # Luồng dẫn đầu xóa trạng thái đang xử lý và đánh thức các luồng đang chờ phân đoạn.
        if leader:
            with _segment_lock:
                _inflight_segments.pop(cache_key, None)
                event.set()


_transport_stream_impl = transport_stream


# Tải trước và chuyển đổi FFmpeg các phân đoạn video kế tiếp vào cache.
async def _prefetch_segments(targets: list[tuple[str, int, float]]):
    for key, size_bytes, off in targets:
        cache_key = (key, off, size_bytes)
        with _segment_lock:
            # Bỏ qua phân đoạn đã có trong cache hoặc đang được tải để tránh xử lý trùng lặp.
            if cache_key in _segment_cache or cache_key in _inflight_segments:
                continue
        # Bỏ qua tải trước phân đoạn khi semaphore đã kín luồng để ưu tiên luồng phát chính.
        if media_slots.locked():
            return
        # Tải trước phân đoạn kế tiếp trong nền và âm thầm dừng nếu gặp lỗi xử lý.
        try:
            async with media_slots:
                await asyncio.to_thread(transport_stream, key, size_bytes, off)
        except Exception:
            return


# Endpoint trả về phân đoạn video MPEG-TS theo phiên HLS và kích hoạt tải trước.
@router.get("/{recording_id}.ts")
async def segment(recording_id: UUID, context=Depends(session_context), db: AsyncSession = Depends(get_db)):
    claims, device_id, start, end = context
    row = await db.get(CameraRecording, recording_id)
    # Trả lỗi 404 nếu phân đoạn không tồn tại, sai thiết bị hoặc nằm ngoài khung giờ phiên.
    if not row or row.device_id != device_id or row.kind != "segment" or not start <= row.started_at < end:
        raise HTTPException(404, "Recording outside playback session")
    fp = claims["fingerprint"]
    cached_rows = None
    cached = None
    with _session_lock:
        if fp in _session_cache:
            cached_rows, offsets, exp = _session_cache[fp]
            if time.time() < exp and recording_id in offsets:
                cached = offsets[recording_id]
                _session_cache.move_to_end(fp)
    if cached is not None:
        offset = cached
        session_rows = cached_rows
    else:
        rows = await recordings(db, device_id, start, end)
        # Trả lỗi 409 khi danh sách bản ghi thay đổi giữa phiên phát lại lúc cache miss.
        if fingerprint(rows) != fp:
            raise HTTPException(409, "Archive changed; reopen playback")
        offsets = {}
        current_offset = 0
        for item in rows:
            offsets[item.id] = current_offset
            current_offset += item.duration
        # Trả lỗi 404 nếu mã phân đoạn yêu cầu không nằm trong danh sách phiên phát lại.
        if recording_id not in offsets:
            raise HTTPException(404, "Recording outside playback session")
        offset = offsets[recording_id]
        session_rows = rows
        with _session_lock:
            _session_cache[fp] = (rows, offsets, time.time() + 3600)
            if len(_session_cache) > _SESSION_CACHE_MAX:
                _session_cache.popitem(last=False)
    # Xử lý phân đoạn video trong giới hạn luồng, trả 404 khi mất tệp S3 và 503 khi lỗi.
    try:
        async with media_slots:
            data = await asyncio.to_thread(transport_stream, row.object_key, row.size_bytes, offset)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code")
        # Trả lỗi 404 khi đối tượng S3 không còn tồn tại, ngược lại trả lỗi 503 tạm thời.
        if code in {"NoSuchKey", "NotFound"}:
            raise HTTPException(404, "Recording no longer exists in storage") from None
        raise HTTPException(503, "Recording temporarily unavailable") from None
    except (BotoCoreError, ClientError, OSError, ValueError, subprocess.SubprocessError):
        raise HTTPException(503, "Recording temporarily unavailable") from None
    if session_rows and transport_stream is _transport_stream_impl:
        # Lên lịch tải trước tối đa 3 phân đoạn kế tiếp và bỏ qua lỗi nếu có.
        try:
            idx = next((i for i, r in enumerate(session_rows) if r.id == recording_id), -1)
            if idx >= 0:
                upcoming = []
                next_off = offset + row.duration
                for nxt in session_rows[idx + 1 : idx + 4]:
                    upcoming.append((nxt.object_key, nxt.size_bytes, next_off))
                    next_off += nxt.duration
                if upcoming:
                    asyncio.create_task(_prefetch_segments(upcoming))
        except Exception:
            pass
    return Response(data, media_type="video/mp2t", headers=SEGMENT_HEADERS)
