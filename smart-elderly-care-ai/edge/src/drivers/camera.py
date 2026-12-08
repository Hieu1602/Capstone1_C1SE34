"""
TỔNG QUAN FILE: camera.py (edge/src/drivers)
- Vai trò: Driver đọc luồng video RTSP/OpenCV (`CameraDriver`) kèm bộ đệm vòng `deque` chống frame cũ và pipetách âm thanh 16kHz song song từ `ffmpeg`.
- Ai gọi / Nơi sử dụng: `EdgeApp` và các worker AI Vision / Audio Edge.
- Luồng dữ liệu: Lấy URL RTSP từ config hoặc `tapo.rtsp_url()` -> chạy `_capture_loop` (ffmpeg/cv2) đẩy hình vào ring frame và PCM audio vào `_audio_chunks`.
"""
from collections import deque
import logging
import os
import threading
import time
from typing import Any, Optional
import numpy as np

logger = logging.getLogger(__name__)


class CameraDriver:
    """Driver đọc luồng video OpenCV/RTSP dùng chung với bộ đệm vòng frame và hàng đợi audio 16kHz."""
    def __init__(self, config: dict):
        """Chuẩn bị nguồn ảnh, cấu hình đọc và bộ nhớ dùng chung.

        Args:
            config: Nguồn ảnh, FPS, độ phân giải và khoảng chờ kết nối lại.

        Returns:
            Không có. Chưa mở camera hoặc tạo thread.
        """
        self.source = config.get("source")
        if not self.source and os.getenv("CAMERA_SOURCE"):
            src = os.getenv("CAMERA_SOURCE", "").strip()
            self.source = int(src) if src.isdigit() else src
        elif not self.source and (os.getenv("TAPO_HOST") or os.getenv("TAPO_USERNAME")):
            # Thử tạo URL RTSP Tapo từ biến môi trường khi khởi tạo và bỏ qua nếu thiếu cấu hình để dùng webcam
            try:
                from .tapo import rtsp_url
                self.source = rtsp_url()
            except Exception:
                pass
        if self.source is None:
            self.source = 0
        self.fps = max(1, int(config.get("fps", 25)))
        self.width = config.get("resolution", {}).get("width", 1280)
        self.height = config.get("resolution", {}).get("height", 720)
        self.reconnect_interval = float(config.get("reconnect_interval_sec", 5))
        self._cap: Any = None
        # Frame mới nhất và mốc monotonic để loại ảnh cũ khi mất kết nối.
        self._frame: Optional[np.ndarray] = None
        self._frame_id: int = 0
        self._frame_ring: deque[tuple[int, np.ndarray]] = deque(maxlen=10)
        self._updated = 0.0
        self._fps_actual: float = 0.0
        self._fps_win_start: float = 0.0
        self._fps_win_count: int = 0
        self._audio_chunks: deque[bytes] = deque(maxlen=10)
        self._audio_lock = threading.Lock()
        # Đồng bộ frame giữa worker và luồng phục vụ HTTP/AI.
        self._lock = threading.Lock()
        self._frame_cond = threading.Condition(self._lock)
        # Event báo dừng và ngắt thời gian chờ kết nối lại.
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.archive = None

    def start(self) -> None:
        """Khởi động một thread đọc camera nếu chưa chạy.

        Returns:
            Không có. Tác động: tạo worker nền.
        """
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._archive_continuous = os.getenv("VIDEO_ARCHIVE_CONTINUOUS", "false").lower() == "true"
        if os.getenv("VIDEO_ARCHIVE_ENABLED", "false").lower() == "true":
            from src.services.video_archive import VideoArchive
            self.archive = VideoArchive(self.fps)
            self.archive.start()
        self._thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Báo worker dừng và chờ tối đa 12 giây.

        Returns:
            Không có. Worker tự giải phóng VideoCapture để tránh đua với read().
        """
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=12)
        if self.archive:
            self.archive.close()
        # Chỉ thread đọc sở hữu VideoCapture; không release giữa lúc read().

    def get_latest_frame(self) -> Optional[np.ndarray]:
        """Lấy bản sao ảnh gần nhất dưới khóa đồng bộ.

        Returns:
            Ảnh NumPy hoặc None nếu chưa có ảnh/ảnh cũ quá 5 giây.
        """
        with self._lock:
            if self._frame is None or time.monotonic() - self._updated > 5:
                return None
            return self._frame.copy()

    def get_frame_id(self) -> int:
        """Trả về ID frame hiện tại mà không copy ảnh."""
        return self._frame_id

    def get_latest_frame_with_id(self) -> tuple[Optional[np.ndarray], int]:
        """Lấy bản sao ảnh gần nhất cùng ID tuần tự để phát hiện frame mới.

        Returns:
            Tuple (Ảnh NumPy hoặc None, frame_id).
        """
        with self._lock:
            if self._frame is None or time.monotonic() - self._updated > 5:
                return None, 0
            return self._frame.copy(), self._frame_id

    def wait_for_frame(self, last_id: int, timeout: float = 0.5) -> tuple[Optional[np.ndarray], int]:
        """Chờ tối đa timeout giây đến khi có frame_id mới hơn last_id."""
        with self._frame_cond:
            if self._frame_id == last_id or self._frame is None:
                self._frame_cond.wait(timeout=timeout)
            if self._frame is None or time.monotonic() - self._updated > 5:
                return None, last_id
            return self._frame.copy(), self._frame_id

    def wait_next_frame(self, last_id: int, timeout: float = 0.5) -> tuple[Optional[np.ndarray], int, int]:
        """Lấy tuần tự frame kế tiếp sau last_id từ ring buffer để phát đều, kèm số frame còn tồn."""
        with self._frame_cond:
            if self._frame_id <= last_id or not self._frame_ring:
                self._frame_cond.wait(timeout=timeout)
            if not self._frame_ring or time.monotonic() - self._updated > 5:
                return None, last_id, 0
            if last_id < 0:
                fid, frame = self._frame_ring[-1]
                return frame.copy(), fid, 0
            for idx, (fid, frame) in enumerate(self._frame_ring):
                if fid > last_id:
                    remaining = len(self._frame_ring) - idx - 1
                    return frame.copy(), fid, remaining
            return None, last_id, 0

    def is_connected(self) -> bool:
        """Đánh giá kết nối theo tuổi của frame gần nhất.

        Returns:
            True khi có frame trong vòng 5 giây.
        """
        with self._lock:
            return self._frame is not None and time.monotonic() - self._updated <= 5

    def get_actual_fps(self) -> float:
        """Trả về FPS đọc thực tế đo trong cửa sổ 1 giây gần nhất."""
        with self._lock:
            if self._frame is None or time.monotonic() - self._updated > 5:
                return 0.0
            return self._fps_actual

    # Lưu khung hình mới vào bộ đệm vòng an toàn luồng và đánh thức luồng chờ.
    def _record_frame(self, frame: np.ndarray) -> None:
        now = time.monotonic()
        with self._lock:
            self._frame = frame
            self._frame_id += 1
            self._frame_ring.append((self._frame_id, frame))
            self._updated = now
            self._frame_cond.notify_all()
            if self._fps_win_start == 0.0:
                self._fps_win_start = now
                self._fps_win_count = 0
            else:
                self._fps_win_count += 1
                dt = now - self._fps_win_start
                if dt >= 1.0:
                    self._fps_actual = self._fps_win_count / dt
                    self._fps_win_start = now
                    self._fps_win_count = 0

    def pop_audio_chunk(self) -> Optional[bytes]:
        """Lấy chunk audio 16kHz float32 mono (1 giây), bỏ qua chunk cũ nếu hàng đợi dồn > 2 giây."""
        with self._audio_lock:
            while len(self._audio_chunks) > 2:
                self._audio_chunks.popleft()
            return self._audio_chunks.popleft() if self._audio_chunks else None

    def _capture_loop(self) -> None:
        """Đọc ảnh (và audio RTSP nếu có) liên tục và kết nối lại khi mất nguồn."""
        import cv2
        import subprocess
        is_rtsp = isinstance(self.source, str) and self.source.startswith("rtsp://")
        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
        fail_count = 0
        w_out, h_out = 640, 360
        frame_bytes = w_out * h_out * 3
        # Bao bọc toàn bộ vòng lặp đọc camera RTSP và OpenCV để bắt ngoại lệ kết nối và dọn tài nguyên khi dừng
        try:
            while not self._stop.is_set():
                proc = None
                r_fd = None
                # Thử lần lượt các luồng RTSP và OpenCV để đọc khung hình và bắt lỗi ngắt kết nối nhằm chuyển sang thử lại
                try:
                    if is_rtsp and isinstance(self.source, str):
                        sources = [self.source]
                        if "/stream1" in self.source:
                            sources.append(self.source.replace("/stream1", "/stream2"))
                        elif "/stream2" in self.source:
                            sources.append(self.source.replace("/stream2", "/stream1"))

                        import socket
                        from urllib.parse import urlparse
                        for src in sources:
                            u = urlparse(src)
                            if u.hostname:
                                # Kiểm tra nhanh cổng RTSP 554 trong 1 giây trước khi mở ffmpeg để bỏ qua ngay luồng camera không phản hồi
                                try:
                                    with socket.create_connection((u.hostname, u.port or 554), timeout=1.0):
                                        pass
                                except Exception:
                                    continue
                            r_fd, w_fd = os.pipe()
                            proc = subprocess.Popen(
                                [
                                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
                                    "-fflags", "nobuffer", "-flags", "low_delay",
                                    "-probesize", "32768", "-analyzeduration", "500000",
                                    "-rtsp_transport", "tcp", "-i", src,
                                    "-map", "0:v", "-f", "rawvideo", "-pix_fmt", "bgr24", "-sws_flags", "fast_bilinear", "-s", f"{w_out}x{h_out}", "pipe:1",
                                    "-map", "0:a?", "-ac", "1", "-ar", "16000", "-f", "f32le", f"pipe:{w_fd}",
                                ],
                                stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL,
                                pass_fds=(w_fd,),
                            )
                            os.close(w_fd)
                            # Thread đọc audio PCM 16kHz song song ngay lập tức để không bao giờ nghẽn pipe
                            def _drain_audio(fd: int):
                                buf = bytearray()
                                # Đọc liên tục luồng PCM âm thanh 16kHz từ pipe ffmpeg theo từng giây và bỏ qua lỗi khi pipe đóng
                                try:
                                    while not self._stop.is_set():
                                        chunk = os.read(fd, 16000)
                                        if not chunk:
                                            break
                                        buf.extend(chunk)
                                        while len(buf) >= 64000:
                                            one_sec = bytes(buf[:64000])
                                            del buf[:64000]
                                            with self._audio_lock:
                                                self._audio_chunks.append(one_sec)
                                except Exception:
                                    pass
                            threading.Thread(target=_drain_audio, args=(r_fd,), daemon=True).start()
                            first = proc.stdout.read(frame_bytes) if proc.stdout else b""
                            if len(first) == frame_bytes:
                                self.source = src

                                frame = np.frombuffer(first, dtype=np.uint8).reshape((h_out, w_out, 3)).copy()
                                fail_count = 0
                                self._record_frame(frame)
                                if self.archive and self._archive_continuous:
                                    self.archive.submit(frame)

                                while not self._stop.is_set() and proc.stdout:
                                    raw = proc.stdout.read(frame_bytes)
                                    if len(raw) != frame_bytes:
                                        break
                                    frame = np.frombuffer(raw, dtype=np.uint8).reshape((h_out, w_out, 3)).copy()
                                    fail_count = 0
                                    self._record_frame(frame)
                                    if self.archive and self._archive_continuous:
                                        self.archive.submit(frame)
                                break
                            else:
                                proc.terminate()
                                proc.wait(timeout=2)
                                proc = None
                                os.close(r_fd)
                                r_fd = None
                    else:
                        self._cap = cv2.VideoCapture(self.source)
                        self._cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
                        self._cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
                        self._cap.set(cv2.CAP_PROP_FPS, self.fps)
                        while not self._stop.is_set() and self._cap.isOpened():
                            ok, frame = self._cap.read()
                            if not ok:
                                break
                            fail_count = 0
                            self._record_frame(frame)
                            if self.archive and self._archive_continuous:
                                self.archive.submit(frame)
                            self._stop.wait(1 / self.fps)
                except Exception:
                    logger.warning("Camera read failed; reconnecting")
                finally:
                    if proc is not None:
                        # Dừng tiến trình ffmpeg một cách tuần tự và ép buộc kill nếu quá hạn 2 giây để tránh tiến trình mồ côi
                        try:
                            proc.terminate()
                            proc.wait(timeout=2)
                        except Exception:
                            # Ép buộc hủy tiến trình ffmpeg khi lệnh terminate thất bại hoặc hết thời gian chờ để giải phóng tài nguyên hệ thống
                            try:
                                proc.kill()
                            except Exception:
                                pass
                    if r_fd is not None:
                        # Đóng file descriptor pipe đọc âm thanh khi dọn dẹp luồng ffmpeg và bỏ qua lỗi nếu pipe đã đóng trước đó
                        try:
                            os.close(r_fd)
                        except Exception:
                            pass
                    # Giải phóng đối tượng VideoCapture OpenCV và xóa frame đệm hiện tại khi luồng camera bị ngắt hoặc đóng
                    if self._cap is not None:
                        self._cap.release()
                        self._cap = None
                    with self._lock:
                        self._frame = None
                if not self._stop.is_set():
                    fail_count += 1
                    logger.warning("Camera disconnected (lần %d); check LAN, Camera Account and privacy mode", fail_count)
                    if is_rtsp and fail_count >= 1:
                        # Tự động quét mạng LAN tìm IP camera Tapo mới khi mất kết nối RTSP và cập nhật lại nguồn stream
                        try:
                            from .tapo import discover_tapo_host, rtsp_url
                            logger.info("Đang tự động quét mạng LAN tìm IP camera mới...")
                            new_host = discover_tapo_host()
                            if new_host:
                                self.source = rtsp_url(new_host)
                                logger.info("Đã cập nhật nguồn camera sang IP mới: %s", new_host)
                                fail_count = 0
                                # Đồng bộ lại nguồn stream âm thanh hai chiều trên dịch vụ tapo-audio ngay khi phát hiện camera đổi sang IP mới
                                try:
                                    import hashlib, urllib.request, urllib.parse
                                    cpwd = os.getenv("TAPO_CONTROL_PASSWORD") or os.getenv("TAPO_CLOUD_PASSWORD") or os.getenv("TAPO_PASSWORD", "")
                                    if cpwd:
                                        ph = hashlib.sha256(cpwd.encode("utf-8")).hexdigest().upper()
                                        q = urllib.parse.urlencode({"name": "tapo_intercom", "src": f"tapo://admin:{ph}@{new_host}"})
                                        urllib.request.urlopen(urllib.request.Request(f"http://tapo-audio:1984/api/streams?{q}", method="PUT"), timeout=3)
                                except Exception:
                                    pass
                        except Exception as e:
                            logger.debug("Auto-discovery error: %s", e)
                    self._stop.wait(self.reconnect_interval)
        finally:
            logger.info("Camera stopped")
