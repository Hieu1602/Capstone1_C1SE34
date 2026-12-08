"""
TỔNG QUAN FILE:
Bộ kiểm thử tự động mô phỏng thiết bị Edge trên laptop Windows/x86_64 cho mô-đun FC13 (Edge AI & Quyền riêng tư cục bộ).
Kiểm chứng nạp/chạy YOLOv8-Pose ONNX, FPS, độ lệch lượng tử hóa INT8, xử lý model lỗi, làm mờ mặt nội bộ không egress mạng ngoài, hàng đợi ngoại tuyến và kiểm tra rò rỉ bộ nhớ/nhiệt độ.

Laptop-adapted automated test suite for Module FC13 (Edge Model & Local Privacy).

Runs directly on Windows/x86_64 CPU using the Edge ONNX runtime fallback
(`yolov8n-pose.onnx`), real GMDCSA-24 clips, Windows socket/disk guards,
and ACPI thermal counters in place of ARM64 RKNN NPU hardware.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import tracemalloc
from types import ModuleType
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import cv2
import numpy as np
import pytest
import yaml

EDGE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = EDGE_DIR.parent
DATA_DIR = REPO_ROOT / "data" / "raw" / "GMDCSA-24" / "Subject 1"
FALL_CLIP = DATA_DIR / "Fall" / "03.mp4"
ADL_CLIP = DATA_DIR / "ADL" / "01.mp4"

if str(EDGE_DIR) not in sys.path:
    sys.path.insert(0, str(EDGE_DIR))

from src.ai.vision.pose_detector import PoseDetector  # noqa: E402
from src.drivers.camera import CameraDriver  # noqa: E402
from src.fusion.decision_matrix import AlertType, DecisionMatrix, SensorSignals  # noqa: E402
from src.fusion.ring_buffer import VideoRingBuffer  # noqa: E402
from src.services.alert_dispatcher import AlertDispatcher  # noqa: E402
from src.services.local_stream import RTSPStreamer  # noqa: E402
from src.services.video_archive import VideoArchive  # noqa: E402

METRICS: dict[str, dict] = {}


# Đọc cấu hình phần thị giác máy tính từ tệp YAML của dịch vụ Edge
def _load_vision_config() -> dict:
    with (EDGE_DIR / "config" / "config.yaml").open(encoding="utf-8") as stream:
        return yaml.safe_load(stream)["ai"]["vision"]


# Đọc và lấy mẫu các khung hình từ tệp video theo bước nhảy và giới hạn tối đa
def _read_sampled_frames(clip_path: Path, stride: int = 3, max_frames: int = 90) -> list[np.ndarray]:
    if not clip_path.is_file():
        pytest.skip(f"Missing clip: {clip_path}")
    cap = cv2.VideoCapture(str(clip_path))
    frames: list[np.ndarray] = []
    idx = 0
    # Đọc và lấy mẫu khung hình từ VideoCapture theo stride đến khi đủ số lượng và luôn giải phóng cap ở finally.
    try:
        while len(frames) < max_frames:
            ok, frame = cap.read()
            if not ok:
                break
            idx += 1
            if idx % stride == 0:
                frames.append(frame)
    finally:
        cap.release()
    assert frames, f"No frames decoded from {clip_path}"
    return frames


def _read_laptop_temp_celsius() -> float | None:
    """Query Windows ACPI thermal zone in Celsius without admin privileges."""
    if os.name != "nt":
        return None
    cmd = (
        "Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation "
        "| Select-Object -First 1 -ExpandProperty HighPrecisionTemperature"
    )
    res = subprocess.run(
        ["powershell", "-NoProfile", "-Command", cmd],
        capture_output=True, text=True, timeout=5,
    )
    if res.returncode != 0 or not res.stdout.strip():
        return None
    # Chuyển đổi chuỗi nhiệt độ ACPI từ phần mười độ Kelvin sang độ C, trả None nếu ValueError khi đọc dữ liệu.
    try:
        tenths_kelvin = float(res.stdout.strip().splitlines()[-1])
        return round((tenths_kelvin / 10.0) - 273.15, 2)
    except ValueError:
        return None


# Kiểm tra địa chỉ máy chủ có phải localhost, loopback hoặc IP mạng nội bộ không
def _is_local_host(host: str) -> bool:
    if not host or host == "localhost":
        return True
    # Phân tích chuỗi địa chỉ IP để xác định loopback hoặc mạng nội bộ, trả False nếu ValueError do là hostname.
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_loopback or ip.is_private
    except ValueError:
        return False


# Đặt lại trạng thái bộ theo dõi và bộ đếm khung hình ngã của PoseDetector
def _reset_detector(detector: PoseDetector) -> None:
    detector.tracker.tracks.clear()
    detector.tracker.recently_lost_tracks.clear()
    detector._fall_frame_counter = 0


# Chạy phát hiện ngã trên danh sách khung hình với đồng hồ giả lập và đếm số lần trúng
def _detect_with_video_clock(detector: PoseDetector, frames: list[np.ndarray], dt: float = 0.1) -> int:
    _reset_detector(detector)
    t = 1000.0
    hits = 0
    for frame in frames:
        t += dt
        with patch("src.ai.vision.pose_detector.time.time", return_value=t):
            if detector.detect(frame).is_fall_detected:
                hits += 1
    return hits


# Fixture pytest khởi tạo, nạp mô hình PoseDetector dùng chung và giải phóng sau khi xong
@pytest.fixture(scope="module")
def shared_detector():
    os.environ["AI_NUM_THREADS"] = os.getenv("AI_NUM_THREADS", "8")
    cfg = _load_vision_config()
    detector = PoseDetector(cfg)
    detector.load_model()
    yield detector
    detector.release()


# Fixture pytest tự động ghi dữ liệu metrics ra tệp JSON nếu có biến môi trường
@pytest.fixture(scope="module", autouse=True)
def dump_metrics_if_requested():
    yield
    out = os.getenv("FC13_METRICS_PATH")
    if out:
        path = Path(out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(METRICS, indent=2, ensure_ascii=False), encoding="utf-8")


# ---------------------------------------------------------------------------
# TC-FC13-01 .. TC-FC13-10 (Laptop Windows x86_64 + ONNX CPU equivalents)
# ---------------------------------------------------------------------------

def test_tc_fc13_01_model_loads_on_laptop_runtime(shared_detector: PoseDetector) -> None:
    """[BB-EP] Verify YOLOv8-Pose ONNX loads cleanly on laptop CPU runtime."""
    frames = _read_sampled_frames(FALL_CLIP, stride=15, max_frames=3)
    res = shared_detector.detect(frames[0])

    assert shared_detector.backend == "onnx"
    assert shared_detector.model is not None
    assert res.person_count >= 1
    assert len(res.keypoints[0]) == 17
    METRICS["TC-FC13-01"] = {
        "backend": shared_detector.backend,
        "providers": shared_detector.model.get_providers(),
        "person_count": res.person_count,
        "keypoints": len(res.keypoints[0]),
    }


def test_tc_fc13_02_sustained_throughput_on_laptop_cpu(shared_detector: PoseDetector) -> None:
    """[BB-EP] Measure sustained pose inference FPS on laptop CPU (vs 30 FPS NPU target)."""
    frames = _read_sampled_frames(FALL_CLIP, stride=2, max_frames=45)
    shared_detector.detect(frames[0])  # warmup

    latencies_ms: list[float] = []
    t0 = time.perf_counter()
    for frame in frames:
        f0 = time.perf_counter()
        res = shared_detector.detect(frame)
        latencies_ms.append((time.perf_counter() - f0) * 1000.0)
        assert res is not None
    total_sec = time.perf_counter() - t0
    avg_fps = len(frames) / total_sec
    p95_ms = float(np.percentile(latencies_ms, 95))

    METRICS["TC-FC13-02"] = {
        "frames": len(frames),
        "total_sec": round(total_sec, 3),
        "avg_fps": round(avg_fps, 2),
        "avg_ms": round(float(np.mean(latencies_ms)), 2),
        "p95_ms": round(p95_ms, 2),
        "max_ms": round(max(latencies_ms), 2),
        "threads": int(os.getenv("AI_NUM_THREADS", "8")),
        "meets_npu_30fps_target": avg_fps > 30.0,
    }
    assert avg_fps >= 3.0, f"Laptop ONNX CPU baseline collapsed: {avg_fps:.2f} FPS"


def test_tc_fc13_03_keypoint_precision_and_fall_vs_adl_accuracy(shared_detector: PoseDetector) -> None:
    """[BB-EP] Compare FP32 vs 8-bit input quantization keypoints and Fall vs ADL separation."""
    fall_frames = _read_sampled_frames(FALL_CLIP, stride=3, max_frames=65)
    sample_frames = fall_frames[:10]

    # 1) Compare 17 keypoints between FP32 normalized input and simulated INT8-quantized input
    kp_deltas: list[float] = []
    matched_frames = 0
    for frame in sample_frames:
        fp32_in = shared_detector._preprocess(frame)
        q_step = 1.0 / 127.0
        sim_int8_in = (np.clip(np.round(fp32_in / q_step), -128, 127) * q_step).astype(np.float32)

        _, kps_fp32, _ = shared_detector._postprocess(shared_detector._infer_onnx(fp32_in), frame.shape)
        _, kps_int8, _ = shared_detector._postprocess(shared_detector._infer_onnx(sim_int8_in), frame.shape)
        if kps_fp32 and kps_int8:
            matched_frames += 1
            for a, b in zip(kps_fp32[0], kps_int8[0]):
                kp_deltas.append(float(np.hypot(a.x - b.x, a.y - b.y)))

    assert matched_frames >= 8
    mean_kp_err_px = float(np.mean(kp_deltas))
    max_kp_err_px = float(np.max(kp_deltas))
    assert mean_kp_err_px < 3.0

    # 2) Full clip fall vs ADL discrimination on GMDCSA-24 (deterministic video timestamps)
    fall_hits = _detect_with_video_clock(shared_detector, fall_frames, dt=3.0 / 29.57)
    adl_frames = _read_sampled_frames(ADL_CLIP, stride=3, max_frames=85)
    adl_false_positives = _detect_with_video_clock(shared_detector, adl_frames, dt=0.1)

    assert fall_hits >= 1, "Expected >=1 fall trigger on Fall/03.mp4"
    assert adl_false_positives == 0, f"Unexpected false positive on ADL/01.mp4: {adl_false_positives}"

    METRICS["TC-FC13-03"] = {
        "matched_frames": matched_frames,
        "mean_kp_err_px": round(mean_kp_err_px, 4),
        "max_kp_err_px": round(max_kp_err_px, 4),
        "fall_03_triggers": fall_hits,
        "adl_01_false_positives": adl_false_positives,
    }


def test_tc_fc13_04_missing_or_corrupted_model_handling(caplog: pytest.LogCaptureFixture) -> None:
    """[BB-EG] Corrupted or missing models refuse inference cleanly without crashing process."""
    with tempfile.TemporaryDirectory() as tmp:
        bad_rknn = Path(tmp) / "bad.rknn"
        bad_onnx = Path(tmp) / "bad.onnx"
        bad_rknn.write_bytes(b"corrupted-rknn-bytes")
        bad_onnx.write_bytes(b"corrupted-onnx-bytes")

        # 1) Corrupted ONNX raises controlled RuntimeError & logs failure
        det_bad = PoseDetector({"model_path": str(bad_rknn), "fallback_model": str(bad_onnx)})
        with caplog.at_level(logging.ERROR):
            with pytest.raises(RuntimeError):
                det_bad.load_model()
        assert det_bad.model is None
        assert any("ONNX load failed" in rec.message for rec in caplog.records)
        with pytest.raises(RuntimeError):
            det_bad.detect(np.zeros((64, 64, 3), dtype=np.uint8))

        # 2) Corrupted RKNN with valid fallback ONNX gracefully degrades to ONNX
        det_fallback = PoseDetector({
            "model_path": str(bad_rknn),
            "fallback_model": str(EDGE_DIR / "src" / "ai" / "vision" / "models" / "yolov8n-pose.onnx"),
        })
        det_fallback.load_model()
        assert det_fallback.backend == "onnx"
        det_fallback.release()

        METRICS["TC-FC13-04"] = {"corrupted_onnx_raised_runtime_error": True, "fallback_recovered": True}


def test_tc_fc13_05_raw_video_stays_local_no_external_egress(shared_detector: PoseDetector) -> None:
    """[BB-EP] Ensure raw frames/RTSP stay local (loopback only) and faces are blurred."""
    frames = _read_sampled_frames(FALL_CLIP, stride=10, max_frames=6)
    outbound_hosts: list[tuple[str, int]] = []
    orig_create = socket.create_connection

    # Hàm theo dõi socket.create_connection để ghi nhận kết nối mạng và chặn mọi kết nối ra ngoài mạng cục bộ.
    def spy_create(address, *args, **kwargs):
        outbound_hosts.append((str(address[0]), int(address[1])))
        # Chặn và làm thất bại bài kiểm thử ngay nếu phát hiện luồng xử lý video kết nối tới máy chủ ngoài nội bộ.
        if not _is_local_host(str(address[0])):
            raise AssertionError(f"Forbidden non-local connection during video loop: {address}")
        return orig_create(address, *args, **kwargs)

    fake_proc = MagicMock(stdin=MagicMock())
    ring = VideoRingBuffer(duration_sec=2.0, fps=10)
    blurred_pixels_changed = 0

    with patch("socket.create_connection", side_effect=spy_create), \
         patch("src.services.local_stream.subprocess.Popen", return_value=fake_proc) as popen_mock:
        streamer = RTSPStreamer({"rtsp_port": 8554, "fps": 10})
        streamer.start(frames[0].shape[1], frames[0].shape[0])
        for frame in frames:
            ring.push(frame)
            res = shared_detector.detect(frame)
            assert res.anonymized_frame is not None
            if not np.array_equal(res.anonymized_frame, frame):
                blurred_pixels_changed += 1
            streamer.push_frame(res.anonymized_frame)
        streamer.stop()

    rtsp_cmd = popen_mock.call_args.args[0]
    assert "rtsp://localhost:8554/live" in rtsp_cmd
    assert all(_is_local_host(h) for h, _ in outbound_hosts)
    assert blurred_pixels_changed >= 1

    METRICS["TC-FC13-05"] = {
        "frames_checked": len(frames),
        "blurred_frames": blurred_pixels_changed,
        "external_connections": [h for h, _ in outbound_hosts if not _is_local_host(h)],
        "rtsp_target": "rtsp://localhost:8554/live",
    }


def test_tc_fc13_06_offline_fall_detection_and_local_evidence_queue(shared_detector: PoseDetector) -> None:
    """[BB-EP] Internet off: local fall detection and durable offline outbox keep working."""
    fall_frames = _read_sampled_frames(FALL_CLIP, stride=3, max_frames=65)
    ring = VideoRingBuffer(duration_sec=3.0, fps=10)
    matrix = DecisionMatrix({"fall_detection_min_sources": 1, "alert_debounce_sec": 30.0})
    _reset_detector(shared_detector)

    decision = None
    for frame in fall_frames:
        ring.push(frame)
        pose_res = shared_detector.detect(frame)
        if pose_res.is_fall_detected:
            decision = matrix.evaluate(SensorSignals(
                fall_detected_camera=True,
                fall_confidence=pose_res.confidence,
                person_count=pose_res.person_count,
            ))
            if decision:
                break

    assert decision is not None and decision.alert_type == AlertType.FALL_DETECTED

    with tempfile.TemporaryDirectory() as tmp, \
         patch.dict(os.environ, {
             "CAMERA_DEVICE_ID": str(uuid4()),
             "VIDEO_METADATA_URL": "https://offline-backend.invalid/api/v1/camera/archive",
             "VIDEO_INGEST_TOKEN": "t" * 32,
             "VIDEO_SPOOL_DIR": tmp,
         }):
        archive = VideoArchive(fps=2)
        archive._client = MagicMock()
        archive._client.upload_file.side_effect = OSError("Internet disconnected")

        camera = MagicMock(archive=archive)
        mqtt = MagicMock()
        mqtt.publish_alert.return_value = False  # offline MQTT broker unreachable
        speaker = MagicMock(speak=AsyncMock(), play_alert_sound=AsyncMock())

        dispatcher = AlertDispatcher(mqtt, speaker, ring, camera)
        created_tmp_files: list[Path] = []
        orig_save_clip = ring.save_clip
        orig_save_snaps = ring.save_incident_snapshots

        # Hàm bọc save_clip để ghi lại đường dẫn tệp video tạm được tạo nhằm xác nhận và dọn dẹp sau kiểm thử.
        def track_clip(out_path, **kw):
            created_tmp_files.append(Path(out_path))
            return orig_save_clip(out_path, **kw)

        # Hàm bọc save_incident_snapshots để thu thập danh sách đường dẫn ảnh chụp tạm phục vụ kiểm tra tồn tại và dọn dẹp.
        def track_snaps(base):
            paths = orig_save_snaps(base)
            created_tmp_files.extend(Path(p) for p in paths)
            return paths

        with patch.object(ring, "save_clip", side_effect=track_clip), \
             patch.object(ring, "save_incident_snapshots", side_effect=track_snaps):
            incident_id = asyncio.run(dispatcher.dispatch(decision))

        # Trigger local archive queue + failed offline upload -> retains manifest with retry backoff
        archive._save([fall_frames[-1]], time.time(), 0, "snapshot", str(uuid4()))
        archive.stopping.set()
        manifest_path = next(Path(tmp).glob("*.json"))
        orig_deliver = archive._deliver

        # Hàm bọc _deliver đặt cờ dừng luồng tải lên sau một lượt để kiểm tra trạng thái manifest khi tải lên thất bại.
        def fail_deliver(manifest):
            archive.upload_stop.set()
            return orig_deliver(manifest)

        with patch.object(archive, "_deliver", side_effect=fail_deliver):
            archive._upload()

        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert incident_id > 0
        assert mqtt.publish_alert.called
        assert manifest["attempt"] == 1 and manifest["next_retry"] > time.time()
        assert len(list(Path(tmp).glob("*.jpg"))) == 1
        for p in created_tmp_files:
            assert p.exists()
            p.unlink(missing_ok=True)

        METRICS["TC-FC13-06"] = {
            "offline_fall_detected": True,
            "local_evidence_files": len(created_tmp_files),
            "outbox_retained_manifest": manifest_path.name,
            "retry_attempt": manifest["attempt"],
        }


def test_tc_fc13_07_no_persistent_video_written_without_incidents(shared_detector: PoseDetector) -> None:
    """[BB-EG] Normal ADL operation writes zero video/image files to disk when archive is disabled."""
    adl_frames = _read_sampled_frames(ADL_CLIP, stride=3, max_frames=35)
    with tempfile.TemporaryDirectory() as tmp, \
         patch.dict(os.environ, {
             "VIDEO_ARCHIVE_ENABLED": "false",
             "VIDEO_ARCHIVE_CONTINUOUS": "false",
             "VIDEO_SPOOL_DIR": tmp,
         }):
        camera = CameraDriver({"fps": 10})
        ring = VideoRingBuffer(duration_sec=2.0, fps=10)
        matrix = DecisionMatrix({"fall_detection_min_sources": 2})
        shared_detector.tracker.tracks.clear()
        shared_detector.tracker.recently_lost_tracks.clear()

        alerts = 0
        for frame in adl_frames:
            camera._record_frame(frame)
            ring.push(frame)
            res = shared_detector.detect(frame)
            if matrix.evaluate(SensorSignals(fall_detected_camera=res.is_fall_detected, person_count=res.person_count)):
                alerts += 1

        persisted = [p.name for p in Path(tmp).rglob("*") if p.is_file()]
        assert camera.archive is None
        assert alerts == 0
        assert persisted == []

        METRICS["TC-FC13-07"] = {
            "adl_frames_processed": len(adl_frames),
            "ram_ring_frames": ring.frame_count(),
            "persisted_files_on_disk": persisted,
        }


def test_tc_fc13_08_sustained_load_and_laptop_thermal_stability(shared_detector: PoseDetector) -> None:
    """[BB-EP] Sustained laptop CPU inference soak: check thermal zone (<75 C), memory & latency stability."""
    frames = _read_sampled_frames(FALL_CLIP, stride=4, max_frames=20)
    temp_before = _read_laptop_temp_celsius()

    tracemalloc.start()
    mem_start, _ = tracemalloc.get_traced_memory()
    latencies: list[float] = []
    soak_seconds = float(os.getenv("FC13_SOAK_SECONDS", "15"))
    deadline = time.perf_counter() + soak_seconds
    idx = 0
    while time.perf_counter() < deadline:
        t0 = time.perf_counter()
        shared_detector.detect(frames[idx % len(frames)])
        latencies.append((time.perf_counter() - t0) * 1000.0)
        idx += 1
    mem_end, mem_peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    temp_after = _read_laptop_temp_celsius()
    half = max(1, len(latencies) // 2)
    early_avg = float(np.mean(latencies[:half]))
    late_avg = float(np.mean(latencies[half:]))
    heap_growth_mb = (mem_end - mem_start) / (1024 * 1024)

    if temp_after is not None:
        assert temp_after < 75.0, f"Laptop thermal zone exceeded 75 C: {temp_after} C"
    assert len(latencies) >= 10
    assert heap_growth_mb < 50.0

    METRICS["TC-FC13-08"] = {
        "soak_seconds": soak_seconds,
        "frames_processed": len(latencies),
        "temp_before_c": temp_before,
        "temp_after_c": temp_after,
        "early_avg_ms": round(early_avg, 2),
        "late_avg_ms": round(late_avg, 2),
        "heap_growth_mb": round(heap_growth_mb, 3),
        "peak_traced_mb": round(mem_peak / (1024 * 1024), 3),
    }


def test_tc_fc13_09_model_loader_whitebox_branches() -> None:
    """[WB-Branch] Test PoseDetector loader branches: valid / missing path / incompatible runtime."""
    # Branch 1: Valid RKNN mock returns handle & sets backend == 'rknn'
    valid_rknn = MagicMock()
    valid_rknn.load_rknn.return_value = 0
    valid_rknn.init_runtime.return_value = 0
    rknnlite_mod = ModuleType("rknnlite")
    rknnlite_api = ModuleType("rknnlite.api")
    rknnlite_api.RKNNLite = MagicMock(return_value=valid_rknn)  # type: ignore[attr-defined]
    rknnlite_mod.api = rknnlite_api  # type: ignore[attr-defined]

    with patch.dict(sys.modules, {"rknnlite": rknnlite_mod, "rknnlite.api": rknnlite_api}):
        det_ok = PoseDetector({"model_path": "valid.rknn", "fallback_model": ""})
        det_ok.load_model()
        assert det_ok.backend == "rknn" and det_ok.model is valid_rknn

        # Branch 2: Missing path (load_rknn returns -1 & missing ONNX) -> RuntimeError
        missing_rknn = MagicMock()
        missing_rknn.load_rknn.return_value = -1
        rknnlite_api.RKNNLite = MagicMock(return_value=missing_rknn)  # type: ignore[attr-defined]
        det_missing = PoseDetector({"model_path": "missing.rknn", "fallback_model": "missing.onnx"})
        assert det_missing._try_load_rknn("missing.rknn") is False
        assert det_missing._try_load_onnx("missing.onnx") is False
        with pytest.raises(RuntimeError):
            det_missing.load_model()

        # Branch 3: Incompatible runtime (init_runtime returns -1 + no ONNX) -> False + RuntimeError
        bad_rt_rknn = MagicMock()
        bad_rt_rknn.load_rknn.return_value = 0
        bad_rt_rknn.init_runtime.return_value = -1
        rknnlite_api.RKNNLite = MagicMock(return_value=bad_rt_rknn)  # type: ignore[attr-defined]
        det_incompat = PoseDetector({"model_path": "v1.rknn", "fallback_model": "missing.onnx"})
        assert det_incompat._try_load_rknn("v1.rknn") is False
        with pytest.raises(RuntimeError):
            det_incompat.load_model()

    METRICS["TC-FC13-09"] = {
        "valid_rknn_branch": True,
        "missing_path_branch": True,
        "incompatible_runtime_branch": True,
    }


def test_tc_fc13_10_acceptance_fall_and_privacy_end_to_end_laptop(shared_detector: PoseDetector) -> None:
    """[BB-EP] End-to-end acceptance on laptop: Fall/03.mp4 triggers local alert with no non-local video egress."""
    frames = _read_sampled_frames(FALL_CLIP, stride=3, max_frames=65)
    ring = VideoRingBuffer(duration_sec=3.0, fps=10)
    matrix = DecisionMatrix({"fall_detection_min_sources": 1, "alert_debounce_sec": 30.0})
    _reset_detector(shared_detector)

    egress_attempts: list[str] = []

    # Hàm giả lập chặn kết nối socket để kiểm thử phát hiện ngã ngoại tuyến và ghi nhận nỗ lực gửi ra ngoài.
    def spy_connect(address, *args, **kwargs):
        egress_attempts.append(str(address[0]))
        raise OSError("Simulated offline isolation")

    t0 = time.perf_counter()
    fall_frames_detected = 0
    anonymized_ok = 0
    decision = None

    with patch("socket.create_connection", side_effect=spy_connect):
        for frame in frames:
            ring.push(frame)
            pose_res = shared_detector.detect(frame)
            if pose_res.anonymized_frame is not None:
                anonymized_ok += 1
            if pose_res.is_fall_detected:
                fall_frames_detected += 1
                if decision is None:
                    decision = matrix.evaluate(SensorSignals(
                        fall_detected_camera=True,
                        fall_confidence=pose_res.confidence,
                        person_count=pose_res.person_count,
                    ))

    elapsed = time.perf_counter() - t0
    e2e_fps = len(frames) / elapsed

    assert fall_frames_detected >= 1
    assert decision is not None and decision.alert_type == AlertType.FALL_DETECTED
    assert anonymized_ok == len(frames)
    assert egress_attempts == []

    METRICS["TC-FC13-10"] = {
        "frames": len(frames),
        "e2e_fps": round(e2e_fps, 2),
        "fall_detected": True,
        "anonymized_frames": anonymized_ok,
        "non_local_video_egress": egress_attempts,
        "meets_npu_30fps_target": e2e_fps > 30.0,
    }
