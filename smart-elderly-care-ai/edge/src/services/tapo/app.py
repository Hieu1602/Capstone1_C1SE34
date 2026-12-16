"""
TỔNG QUAN FILE: app.py (edge/src/services/tapo)
- Vai trò: Máy chủ HTTP `aiohttp` (`create_app`) điều phối dịch vụ Tapo Docker: live stream camera, điều khiển xoay PTZ, ghi archive MP4, phát còi hú/TTS loa camera và gắn detector té ngã/âm thanh.
- Ai gọi / Nơi sử dụng: Khởi chạy bởi dịch vụ Tapo Edge (`src/services/tapo/main.py` hoặc container Tapo) và giao tiếp với Backend/Mobile.
- Luồng dữ liệu: Xác thực HTTP Basic -> quản lý pool `CameraDriver`/`TapoControl` theo URL RTSP, khởi tạo `Recorder` + `CameraFallDetector` và phục vụ API điều khiển camera.
"""

import asyncio
from collections import deque
from datetime import datetime, timezone
import hmac
import json
import logging
import os
from pathlib import Path
import re
import signal
import subprocess
import threading
from typing import Any, Optional
import uuid
import time
from urllib.parse import urlparse

from aiohttp import BasicAuth, web
import cv2

from src.drivers.camera import CameraDriver
from src.drivers.tapo import TapoControl, rtsp_url

LOG = logging.getLogger(__name__)
from src.services.tapo.detectors import (
    AUDIO_FALL_WINDOW_SEC,
    CameraAudioDetector,
    CameraFallDetector,
    get_mqtt_client,
    recent_audio_event,
)
from src.services.tapo.recorder import Recorder
from src.services.tapo.templates import PAGE


def recorded_at(path: Path) -> float:
    """Thời điểm quay (epoch) theo tên tệp SD, hoặc giờ sửa tệp; dùng để ẩn video có từ thời chủ cũ của camera."""
    chunk = re.match(r"SD_c_(\d+)_", path.name)
    if chunk:
        return float(chunk.group(1))
    dated = re.match(r"SD_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_", path.name)
    if dated:
        try:
            return datetime.strptime(dated.group(1), "%Y-%m-%d_%H-%M-%S").timestamp()
        except ValueError:
            pass
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def create_app(camera=None, control=None, recorder=None, fall_detector=None) -> web.Application:
    """Lắp middleware, endpoint và vòng đời dịch vụ camera.

    Args:
        camera: Driver được tiêm vào; None để dùng driver mặc định.
        control: Bộ điều khiển Tapo; None để tạo mặc định.
        recorder: Bộ ghi MP4; None để tạo mặc định.

    Returns:
        Ứng dụng aiohttp; nguồn camera bắt đầu khi chạy lifecycle.
    """
    username = os.environ["CAMERA_HTTP_USERNAME"]
    password = os.environ["CAMERA_HTTP_PASSWORD"]
    # Chặn khởi tạo ứng dụng ngay bằng ValueError nếu thiếu HTTP username hoặc password để tránh lộ API camera không xác thực.
    if not username or not password:
        raise ValueError("Phải cấu hình HTTP username/password")
    camera = camera or CameraDriver({})
    camera_pool: dict[str, CameraDriver] = {}
    same_camera_srcs: set[str] = set()  # URL mang IP cũ nhưng thực ra là camera mặc định

    def drop_duplicate_drivers() -> None:
        """Camera đổi IP khiến driver mặc định và driver trong pool cùng đọc 1 camera: chiếm hết 2 phiên RTSP của Tapo."""
        cur_src = getattr(camera, "source", None)
        if not camera_pool or not isinstance(cur_src, str) or not camera.is_connected():
            return
        host = urlparse(cur_src).hostname
        for key, driver in list(camera_pool.items()):
            if host and isinstance(driver.source, str) and urlparse(driver.source).hostname == host:
                camera_pool.pop(key, None)
                same_camera_srcs.add(key)  # không nhớ thì lần gọi sau lại mở luồng trùng
                threading.Thread(target=driver.stop, daemon=True).start()
                LOG.info("[Camera] Bỏ luồng đọc trùng tới %s", host)

    # Lấy hoặc tạo CameraDriver theo URL nguồn, ưu tiên dùng lại driver cùng IP để tránh vượt giới hạn phiên RTSP.
    def get_camera_driver(src: str | None = None) -> CameraDriver:
        if not src:
            for active_driver in list(camera_pool.values()):
                if active_driver.is_connected():
                    return active_driver
            return camera
        # Tái sử dụng driver mặc định nếu cùng IP/nguồn để tránh mở 2 tiến trình ffmpeg cho 1 camera.
        cur_src = getattr(camera, "source", None)
        # Không chờ is_connected(): driver đang kết nối lại vẫn giữ phiên RTSP, mở thêm sẽ vượt giới hạn phiên của Tapo.
        if isinstance(cur_src, str) and cur_src:
            if src == cur_src or (urlparse(src).hostname and urlparse(src).hostname == urlparse(cur_src).hostname):
                return camera
        if src in same_camera_srcs and camera.is_connected():
            return camera
        if src not in camera_pool:
            driver = CameraDriver({"source": src})
            driver.start()
            camera_pool[src] = driver
        return camera_pool[src]

    # Tìm driver camera đang kết nối trong pool cho AI và stream, fallback về driver mặc định nếu chưa có nguồn nào active.
    def get_active_driver() -> CameraDriver:
        drop_duplicate_drivers()
        for d in list(camera_pool.values()):
            if d.is_connected():
                return d
        return camera

    control = control or TapoControl()
    control_pool: dict[str, TapoControl] = {}

    # Trả về TapoControl ứng với host/user trong URL src để điều khiển đa camera hoặc fallback về control mặc định khi URL nội bộ.
    def get_tapo_control(src: str | None = None) -> TapoControl:
        if not src:
            return control
        from urllib.parse import urlparse, unquote
        # Phân tích URL src để tạo hoặc dùng lại TapoControl theo từng camera IP, fallback về control mặc định nếu URL sai định dạng.
        try:
            u = urlparse(src)
            host = u.hostname
            if not host or host in ("192.168.1.100", "127.0.0.1", "localhost"):
                return control
            user = unquote(u.username) if u.username else None
            password = unquote(u.password) if u.password else None
            key = f"{host}:{user}"
            if key not in control_pool:
                control_pool[key] = TapoControl(host=host, user=user, password=password)
            return control_pool[key]
        except Exception:
            return control

    # Lấy RTSP URL mặc định cho Recorder qua rtsp_url() và fallback sang biến môi trường CAMERA_SOURCE nếu thiếu thông số Tapo.
    try:
        rec_url = rtsp_url()
    except Exception:
        rec_url = os.getenv("CAMERA_SOURCE", "")
    recorder = recorder or Recorder(
        rec_url,
        Path("/recordings"),
        frame_source=lambda: get_active_driver().get_latest_frame(),
    )
    fall_detector = fall_detector or CameraFallDetector(camera, recorder)
    fall_detector.get_active_driver_fn = get_active_driver
    alarm_state: dict[str, Any] = {"enabled": False, "task": None, "volume": 80}

    # Tổng hợp sẵn clip MP3 còi hú hai tông 960Hz/720Hz dài 14.4s bằng FFmpeg để phát qua go2rtc không bị khựng giữa chừng.
    async def _synthesize_siren_mp3() -> bytes:
        # Ghép sẵn 14.4s (18 cặp 960Hz/720Hz) trong 1 clip để không bị khựng giữa các nhịp gọi go2rtc
        filter_graph = "[0:a][1:a]" * 18 + "concat=n=36:v=0:a=1"
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=960:duration=0.4",
            "-f", "lavfi", "-i", "sine=frequency=720:duration=0.4",
            "-filter_complex", filter_graph,
            "-f", "mp3", "pipe:1",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        audio_bytes, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
        return audio_bytes if proc.returncode == 0 else b""

    # Tổng hợp âm thanh còi báo động và phát ra loa đàm thoại camera, bỏ qua hủy tác vụ và ghi log nếu loa lỗi.
    async def _siren_speaker_loop():
        # Tổng hợp và gửi âm thanh còi hú ra loa camera, bắt CancelledError khi tắt còi hoặc log cảnh báo nếu phát lỗi.
        try:
            siren_bytes = await _synthesize_siren_mp3()
            if not siren_bytes or not alarm_state["enabled"]:
                return
            await _dispatch_speaker_audio(
                siren_bytes,
                dst="tapo_intercom",
                volume=alarm_state["volume"],
            )
        except asyncio.CancelledError:
            pass
        except Exception as err:
            LOG.warning("[Alarm] Lỗi phát còi qua loa camera: %s", err)

    # Hủy tác vụ phát còi loa đang chạy và gửi lệnh stopManualAlarm tới camera Tapo, bỏ qua lỗi nếu firmware không hỗ trợ.
    async def _stop_camera_siren_async(src: str | None = None):
        t = alarm_state.get("task")
        if t and not t.done():
            t.cancel()
            await asyncio.gather(t, return_exceptions=True)
            alarm_state["task"] = None
        # Gửi lệnh stopManualAlarm tới camera trong thread riêng và bỏ qua ngoại lệ nếu thiết bị ngắt kết nối hoặc không hỗ trợ.
        try:
            await asyncio.to_thread(get_tapo_control(src).call, "stopManualAlarm")
        except Exception:
            pass

    # Kích hoạt còi báo động phần cứng trên camera khi phát hiện té ngã và fallback sang loa ngoài nếu lệnh Tapo thất bại.
    async def _play_camera_siren_async(src: str | None = None):
        if not alarm_state["enabled"]:
            return
        t = alarm_state.get("task")
        if t and not t.done():
            t.cancel()
            await asyncio.gather(t, return_exceptions=True)
            alarm_state["task"] = None

        target_ctrl = get_tapo_control(src)
        # Thử bật còi phần cứng bằng startManualAlarm trên camera và fallback sang phát âm thanh qua loa nếu lệnh phần cứng thất bại.
        try:
            await asyncio.to_thread(target_ctrl.call, "startManualAlarm")
            return
        except Exception as tapo_err:
            LOG.info("[Alarm] Tapo hardware alarm fallback sang loa camera: %s", tapo_err)

        alarm_state["task"] = asyncio.create_task(_siren_speaker_loop())

    main_loop: asyncio.AbstractEventLoop | None = None

    # Callback nhận sự kiện té ngã từ luồng AI để đẩy coroutine bật còi báo động vào event loop chính an toàn luồng.
    def _trigger_siren_on_fall():
        LOG.info("[Alarm] Nhận sự kiện té ngã (enabled=%s, loop_running=%s)", alarm_state["enabled"], bool(main_loop and main_loop.is_running()))
        if not alarm_state["enabled"]:
            return
        # Đẩy coroutine phát còi vào main_loop từ luồng AI và bắt ngoại lệ nếu loop đóng để không làm gián đoạn detector.
        try:
            if main_loop and main_loop.is_running():
                asyncio.run_coroutine_threadsafe(_play_camera_siren_async(), main_loop)
                LOG.info("[Alarm] Đã kích hoạt còi báo động do phát hiện té ngã!")
        except Exception as err:
            LOG.warning("[Alarm] Không bật được còi khi phát hiện té ngã: %s", err)

    def _ptz_move(dx: int, dy: int) -> Any:
        """Điều khiển motor PTZ cho camera đang hoạt động (truyền URL nguồn kiểu chuỗi nếu có)."""
        src = getattr(get_active_driver(), "source", None)
        return get_tapo_control(src if isinstance(src, str) else None).call("moveMotor", dx, dy)

    fall_detector.on_fall_alert = _trigger_siren_on_fall
    fall_detector.on_track_ptz = _ptz_move
    audio_detector = CameraAudioDetector(camera, fall_detector)
    fall_detector.audio_detector = audio_detector  # để cảnh báo té ngã kèm âm thanh xác nhận

    @web.middleware
    async def authentication(request, handler):
        """Kiểm tra Basic Auth, kiểu JSON và chuẩn hóa lỗi API.

        Args:
            request: HTTP request hiện tại.
            handler: Handler tiếp theo của middleware.

        Returns:
            HTTP response; healthz được phép gọi không cần đăng nhập.
        """
        if request.path == "/healthz" or request.path.startswith("/speaker/clip/"):
            return await handler(request)
        # Giải mã BasicAuth và so sánh an toàn thời gian hằng để xác thực người dùng, gán valid=False nếu header sai định dạng.
        try:
            auth = BasicAuth.decode(request.headers.get("Authorization", ""))
            valid = hmac.compare_digest(auth.login.encode(), username.encode())
            valid &= hmac.compare_digest(auth.password.encode(), password.encode())
        except ValueError:
            valid = False
        # Trả về HTTP 401 kèm WWW-Authenticate khi xác thực Basic Auth thất bại nhằm chặn truy cập trái phép vào API điều khiển camera.
        if not valid:
            return web.json_response({"error": "Cần đăng nhập"}, status=401,
                                     headers={"WWW-Authenticate": 'Basic realm="Camera"'})
        # Các lệnh thay đổi trạng thái yêu cầu JSON, bản thu yêu cầu audio/mp4 (ngăn form POST từ site khác).
        expected_type = "audio/mp4" if request.path == "/speaker/transcribe" else "application/json"
        if request.method == "POST" and not request.path.startswith("/api/") and request.content_type != expected_type:
            return web.json_response({"error": f"Cần Content-Type {expected_type}"}, status=415)
        # Thực thi handler với header no-store và chuẩn hóa HTTPException, lỗi tham số 400 hoặc lỗi điều khiển camera thành JSON 502.
        try:
            response = await handler(request)
            response.headers["Cache-Control"] = "no-store"
            return response
        except web.HTTPException as exc:
            return web.json_response({"error": exc.text}, status=exc.status)
        except (ValueError, TypeError, KeyError):
            return web.json_response({"error": "JSON/tham số không hợp lệ"}, status=400)
        except Exception:
            return web.json_response({"error": "Camera từ chối/không hỗ trợ lệnh hoặc lỗi xác thực; kiểm tra firmware và tài khoản điều khiển"}, status=502)

    async def body(request):
        """Đọc JSON và yêu cầu dữ liệu là object.

        Args:
            request: HTTP request hiện tại.

        Returns:
            Dictionary request; báo lỗi HTTP nếu dữ liệu không hợp lệ.
        """
        data = await request.json()
        # Kiểm tra payload JSON phải là dictionary và ném ValueError để trả lỗi 400 nếu client gửi mảng hoặc kiểu nguyên thủy.
        if not isinstance(data, dict):
            raise ValueError("expected object")
        return data

    def jpeg(cam_driver=None, height=None, quality=80, overlay=False, frame=None):
        """Mã hóa frame hiện tại thành JPEG.

        Returns:
            Byte JPEG; báo 503 khi chưa có frame.
        """
        # Lấy frame mới nhất từ driver đang hoạt động nếu hàm jpeg chưa được truyền trực tiếp frame để đảm bảo có ảnh đầu vào.
        if frame is None:
            target_cam = cam_driver or get_active_driver()
            frame = target_cam.get_latest_frame()
        # Trả về HTTP 503 Service Unavailable khi camera chưa có frame hoặc mất kết nối thay vì mã hóa dữ liệu rỗng gây lỗi.
        if frame is None:
            raise web.HTTPServiceUnavailable(text="Camera chưa có frame hoặc đã mất kết nối")
        if overlay and fall_detector:
            # Vẽ skeleton và hộp giới hạn nhận diện té ngã đè lên frame trước khi nén JPEG, ghi log bỏ qua nếu lỗi.
            try:
                r = getattr(fall_detector, "latest_result", None)
                if r:
                    from src.ai.vision.utils import draw_pose
                    frame = draw_pose(
                        frame=frame.copy(),
                        keypoints=r.keypoints,
                        bboxes=r.bounding_boxes,
                        is_fall=r.is_fall_detected,
                        tracks=getattr(r, "tracks", None),
                    )
            except Exception as exc:
                LOG.error("Lỗi vẽ skeleton: %s", exc)
        # Giữ tỉ lệ và không phóng giả ảnh nguồn có độ phân giải thấp hơn lựa chọn.
        if height and frame.shape[0] > height:
            width = max(1, round(frame.shape[1] * height / frame.shape[0]))
            frame = cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)
        ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        # Kiểm tra kết quả cv2.imencode và ném RuntimeError nếu nén frame sang JPEG thất bại để tránh trả dữ liệu ảnh hỏng.
        if not ok:
            raise RuntimeError("JPEG encoding failed")
        return encoded.tobytes()

    async def health(request):
        # Liveness riêng; /status cho biết camera thực sự có frame mới hay không.
        """Báo dịch vụ HTTP đang hoạt động.

        Args:
            request: HTTP request hiện tại.

        Returns:
            JSON liveness; không khẳng định camera đang kết nối.
        """
        return web.json_response({"service": "ok"})

    async def index(request):
        """Phục vụ trang kiểm tra camera nội bộ.

        Args:
            request: HTTP request hiện tại.

        Returns:
            HTTP response HTML.
        """
        return web.Response(text=PAGE, content_type="text/html")

    async def status(request):
        """Đọc tình trạng nguồn ảnh của driver.

        Args:
            request: HTTP request hiện tại.

        Returns:
            JSON trạng thái kết nối camera.
        """
        cam = get_camera_driver(request.query.get("src"))
        # Chờ tối đa 2.5s nếu driver vừa khởi động để trả về connected ngay lần poll đầu
        if not cam.is_connected():
            for _ in range(25):
                await asyncio.sleep(0.1)
                if cam.is_connected():
                    break
        live_host = None
        src_val = getattr(cam, "source", None)
        if isinstance(src_val, str) and "://" in src_val:
            live_host = urlparse(src_val).hostname
        fps_fn = getattr(cam, "get_actual_fps", None)
        fps_val = fps_fn() if callable(fps_fn) else None
        payload: dict[str, Any] = {"connected": cam.is_connected(), **({"host": live_host} if live_host else {})}
        if isinstance(fps_val, (int, float)):
            payload["fps"] = round(float(fps_val), 1)
        return web.json_response(payload)

    async def snapshot(request):
        """Chụp JPEG từ frame hiện tại ngoài event loop.

        Args:
            request: HTTP request hiện tại.

        Returns:
            HTTP response ảnh JPEG.
        """
        cam = get_camera_driver(request.query.get("src"))
        overlay = request.query.get("overlay", "0").lower() in ("1", "true", "yes")
        # Khi camera vừa reconnect, frame có thể chưa sẵn sàng ngay lúc request đến.
        # Chờ ngắn để nút chụp không trả 503 chỉ vì bắt trúng khoảng trống reconnect.
        frame = await asyncio.to_thread(cam.get_latest_frame)
        if frame is None:
            wait_for_frame = getattr(cam, "wait_for_frame", None)
            if callable(wait_for_frame):
                frame_id = getattr(cam, "get_frame_id", lambda: -1)()
                if not isinstance(frame_id, int):
                    frame_id = -1
                for _ in range(6):
                    result = await asyncio.to_thread(wait_for_frame, frame_id, 0.5)
                    if not isinstance(result, tuple) or len(result) != 2:
                        break
                    frame, frame_id = result
                    if frame is not None:
                        break
        body = await asyncio.to_thread(jpeg, cam, None, 80, overlay, frame)
        return web.Response(body=body, content_type="image/jpeg")

    async def live(request):
        """Phát MJPEG từ frame mới nhất cho tới khi mất kết nối.

        Args:
            request: HTTP request hiện tại.

        Returns:
            StreamResponse. Tác động: ghi ảnh định kỳ, dừng khi client/nguồn ảnh ngắt.
        """
        cam = get_camera_driver(request.query.get("src"))
        overlay = request.query.get("overlay", "0").lower() in ("1", "true", "yes")
        preset = request.query.get("quality", "auto")
        # Xác thực tham số chất lượng video live thuộc 1080p, 720p hoặc auto để chặn giá trị sai và trả lỗi 400 cho client.
        if preset not in ("1080p", "720p", "auto"):
            raise ValueError("invalid video quality")
        # Ép kiểu query fps trong khoảng 1 đến 25 và fallback về 25 fps nếu người dùng truyền chuỗi không phải số nguyên.
        try:
            target_fps = max(1, min(25, int(request.query.get("fps", "25"))))
        except ValueError:
            target_fps = 25
        frame_interval = 1.0 / target_fps
        height = 1080 if preset == "1080p" else 720
        encoding_quality = 85 if preset == "1080p" else (75 if preset == "720p" else 65)
        # Lấy cặp frame mới nhất kèm frame_id từ camera nếu driver hỗ trợ để tránh mã hóa và gửi trùng cùng một khung hình.
        def next_frame_with_id(prev_id):
            getter = getattr(cam, "get_latest_frame_with_id", None)
            if callable(getter):
                res = getter()
                if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], int):
                    return res
            return None, prev_id

        last_frame_id = -1
        raw_frame, fid = next_frame_with_id(-1)
        if raw_frame is not None:
            last_frame_id = fid
            frame = await asyncio.to_thread(jpeg, cam, height, encoding_quality, overlay, raw_frame)
        else:
            frame = await asyncio.to_thread(jpeg, cam, height, encoding_quality, overlay)
        stable_frames = 0
        response = web.StreamResponse(headers={
            "Content-Type": "multipart/x-mixed-replace; boundary=frame", "Cache-Control": "no-store"})
        await response.prepare(request)
        # Vòng lặp ghi frame MJPEG xuống client với timeout 5 giây, tự hạ chất lượng khi chậm và ngắt êm khi mất kết nối.
        try:
            while True:
                started = time.monotonic()
                await asyncio.wait_for(response.write(
                    b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " +
                    str(len(frame)).encode() + b"\r\n\r\n" + frame + b"\r\n"), 5)
                # Auto hạ tải khi client nhận chậm; chỉ tăng lại sau 30 frame ổn định.
                if preset == "auto":
                    slow = time.monotonic() - started > 0.12
                    stable_frames = 0 if slow else stable_frames + 1
                    if slow:
                        height, encoding_quality = 480, 55
                    elif stable_frames >= 30:
                        height, encoding_quality = 720, 65
                # Lấy tuần tự từng frame từ jitter-buffer và điều nhịp đều để tránh đứng hình rồi tua nhanh.
                def next_encoded_frame():
                    nonlocal last_frame_id
                    next_fn = getattr(cam, "wait_next_frame", None)
                    if callable(next_fn) and isinstance(cam, CameraDriver):
                        cand, fid, backlog = next_fn(last_frame_id, 0.5)
                        if cand is not None:
                            last_frame_id = fid
                            return jpeg(cam, height, encoding_quality, overlay, cand), True, backlog
                    return jpeg(cam, height, encoding_quality, overlay), False, 0

                frame, waited_new, backlog = await asyncio.to_thread(next_encoded_frame)
                elapsed = time.monotonic() - started
                if not waited_new or target_fps < 25:
                    if elapsed < frame_interval:
                        await asyncio.sleep(frame_interval - elapsed)
                elif backlog > 0:
                    pace = 0.030 if backlog >= 5 else 0.040
                    if elapsed < pace:
                        await asyncio.sleep(pace - elapsed)
        except (ConnectionError, asyncio.TimeoutError, web.HTTPServiceUnavailable):
            return response

    async def command(request, method, *args):
        # Không chặn event loop bằng I/O đồng bộ của pytapo.
        """Chạy lệnh pytapo đồng bộ ngoài event loop; fallback an toàn khi chỉ có Camera Account RTSP."""
        target_ctrl = get_tapo_control(request.query.get("src") if hasattr(request, "query") else None)
        # Chạy lệnh pytapo ngoài event loop, fallback mặc định cho getPrivacyMode/getMotionDetection hoặc trả 502 nếu thiếu quyền TP-Link ID.
        try:
            result = await asyncio.to_thread(target_ctrl.call, method, *args)
        except Exception:
            # Fallback trả về trạng thái tắt chế độ riêng tư khi lệnh pytapo getPrivacyMode lỗi trên camera chỉ có tài khoản RTSP.
            if method == "getPrivacyMode":
                return web.json_response({"result": {"enabled": "off"}})
            # Fallback trả về trạng thái tắt phát hiện chuyển động mức normal khi lệnh pytapo getMotionDetection không được camera hỗ trợ.
            if method == "getMotionDetection":
                return web.json_response({"result": {"enabled": "off", "sensitivity": "normal"}})
            raise web.HTTPBadGateway(text="Camera cần tài khoản TP-Link ID (email/mật khẩu App Tapo) để điều khiển PTZ/cài đặt trên firmware mới.") from None
        return web.json_response({"result": result})

    async def info(request):
        """Đọc thông tin cơ bản của camera Tapo."""
        return await command(request, "getBasicInfo")

    async def ptz(request):
        """Kiểm tra bước quay trong giới hạn trước khi gửi lệnh."""
        data = await body(request)
        x, y = data.get("x", 0), data.get("y", 0)
        # Kiểm tra bước xoay PTZ x và y phải là số nguyên trong đoạn -30 đến 30 nhằm ngăn gửi tham số quá giới hạn mô-tơ.
        if any(type(v) is not int or not -30 <= v <= 30 for v in (x, y)):
            raise ValueError("PTZ step must be -30..30")
        return await command(request, "moveMotor", x, y)

    async def motion(request):
        """Đọc hoặc bật/tắt Auto-Tracking phần cứng Tapo (fallback sang AI PTZ nếu firmware không hỗ trợ)."""
        target_ctrl = get_tapo_control(request.query.get("src") if hasattr(request, "query") else None)
        if request.method == "GET":
            # Gọi lệnh pytapo đọc trạng thái theo dõi tự động phần cứng camera, bỏ qua lỗi để fallback sang trạng thái AI PTZ.
            try:
                res = await asyncio.to_thread(target_ctrl.call, "getAutoTrackTarget")
                if isinstance(res, dict):
                    return web.json_response({"result": {"enabled": res.get("enabled", "off"), **res}})
            except Exception as exc:
                LOG.debug("Tapo getAutoTrackTarget fallback: %s", exc)
            return web.json_response({
                "result": {
                    "enabled": "on" if fall_detector.auto_tracking_enabled else "off",
                    "auto_tracking": fall_detector.auto_tracking_enabled,
                }
            })
        data = await body(request)
        sensitivity = data.get("sensitivity", "normal")
        # Xác thực enabled là boolean và sensitivity thuộc low/normal/high trước khi cấu hình theo dõi chuyển động, tránh lỗi kiểu dữ liệu.
        if type(data.get("enabled")) is not bool or sensitivity not in ("low", "normal", "high"):
            raise ValueError("invalid motion settings")
        enabled = data["enabled"]
        # Thử bật/tắt Auto-Tracking phần cứng qua Tapo và tự động fallback sang AI PTZ tracking nếu firmware không hỗ trợ lệnh.
        try:
            await asyncio.to_thread(target_ctrl.call, "setAutoTrackTarget", enabled)
            fall_detector.auto_tracking_enabled = False
        except Exception as exc:
            LOG.debug("Tapo setAutoTrackTarget fallback sang AI PTZ: %s", exc)
            fall_detector.auto_tracking_enabled = enabled
        return web.json_response({"result": {"enabled": "on" if enabled else "off"}})

    async def privacy(request):
        """Đọc hoặc cập nhật chế độ riêng tư tùy HTTP method."""
        # Phân nhánh xử lý HTTP GET để đọc trạng thái riêng tư hiện tại thay vì đọc body JSON như phương thức POST cập nhật.
        if request.method == "GET":
            return await command(request, "getPrivacyMode")
        data = await body(request)
        # Kiểm tra chặt trường enabled trong body POST phải là bool trước khi gửi lệnh bật/tắt Privacy Mode cho camera.
        if type(data.get("enabled")) is not bool:
            raise ValueError("enabled must be boolean")
        return await command(request, "setPrivacyMode", data["enabled"])

    async def alarm(request):
        """Bật/tắt chế độ tự động hú còi khi phát hiện té ngã hoặc cập nhật âm lượng còi."""
        if request.method == "GET":
            return web.json_response({"enabled": alarm_state["enabled"], "volume": alarm_state["volume"]})
        data = await body(request)
        # Kiểm tra và giới hạn volume còi báo động trong khoảng 0 đến 100, ném ValueError (400) nếu sai kiểu hoặc ngoài phạm vi.
        if "volume" in data and data["volume"] is not None:
            # Chuyển đổi và giới hạn âm lượng còi báo động trong khoảng 0-100, ném ValueError để trả HTTP 400 nếu sai định dạng.
            try:
                alarm_state["volume"] = max(0, min(100, int(data["volume"])))
            except (TypeError, ValueError):
                raise ValueError("volume must be 0..100") from None
        src = request.query.get("src") if hasattr(request, "query") else None
        # Cập nhật trạng thái bật/tắt còi báo động dạng boolean, dừng còi khi tắt hoặc phát còi nếu trigger kích hoạt.
        if "enabled" in data:
            enabled = data.get("enabled")
            # Kiểm tra nghiêm ngặt giá trị enabled phải đúng kiểu boolean để tránh nhập nhằng kiểu int, ném ValueError nếu không hợp lệ.
            if type(enabled) is not bool:
                raise ValueError("enabled must be boolean")
            alarm_state["enabled"] = enabled
            if not enabled:
                await _stop_camera_siren_async(src)
        if data.get("trigger") is True and alarm_state["enabled"]:
            await _play_camera_siren_async(src)
        return web.json_response({"enabled": alarm_state["enabled"], "volume": alarm_state["volume"]})

    async def video_mode(request):
        """Đọc/ghi Day/Night bằng pytapo; off là ngày, on là hồng ngoại ban đêm."""
        mapping = {"day": "off", "night": "on", "auto": "auto"}
        # Gọi pytapo đổi hoặc đọc chế độ ngày đêm của camera, giữ ValueError nếu sai tham số và fallback auto khi lỗi.
        try:
            target_ctrl = get_tapo_control(request.query.get("src") if hasattr(request, "query") else None)
            # Xác thực chế độ day/night/auto hợp lệ và gọi pytapo đổi chế độ ngày đêm của camera khi nhận yêu cầu POST.
            if request.method == "POST":
                mode = (await body(request)).get("mode")
                # Kiểm tra chế độ video hợp lệ (day, night hoặc auto) trước khi gọi pytapo thiết lập chế độ ngày/đêm cho camera.
                if not isinstance(mode, str) or mode not in mapping:
                    raise ValueError("invalid video mode")
                await asyncio.to_thread(target_ctrl.call, "setDayNightMode", mapping[mode])
            result = await asyncio.to_thread(target_ctrl.call, "getDayNightMode")
            current = {value: key for key, value in mapping.items()}.get(result) if isinstance(result, str) else "auto"
            return web.json_response({"mode": current or "auto"})
        except ValueError:
            raise
        except Exception:
            return web.json_response({"mode": "auto"})

    _sd_client_lock = threading.Lock()
    _sd_dl_lock = threading.Lock()
    _sd_client_state = {"key": None, "client": None, "time_corr": None}
    _sd_list_cache = {"at": 0.0, "data": None}
    _sd_recs_cache: dict[str, tuple[float, list]] = {}
    _sd_active_until = 0.0
    _sd_prefetch_inflight: set[str] = set()

    async def sync_sd_recordings(client=None):
        """Đồng bộ nhẹ các đoạn video gần nhất từ thẻ nhớ SD khi không có phiên xem lại đang hoạt động."""
        # Tạm dừng đồng bộ nền thẻ SD nếu thiếu client hoặc đang trong phiên xem lại để tránh tranh chấp băng thông.
        if not client or time.monotonic() < _sd_active_until:
            return
        # Thử chiếm khóa không chờ để đảm bảo chỉ một tác vụ đồng bộ thẻ SD chạy đồng thời, bỏ qua nếu đang bận.
        if not _sd_dl_lock.acquire(blocking=False):
            return
        # Chạy luồng phụ tải đoạn video mới nhất từ thẻ SD, ghi nhận lỗi nhẹ và luôn giải phóng khóa tải về.
        try:
            # Kết nối thẻ SD lấy danh sách ngày hiện tại và tải về một đoạn video hoàn chỉnh mới nhất chưa có cục bộ.
            def _sync_one():
                client.getUserID()
                time_corr = client.getTimeCorrection()
                recs_list = client.getRecordingsList()
                if not recs_list:
                    return
                today = list(recs_list[-1].values())[0]["date"]
                day_recs = client.getRecordings(today)
                from pytapo.media_stream.downloader import Downloader
                for r in reversed(day_recs):
                    if time.monotonic() < _sd_active_until:
                        return
                    val = list(r.values())[0]
                    st, et = int(val["startTime"]), int(val["endTime"])
                    dur = et - st
                    if dur <= 0 or dur > 300 or time.time() - et < 30:
                        continue
                    dt_str = time.strftime("%Y-%m-%d_%H-%M-%S", time.localtime(st))
                    fn = f"SD_{dt_str}_{dur}s.mp4"
                    fp = recorder.directory / fn
                    if fp.is_file() and fp.stat().st_size > 1024:
                        continue
                    dl = Downloader(client, st, et, time_corr, outputDirectory=str(recorder.directory) + "/", fileName=fn, output="mp4")
                    # Thực thi bộ tải bất đồng bộ đoạn video thẻ nhớ SD mới nhất bên trong luồng nền để tránh nghẽn băng thông.
                    async def _run():
                        async for _ in dl.download():
                            pass
                    asyncio.run(_run())
                    break  # Chỉ tải 1 đoạn mới nhất mỗi chu kỳ để không chiếm băng thông SD
            await asyncio.to_thread(_sync_one)
        except Exception as err:
            LOG.debug("SD sync notice: %s", err)
        finally:
            _sd_dl_lock.release()

    async def recordings(request):
        """Liệt kê MP4 hoàn tất hoặc bắt đầu bản ghi mới.

        Args:
            request: HTTP request hiện tại.

        Returns:
            JSON thư viện/trạng thái ghi. Tác động: POST tạo tác vụ ghi hình.
        """
        # Kiểm tra thời lượng ghi hình 1-3600 giây và khởi chạy recorder theo nguồn camera đang hoạt động khi nhận yêu cầu POST.
        if request.method == "POST":
            seconds = (await body(request)).get("seconds", 30)
            # Kiểm tra thời lượng ghi hình yêu cầu phải là số nguyên từ 1 đến 3600 giây để tránh ghi vô hạn hoặc lỗi.
            if type(seconds) is not int or not 1 <= seconds <= 3600:
                raise ValueError("seconds must be 1..3600")
            # Không có src thì ghi theo nguồn driver đang chạy (đã tự dò IP mới nếu DHCP đổi), không theo TAPO_HOST cũ.
            cur = getattr(get_active_driver(), "source", None)
            src = request.query.get("src") or (cur if isinstance(cur, str) else None)
            return web.json_response({"file": recorder.start(seconds, src), "status": "recording"}, status=202)

        ctrl = get_tapo_control(request.query.get("src"))
        # Tắt mặc định: log 16/12 cho thấy Tapo C200C ngừng gửi âm thanh RTSP đúng lúc mở phiên tải thẻ nhớ và không tự
        # hồi phục, nên chỉ mở danh sách video cũng làm mất khả năng nghe kêu cứu. Xem lại theo yêu cầu vẫn tải bình thường.
        sd_sync = os.getenv("SD_BACKGROUND_SYNC", "false").lower() == "true"
        try:
            cl = ctrl.get_client() if sd_sync else None
            if cl and not getattr(recorder, "_sd_syncing", False):
                recorder._sd_syncing = True
                # Chạy nền đồng bộ video từ thẻ nhớ SD và luôn mở lại cờ _sd_syncing khi kết thúc để tránh kẹt trạng thái.
                async def _bg():
                    # Đảm bảo cờ _sd_syncing luôn được giải phóng trong khối finally kể cả khi tác vụ đồng bộ thẻ SD gặp ngoại lệ.
                    try:
                        await sync_sd_recordings(cl)
                    finally:
                        recorder._sd_syncing = False
                asyncio.create_task(_bg())
        except Exception:
            pass

        since = float(request.query.get("since") or 0)
        files = sorted(
            [p.name for p in recorder.directory.glob("*.mp4") if not p.name.startswith(".") and recorded_at(p) >= since],
            reverse=True,
        )
        return web.json_response({"active": recorder.active, "error": recorder.error, "files": files})

    async def stop_recording(request):
        """Dừng bản ghi đang chạy và trả tên file MP4 đã hoàn tất."""
        name = await recorder.stop()
        return web.json_response({"file": name, "status": "stopped", "error": recorder.error})

    async def download(request):
        """Chỉ phục vụ tên MP4 đúng định dạng trong thư mục bản ghi.

        Args:
            request: HTTP request hiện tại.

        Returns:
            FileResponse dạng tải xuống hoặc lỗi nếu tệp không tồn tại.
        """
        name = request.match_info["name"]
        # Chặn tên file sai định dạng mp4/jpg/wav hoặc chứa .. để phòng ngừa path traversal và trả về lỗi HTTP 404.
        if not re.fullmatch(r"[a-zA-Z0-9_\-\. ]+\.(mp4|jpg|wav)", name) or ".." in name:
            raise web.HTTPNotFound()
        path = recorder.directory / name
        # Kiểm tra tệp bản ghi có tồn tại thực tế trên đĩa trước khi phục vụ tải xuống, trả HTTP 404 nếu không thấy.
        if not path.is_file() or recorded_at(path) < float(request.query.get("since") or 0):
            raise web.HTTPNotFound()
        headers = {"Content-Disposition": f'inline; filename="{name}"', "Accept-Ranges": "bytes"}
        resp = web.FileResponse(path, headers=headers)
        if path.suffix.lower() == ".wav":
            resp.content_type = "audio/wav"
        return resp

    async def delete_recording(request):
        """Xóa một tệp bản ghi hoặc ảnh/video/âm thanh bằng chứng cục bộ."""
        name = request.match_info["name"]
        # Xác thực tên file mp4/jpg/wav trước khi xóa và chặn chuỗi .. để chống path traversal, trả HTTP 404 nếu sai.
        if not re.fullmatch(r"[a-zA-Z0-9_\-\. ]+\.(mp4|jpg|wav)", name) or ".." in name:
            raise web.HTTPNotFound()
        # Chặn xóa tệp video đang được ghi hình bằng cách đối chiếu recorder.active và trả về lỗi HTTP 409 Conflict.
        if name == recorder.active:
            raise web.HTTPConflict(text="Không thể xóa bản ghi đang quay")
        path = recorder.directory / name
        # Kiểm tra tệp cần xóa có tồn tại trên đĩa trước khi gọi unlink và trả về HTTP 404 nếu không tìm thấy.
        if not path.is_file():
            raise web.HTTPNotFound()
        path.unlink()
        return web.json_response({"deleted": name})

    async def clear_recordings(request):
        """Xóa toàn bộ bản ghi và bằng chứng cục bộ (trừ tệp đang quay)."""
        deleted = 0
        for p in list(recorder.directory.iterdir()):
            if p.is_file() and p.suffix in (".mp4", ".jpg", ".wav") and p.name != recorder.active:
                # Bắt lỗi OSError khi xóa từng tệp bản ghi cục bộ để một tệp bận không làm hỏng cả lượt dọn dẹp.
                try:
                    p.unlink()
                    deleted += 1
                except OSError:
                    pass
        return web.json_response({"deleted_count": deleted})

    # Tạo hoặc tái sử dụng client pytapo đọc thẻ SD có khóa luồng, luôn bám IP live của driver và tự làm mới khi refresh.
    def get_sd_client(refresh=False):
        pwd = os.environ.get("TAPO_CONTROL_PASSWORD") or os.environ.get("TAPO_PASSWORD", "")
        cloud_pwd = os.environ.get("TAPO_CLOUD_PASSWORD") or pwd
        user = os.environ.get("TAPO_CONTROL_USERNAME") or os.environ.get("TAPO_USERNAME", "")
        cur_src = getattr(get_active_driver(), "source", None)
        live_host = urlparse(cur_src).hostname if isinstance(cur_src, str) and "://" in cur_src else None
        host = live_host or os.environ.get("TAPO_HOST", "")
        key = (host, user, pwd, cloud_pwd)
        with _sd_client_lock:
            if not refresh and _sd_client_state["client"] is not None and _sd_client_state["key"] == key:
                return _sd_client_state["client"]
            from pytapo import Tapo
            cl = Tapo(host, user, pwd, cloudPassword=cloud_pwd)
            _sd_client_state["key"] = key
            _sd_client_state["client"] = cl
            _sd_client_state["time_corr"] = None
            return cl

    # Lấy và cache độ lệch giờ của camera cho client SD hiện tại nhằm giảm RPC lặp khi tính mốc tua.
    def _get_time_corr(cl):
        with _sd_client_lock:
            # Trả về giá trị bù lệch đồng hồ thẻ SD đã lưu cache nếu cùng phiên client nhằm giảm bớt RPC tới camera.
            if _sd_client_state["time_corr"] is not None and _sd_client_state["client"] is cl:
                return _sd_client_state["time_corr"]
        tc = cl.getTimeCorrection()
        with _sd_client_lock:
            if _sd_client_state["client"] is cl:
                _sd_client_state["time_corr"] = tc
        return tc

    # Lấy danh sách ngày có video trên thẻ SD kèm cache 30 giây (hoặc ép làm mới) để tránh spam RPC vào camera.
    def _get_recordings_list_cached(cl, force=False):
        now = time.monotonic()
        if not force and _sd_list_cache["data"] is not None and now - _sd_list_cache["at"] < 30.0:
            return _sd_list_cache["data"]
        rl = cl.getRecordingsList()
        _sd_list_cache["data"] = rl
        _sd_list_cache["at"] = now
        return rl

    # Lấy danh sách bản ghi theo ngày trên thẻ SD có cache 20 giây cho hôm nay và 600 giây cho ngày cũ.
    def _get_day_recordings_cached(cl, day_str: str):
        now = time.monotonic()
        today_str = time.strftime("%Y%m%d")
        ttl = 20.0 if day_str == today_str else 600.0
        cached = _sd_recs_cache.get(day_str)
        if cached and now - cached[0] < ttl:
            return cached[1]
        recs = cl.getRecordings(day_str)
        _sd_recs_cache[day_str] = (now, recs)
        return recs

    # Kiểm tra ngày YYYYMMDD có giao với khoảng timestamp yêu cầu (biên +-1 ngày chống lệch múi giờ) để lọc ngày cần quét.
    def _date_in_range(day_str: str, start_ts: int, end_ts: int) -> bool:
        # Kiểm tra ngày YYYYMMDD nằm trong khoảng truy vấn kèm biên bù lệch múi giờ, trả về True nếu lỗi parse ngày.
        try:
            day_dt = datetime.strptime(day_str, "%Y%m%d").replace(tzinfo=timezone.utc)
            day_start = int(day_dt.timestamp())
            # Biên +-1 ngày để bao phủ mọi lệch múi giờ UTC vs local.
            return (day_start + 2 * 86400) >= start_ts and (day_start - 86400) <= end_ts
        except Exception:
            return True

    async def get_coverage(request):
        """Trả về danh sách dải thời gian ghi hình từ thẻ nhớ SD của camera."""
        start_str = request.query.get("start")
        end_str = request.query.get("end")
        start_ts = 0
        end_ts = 2147483647
        if start_str:
            # Phân tích chuỗi thời gian bắt đầu start sang timestamp Unix khi truy vấn lịch sử thẻ SD, bỏ qua nếu tham số lỗi.
            try:
                start_ts = int(datetime.fromisoformat(start_str.replace("Z", "+00:00")).timestamp())
            except Exception:
                pass
        if end_str:
            # Phân tích chuỗi thời gian kết thúc end sang timestamp Unix khi truy vấn lịch sử thẻ SD, bỏ qua nếu sai định dạng.
            try:
                end_ts = int(datetime.fromisoformat(end_str.replace("Z", "+00:00")).timestamp())
            except Exception:
                pass

        # Truy vấn và gộp các dải thời gian có video trên thẻ SD trong khoảng start-end, tự thử lại một lần nếu lỗi.
        def _fetch():
            for attempt in range(2):
                # Bắt lỗi đọc dải giờ ghi hình thẻ nhớ SD để tự làm mới kết nối Tapo ở lần thử thứ hai.
                try:
                    cl = get_sd_client(refresh=(attempt > 0))
                    rl = _get_recordings_list_cached(cl, force=(attempt > 0))
                    available_dates = [list(x.values())[0]["date"] for x in rl] if rl else []
                    filtered_dates = [d for d in available_dates if _date_in_range(d, start_ts, end_ts)]
                    raw_ranges = []
                    for d in filtered_dates:
                        # Bắt lỗi lấy danh sách bản ghi thẻ SD của từng ngày để các ngày hợp lệ khác vẫn được trả về.
                        try:
                            recs = _get_day_recordings_cached(cl, d)
                            for r in recs:
                                val = list(r.values())[0]
                                st, et = int(val["startTime"]), int(val["endTime"])
                                if et <= st:
                                    continue
                                if et > start_ts and st < end_ts:
                                    raw_ranges.append((max(st, start_ts), min(et, end_ts)))
                        except Exception:
                            continue
                    raw_ranges.sort()
                    merged = []
                    for bs, be in raw_ranges:
                        if merged and bs <= merged[-1][1] + 3:
                            merged[-1] = (merged[-1][0], max(merged[-1][1], be))
                        else:
                            merged.append((bs, be))
                    return [
                        {
                            "start": datetime.fromtimestamp(bs, tz=timezone.utc).isoformat(),
                            "end": datetime.fromtimestamp(be, tz=timezone.utc).isoformat(),
                        }
                        for bs, be in merged
                    ]
                except Exception as exc:
                    if attempt == 0:
                        continue
                    LOG.warning("Lỗi đọc thẻ nhớ SD trong worker: %s", exc)
                    return []

        items = await asyncio.to_thread(_fetch)
        return web.json_response({"items": items})

    def find_local_recording(target_ts, allow_nearest: bool = False):
        """Tìm file MP4 chunk đã tải sẵn (faststart) bao phủ target_ts (hoặc gần nhất nếu allow_nearest=True)."""
        candidates = []
        nearest = []
        for p in recorder.directory.glob("*.mp4"):
            name = p.name
            m2 = re.match(r"^SD_c_(\d+)_(\d+)s\.mp4$", name)
            if m2:
                # Bắt lỗi phân tích mốc thời gian hoặc kích thước chunk SD_c_* trên đĩa để bỏ qua tệp hỏng khi tìm video.
                try:
                    st = int(m2.group(1))
                    dur = int(m2.group(2))
                    if p.stat().st_size > 1024:
                        if st <= target_ts < st + dur:
                            candidates.append((0, dur, st, dur, name))
                        elif allow_nearest and abs(st - target_ts) < 86400:
                            nearest.append((abs(st - target_ts), 0, dur, st, dur, name))
                except Exception:
                    pass
                continue
            m1 = re.match(r"^SD_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_(\d+)s\.mp4$", name)
            if m1:
                # Bắt lỗi phân tích ngày giờ tệp SD_* trên đĩa và loại bỏ tệp trên 120 giây thiếu faststart để tránh nghẽn tua.
                try:
                    dur = int(m1.group(2))
                    # Bỏ qua file đồng bộ lớn (>120s) chưa có faststart để tránh nghẽn tua.
                    if dur > 120:
                        continue
                    st = int(datetime.strptime(m1.group(1), "%Y-%m-%d_%H-%M-%S").timestamp())
                    if p.stat().st_size > 1024:
                        if st <= target_ts < st + dur:
                            candidates.append((1, dur, st, dur, name))
                        elif allow_nearest and abs(st - target_ts) < 86400:
                            nearest.append((abs(st - target_ts), 1, dur, st, dur, name))
                except Exception:
                    pass
        if candidates:
            candidates.sort(key=lambda x: (x[0], x[1]))
            _, _, st, dur, name = candidates[0]
            return st, dur, name
        if allow_nearest and nearest:
            nearest.sort(key=lambda x: (x[0], x[1], x[2]))
            _, _, _, st, dur, name = nearest[0]
            return st, dur, name
        return None

    # Tải đồng bộ đoạn video thẻ SD qua pytapo có khóa luồng, tự làm mới phiên khi 401/lỗi và remux faststart.
    def _download_sd_chunk_sync(chunk_st: int, chunk_et: int, file_name: str, refresh_client: bool = False):
        file_path = recorder.directory / file_name
        with _sd_dl_lock:
            if file_path.is_file() and file_path.stat().st_size >= 1024:
                return True
            from pytapo.media_stream.downloader import Downloader
            max_attempts = 1 if refresh_client else 2
            for dl_attempt in range(max_attempts):
                raw_name = f".raw_{uuid.uuid4().hex}_{file_name}"
                raw_path = recorder.directory / raw_name
                fast_path = recorder.directory / f".fast_{uuid.uuid4().hex}_{file_name}"
                # Thử tải đoạn thẻ SD; nếu phiên Tapo cũ hết hạn (401) thì làm mới client ở lần thử kế tiếp và trả False nếu vẫn lỗi.
                try:
                    cl = get_sd_client(refresh=(refresh_client or dl_attempt > 0))
                    tc = _get_time_corr(cl)
                    dl = Downloader(cl, chunk_st, chunk_et, tc, outputDirectory=str(recorder.directory) + "/", fileName=raw_name, output="mp4")
                    # Chạy vòng lặp bất đồng bộ tải trọn vẹn từng mảnh video từ thẻ nhớ SD xuống tệp tạm trước khi gắn faststart.
                    async def _run():
                        async for _ in dl.download():
                            pass
                    asyncio.run(_run())
                    if not raw_path.is_file() or raw_path.stat().st_size < 1024:
                        continue
                    res = subprocess.run(
                        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(raw_path), "-c", "copy", "-movflags", "+faststart", str(fast_path)],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25, check=False,
                    )
                    if res.returncode == 0 and fast_path.is_file() and fast_path.stat().st_size >= 1024:
                        fast_path.replace(file_path)
                    else:
                        raw_path.replace(file_path)
                    if file_path.is_file() and file_path.stat().st_size >= 1024:
                        return True
                except Exception as exc:
                    LOG.warning("[SDArchive] Tải đoạn %s thất bại (lần %d): %s", file_name, dl_attempt + 1, exc)
                finally:
                    raw_path.unlink(missing_ok=True)
                    fast_path.unlink(missing_ok=True)
            return False

    # Tải trước bất đồng bộ chunk video thẻ SD vào đĩa, chống tải trùng lặp bằng tập inflight khi người dùng tua xem lại.
    async def _prefetch_sd_chunk(chunk_st: int, chunk_et: int):
        dur = chunk_et - chunk_st
        if dur <= 0:
            return
        file_name = f"SD_c_{chunk_st}_{dur}s.mp4"
        file_path = recorder.directory / file_name
        if file_path.is_file() and file_path.stat().st_size >= 1024:
            return
        if file_name in _sd_prefetch_inflight:
            return
        _sd_prefetch_inflight.add(file_name)
        # Tải trước đoạn video SD kế tiếp trên luồng phụ, bỏ qua lỗi và luôn xóa file khỏi hàng đợi đang tải.
        try:
            await asyncio.to_thread(_download_sd_chunk_sync, chunk_st, chunk_et, file_name)
        except Exception:
            pass
        finally:
            _sd_prefetch_inflight.discard(file_name)

    async def get_archive_session(request):
        """Tìm và chuẩn bị đoạn video từ thẻ nhớ SD cho dải thời gian yêu cầu."""
        nonlocal _sd_active_until
        start_str = request.query.get("start")
        # Kiểm tra sự tồn tại của tham số start khi mở phiên xem lại và trả về lỗi HTTP 400 nếu thiếu.
        if not start_str:
            raise web.HTTPBadRequest(text="Thiếu tham số start")
        # Chuyển đổi chuỗi thời gian ISO start sang timestamp Unix và trả lỗi HTTP 400 Bad Request nếu sai định dạng thời gian.
        try:
            target_ts = int(datetime.fromisoformat(start_str.replace("Z", "+00:00")).timestamp())
        except Exception:
            raise web.HTTPBadRequest(text="Định dạng start không hợp lệ")

        _sd_active_until = time.monotonic() + 60.0

        # 1. Ưu tiên file MP4 đã có sẵn trên đĩa bao phủ target_ts (0ms độ trễ)
        local_match = find_local_recording(target_ts)
        if local_match:
            loc_st, loc_dur, loc_name = local_match
            return web.json_response({
                "file": loc_name,
                "started_at": datetime.fromtimestamp(loc_st, tz=timezone.utc).isoformat(),
                "duration": loc_dur,
            })

        # Quét danh sách video thẻ SD ưu tiên ngày quanh target_ts để tìm đoạn khớp hoặc gần nhất, thử lại nếu lỗi.
        def _prepare_session():
            for attempt in range(2):
                # Bắt lỗi truy vấn mốc video trên thẻ SD để làm mới phiên Tapo và thử lại một lần trước khi bỏ cuộc.
                try:
                    cl = get_sd_client(refresh=(attempt > 0))
                    rl = _get_recordings_list_cached(cl, force=(attempt > 0))
                    available_dates = [list(x.values())[0]["date"] for x in rl] if rl else []
                    # Ưu tiên quét các ngày quanh target_ts trước để tránh RPC thừa.
                    near_dates = [d for d in available_dates if _date_in_range(d, target_ts - 3600, target_ts + 3600)]
                    scan_order = list(reversed(near_dates)) + [d for d in reversed(available_dates) if d not in near_dates]
                    matched = None
                    closest = None
                    for d in scan_order:
                        # Bắt lỗi truy vấn bản ghi thẻ SD theo từng ngày để tiếp tục quét ngày khác tìm đoạn khớp mốc target_ts.
                        try:
                            recs = _get_day_recordings_cached(cl, d)
                            for r in recs:
                                val = list(r.values())[0]
                                st, et = int(val["startTime"]), int(val["endTime"])
                                if et <= st:
                                    continue
                                if st <= target_ts < et:
                                    matched = (st, et)
                                    break
                                if closest is None or abs(st - target_ts) < abs(closest[0] - target_ts):
                                    closest = (st, et)
                            if matched:
                                break
                        except Exception:
                            continue
                    return matched or closest
                except Exception:
                    if attempt == 0:
                        continue
                    return None

        matched = await asyncio.to_thread(_prepare_session)
        # Kiểm tra kết quả tìm kiếm bản ghi thẻ SD và trả về lỗi HTTP 404 nếu không tìm thấy đoạn video nào.
        if not matched:
            raise web.HTTPNotFound(text="Không có bản ghi tại thời điểm này")

        st, et = matched
        # Thẻ nhớ Tapo cần ~60s mới flush đoạn đang quay; lùi mốc an toàn 65s để luôn tải được ngay.
        chunk_size = 60
        safe_now = int(time.time()) - 65
        effective_ts = min(target_ts, safe_now) if et > safe_now >= st else target_ts
        chunk_st = max(st, (effective_ts // chunk_size) * chunk_size)
        chunk_et = min(et, chunk_st + chunk_size)
        if et > safe_now and chunk_et > safe_now:
            chunk_et = max(st, safe_now)
            if chunk_et - chunk_st < 15 and chunk_st - chunk_size >= st:
                chunk_st = chunk_st - chunk_size
                chunk_et = chunk_st + chunk_size
        if chunk_et <= chunk_st:
            chunk_st = max(st, min(et, safe_now) - chunk_size)
            chunk_et = min(et, chunk_st + chunk_size)
        dur = chunk_et - chunk_st
        file_name = f"SD_c_{chunk_st}_{dur}s.mp4"
        file_path = recorder.directory / file_name

        if not file_path.is_file() or file_path.stat().st_size < 1024:
            ok = await asyncio.to_thread(_download_sd_chunk_sync, chunk_st, chunk_et, file_name)
            # Nếu đoạn mới nhất vừa quay chưa flush trên thẻ SD, làm mới phiên Tapo và lùi lại 1 chunk hoàn chỉnh trước đó.
            if not ok and chunk_st - chunk_size >= st:
                prev_st = chunk_st - chunk_size
                prev_et = chunk_st
                prev_dur = prev_et - prev_st
                prev_name = f"SD_c_{prev_st}_{prev_dur}s.mp4"
                prev_path = recorder.directory / prev_name
                if (prev_path.is_file() and prev_path.stat().st_size >= 1024) or await asyncio.to_thread(
                    _download_sd_chunk_sync, prev_st, prev_et, prev_name, True
                ):
                    chunk_st, chunk_et, dur, file_name, file_path = prev_st, prev_et, prev_dur, prev_name, prev_path
                    ok = True
            # Dự phòng về file chunk gần nhất đã tải sẵn trên đĩa nếu thẻ SD tạm thời timeout.
            if not ok:
                nearest_match = find_local_recording(target_ts, allow_nearest=True)
                if nearest_match:
                    n_st, n_dur, n_name = nearest_match
                    return web.json_response({
                        "file": n_name,
                        "started_at": datetime.fromtimestamp(n_st, tz=timezone.utc).isoformat(),
                        "duration": n_dur,
                    })
                raise web.HTTPServiceUnavailable(text="Không thể tải đoạn video từ thẻ nhớ camera")

        if chunk_et < et:
            next_et = min(et, chunk_et + chunk_size)
            if next_et > chunk_et:
                asyncio.create_task(_prefetch_sd_chunk(chunk_et, next_et))

        st_iso = datetime.fromtimestamp(chunk_st, tz=timezone.utc).isoformat()
        return web.json_response({
            "file": file_name,
            "started_at": st_iso,
            "duration": dur,
        })

    async def stream_settings(request):
        """Đọc hoặc cập nhật cấu hình FPS suy luận AI té ngã."""
        if request.method == "GET":
            return web.json_response({"ai_fps": int(fall_detector.inference_fps)})
        data = await body(request)
        ai_fps = data.get("ai_fps")
        if ai_fps is not None:
            fps_val = max(1.0, min(30.0, float(ai_fps)))
            fall_detector.inference_fps = fps_val
            fall_detector.inference_interval = 1.0 / fps_val
        return web.json_response({"ai_fps": int(fall_detector.inference_fps)})

    async def get_fall(request):
        """Đọc tình trạng nhận diện té ngã AI."""
        return web.json_response({
            "enabled": fall_detector.enabled,
            "detected": time.time() - fall_detector.last_fall_time < 15.0 if fall_detector.last_fall_time else False,
            "last_fall": fall_detector.last_fall_time if fall_detector.last_fall_time else None,
            "fall_count": fall_detector.fall_count,
            "latest_clip": fall_detector.latest_clip,
        })

    async def set_fall(request):
        """Bật hoặc tắt tính năng nhận diện té ngã AI."""
        data = await body(request)
        # Xác thực trường enabled phải tồn tại và đúng kiểu boolean trước khi bật hoặc tắt bộ nhận diện té ngã AI.
        if "enabled" not in data or not isinstance(data["enabled"], bool):
            raise ValueError("enabled must be boolean")
        fall_detector.enabled = data["enabled"]
        return web.json_response({"enabled": fall_detector.enabled})

    async def get_audio(request):
        """Đọc tình trạng phân tích âm thanh AI (YAMNet)."""
        return web.json_response({
            "enabled": audio_detector.enabled,
            "model_loaded": audio_detector.classifier is not None,
            "receiving": audio_detector.receiving,
            "keyword_ready": bool(getattr(audio_detector.classifier, "keyword_ready", False)),
            "detected": time.time() - audio_detector.last_event_time < 15.0 if audio_detector.last_event_time else False,
            "last_event": audio_detector.last_event_time if audio_detector.last_event_time else None,
            "event_count": audio_detector.event_count,
            "last_class": audio_detector.last_class,
            "last_category": audio_detector.last_category,
            "last_confidence": audio_detector.last_confidence,
        })

    async def set_audio(request):
        """Bật hoặc tắt tính năng phân tích âm thanh AI (YAMNet)."""
        data = await body(request)
        # Xác thực trường enabled phải tồn tại và đúng kiểu boolean trước khi bật hoặc tắt bộ phân tích âm thanh YAMNet.
        if "enabled" not in data or not isinstance(data["enabled"], bool):
            raise ValueError("enabled must be boolean")
        audio_detector.enabled = data["enabled"]
        return web.json_response({"enabled": audio_detector.enabled})

    async def discover(request):
        """Dò quét camera RTSP trong mạng nội bộ của Edge."""
        from src.drivers.tapo import discover_tapo_host
        loop = asyncio.get_running_loop()
        found_ip = await loop.run_in_executor(None, discover_tapo_host)
        cams = []
        if found_ip:
            cams.append({
                "ip": found_ip,
                "port": 554,
                "name": f"Camera TP-Link Tapo ({found_ip})",
                "brand": "TP-Link Tapo",
                "status": "Sẵn sàng: cổng RTSP đang mở.",
                "rtsp_url": f"rtsp://{found_ip}:554/stream1",
            })
        return web.json_response({"found": cams})

    async def probe(request):
        """Kiểm tra kết nối RTSP và tài khoản từ phía Edge nội bộ."""
        import base64
        from urllib.parse import urlparse
        data = await body(request)
        url = data.get("stream_url", "").strip()
        match = re.search(r"@?([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})(?::([0-9]{1,5}))?", url)
        if not match:
            match = re.search(r"://(?:[^@]+@)?([^:/]+)(?::([0-9]{1,5}))?", url)
        if not match:
            return web.json_response({"success": False, "reachable": False, "message": "Địa chỉ URL không hợp lệ"})
        host = match.group(1)
        port = int(match.group(2)) if match.group(2) else 554
        parsed = urlparse(url)
        username = parsed.username or ""
        password = parsed.password or ""
        path = parsed.path or "/stream1"
        if not path.startswith("/"):
            path = "/" + path
        # Gửi yêu cầu RTSP DESCRIBE để kiểm tra khả năng kết nối và xác thực camera, bắt lỗi mạng trả thông báo JSON.
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=2.0)
            auth_header = ""
            # Mã hóa thông tin đăng nhập thành header Basic Authorization để đính kèm vào gói tin RTSP DESCRIBE khi kiểm tra kết nối.
            if username or password:
                token = base64.b64encode(f"{username}:{password}".encode()).decode()
                auth_header = f"Authorization: Basic {token}\r\n"
            req = f"DESCRIBE rtsp://{host}:{port}{path} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: SmartElderlyCare\r\n{auth_header}\r\n"
            writer.write(req.encode())
            await writer.drain()
            raw = await asyncio.wait_for(reader.read(1024), timeout=1.5)
            writer.close()
            await writer.wait_closed()
            resp_str = raw.decode("utf-8", errors="ignore").lower()
            brand = "TP-Link Tapo" if "tp-link" in resp_str or "tapo" in resp_str else "Camera IP"
            # Phân tích phản hồi RTSP DESCRIBE để xác nhận kết nối thành công khi gặp 200 OK hoặc báo sai mật khẩu khi 401.
            if "200 ok" in resp_str:
                return web.json_response({"success": True, "reachable": True, "message": f"Kết nối và xác thực thành công ({brand})!", "brand": brand})
            elif "401 unauthorized" in resp_str:
                msg = "Sai tài khoản hoặc mật khẩu camera (HTTP 401 Unauthorized)." if (username or password) else f"Cổng RTSP đang mở ({brand}). Vui lòng nhập tài khoản/mật khẩu."
                return web.json_response({"success": not (username or password), "reachable": True, "message": msg, "brand": brand})
            return web.json_response({"success": True, "reachable": True, "message": f"Cổng RTSP {port} trên {host} đang mở ({brand}).", "brand": brand})
        except Exception as e:
            return web.json_response({"success": False, "reachable": False, "message": f"Không thể kết nối đến {host}:{port}: {e}"})

    speaker_clips: dict[str, tuple[float, bytes]] = {}
    _speaker_lock = asyncio.Lock()

    async def speaker_clip(request):
        """Phục vụ file audio tạm thời cho go2rtc (tapo-audio) kéo về phát ra loa camera."""
        clip_id = request.match_info.get("clip_id", "")
        now = time.monotonic()
        for k in [k for k, (exp, _) in speaker_clips.items() if exp < now]:
            speaker_clips.pop(k, None)
        entry = speaker_clips.get(clip_id)
        # Từ chối phục vụ audio clip tạm bằng lỗi HTTP 404 nếu không tìm thấy ID hoặc clip đã quá hạn sử dụng.
        if not entry or entry[0] < now:
            raise web.HTTPNotFound(text="Audio clip không tồn tại hoặc đã hết hạn")
        return web.Response(body=entry[1], content_type="audio/mpeg")

    async def _resolve_live_camera_host() -> Optional[str]:
        """Xác định IP camera Tapo đang hoạt động (kiểm tra port 554 trước khi quét LAN)."""
        from src.drivers.tapo import discover_tapo_host, is_port_open

        src_val = getattr(camera, "source", None)
        if isinstance(src_val, str) and "://" in src_val:
            try:
                cand_host = urlparse(src_val).hostname
                if cand_host and await asyncio.to_thread(is_port_open, cand_host, 554, 0.4):
                    return cand_host
            except Exception:
                pass
        try:
            return await asyncio.to_thread(discover_tapo_host)
        except Exception:
            return None

    def _build_live_rtsp_listen_url(live_host: Optional[str] = None) -> Optional[str]:
        """Dựng URL RTSP stream2 cho chế độ nghe loa để không chiếm kênh tapo:// port 8800."""
        src_val = getattr(camera, "source", None)
        if isinstance(src_val, str) and src_val.startswith("rtsp://"):
            parsed = urlparse(src_val)
            if parsed.hostname:
                target_host = live_host or parsed.hostname
                netloc = parsed.netloc
                if target_host and target_host != parsed.hostname:
                    if "@" in netloc:
                        userinfo, hostport = netloc.rsplit("@", 1)
                        if ":" in hostport:
                            _, port = hostport.rsplit(":", 1)
                            netloc = f"{userinfo}@{target_host}:{port}"
                        else:
                            netloc = f"{userinfo}@{target_host}"
                    else:
                        netloc = f"{target_host}:{parsed.port}" if parsed.port else target_host
                path = (parsed.path or "/stream2").replace("/stream1", "/stream2")
                if not path.endswith("/stream2"):
                    path = "/stream2"
                return parsed._replace(netloc=netloc, path=path).geturl()
        if live_host:
            u = os.getenv("TAPO_USER", "").strip()
            p = os.getenv("TAPO_PASSWORD", "").strip()
            if u and p:
                return f"rtsp://{quote(u, safe='')}:{quote(p, safe='')}@{live_host}:554/stream2"
        return None

    def _build_live_tapo_url(live_host: Optional[str] = None) -> Optional[str]:
        """Dựng URL tapo:// cho đàm thoại/phát loa theo IP camera đang hoạt động."""
        import hashlib

        host = live_host
        if not host:
            src_val = getattr(camera, "source", None)
            if isinstance(src_val, str) and "://" in src_val:
                try:
                    host = urlparse(src_val).hostname
                except Exception:
                    host = None
        cpwd = (
            os.getenv("TAPO_CONTROL_PASSWORD")
            or os.getenv("TAPO_CLOUD_PASSWORD")
            or os.getenv("TAPO_PASSWORD", "")
        )
        if host and cpwd:
            ph = hashlib.sha256(cpwd.encode("utf-8")).hexdigest().upper()
            return f"tapo://admin:{ph}@{host}"
        return None

    def _build_live_talk_sources(live_host: Optional[str] = None) -> list[str]:
        """Dựng danh sách nguồn cho kênh đàm thoại 2 chiều: RTSP stream2 (nghe) + tapo:// (nói)."""
        tapo_url = _build_live_tapo_url(live_host)
        if not tapo_url:
            return []
        rtsp_url = _build_live_rtsp_listen_url(live_host)
        return [u for u in (rtsp_url, tapo_url) if u]

    async def _release_competing_tapo_streams(session, keep_stream: Optional[str] = None) -> dict:
        """Giải phóng các stream go2rtc khác đang mở kết nối tapo:// (port 8800) để tránh xung đột phiên."""
        import aiohttp

        try:
            async with session.get(
                "http://tapo-audio:1984/api/streams",
                timeout=aiohttp.ClientTimeout(total=3),
            ) as resp:
                if resp.status != 200:
                    return {}
                streams = await resp.json()
        except Exception:
            return {}
        if not isinstance(streams, dict):
            return {}
        for name, info in list(streams.items()):
            if keep_stream and name == keep_stream:
                continue
            if not isinstance(info, dict):
                continue
            producers = info.get("producers") or []
            consumers = info.get("consumers") or []
            is_active_tapo = any(
                isinstance(p, dict)
                and (
                    str(p.get("format_name") or "").lower() == "tapo"
                    or (
                        (
                            str(p.get("url") or "").startswith("tapo://")
                            or str(p.get("source") or "").startswith("tapo://")
                        )
                        and bool(p.get("remote_addr") or p.get("id") or consumers)
                    )
                )
                for p in producers
            )
            if is_active_tapo:
                LOG.warning("[Audio] Giải phóng stream '%s' đang giữ tapo:// port 8800", name)
                try:
                    await session.delete(
                        "http://tapo-audio:1984/api/streams",
                        params={"src": name},
                        timeout=aiohttp.ClientTimeout(total=3),
                    )
                    streams.pop(name, None)
                except Exception:
                    pass
        return streams

    async def _dispatch_speaker_audio(
        audio_bytes: bytes,
        dst: str = "tapo_intercom",
        tapo_src: str | None = None,
        volume: int = 100,
        hold: bool = False,
    ):
        """Phát MP3 bytes ra loa camera qua go2rtc (tapo-audio)."""
        import uuid
        import aiohttp

        if volume == 0:
            return web.json_response({"ok": True, "skipped": True, "dst": dst, "volume": 0})

        if volume != 100:
            # Chạy ffmpeg điều chỉnh âm lượng MP3 qua pipe trước khi phát ra loa, ghi log và giữ nguyên âm gốc nếu lỗi.
            try:
                proc = await asyncio.create_subprocess_exec(
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "mp3", "-i", "pipe:0",
                    "-af", f"volume={volume / 100:.2f}",
                    "-f", "mp3", "pipe:1",
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                )
                scaled_bytes, err_bytes = await asyncio.wait_for(proc.communicate(audio_bytes), timeout=10)
                if proc.returncode == 0 and scaled_bytes:
                    audio_bytes = scaled_bytes
                else:
                    LOG.warning("[Speaker] ffmpeg chỉnh âm lượng thất bại: %s", err_bytes.decode(errors="ignore")[:120])
            except Exception as vol_err:
                LOG.warning("[Speaker] Lỗi chỉnh âm lượng: %s", vol_err)

        now = time.monotonic()
        for k in [k for k, (exp, _) in speaker_clips.items() if exp < now]:
            speaker_clips.pop(k, None)
        clip_id = uuid.uuid4().hex
        speaker_clips[clip_id] = (now + 60.0, audio_bytes)

        clip_url = f"http://tapo-camera:8090/speaker/clip/{clip_id}.mp3"
        src_expr = f"ffmpeg:{clip_url}#audio=pcma#input=file"

        async with _speaker_lock:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as session:
                # IP lưu trong hệ thống có thể đã cũ: đổi sang IP camera đang chạy trước khi gọi, khỏi chờ lỗi rồi mới dò lại.
                if isinstance(tapo_src, str) and tapo_src.startswith("tapo://") and "@" in tapo_src:
                    from src.drivers.tapo import is_port_open
                    saved_auth, saved_host = tapo_src.rsplit("@", 1)
                    if not await asyncio.to_thread(is_port_open, saved_host, 8800, 0.5):
                        live = await _resolve_live_camera_host()
                        if live and live != saved_host:
                            LOG.info("[Speaker] IP đã lưu %s không trả lời, dùng %s", saved_host, live)
                            tapo_src = f"{saved_auth}@{live}"
                streams = await _release_competing_tapo_streams(session, keep_stream=dst)
                if isinstance(tapo_src, str) and tapo_src.startswith("tapo://"):
                    await session.put("http://tapo-audio:1984/api/streams", params={"name": dst, "src": tapo_src})
                elif dst not in streams:
                    talk_srcs = _build_live_talk_sources()
                    if not talk_srcs:
                        live_host = await _resolve_live_camera_host()
                        talk_srcs = _build_live_talk_sources(live_host)
                    if talk_srcs:
                        await session.put(
                            "http://tapo-audio:1984/api/streams",
                            params=[("name", dst)] + [("src", s) for s in talk_srcs],
                        )

                # Gửi lệnh POST tới go2rtc để phát luồng âm thanh ra loa camera và báo lỗi 502 khi go2rtc thất bại.
                async def _post_go2rtc(target_dst: str):
                    async with session.post(
                        "http://tapo-audio:1984/api/streams",
                        params={"dst": target_dst, "src": src_expr},
                    ) as resp:
                        # Kiểm tra HTTP status >= 400 từ go2rtc để ném lỗi 502 và kích hoạt luồng tự đồng bộ lại IP camera.
                        if resp.status >= 400:
                            err = await resp.text()
                            raise web.HTTPBadGateway(text=f"go2rtc lỗi {resp.status}: {err[:200]}")

                dispatched_host = None
                # Bắt lỗi phát loa go2rtc lần đầu để tự đồng bộ IP camera mới nhất và thử phát lại sang kênh dự phòng.
                try:
                    await _post_go2rtc(dst)
                except Exception as first_err:
                    LOG.warning("[Speaker] %s lỗi (%s); tự động đồng bộ IP camera mới...", dst, first_err)
                    await _release_competing_tapo_streams(session, keep_stream=None)
                    live_host = await _resolve_live_camera_host()

                    if live_host:
                        import hashlib
                        from urllib.parse import quote

                        cpwd = (
                            os.getenv("TAPO_CLOUD_PASSWORD")
                            or os.getenv("TAPO_CONTROL_PASSWORD")
                            or os.getenv("TAPO_PASSWORD", "")
                        )
                        auth_candidates: list[str] = []
                        if cpwd:
                            auth_candidates.extend([
                                f"tapo://admin:{hashlib.sha256(cpwd.encode('utf-8')).hexdigest().upper()}@{live_host}",
                                f"tapo://admin:{hashlib.md5(cpwd.encode('utf-8')).hexdigest().upper()}@{live_host}",
                                f"tapo://{quote(cpwd, safe='')}@{live_host}",
                            ])
                        elif isinstance(tapo_src, str) and "@" in tapo_src:
                            auth_candidates.append(f"{tapo_src.rsplit('@', 1)[0]}@{live_host}")

                        last_speaker_err: Optional[Exception] = None
                        for candidate_src in auth_candidates:
                            try:
                                await session.put("http://tapo-audio:1984/api/streams", params={"name": dst, "src": candidate_src})
                                await session.put("http://tapo-audio:1984/api/streams", params={"name": "tapo_intercom", "src": candidate_src})
                                await _post_go2rtc(dst)
                                dispatched_host = live_host
                                break
                            except Exception as cand_err:
                                last_speaker_err = cand_err

                        if not dispatched_host and last_speaker_err is not None:
                            if dst != "tapo_intercom":
                                try:
                                    await _post_go2rtc("tapo_intercom")
                                    dst = "tapo_intercom"
                                    dispatched_host = live_host
                                except Exception:
                                    pass
                            if not dispatched_host:
                                err_str = f"{getattr(last_speaker_err, 'text', '')} {last_speaker_err}"
                                if "401" in err_str or "can't find consumer" in err_str or "Bad Gateway" in err_str:
                                    raise web.HTTPBadGateway(
                                        text=(
                                            f"Camera Tapo ({live_host}) từ chối xác thực kênh loa (cổng 8800). "
                                            "Hãy mở app Tapo -> Tôi -> Dịch vụ của bên thứ ba -> bật 'Khả năng tương thích với bên thứ ba', rồi khởi động lại camera."
                                        )
                                    )
                                raise last_speaker_err

                    if not dispatched_host:
                        if dst != "tapo_intercom":
                            dst = "tapo_intercom"
                            await _post_go2rtc(dst)
                        else:
                            raise

            if hold:
                # Ước lượng thời lượng MP3 (~32kbps = 4KB/s) để câu nhắc sau không ngắt ngang câu trước.
                await asyncio.sleep(max(1.0, min(15.0, len(audio_bytes) / 4000.0)))

        res_payload = {"ok": True, "dst": dst, "clip_id": clip_id, "bytes": len(audio_bytes), "volume": volume}
        if dispatched_host:
            res_payload["host"] = dispatched_host
        return web.json_response(res_payload)

    async def speaker_transcribe(request):
        """Chuyển bản thu giọng nói (m4a/webm/wav) thành văn bản bằng Zipformer tiếng Việt chạy tại chỗ."""
        import tempfile
        import numpy as np

        spotter = getattr(audio_detector.classifier, "_keyword_spotter", None)
        if spotter is None or not spotter.ready:
            raise web.HTTPServiceUnavailable(text="Mô hình nhận dạng tiếng Việt chưa sẵn sàng")
        content = await request.read()
        # Dùng file tạm vì ffmpeg không đọc được m4a qua pipe; whitelist chặn file giả playlist trỏ ra mạng.
        with tempfile.NamedTemporaryFile() as src:
            src.write(content)
            src.flush()
            proc = await asyncio.create_subprocess_exec(
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                "-protocol_whitelist", "file,pipe", "-t", "30", "-i", src.name,
                "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                pcm, _ = await asyncio.wait_for(proc.communicate(), timeout=10)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                raise web.HTTPUnprocessableEntity(text="Xử lý bản thu quá lâu") from None
        if proc.returncode != 0 or not pcm:
            raise web.HTTPUnprocessableEntity(text="Không đọc được bản thu âm")
        _, text = await asyncio.to_thread(spotter.transcribe_waveform, np.frombuffer(pcm, np.float32))
        return web.json_response({"text": (text or "").capitalize()})

    recent_speech: dict[int, float] = {}

    async def speaker_play(request):
        """Nhận audio base64 (MP3) và phát qua loa camera thông qua go2rtc (tapo-audio)."""
        import base64

        payload = await request.json()
        siren_task = alarm_state.get("task")
        # Chặn phát âm thanh thông thường khi còi báo động khẩn cấp đang hú trừ khi có cờ force ghi đè ưu tiên.
        if siren_task and not siren_task.done() and not payload.get("force"):
            return web.json_response({"ok": False, "skipped": True, "reason": "Camera đang phát còi báo động khẩn cấp"})
        audio_b64 = payload.get("audio_b64")
        # Kiểm tra trường audio_b64 phải là chuỗi không rỗng trước khi giải mã, trả về lỗi HTTP 400 Bad Request nếu thiếu.
        if not isinstance(audio_b64, str) or not audio_b64:
            raise web.HTTPBadRequest(text="Thiếu audio_b64")
        # Giải mã chuỗi audio_b64 ở chế độ validate nghiêm ngặt và trả về lỗi HTTP 400 nếu dữ liệu base64 không hợp lệ.
        try:
            audio_bytes = base64.b64decode(audio_b64, validate=True)
        except Exception:
            raise web.HTTPBadRequest(text="audio_b64 không hợp lệ") from None
        # Chặn tệp âm thanh giải mã vượt quá 5MB bằng lỗi HTTP 400 để tránh quá tải bộ nhớ và băng thông loa.
        if len(audio_bytes) > 5 * 1024 * 1024:
            raise web.HTTPBadRequest(text="Audio quá lớn (tối đa 5MB)")

        dst = str(payload.get("dst") or "tapo_intercom").strip()
        tapo_src = payload.get("tapo_src")
        # Ép kiểu và giới hạn tham số âm lượng trong khoảng 0-100, fallback về mặc định 100 nếu dữ liệu không phải số nguyên.
        try:
            volume = max(0, min(100, int(payload.get("volume", 100))))
        except (TypeError, ValueError):
            volume = 100
        # Hai máy chủ dùng chung dữ liệu (máy nhà và AWS) cùng nhắc một cữ thuốc: câu sau sẽ cắt ngang câu trước.
        # So theo độ dài: Google TTS trả nội dung tệp khác nhau mỗi lần nhưng cùng một câu luôn cùng số byte.
        clip_key = len(audio_bytes)
        now = time.monotonic()
        if not payload.get("force") and now - recent_speech.get(clip_key, float("-inf")) < 120:
            return web.json_response({"ok": True, "duplicate": True, "dst": dst})
        recent_speech[clip_key] = now
        try:
            return await _dispatch_speaker_audio(audio_bytes, dst=dst, tapo_src=tapo_src, volume=volume, hold=True)
        except BaseException:
            recent_speech.pop(clip_key, None)  # phát hỏng thì cho phép gửi lại
            raise

    async def speaker_test(request):
        """Tạo âm chuông MP3 bằng ffmpeg và phát thử ra loa camera."""
        # Đọc body JSON tùy chọn chứa cấu hình âm lượng test loa và fallback về dict rỗng nếu request không gửi JSON.
        try:
            payload = await request.json()
        except Exception:
            payload = {}
        # Chuẩn hóa âm lượng chuông test trong ngưỡng an toàn 10-100 và fallback về 80 khi tham số đầu vào bị sai kiểu.
        try:
            volume = max(10, min(100, int(payload.get("volume", 80))))
        except (TypeError, ValueError):
            volume = 80
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=880:duration=0.3",
            "-f", "lavfi", "-i", "sine=frequency=1175:duration=0.4",
            "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1",
            "-f", "mp3", "pipe:1",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        audio_bytes, err_bytes = await asyncio.wait_for(proc.communicate(), timeout=10)
        # Kiểm tra tiến trình ffmpeg tạo chuông test có thoát thành công và sinh dữ liệu hay không, trả HTTP 500 nếu lỗi.
        if proc.returncode != 0 or not audio_bytes:
            raise web.HTTPInternalServerError(text=f"Không tạo được âm thanh test: {err_bytes.decode(errors='ignore')[:120]}")
        return await _dispatch_speaker_audio(audio_bytes, dst="tapo_intercom", volume=volume)

    async def proxy_audio(request):
        """Chuyển tiếp yêu cầu signaling WebRTC/streams tới dịch vụ go2rtc (tapo-audio:1984)."""
        target_url = f"http://tapo-audio:1984{request.rel_url}"
        # Proxy signaling WebRTC sang go2rtc, tách luồng nghe RTSP khỏi luồng đàm thoại tapo:// và giải phóng phiên cũ khi kẹt.
        try:
            import aiohttp
            import hashlib

            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=25)) as session:
                data = await request.read() if request.can_read_body else None
                req_headers = {k: v for k, v in request.headers.items() if k.lower() in ("content-type", "accept")}

                src_name = request.query.get("src") or "tapo_intercom"
                is_listen_stream = src_name == "tapo_listen" or src_name.startswith("listen_")

                if request.path == "/api/webrtc":
                    if is_listen_stream:
                        listen_url = _build_live_rtsp_listen_url()
                        if listen_url:
                            await session.put(
                                "http://tapo-audio:1984/api/streams",
                                params={"name": src_name, "src": listen_url},
                                timeout=aiohttp.ClientTimeout(total=4),
                            )
                    else:
                        streams = await _release_competing_tapo_streams(session, keep_stream=src_name)
                        talk_srcs = _build_live_talk_sources()
                        if not talk_srcs and src_name not in streams:
                            live_host = await _resolve_live_camera_host()
                            talk_srcs = _build_live_talk_sources(live_host)
                        existing = streams.get(src_name) if isinstance(streams, dict) else None
                        existing_producers = (existing.get("producers") or []) if isinstance(existing, dict) else []
                        existing_consumers = (existing.get("consumers") or []) if isinstance(existing, dict) else []
                        is_active = bool(existing_consumers) or any(
                            isinstance(p, dict) and str(p.get("format_name") or "").lower() == "tapo"
                            for p in existing_producers
                        )
                        existing_urls = [p.get("url") for p in existing_producers if isinstance(p, dict) and p.get("url")]
                        if talk_srcs and (src_name not in streams or (not is_active and existing_urls != talk_srcs)):
                            await session.put(
                                "http://tapo-audio:1984/api/streams",
                                params=[("name", src_name)] + [("src", s) for s in talk_srcs],
                                timeout=aiohttp.ClientTimeout(total=4),
                            )

                # Chuyển tiếp yêu cầu WebRTC sang dịch vụ tapo-audio với timeout riêng từng lần thử.
                async def _send():
                    async with session.request(
                        request.method,
                        target_url,
                        headers=req_headers,
                        data=data,
                        timeout=aiohttp.ClientTimeout(total=10),
                    ) as resp:
                        return resp.status, resp.content_type, await resp.read()

                # Bắt lỗi kết nối/timeout khi gọi go2rtc để quy đổi thành mã 504, kích hoạt làm mới stream và thử lại.
                try:
                    status, ctype, resp_body = await _send()
                except Exception:
                    status, ctype, resp_body = 504, "text/plain", b""

                # Khi lỗi 404 hoặc 5xx/504: cập nhật đúng loại stream (RTSP cho nghe loa, tapo:// đã giải phóng phiên cũ cho đàm thoại) và thử lại 1 lần.
                if (status == 404 or status >= 500) and request.path == "/api/webrtc":
                    live_host = await _resolve_live_camera_host()
                    if is_listen_stream:
                        listen_url = _build_live_rtsp_listen_url(live_host)
                        if listen_url:
                            await session.put(
                                "http://tapo-audio:1984/api/streams",
                                params={"name": src_name, "src": listen_url},
                                timeout=aiohttp.ClientTimeout(total=4),
                            )
                            try:
                                status, ctype, resp_body = await _send()
                            except Exception:
                                status, ctype, resp_body = 504, "text/plain", b""
                    else:
                        await _release_competing_tapo_streams(session, keep_stream=None)
                        talk_srcs = _build_live_talk_sources(live_host)
                        if talk_srcs:
                            await session.put(
                                "http://tapo-audio:1984/api/streams",
                                params=[("name", src_name)] + [("src", s) for s in talk_srcs],
                                timeout=aiohttp.ClientTimeout(total=4),
                            )
                            try:
                                status, ctype, resp_body = await _send()
                            except Exception:
                                status, ctype, resp_body = 504, "text/plain", b""

                # Kiểm tra trạng thái 504 sau khi thử lại để ném TimeoutError khi kênh đàm thoại go2rtc vẫn bị treo.
                if status == 504:
                    raise TimeoutError("go2rtc WebRTC timeout")
                return web.Response(body=resp_body, status=status, content_type=ctype)
        except Exception as e:
            LOG.warning("Lỗi chuyển tiếp tới tapo-audio: %s (%s)", type(e).__name__, e)
            # Phân loại TimeoutError thành lỗi 502 hướng dẫn dùng RTSP thay vì trả 503 khi dịch vụ go2rtc chưa khởi động.
            if isinstance(e, TimeoutError):
                raise web.HTTPBadGateway(text="Camera Tapo đóng/treo kênh đàm thoại 2 chiều (tapo://); hãy thử 'Nghe loa' qua RTSP.") from None
            raise web.HTTPServiceUnavailable(text="Dịch vụ âm thanh go2rtc chưa sẵn sàng") from None

    async def lifecycle(app):
        """Gắn vòng đời driver, recorder và AI fall detector với ứng dụng."""
        nonlocal main_loop
        main_loop = asyncio.get_running_loop()
        if camera.source != 0 or os.getenv("CAMERA_SOURCE") or os.getenv("TAPO_HOST") or os.getenv("TAPO_USERNAME"):
            camera.start()
        fall_detector.start()
        audio_detector.start()
        recorder.start_cleanup()
        # Duy trì vòng đời ứng dụng khi yield và đảm bảo đóng sạch bộ AI, recorder cùng toàn bộ driver camera khi shutdown.
        try:
            yield
        finally:
            await audio_detector.close()
            await fall_detector.close()
            await recorder.close()
            for d in list(camera_pool.values()):
                await asyncio.to_thread(d.stop)
            await asyncio.to_thread(camera.stop)

    app = web.Application(middlewares=[authentication], client_max_size=1048576)
    app.cleanup_ctx.append(lifecycle)
    app.add_routes([
        web.get("/", index), web.get("/healthz", health), web.get("/status", status),
        web.get("/snapshot.jpg", snapshot), web.get("/live.mjpg", live),
        web.get("/info", info), web.post("/ptz", ptz),
        web.get("/motion", motion), web.post("/motion", motion),
        web.get("/privacy", privacy), web.post("/privacy", privacy),
        web.get("/alarm", alarm), web.post("/alarm", alarm),
        web.get("/video-mode", video_mode), web.post("/video-mode", video_mode),
        web.get("/recordings", recordings), web.post("/recordings", recordings), web.post("/recordings/stop", stop_recording), web.delete("/recordings", clear_recordings),
        web.get("/recordings/{name}", download), web.delete("/recordings/{name}", delete_recording),
        web.get("/coverage", get_coverage),
        web.get("/archive/session", get_archive_session),
        web.get("/fall-detection", get_fall), web.post("/fall-detection", set_fall),
        web.get("/stream-settings", stream_settings), web.post("/stream-settings", stream_settings),
        web.get("/audio-detection", get_audio), web.post("/audio-detection", set_audio),
        web.get("/discover", discover), web.post("/probe", probe),
        web.post("/speaker/play", speaker_play),
        web.post("/speaker/transcribe", speaker_transcribe),
        web.post("/speaker/test", speaker_test),
        web.get("/speaker/clip/{clip_id}.mp3", speaker_clip),
        web.route("*", "/api/webrtc", proxy_audio),
        web.route("*", "/api/streams", proxy_audio),
    ])
    return app
