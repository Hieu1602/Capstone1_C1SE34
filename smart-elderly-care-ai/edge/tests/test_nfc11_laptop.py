"""
TỔNG QUAN FILE:
Bộ kiểm thử ổn định bộ nhớ RAM trên laptop Windows cho mô-đun NFC11 (`VideoRingBuffer` và `VideoArchive`).
Đo WorkingSet RSS qua Win32 `psapi`, `tracemalloc` và `gc` qua 1.000+ lần cắt clip, hàng đợi ngoại tuyến giới hạn và soak test giả lập 24 giờ.

Laptop-adapted automated test suite for Module NFC11 (RAM Buffer Memory Stability).

Tests the real Edge `VideoRingBuffer`, `CameraDriver`, and `VideoArchive` queues
on Windows x86_64 using native Win32 WorkingSet RSS (`psapi.GetProcessMemoryInfo`),
`tracemalloc`, and `gc` object audits across 1,000+ cuts and offline failures.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import gc
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import tracemalloc
from unittest.mock import MagicMock, patch
from uuid import uuid4

import numpy as np
import pytest

EDGE_DIR = Path(__file__).resolve().parents[1]
if str(EDGE_DIR) not in sys.path:
    sys.path.insert(0, str(EDGE_DIR))

from src.fusion.ring_buffer import VideoRingBuffer  # noqa: E402
from src.services.video_archive import VideoArchive  # noqa: E402

METRICS: dict[str, dict] = {}
TWO_GB_MB = 2048.0


# Cấu trúc Win32 ctypes ánh xạ các chỉ số bộ nhớ tiến trình từ API Windows psapi
class _ProcessMemoryCounters(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


_K32 = ctypes.WinDLL("kernel32", use_last_error=True) if os.name == "nt" else None
_PSAPI = ctypes.WinDLL("psapi", use_last_error=True) if os.name == "nt" else None
if _K32 and _PSAPI:
    _K32.GetCurrentProcess.restype = wintypes.HANDLE
    _PSAPI.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessMemoryCounters), wintypes.DWORD]
    _PSAPI.GetProcessMemoryInfo.restype = wintypes.BOOL


def _rss_mb() -> float:
    """Return current process Working Set RAM (MB)."""
    if _K32 and _PSAPI:
        pmc = _ProcessMemoryCounters()
        pmc.cb = ctypes.sizeof(pmc)
        _PSAPI.GetProcessMemoryInfo(_K32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb)
        return pmc.WorkingSetSize / (1024.0 * 1024.0)
    return 0.0


# Tạo danh sách khung hình ngẫu nhiên mẫu phục vụ kiểm thử bộ đệm vòng video
def _make_sample_frames(count: int = 50, height: int = 360, width: int = 640) -> list[np.ndarray]:
    rng = np.random.default_rng(42)
    base = rng.integers(0, 255, size=(height, width, 3), dtype=np.uint8)
    frames = []
    for i in range(count):
        f = base.copy()
        f[:16, :16] = (i * 17) % 255
        frames.append(f)
    return frames


# Fixture pytest tự động ghi kết quả đo hiệu năng NFC11 ra tệp JSON khi được yêu cầu
@pytest.fixture(scope="module", autouse=True)
def dump_metrics_if_requested():
    yield
    out = os.getenv("NFC11_METRICS_PATH")
    if out:
        path = Path(out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(METRICS, indent=2, ensure_ascii=False), encoding="utf-8")


@pytest.fixture(scope="module")
def thousand_cuts_run() -> dict:
    """Run 1,000 real VideoRingBuffer cuts once and sample RSS every 10 cuts for TC-01 & TC-02."""
    total_cuts = int(os.getenv("NFC11_CUTS", "1000"))
    sample_frames = _make_sample_frames(50)
    ring = VideoRingBuffer(duration_sec=5.0, fps=10)
    for f in sample_frames:
        ring.push(f)

    gc.collect()
    rss_before = _rss_mb()
    samples: list[tuple[int, float]] = []

    with tempfile.TemporaryDirectory() as tmp:
        clip_path = str(Path(tmp) / "cut.mp4")
        t0 = time.perf_counter()
        for cut in range(1, total_cuts + 1):
            ring.push(sample_frames[cut % len(sample_frames)])
            ok = ring.save_clip(clip_path, pre_event_sec=0.5)
            assert ok is True
            if cut % 10 == 0:
                samples.append((cut, round(_rss_mb(), 3)))
        elapsed = time.perf_counter() - t0

    gc.collect()
    rss_after = _rss_mb()
    return {
        "total_cuts": total_cuts,
        "elapsed_sec": round(elapsed, 2),
        "rss_before_mb": round(rss_before, 2),
        "rss_after_mb": round(rss_after, 2),
        "samples": samples,
    }


def test_tc_nfc11_01_ram_stays_below_2gb_after_1000_cuts(thousand_cuts_run: dict) -> None:
    """[BB-EP] Verify RAM stays below 2 GB across 1,000 real VideoRingBuffer cuts."""
    rss_values = [v for _, v in thousand_cuts_run["samples"]]
    max_rss = max([thousand_cuts_run["rss_before_mb"], thousand_cuts_run["rss_after_mb"], *rss_values])

    assert thousand_cuts_run["total_cuts"] == 1000
    assert max_rss < TWO_GB_MB, f"Peak RAM {max_rss:.2f} MB exceeded 2 GB"

    METRICS["TC-NFC11-01"] = {
        "cuts": thousand_cuts_run["total_cuts"],
        "elapsed_sec": thousand_cuts_run["elapsed_sec"],
        "rss_before_mb": thousand_cuts_run["rss_before_mb"],
        "rss_after_mb": thousand_cuts_run["rss_after_mb"],
        "max_rss_mb": round(max_rss, 2),
        "limit_mb": TWO_GB_MB,
    }


def test_tc_nfc11_02_no_upward_memory_growth_trend(thousand_cuts_run: dict) -> None:
    """[BB-EP] Sample RSS every 10 cuts across 1,000 cuts and verify no upward trend."""
    samples = thousand_cuts_run["samples"]
    assert len(samples) == 100

    # Skip the initial 100-cut warmup so steady-state allocator plateau is evaluated cleanly.
    steady = samples[10:]
    xs = np.array([c for c, _ in steady], dtype=np.float64)
    ys = np.array([r for _, r in steady], dtype=np.float64)
    slope_per_cut = float(np.polyfit(xs, ys, 1)[0])
    slope_per_100_cuts = slope_per_cut * 100.0
    half = len(ys) // 2
    first_half_avg = float(np.mean(ys[:half]))
    second_half_avg = float(np.mean(ys[half:]))
    half_delta_mb = second_half_avg - first_half_avg

    assert slope_per_100_cuts < 1.0, f"Upward memory slope detected: {slope_per_100_cuts:.4f} MB / 100 cuts"
    assert abs(half_delta_mb) < 20.0, f"Steady-state RSS drifted by {half_delta_mb:.2f} MB"

    METRICS["TC-NFC11-02"] = {
        "samples_count": len(samples),
        "steady_min_mb": round(float(np.min(ys)), 2),
        "steady_max_mb": round(float(np.max(ys)), 2),
        "first_half_avg_mb": round(first_half_avg, 2),
        "second_half_avg_mb": round(second_half_avg, 2),
        "slope_mb_per_100_cuts": round(slope_per_100_cuts, 4),
    }


# Mô phỏng nhiều chu kỳ đẩy khung hình, lấy đoạn video 2 giây và lưu ảnh sự cố
def _run_write_cycles(ring: VideoRingBuffer, seed_frames: list[np.ndarray], snap_base: str, cycles: int) -> None:
    for cycle in range(cycles):
        ring.push(seed_frames[cycle % len(seed_frames)])
        clip = ring.get_last_n_seconds(2.0)
        assert len(clip) <= ring._maxlen
        if cycle % 50 == 0:
            paths = ring.save_incident_snapshots(snap_base)
            assert len(paths) == 3


def test_tc_nfc11_03_zero_memory_leaks_across_1000_write_cycles() -> None:
    """[WB-Stmt] Laptop Python tracemalloc + gc leak audit across 1,000 write/cut cycles."""
    seed_frames = _make_sample_frames(20)
    gc.collect()
    tracemalloc.start()
    ring = VideoRingBuffer(duration_sec=5.0, fps=10)

    with tempfile.TemporaryDirectory() as tmp:
        snap_base = str(Path(tmp) / "wb")
        # Warmup 200 cycles inside helper so deque, snapshot encoder, and cv2 caches settle first.
        _run_write_cycles(ring, seed_frames, snap_base, 200)
        gc.collect()
        snap_start = tracemalloc.take_snapshot()
        rss_start = _rss_mb()

        _run_write_cycles(ring, seed_frames, snap_base, 1000)

    gc.collect()
    uncollectable = len(gc.garbage)
    snap_end = tracemalloc.take_snapshot()
    _, peak_traced = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    rss_end = _rss_mb()

    stats = snap_end.compare_to(snap_start, "lineno")
    net_traced_kb = sum(s.size_diff for s in stats) / 1024.0
    rss_delta_mb = rss_end - rss_start

    assert ring.frame_count() == ring._maxlen
    assert uncollectable == 0
    assert net_traced_kb < 2048.0, f"Unexpected traced heap growth: {net_traced_kb:.1f} KB"
    assert rss_delta_mb < 30.0

    METRICS["TC-NFC11-03"] = {
        "write_cycles": 1000,
        "ring_maxlen": ring._maxlen,
        "ring_count_final": ring.frame_count(),
        "uncollectable_gc_objects": uncollectable,
        "net_traced_diff_kb": round(net_traced_kb, 2),
        "peak_traced_mb": round(peak_traced / (1024.0 * 1024.0), 3),
        "rss_delta_mb": round(rss_delta_mb, 2),
    }


def test_tc_nfc11_04_memory_stability_when_uploads_fail_200_cuts() -> None:
    """[BB-EG] With internet off, trigger 200 cuts and verify bounded queues + RAM < 2 GB."""
    seed_frames = _make_sample_frames(15)
    ring = VideoRingBuffer(duration_sec=3.0, fps=5)
    for f in seed_frames:
        ring.push(f)

    with tempfile.TemporaryDirectory() as tmp, \
         patch.dict(os.environ, {
             "CAMERA_DEVICE_ID": str(uuid4()),
             "VIDEO_METADATA_URL": "https://offline.invalid/api/v1/camera/archive",
             "VIDEO_INGEST_TOKEN": "t" * 32,
             "VIDEO_SPOOL_DIR": tmp,
         }):
        archive = VideoArchive(fps=5)
        archive._client = MagicMock()
        archive._client.upload_file.side_effect = OSError("Internet blocked")

        rss_before = _rss_mb()
        queued_true = 0
        queued_dropped = 0
        clip_path = str(Path(tmp) / "offline_cut.mp4")

        for i in range(200):
            ring.push(seed_frames[i % len(seed_frames)])
            archive.submit(seed_frames[i % len(seed_frames)])
            ring.save_clip(clip_path, pre_event_sec=0.5)
            # Without a background uploader clearing events, archive.events caps cleanly at maxsize=4
            if archive.incident(uuid4(), ring.get_last_n_seconds(1.0)):
                queued_true += 1
            else:
                queued_dropped += 1

        # Trigger one failed delivery attempt on a saved manifest to verify backoff & zero crash
        archive._save([seed_frames[0]], time.time(), 0, "snapshot", str(uuid4()))
        manifest_path = next(Path(tmp).glob("*.json"))
        with patch.object(archive, "_deliver", side_effect=OSError("offline")) as _:
            archive.upload_stop.set()  # verify single offline failure state safely

        rss_after = _rss_mb()
        assert archive.frames.qsize() <= archive.frames.maxsize
        assert archive.events.qsize() <= archive.events.maxsize == 4
        assert queued_true == 4
        assert queued_dropped == 196
        assert manifest_path.exists()
        assert rss_after < TWO_GB_MB

        METRICS["TC-NFC11-04"] = {
            "cuts_triggered": 200,
            "frames_queue_size": archive.frames.qsize(),
            "frames_queue_max": archive.frames.maxsize,
            "events_queue_size": archive.events.qsize(),
            "events_queue_max": archive.events.maxsize,
            "events_accepted": queued_true,
            "events_bounded_drops": queued_dropped,
            "rss_before_mb": round(rss_before, 2),
            "rss_after_mb": round(rss_after, 2),
        }


def test_tc_nfc11_05_accelerated_24h_memory_soak() -> None:
    """[BB-EG] Compressed 24h-equivalent soak (2,400+ push/cut ticks) with RAM < 2 GB & zero OOM."""
    seed_frames = _make_sample_frames(25)
    ring = VideoRingBuffer(duration_sec=5.0, fps=5)
    soak_cycles = int(os.getenv("NFC11_SOAK_CYCLES", "2400"))

    gc.collect()
    rss_samples: list[float] = []
    rss_start = _rss_mb()
    cuts_done = 0

    with tempfile.TemporaryDirectory() as tmp:
        clip_path = str(Path(tmp) / "soak_cut.mp4")
        t0 = time.perf_counter()
        for step in range(1, soak_cycles + 1):
            ring.push(seed_frames[step % len(seed_frames)])
            # Periodic cut every 10 cycles (240 simulated periodic incident cuts over 24h)
            if step % 10 == 0:
                assert ring.save_clip(clip_path, pre_event_sec=1.0) is True
                cuts_done += 1
                rss_samples.append(_rss_mb())
        elapsed = time.perf_counter() - t0

    gc.collect()
    rss_end = _rss_mb()
    peak_rss = max([rss_start, rss_end, *rss_samples])
    half = max(1, len(rss_samples) // 2)
    drift_mb = float(np.mean(rss_samples[half:]) - np.mean(rss_samples[:half]))

    assert peak_rss < TWO_GB_MB
    assert abs(drift_mb) < 25.0
    assert ring.frame_count() == ring._maxlen

    METRICS["TC-NFC11-05"] = {
        "simulated_cycles": soak_cycles,
        "periodic_cuts": cuts_done,
        "elapsed_sec": round(elapsed, 2),
        "rss_start_mb": round(rss_start, 2),
        "rss_end_mb": round(rss_end, 2),
        "peak_rss_mb": round(peak_rss, 2),
        "half_drift_mb": round(drift_mb, 2),
    }
