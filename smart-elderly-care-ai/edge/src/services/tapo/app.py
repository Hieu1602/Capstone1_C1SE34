"""app.py – Ứng dụng aiohttp phục vụ live stream, PTZ, archive và điều khiển loa."""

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
    if not username or not password:
        raise ValueError("Phải cấu hình HTTP username/password")
    camera = camera or CameraDriver({})
    camera_pool: dict[str, CameraDriver] = {}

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
        if src not in camera_pool:
            driver = CameraDriver({"source": src})
            driver.start()
            camera_pool[src] = driver
        return camera_pool[src]

    def get_active_driver() -> CameraDriver:
        for d in list(camera_pool.values()):
            if d.is_connected():
                return d
        return camera

    control = control or TapoControl()
    control_pool: dict[str, TapoControl] = {}

    def get_tapo_control(src: str | None = None) -> TapoControl:
        if not src:
            return control
        from urllib.parse import urlparse, unquote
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

    try:
        rec_url = rtsp_url()
    except Exception:
        rec_url = os.getenv("CAMERA_SOURCE", "")
    recorder = recorder or Recorder(rec_url, Path("/recordings"))
    fall_detector = fall_detector or CameraFallDetector(camera, recorder)
    fall_detector.get_active_driver_fn = get_active_driver
    alarm_state = {"enabled": False, "task": None, "volume": 80}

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

    async def _siren_speaker_loop():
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

    async def _stop_camera_siren_async(src: str | None = None):
        t = alarm_state.get("task")
        if t and not t.done():
            t.cancel()
            await asyncio.gather(t, return_exceptions=True)
            alarm_state["task"] = None
        try:
            await asyncio.to_thread(get_tapo_control(src).call, "stopManualAlarm")
        except Exception:
            pass

    async def _play_camera_siren_async(src: str | None = None):
        if not alarm_state["enabled"]:
            return
        t = alarm_state.get("task")
        if t and not t.done():
            t.cancel()
            await asyncio.gather(t, return_exceptions=True)
            alarm_state["task"] = None

        target_ctrl = get_tapo_control(src)
        try:
            await asyncio.to_thread(target_ctrl.call, "startManualAlarm")
            return
        except Exception as tapo_err:
            LOG.info("[Alarm] Tapo hardware alarm fallback sang loa camera: %s", tapo_err)

        alarm_state["task"] = asyncio.create_task(_siren_speaker_loop())

    main_loop: asyncio.AbstractEventLoop | None = None

    def _trigger_siren_on_fall():
        LOG.info("[Alarm] Nhận sự kiện té ngã (enabled=%s, loop_running=%s)", alarm_state["enabled"], bool(main_loop and main_loop.is_running()))
        if not alarm_state["enabled"]:
            return
        try:
            if main_loop and main_loop.is_running():
                asyncio.run_coroutine_threadsafe(_play_camera_siren_async(), main_loop)
                LOG.info("[Alarm] Đã kích hoạt còi báo động do phát hiện té ngã!")
        except Exception as err:
            LOG.warning("[Alarm] Không bật được còi khi phát hiện té ngã: %s", err)

    fall_detector.on_fall_alert = _trigger_siren_on_fall
    fall_detector.on_track_ptz = lambda dx, dy: get_tapo_control(getattr(get_active_driver(), "source", None)).call("moveMotor", dx, dy)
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
        try:
            auth = BasicAuth.decode(request.headers.get("Authorization", ""))
            valid = hmac.compare_digest(auth.login.encode(), username.encode())
            valid &= hmac.compare_digest(auth.password.encode(), password.encode())
        except ValueError:
            valid = False
        if not valid:
            return web.json_response({"error": "Cần đăng nhập"}, status=401,
                                     headers={"WWW-Authenticate": 'Basic realm="Camera"'})
        # Các lệnh thay đổi trạng thái yêu cầu JSON (ngăn form POST từ site khác).
        if request.method == "POST" and not request.path.startswith("/api/") and request.content_type != "application/json":
            return web.json_response({"error": "Cần Content-Type application/json"}, status=415)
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
        if not isinstance(data, dict):
            raise ValueError("expected object")
        return data

    def jpeg(cam_driver=None, height=None, quality=80, overlay=False, frame=None):
        """Mã hóa frame hiện tại thành JPEG.

        Returns:
            Byte JPEG; báo 503 khi chưa có frame.
        """
        if frame is None:
            target_cam = cam_driver or get_active_driver()
            frame = target_cam.get_latest_frame()
        if frame is None:
            raise web.HTTPServiceUnavailable(text="Camera chưa có frame hoặc đã mất kết nối")
        if overlay and fall_detector:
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
        payload = {"connected": cam.is_connected(), **({"host": live_host} if live_host else {})}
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
        if preset not in ("1080p", "720p", "auto"):
            raise ValueError("invalid video quality")
        try:
            target_fps = max(1, min(25, int(request.query.get("fps", "25"))))
        except ValueError:
            target_fps = 25
        frame_interval = 1.0 / target_fps
        height = 1080 if preset == "1080p" else 720
        encoding_quality = 85 if preset == "1080p" else (75 if preset == "720p" else 65)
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
        try:
            result = await asyncio.to_thread(target_ctrl.call, method, *args)
        except Exception:
            if method == "getPrivacyMode":
                return web.json_response({"result": {"enabled": "off"}})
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
        if any(type(v) is not int or not -30 <= v <= 30 for v in (x, y)):
            raise ValueError("PTZ step must be -30..30")
        return await command(request, "moveMotor", x, y)

    async def motion(request):
        """Đọc hoặc bật/tắt Auto-Tracking phần cứng Tapo (fallback sang AI PTZ nếu firmware không hỗ trợ)."""
        target_ctrl = get_tapo_control(request.query.get("src") if hasattr(request, "query") else None)
        if request.method == "GET":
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
        if type(data.get("enabled")) is not bool or sensitivity not in ("low", "normal", "high"):
            raise ValueError("invalid motion settings")
        enabled = data["enabled"]
        try:
            await asyncio.to_thread(target_ctrl.call, "setAutoTrackTarget", enabled)
            fall_detector.auto_tracking_enabled = False
        except Exception as exc:
            LOG.debug("Tapo setAutoTrackTarget fallback sang AI PTZ: %s", exc)
            fall_detector.auto_tracking_enabled = enabled
        return web.json_response({"result": {"enabled": "on" if enabled else "off"}})

    async def privacy(request):
        """Đọc hoặc cập nhật chế độ riêng tư tùy HTTP method."""
        if request.method == "GET":
            return await command(request, "getPrivacyMode")
        data = await body(request)
        if type(data.get("enabled")) is not bool:
            raise ValueError("enabled must be boolean")
        return await command(request, "setPrivacyMode", data["enabled"])

    async def alarm(request):
        """Bật/tắt chế độ tự động hú còi khi phát hiện té ngã hoặc cập nhật âm lượng còi."""
        if request.method == "GET":
            return web.json_response({"enabled": alarm_state["enabled"], "volume": alarm_state["volume"]})
        data = await body(request)
        if "volume" in data and data["volume"] is not None:
            try:
                alarm_state["volume"] = max(0, min(100, int(data["volume"])))
            except (TypeError, ValueError):
                raise ValueError("volume must be 0..100") from None
        src = request.query.get("src") if hasattr(request, "query") else None
        if "enabled" in data:
            enabled = data.get("enabled")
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
        try:
            target_ctrl = get_tapo_control(request.query.get("src") if hasattr(request, "query") else None)
            if request.method == "POST":
                mode = (await body(request)).get("mode")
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
        if not client or time.monotonic() < _sd_active_until:
            return
        if not _sd_dl_lock.acquire(blocking=False):
            return
        try:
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
        if request.method == "POST":
            seconds = (await body(request)).get("seconds", 30)
            if type(seconds) is not int or not 1 <= seconds <= 3600:
                raise ValueError("seconds must be 1..3600")
            # Không có src thì ghi theo nguồn driver đang chạy (đã tự dò IP mới nếu DHCP đổi), không theo TAPO_HOST cũ.
            cur = getattr(get_active_driver(), "source", None)
            src = request.query.get("src") or (cur if isinstance(cur, str) else None)
            return web.json_response({"file": recorder.start(seconds, src), "status": "recording"}, status=202)

        ctrl = get_tapo_control(request.query.get("src"))
        try:
            cl = ctrl.get_client()
            if cl and not getattr(recorder, "_sd_syncing", False):
                recorder._sd_syncing = True
                async def _bg():
                    try:
                        await sync_sd_recordings(cl)
                    finally:
                        recorder._sd_syncing = False
                asyncio.create_task(_bg())
        except Exception:
            pass

        files = sorted(
            [p.name for p in recorder.directory.glob("*.mp4") if not p.name.startswith(".")],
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
        if not re.fullmatch(r"[a-zA-Z0-9_\-\. ]+\.(mp4|jpg)", name) or ".." in name:
            raise web.HTTPNotFound()
        path = recorder.directory / name
        if not path.is_file():
            raise web.HTTPNotFound()
        headers = {"Content-Disposition": f'inline; filename="{name}"', "Accept-Ranges": "bytes"}
        return web.FileResponse(path, headers=headers)

    async def delete_recording(request):
        """Xóa một tệp bản ghi hoặc ảnh/video bằng chứng cục bộ."""
        name = request.match_info["name"]
        if not re.fullmatch(r"[a-zA-Z0-9_\-\. ]+\.(mp4|jpg)", name) or ".." in name:
            raise web.HTTPNotFound()
        if name == recorder.active:
            raise web.HTTPConflict(text="Không thể xóa bản ghi đang quay")
        path = recorder.directory / name
        if not path.is_file():
            raise web.HTTPNotFound()
        path.unlink()
        return web.json_response({"deleted": name})

    async def clear_recordings(request):
        """Xóa toàn bộ bản ghi và bằng chứng cục bộ (trừ tệp đang quay)."""
        deleted = 0
        for p in list(recorder.directory.iterdir()):
            if p.is_file() and p.suffix in (".mp4", ".jpg") and p.name != recorder.active:
                try:
                    p.unlink()
                    deleted += 1
                except OSError:
                    pass
        return web.json_response({"deleted_count": deleted})

    def get_sd_client(refresh=False):
        pwd = os.environ.get("TAPO_CONTROL_PASSWORD") or os.environ.get("TAPO_PASSWORD", "")
        user = os.environ.get("TAPO_CONTROL_USERNAME") or os.environ.get("TAPO_USERNAME", "")
        host = os.environ.get("TAPO_HOST", "")
        key = (host, user, pwd)
        with _sd_client_lock:
            if not refresh and _sd_client_state["client"] is not None and _sd_client_state["key"] == key:
                return _sd_client_state["client"]
            from pytapo import Tapo
            cl = Tapo(host, user, pwd, cloudPassword=pwd)
            _sd_client_state["key"] = key
            _sd_client_state["client"] = cl
            _sd_client_state["time_corr"] = None
            return cl

    def _get_time_corr(cl):
        with _sd_client_lock:
            if _sd_client_state["time_corr"] is not None and _sd_client_state["client"] is cl:
                return _sd_client_state["time_corr"]
        tc = cl.getTimeCorrection()
        with _sd_client_lock:
            if _sd_client_state["client"] is cl:
                _sd_client_state["time_corr"] = tc
        return tc

    def _get_recordings_list_cached(cl, force=False):
        now = time.monotonic()
        if not force and _sd_list_cache["data"] is not None and now - _sd_list_cache["at"] < 30.0:
            return _sd_list_cache["data"]
        rl = cl.getRecordingsList()
        _sd_list_cache["data"] = rl
        _sd_list_cache["at"] = now
        return rl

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

    def _date_in_range(day_str: str, start_ts: int, end_ts: int) -> bool:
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
            try:
                start_ts = int(datetime.fromisoformat(start_str.replace("Z", "+00:00")).timestamp())
            except Exception:
                pass
        if end_str:
            try:
                end_ts = int(datetime.fromisoformat(end_str.replace("Z", "+00:00")).timestamp())
            except Exception:
                pass

        def _fetch():
            for attempt in range(2):
                try:
                    cl = get_sd_client(refresh=(attempt > 0))
                    rl = _get_recordings_list_cached(cl, force=(attempt > 0))
                    available_dates = [list(x.values())[0]["date"] for x in rl] if rl else []
                    filtered_dates = [d for d in available_dates if _date_in_range(d, start_ts, end_ts)]
                    raw_ranges = []
                    for d in filtered_dates:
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

    def find_local_recording(target_ts):
        """Tìm file MP4 chunk đã tải sẵn (faststart) bao phủ target_ts để phát ngay."""
        candidates = []
        for p in recorder.directory.glob("*.mp4"):
            name = p.name
            m2 = re.match(r"^SD_c_(\d+)_(\d+)s\.mp4$", name)
            if m2:
                try:
                    st = int(m2.group(1))
                    dur = int(m2.group(2))
                    if st <= target_ts < st + dur and p.stat().st_size > 1024:
                        candidates.append((0, dur, st, dur, name))
                except Exception:
                    pass
                continue
            m1 = re.match(r"^SD_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_(\d+)s\.mp4$", name)
            if m1:
                try:
                    dur = int(m1.group(2))
                    # Bỏ qua file đồng bộ lớn (>120s) chưa có faststart để tránh nghẽn tua.
                    if dur > 120:
                        continue
                    st = int(datetime.strptime(m1.group(1), "%Y-%m-%d_%H-%M-%S").timestamp())
                    if st <= target_ts < st + dur and p.stat().st_size > 1024:
                        candidates.append((1, dur, st, dur, name))
                except Exception:
                    pass
        if candidates:
            candidates.sort(key=lambda x: (x[0], x[1]))
            _, _, st, dur, name = candidates[0]
            return st, dur, name
        return None

    def _download_sd_chunk_sync(chunk_st: int, chunk_et: int, file_name: str, refresh_client: bool = False):
        file_path = recorder.directory / file_name
        with _sd_dl_lock:
            if file_path.is_file() and file_path.stat().st_size >= 1024:
                return True
            cl = get_sd_client(refresh=refresh_client)
            tc = _get_time_corr(cl)
            from pytapo.media_stream.downloader import Downloader
            raw_name = f".raw_{uuid.uuid4().hex}_{file_name}"
            raw_path = recorder.directory / raw_name
            fast_path = recorder.directory / f".fast_{uuid.uuid4().hex}_{file_name}"
            try:
                dl = Downloader(cl, chunk_st, chunk_et, tc, outputDirectory=str(recorder.directory) + "/", fileName=raw_name, output="mp4")
                async def _run():
                    async for _ in dl.download():
                        pass
                asyncio.run(_run())
                if not raw_path.is_file() or raw_path.stat().st_size < 1024:
                    return False
                res = subprocess.run(
                    ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(raw_path), "-c", "copy", "-movflags", "+faststart", str(fast_path)],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25, check=False,
                )
                if res.returncode == 0 and fast_path.is_file() and fast_path.stat().st_size >= 1024:
                    fast_path.replace(file_path)
                else:
                    raw_path.replace(file_path)
                return file_path.is_file() and file_path.stat().st_size >= 1024
            finally:
                raw_path.unlink(missing_ok=True)
                fast_path.unlink(missing_ok=True)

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
        if not start_str:
            raise web.HTTPBadRequest(text="Thiếu tham số start")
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

        def _prepare_session():
            for attempt in range(2):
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
            if not ok:
                ok = await asyncio.to_thread(_download_sd_chunk_sync, chunk_st, chunk_et, file_name, True)
            # Nếu đoạn mới nhất vừa quay chưa flush trên thẻ SD, lùi lại 1 chunk hoàn chỉnh trước đó.
            if not ok and chunk_st - chunk_size >= st:
                prev_st = chunk_st - chunk_size
                prev_et = chunk_st
                prev_dur = prev_et - prev_st
                prev_name = f"SD_c_{prev_st}_{prev_dur}s.mp4"
                prev_path = recorder.directory / prev_name
                if (prev_path.is_file() and prev_path.stat().st_size >= 1024) or await asyncio.to_thread(
                    _download_sd_chunk_sync, prev_st, prev_et, prev_name
                ):
                    chunk_st, chunk_et, dur, file_name, file_path = prev_st, prev_et, prev_dur, prev_name, prev_path
                    ok = True
            if not ok:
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
            fps_val = max(1.0, min(25.0, float(ai_fps)))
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
        if "enabled" not in data or not isinstance(data["enabled"], bool):
            raise ValueError("enabled must be boolean")
        fall_detector.enabled = data["enabled"]
        return web.json_response({"enabled": fall_detector.enabled})

    async def get_audio(request):
        """Đọc tình trạng phân tích âm thanh AI (YAMNet)."""
        return web.json_response({
            "enabled": audio_detector.enabled,
            "model_loaded": audio_detector.classifier is not None,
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
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=2.0)
            auth_header = ""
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
        if not entry or entry[0] < now:
            raise web.HTTPNotFound(text="Audio clip không tồn tại hoặc đã hết hạn")
        return web.Response(body=entry[1], content_type="audio/mpeg")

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
                if isinstance(tapo_src, str) and tapo_src.startswith("tapo://"):
                    await session.put("http://tapo-audio:1984/api/streams", params={"name": dst, "src": tapo_src})

                async def _post_go2rtc(target_dst: str):
                    async with session.post(
                        "http://tapo-audio:1984/api/streams",
                        params={"dst": target_dst, "src": src_expr},
                    ) as resp:
                        if resp.status >= 400:
                            err = await resp.text()
                            raise web.HTTPBadGateway(text=f"go2rtc lỗi {resp.status}: {err[:200]}")

                dispatched_host = None
                try:
                    await _post_go2rtc(dst)
                except Exception as first_err:
                    LOG.warning("[Speaker] %s lỗi (%s); tự động đồng bộ IP camera mới...", dst, first_err)
                    live_host = None
                    try:
                        src_val = getattr(camera, "source", None)
                        if isinstance(src_val, str) and "://" in src_val:
                            live_host = urlparse(src_val).hostname
                    except Exception:
                        pass
                    if not live_host:
                        try:
                            from src.drivers.tapo import discover_tapo_host
                            live_host = await asyncio.to_thread(discover_tapo_host)
                        except Exception:
                            live_host = None

                    if live_host:
                        new_src = None
                        if isinstance(tapo_src, str) and "@" in tapo_src:
                            new_src = f"{tapo_src.rsplit('@', 1)[0]}@{live_host}"
                        else:
                            cpwd = os.getenv("TAPO_CONTROL_PASSWORD") or os.getenv("TAPO_CLOUD_PASSWORD") or os.getenv("TAPO_PASSWORD", "")
                            if cpwd:
                                import hashlib
                                ph = hashlib.sha256(cpwd.encode("utf-8")).hexdigest().upper()
                                new_src = f"tapo://admin:{ph}@{live_host}"
                        if new_src:
                            await session.put("http://tapo-audio:1984/api/streams", params={"name": dst, "src": new_src})
                            await session.put("http://tapo-audio:1984/api/streams", params={"name": "tapo_intercom", "src": new_src})
                            await _post_go2rtc(dst)
                            dispatched_host = live_host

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

    async def speaker_play(request):
        """Nhận audio base64 (MP3) và phát qua loa camera thông qua go2rtc (tapo-audio)."""
        import base64

        payload = await request.json()
        siren_task = alarm_state.get("task")
        if siren_task and not siren_task.done() and not payload.get("force"):
            return web.json_response({"ok": False, "skipped": True, "reason": "Camera đang phát còi báo động khẩn cấp"})
        audio_b64 = payload.get("audio_b64")
        if not isinstance(audio_b64, str) or not audio_b64:
            raise web.HTTPBadRequest(text="Thiếu audio_b64")
        try:
            audio_bytes = base64.b64decode(audio_b64, validate=True)
        except Exception:
            raise web.HTTPBadRequest(text="audio_b64 không hợp lệ") from None
        if len(audio_bytes) > 5 * 1024 * 1024:
            raise web.HTTPBadRequest(text="Audio quá lớn (tối đa 5MB)")

        dst = str(payload.get("dst") or "tapo_intercom").strip()
        tapo_src = payload.get("tapo_src")
        try:
            volume = max(0, min(100, int(payload.get("volume", 100))))
        except (TypeError, ValueError):
            volume = 100
        return await _dispatch_speaker_audio(audio_bytes, dst=dst, tapo_src=tapo_src, volume=volume, hold=True)

    async def speaker_test(request):
        """Tạo âm chuông MP3 bằng ffmpeg và phát thử ra loa camera."""
        try:
            payload = await request.json()
        except Exception:
            payload = {}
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
        if proc.returncode != 0 or not audio_bytes:
            raise web.HTTPInternalServerError(text=f"Không tạo được âm thanh test: {err_bytes.decode(errors='ignore')[:120]}")
        return await _dispatch_speaker_audio(audio_bytes, dst="tapo_intercom", volume=volume)

    async def proxy_audio(request):
        """Chuyển tiếp yêu cầu signaling WebRTC/streams tới dịch vụ go2rtc (tapo-audio:1984)."""
        target_url = f"http://tapo-audio:1984{request.rel_url}"
        try:
            import aiohttp
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
                data = await request.read() if request.can_read_body else None
                req_headers = {k: v for k, v in request.headers.items() if k.lower() in ("content-type", "accept")}

                if request.path == "/api/webrtc" and request.query.get("src") == "tapo_listen":
                    src_val = getattr(camera, "source", None)
                    if isinstance(src_val, str) and src_val.startswith("rtsp://"):
                        listen_url = src_val.replace("/stream1", "/stream2")
                        await session.put("http://tapo-audio:1984/api/streams", params={"name": "tapo_listen", "src": listen_url})

                async def _send():
                    async with session.request(request.method, target_url, headers=req_headers, data=data) as resp:
                        return resp.status, resp.content_type, await resp.read()

                try:
                    status, ctype, resp_body = await _send()
                except Exception:
                    status, ctype, resp_body = 504, "text/plain", b""

                # Nếu go2rtc bị treo session tapo:// cũ, tự làm mới stream tapo_intercom và thử lại 1 lần
                if status >= 500 and request.path == "/api/webrtc":
                    src_name = request.query.get("src") or "tapo_intercom"
                    live_host = None
                    try:
                        src_val = getattr(camera, "source", None)
                        if isinstance(src_val, str) and "://" in src_val:
                            live_host = urlparse(src_val).hostname
                    except Exception:
                        pass
                    cpwd = os.getenv("TAPO_CONTROL_PASSWORD") or os.getenv("TAPO_CLOUD_PASSWORD") or os.getenv("TAPO_PASSWORD", "")
                    if live_host and cpwd:
                        import hashlib
                        ph = hashlib.sha256(cpwd.encode("utf-8")).hexdigest().upper()
                        await session.put("http://tapo-audio:1984/api/streams", params={"name": src_name, "src": f"tapo://admin:{ph}@{live_host}"})
                        status, ctype, resp_body = await _send()

                if status == 504:
                    raise TimeoutError("go2rtc WebRTC timeout")
                return web.Response(body=resp_body, status=status, content_type=ctype)
        except Exception as e:
            LOG.warning("Lỗi chuyển tiếp tới tapo-audio: %s (%s)", type(e).__name__, e)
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
        web.post("/speaker/test", speaker_test),
        web.get("/speaker/clip/{clip_id}.mp3", speaker_clip),
        web.route("*", "/api/webrtc", proxy_audio),
        web.route("*", "/api/streams", proxy_audio),
    ])
    return app
