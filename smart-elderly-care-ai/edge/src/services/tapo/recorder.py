"""
TỔNG QUAN FILE: recorder.py (edge/src/services/tapo)
- Vai trò: Bộ ghi luồng RTSP sang tệp MP4 (`Recorder`) bằng FFmpeg copy stream (không encode lại) kèm tác vụ nền tự dọn bản ghi cũ quá hạn/vượt dung lượng.
- Ai gọi / Nơi sử dụng: `edge/src/services/tapo/app.py` và các endpoint ghi hình camera Tapo.
- Luồng dữ liệu: Khởi tạo tiến trình `ffmpeg -c copy` ghi tệp MP4 theo thời lượng chỉ định -> chạy `_cleanup_loop` dọn tệp vượt `CAMERA_RETENTION_HOURS` hoặc `MAX_RECORDING_STORAGE_GB`.
"""

import asyncio
import logging
import os
from pathlib import Path
import re
import signal
import time
import uuid

from aiohttp import web

LOG = logging.getLogger(__name__)


def is_evidence(path: Path) -> bool:
    """Clip của cảnh báo được đặt tên bằng UUID sự cố."""
    return bool(re.fullmatch(r"[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}", path.stem))


class Recorder:
    """FFmpeg sao chép video RTSP sang MP4, không encode lại, không cần GPU."""
    def __init__(self, url: str, directory: Path, frame_source=None):
        """Chuẩn bị bộ ghi RTSP và thư mục lưu MP4.

        Args:
            url: URL RTSP riêng tư của camera.
            directory: Thư mục lưu MP4.
            frame_source: Hàm trả về frame numpy BGR hiện tại để dự phòng khi RTSP đạt giới hạn kết nối.

        Returns:
            Không có. Tác động: tạo thư mục nếu chưa tồn tại.
        """
        self.url, self.directory = url, directory
        self.frame_source = frame_source
        directory.mkdir(parents=True, exist_ok=True)
        # Giữ tác vụ để chặn ghi chồng và hủy khi dịch vụ dừng.
        self.task = None
        self.error = None
        # Tên bản ghi đang xử lý; chỉ tệp hoàn tất mới được liệt kê.
        self.active = None
        self.process = None
        self.stopping = False
        self._is_raw_pipe = False
        self._prefer_frame_source = False
        self.cleanup_task = None
        self._sd_syncing = False

    def cleanup_old_recordings(self, retention_hours: float | None = None, max_bytes: int | None = None) -> int:
        """Xóa các bản ghi MP4 cũ hơn retention_hours hoặc khi tổng dung lượng vượt max_bytes.

        Args:
            retention_hours: Giờ lưu tối đa trước khi xóa (mặc định CAMERA_RETENTION_HOURS hoặc 48h).
            max_bytes: Giới hạn dung lượng byte (mặc định MAX_RECORDING_STORAGE_GB hoặc 5GB).

        Returns:
            Số file đã xóa.
        """
        if retention_hours is None:
            retention_hours = float(os.getenv("CAMERA_RETENTION_HOURS", "48"))
        if max_bytes is None:
            max_bytes = int(os.getenv("MAX_RECORDING_STORAGE_GB", "5")) * 1024 * 1024 * 1024

        deleted_count = 0
        cutoff = time.time() - (retention_hours * 3600)
        # Bắt lỗi đọc hoặc xóa tệp MP4 cũ quá hạn và vượt dung lượng tối đa để vòng lặp dọn dẹp không bị dừng.
        try:
            # Bằng chứng của cảnh báo (tên là mã sự cố, hoặc audio_*.wav) giữ lâu hơn bản ghi thường.
            evidence_cutoff = time.time() - float(os.getenv("EVIDENCE_RETENTION_DAYS", "30")) * 86400
            for path in (*self.directory.glob("*.jpg"), *self.directory.glob("audio_*.wav")):
                if path.stat().st_mtime < evidence_cutoff:
                    path.unlink(missing_ok=True)
                    deleted_count += 1

            mp4_files = [p for p in self.directory.glob("*.mp4") if p.is_file() and p.name != self.active]
            # Khi đầy dung lượng thì xóa bản ghi thường trước, bằng chứng sau cùng.
            mp4_files.sort(key=lambda p: (is_evidence(p), p.stat().st_mtime))

            remaining = []
            for path in mp4_files:
                # Kiểm tra thời gian sửa đổi để xóa bản ghi hết hạn, bỏ qua lỗi OSError khi tệp đang bận hoặc đã mất.
                try:
                    if path.stat().st_mtime < (evidence_cutoff if is_evidence(path) else cutoff):
                        path.unlink(missing_ok=True)
                        deleted_count += 1
                        LOG.info("Dọn dẹp bản ghi camera hết hạn: %s", path.name)
                    else:
                        remaining.append(path)
                except OSError:
                    continue

            total_size = sum(p.stat().st_size for p in remaining if p.is_file())
            for path in remaining:
                if total_size <= max_bytes:
                    break
                # Xóa bớt bản ghi cũ nhất khi tổng dung lượng vượt ngưỡng, bỏ qua OSError nếu tệp không còn tồn tại.
                try:
                    size = path.stat().st_size
                    path.unlink(missing_ok=True)
                    total_size -= size
                    deleted_count += 1
                    LOG.info("Dọn dẹp bản ghi cũ do dung lượng vượt ngưỡng: %s", path.name)
                except OSError:
                    continue
        except Exception as exc:
            LOG.error("Lỗi dọn dẹp bản ghi camera: %s", exc)
        return deleted_count

    async def _cleanup_loop(self, interval_seconds: float = 1800):
        """Vòng lặp nền bất đồng bộ định kỳ gọi `cleanup_old_recordings` theo chu kỳ `interval_seconds`."""
        while True:
            # Chạy dọn bản ghi cũ trên luồng riêng; dừng vòng lặp khi bị hủy hoặc ghi log nếu lỗi.
            try:
                await asyncio.to_thread(self.cleanup_old_recordings)
            except asyncio.CancelledError:
                break
            except Exception as e:
                LOG.error("Lỗi trong vòng lặp dọn dẹp bản ghi: %s", e)
            # Chờ giữa các chu kỳ dọn dẹp bản ghi và thoát vòng lặp ngay khi tác vụ bị hủy.
            try:
                await asyncio.sleep(interval_seconds)
            except asyncio.CancelledError:
                break

    def start_cleanup(self, interval_seconds: float = 1800):
        """Khởi chạy tác vụ nền dọn dẹp bản ghi cũ nếu chưa có tác vụ nào đang hoạt động."""
        if self.cleanup_task and not self.cleanup_task.done():
            return
        self.cleanup_task = asyncio.create_task(self._cleanup_loop(interval_seconds))

    def start(self, seconds: int, url: str | None = None) -> str:
        """Bắt đầu ghi nếu không có bản ghi khác đang chạy.

        Args:
            seconds: Thời lượng ghi theo giây.
            url: URL RTSP tùy chọn (nếu có nguồn động).

        Returns:
            Tên MP4. Tác động: tạo asyncio task; báo 409 nếu đang ghi.
        """
        # Kiểm tra nếu đang có tác vụ ghi hình chạy thì trả lỗi 409 Conflict nhằm chặn mở trùng tiến trình FFmpeg.
        if self.task and not self.task.done():
            raise web.HTTPConflict(text="Một bản ghi đang chạy")
        name = f"{uuid.uuid4().hex}.mp4"
        self.error = None
        self.active = name
        target_url = url or self.url
        self.task = asyncio.create_task(self._record(name, seconds, target_url))
        return name

    async def _record_from_frames(self, temporary: Path, seconds: int) -> bool:
        """Ghi hình dự phòng trực tiếp từ luồng frame đã giải mã của driver (không mở thêm kết nối RTSP)."""
        if not callable(self.frame_source):
            return False
        first = None
        for _ in range(40):
            if self.stopping:
                return False
            first = self.frame_source()
            if first is not None and getattr(first, "size", 0) > 0:
                break
            await asyncio.sleep(0.05)
        if first is None or getattr(first, "size", 0) == 0:
            return False

        h, w = first.shape[:2]
        process = await asyncio.create_subprocess_exec(
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-use_wallclock_as_timestamps", "1",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", "15",
            "-i", "pipe:0", "-c:v", "libx264", "-preset", "ultrafast",
            "-pix_fmt", "yuv420p", "-vsync", "vfr", "-movflags", "+faststart", "-f", "mp4", "-y", str(temporary),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        self.process = process
        self._is_raw_pipe = True
        started = time.monotonic()
        interval = 1.0 / 15.0
        try:
            while not self.stopping and (time.monotonic() - started) < seconds:
                frame = self.frame_source()
                if frame is not None and getattr(frame, "size", 0) > 0:
                    if frame.shape[0] != h or frame.shape[1] != w:
                        import cv2
                        frame = cv2.resize(frame, (w, h))
                    if process.stdin and not process.stdin.is_closing():
                        process.stdin.write(frame.tobytes())
                        await process.stdin.drain()
                await asyncio.sleep(interval)
        finally:
            if process.stdin and not process.stdin.is_closing():
                try:
                    process.stdin.close()
                except Exception:
                    pass
        self._is_raw_pipe = False
        code = await asyncio.wait_for(process.wait(), timeout=15)
        return (code == 0 or self.stopping) and temporary.exists() and temporary.stat().st_size > 0

    async def _record(self, name: str, seconds: int, url: str | None = None):
        # File tạm không được liệt kê/tải xuống cho tới khi MP4 hoàn tất.
        """Chạy FFmpeg sao chép video, chỉ công bố MP4 khi hoàn tất.

        Args:
            name: Tên MP4 được tạo cho tác vụ.
            seconds: Thời lượng ghi theo giây.
            url: URL RTSP của luồng camera.

        Returns:
            Không có. Tác động: tạo tiến trình/tệp; dọn tiến trình và tệp tạm cả khi hủy.
        """
        target_url = url or self.url
        if not target_url and not callable(self.frame_source):
            self.error = "Chưa có nguồn URL camera để ghi hình"
            return
        temporary = self.directory / (name + ".part")
        process = None
        self.stopping = False
        # Bắt lỗi chạy FFmpeg ghi luồng RTSP sang tệp tạm và dự phòng qua frame_source nếu RTSP bị giới hạn kết nối.
        try:
            ok = False
            if target_url and not (self._prefer_frame_source and callable(self.frame_source)):
                try:
                    process = await asyncio.create_subprocess_exec(
                        "ffmpeg", "-hide_banner", "-loglevel", "error",
                        "-rtsp_transport", "tcp", "-timeout", "1500000", "-i", target_url,
                        "-t", str(seconds), "-map", "0:v:0", "-an", "-c:v", "copy",
                        "-movflags", "+faststart", "-f", "mp4", "-y", str(temporary),
                        stdin=asyncio.subprocess.PIPE,
                        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
                    )
                    self.process = process
                    code = await asyncio.wait_for(process.wait(), seconds + 20)
                    ok = (code == 0 or self.stopping) and temporary.exists() and temporary.stat().st_size > 0
                except asyncio.CancelledError:
                    raise
                except Exception:
                    ok = False
                finally:
                    if process and process.returncode is None:
                        process.kill()
                        await process.wait()
                    process = None
                    self.process = None

            if not ok and not self.stopping and callable(self.frame_source):
                self._prefer_frame_source = True
                temporary.unlink(missing_ok=True)
                ok = await self._record_from_frames(temporary, seconds)

            # Kiểm tra quá trình ghi FFmpeg thành công và tệp tạm có dữ liệu trước khi đổi tên sang MP4 chính thức.
            if not ok:
                raise RuntimeError("record failed")
            temporary.replace(self.directory / name)
        except asyncio.CancelledError:
            raise
        except Exception:
            # Không trả stderr vì FFmpeg có thể ghi URL/credential vào đó.
            self.error = "Ghi hình thất bại; kiểm tra RTSP, kết nối và dung lượng ổ đĩa"
            LOG.warning(self.error)
        finally:
            if self.process and self.process.returncode is None:
                self.process.kill()
                await self.process.wait()
            self.process = None
            self.stopping = False
            temporary.unlink(missing_ok=True)
            self.active = None

    async def stop(self) -> str | None:
        """Dừng bản ghi đang chạy (gửi 'q' qua stdin để FFmpeg hoàn tất file MP4) và trả tên tệp."""
        if not self.task or self.task.done():
            return None
        name = self.active
        self.stopping = True
        if self.process and self.process.returncode is None and not self._is_raw_pipe:
            if self.process.stdin:
                # Gửi lệnh 'q' qua stdin để FFmpeg đóng MP4 chuẩn, bỏ qua ngoại lệ nếu pipe đã đóng.
                try:
                    self.process.stdin.write(b"q\n")
                    await self.process.stdin.drain()
                    self.process.stdin.close()
                except Exception:
                    pass
            else:
                # Gửi tín hiệu SIGINT dừng FFmpeg khi không có stdin, bỏ qua ProcessLookupError nếu tiến trình đã thoát.
                try:
                    self.process.send_signal(signal.SIGINT)
                except ProcessLookupError:
                    pass
        # Chờ tác vụ ghi FFmpeg kết thúc tối đa 15 giây; nếu quá hạn thì buộc kill tiến trình tránh treo.
        try:
            await asyncio.wait_for(self.task, timeout=15)
        except asyncio.TimeoutError:
            if self.process and self.process.returncode is None:
                self.process.kill()
                await self.process.wait()
        return name if name and (self.directory / name).is_file() else None

    async def close(self):
        """Hủy và chờ tác vụ ghi và dọn dẹp hiện tại khi đóng dịch vụ.

        Returns:
            Không có. Tác động: dọn task và tài nguyên FFmpeg.
        """
        if self.cleanup_task and not self.cleanup_task.done():
            self.cleanup_task.cancel()
            await asyncio.gather(self.cleanup_task, return_exceptions=True)
        if self.task and not self.task.done():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)

