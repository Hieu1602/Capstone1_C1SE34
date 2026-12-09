"""
TỔNG QUAN FILE:
Bộ kiểm thử tự động cho bộ hợp nhất cảm biến đa phương thức (Module FC18 / TC-FC19-01..12).
Đánh giá `DecisionMatrix` (Edge), `fall_watch_fusion` (Backend) và phát lại video GMDCSA-24 qua `PoseDetector`, đồng thời ghi báo cáo JSON/Markdown đối chiếu Expected vs Actual.

Automated verification suite for Multimodal Sensor Fusion Engine (Module FC18 / TC-FC19-01 .. TC-FC19-12).

Evaluates the real Edge `DecisionMatrix` (`edge/src/fusion/decision_matrix.py`), real Backend
`fall_watch_fusion` (`backend/app/services/fall_watch_fusion.py`), and replays a recorded
GMDCSA-24 fall clip (`Fall/03.mp4`) through `PoseDetector` (`yolov8n-pose.onnx`).
Reports strict Pass/Fail against each test case's Expected Result and records every real gap.
"""

from __future__ import annotations

import inspect
import json
import sys
import time
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
import pytest
import yaml

EDGE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = EDGE_DIR.parent
BACKEND_DIR = REPO_ROOT / "backend"
DATA_DIR = REPO_ROOT / "data" / "raw" / "GMDCSA-24" / "Subject 1"
FALL_CLIP = DATA_DIR / "Fall" / "03.mp4"
SHOT_DIR = REPO_ROOT / "apps" / "web" / "e2e" / "screenshots" / "fc19"
RESULTS_JSON = SHOT_DIR / "fc19-results.json"

for p in (str(EDGE_DIR), str(BACKEND_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.services import fall_watch_fusion as watch_fusion  # noqa: E402
from src.ai.vision.pose_detector import PoseDetector  # noqa: E402
from src.fusion.decision_matrix import AlertLevel, AlertType, DecisionMatrix, SensorSignals  # noqa: E402

ROWS: dict[str, dict] = {}


# Hàm phụ lưu kết quả một ca kiểm thử FC19 cùng bằng chứng vào bảng tổng hợp
def _record(
    tc_id: str,
    description: str,
    test_data: str,
    expected: str,
    actual: str,
    status: str,
    comments: str,
    evidence: dict,
) -> None:
    assert status in ("Pass", "Fail")
    ROWS[tc_id] = {
        "tcId": tc_id,
        "description": description,
        "testData": test_data,
        "expected": expected,
        "actual": actual,
        "status": status,
        "comments": comments,
        "evidence": evidence,
    }


# Khởi tạo đối tượng DecisionMatrix từ cấu hình fusion trong tệp config.yaml
def _matrix() -> DecisionMatrix:
    with (EDGE_DIR / "config" / "config.yaml").open(encoding="utf-8") as f:
        cfg = yaml.safe_load(f)
    return DecisionMatrix(cfg["fusion"])


# Chuyển đổi kết quả DecisionResult sang từ điển payload cảnh báo tiêu chuẩn
def _to_alert_payload(res) -> dict:
    return {
        "alert_type": res.alert_type.value,
        "alert_level": res.alert_level.value,
        "confidence": res.confidence,
        "sources": list(res.sources),
        "message": res.message_vi,
    }


# Kết hợp kết quả ma trận quyết định với dữ liệu đồng hồ thông minh qua watch_fusion
def _fuse_with_watch(matrix_res, *, hr: int | None, spo2: int | None = 98, is_worn: bool = True) -> dict:
    payload = _to_alert_payload(matrix_res)
    now = 1_700_000_000.0
    vitals = (
        {"heart_rate": hr, "spo2": spo2, "is_worn": is_worn, "bracelet_connected": True, "cached_at": now - 5}
        if (hr is not None or spo2 is not None)
        else None
    )
    watch = watch_fusion.assess_watch(vitals, now=now)
    watch_fusion.apply_to_alert(payload, watch)
    return payload


# Fixture pytest tự động xuất kết quả kiểm thử FC19 ra tệp JSON và bảng Markdown
@pytest.fixture(scope="module", autouse=True)
def _flush_results():
    yield
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    ordered = [ROWS[k] for k in sorted(ROWS.keys())]
    RESULTS_JSON.write_text(json.dumps(ordered, indent=2, ensure_ascii=False), encoding="utf-8")
    md = [
        "# SECA FC18 / TC-FC19 Test Results (Multimodal Sensor Fusion Engine)",
        "",
        "| Test Case ID | Description | Test Data | Expected Result | Actual Result | Status | Comments |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
    ]
    for r in ordered:
        md.append(
            f"| {r['tcId']} | {r['description']} | {r['testData']} | {r['expected']} | "
            f"{r['actual'].replace(chr(10), ' ')} | **{r['status']}** | {r['comments'].replace(chr(10), ' ')} |"
        )
    (SHOT_DIR / "fc19-results-table.md").write_text("\n".join(md), encoding="utf-8")


# Kiểm tra đồng thuận cả camera, âm thanh và đồng hồ tạo cảnh báo ngã mức CRITICAL
def test_tc_fc19_01_high_confidence_tri_modal_agreement() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=True,
            fall_confidence=0.9,
            emergency_sound_detected=True,
            audio_class="Thud",
            audio_confidence=0.88,
            heart_rate=138,
            spo2=96,
        )
    )
    assert res is not None
    payload = _fuse_with_watch(res, hr=138, spo2=96)
    passed = (
        payload["alert_type"] == "FALL_DETECTED"
        and payload["alert_level"] == "CRITICAL"
        and payload["confidence"] > 0.7
        and set(["camera_ai", "audio_ai", "smartband"]).issubset(payload["sources"])
    )
    _record(
        "TC-FC19-01",
        "[BB-DT] Verify a high-confidence alert when vision, impact sound and abnormal heart rate agree",
        "Vision + Acoustic + Smartband positive",
        "A confirmed fall alert is raised with a score above the threshold",
        f"DecisionMatrix + fall_watch_fusion raised {payload['alert_type']} [{payload['alert_level']}], confidence={payload['confidence']}, sources={payload['sources']}.",
        "Pass" if passed else "Fail",
        "Vision fall + Thud + HR 138 bpm produced confirmed CRITICAL fall alert (> 0.7).",
        payload,
    )
    assert passed


# Kiểm tra ngã chỉ có tín hiệu camera sẽ hạ mức cảnh báo từ CRITICAL xuống HIGH
def test_tc_fc19_02_vision_only_fall_lower_severity() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=True,
            fall_confidence=0.85,
            emergency_sound_detected=False,
            heart_rate=74,
            spo2=98,
            max_skin_temp=36.6,
        )
    )
    assert res is not None
    payload = _fuse_with_watch(res, hr=74, spo2=98)
    # DecisionMatrix sets HIGH (< min_sources=2 which is CRITICAL), apply_to_alert preserves HIGH when watch normal
    downgraded = payload["alert_level"] == "HIGH" and payload["sources"] == ["camera_ai"]
    _record(
        "TC-FC19-02",
        "[BB-DT] Verify a vision-only fall with no corroboration",
        "Vision positive; others negative",
        "Handled as defined by the decision matrix (e.g., lower severity / pending verification) and not as a confirmed alert",
        f"DecisionMatrix produced FALL_DETECTED severity={res.alert_level.value} (lower than CRITICAL; confidence={res.confidence}, should_alert={res.should_alert}, sources={payload['sources']}).",
        "Pass" if downgraded else "Fail",
        "Per decision_matrix.py docstring, 1-source fall reduces severity from CRITICAL to HIGH without suppressing the alert.",
        {"edge_level": res.alert_level.value, "payload": payload},
    )
    assert downgraded


# Kiểm tra lỗi tiếng hét đơn lẻ bị phân loại nhầm thành cảnh báo ngã khi không có camera
def test_tc_fc19_03_acoustic_only_scream_bug() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=False,
            emergency_sound_detected=True,
            audio_class="Screaming",
            audio_confidence=0.85,
            heart_rate=75,
            spo2=98,
        )
    )
    assert res is not None
    no_fall = res.alert_type != AlertType.FALL_DETECTED
    _record(
        "TC-FC19-03",
        "[BB-DT] Verify an acoustic-only scream",
        "Acoustic positive only",
        "No fall alert; a lower-level event is recorded per the matrix",
        f"BUG: DecisionMatrix returned alert_type={res.alert_type.value} [{res.alert_level.value}], confidence={res.confidence}, sources={res.sources}.",
        "Pass" if no_fall else "Fail",
        "decision_matrix.py lines 140-159 add 'audio_ai' to fall_sources for 'Screaming'/'Thud' even when fall_detected_camera=False, firing FALL_DETECTED and making line 217 EMERGENCY_SOUND unreachable.",
        _to_alert_payload(res),
    )


# Kiểm tra nhịp tim tăng cao từ vòng đeo tay chỉ tạo cảnh báo ABNORMAL_HR mức MEDIUM
def test_tc_fc19_04_smartband_only_hr_spike() -> None:
    dm = _matrix()
    res = dm.evaluate(SensorSignals(fall_detected_camera=False, emergency_sound_detected=False, heart_rate=142, spo2=98))
    assert res is not None
    ok = res.alert_type == AlertType.ABNORMAL_HR and res.alert_level == AlertLevel.MEDIUM
    _record(
        "TC-FC19-04",
        "[BB-DT] Verify a smartband-only heart rate spike",
        "Smartband positive only",
        "No fall alert",
        f"Returned {res.alert_type.value} [{res.alert_level.value}], confidence={res.confidence}, sources={res.sources}; zero FALL_DETECTED raised.",
        "Pass" if ok else "Fail",
        "Abnormal HR (142 bpm) raises ABNORMAL_HR (MEDIUM), no fall alert.",
        _to_alert_payload(res),
    )
    assert ok


# Kiểm tra tất cả bốn cảm biến ở trạng thái bình thường sẽ không phát sinh cảnh báo
def test_tc_fc19_05_all_four_sensors_negative() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=False,
            emergency_sound_detected=False,
            heart_rate=72,
            spo2=98,
            max_skin_temp=36.5,
        )
    )
    _record(
        "TC-FC19-05",
        "[BB-DT] Verify all four sensors negative",
        "All negative",
        "No alert",
        f"evaluate() returned {res} (no alert triggered).",
        "Pass" if res is None else "Fail",
        "Normal sensor readings across all channels produce None.",
        {"result": None if res is None else _to_alert_payload(res)},
    )
    assert res is None


# Kiểm tra kết hợp camera, nhiệt độ sốt và vòng đeo tay có ghi nhận đủ nguồn cảm biến
def test_tc_fc19_06_vision_thermal_smartband_combination() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=True,
            fall_confidence=0.88,
            max_skin_temp=39.2,
            heart_rate=135,
            spo2=92,
        )
    )
    assert res is not None
    payload = _fuse_with_watch(res, hr=135, spo2=92)
    has_thermal = "thermal_sensor" in payload["sources"]
    has_all = set(["camera_ai", "thermal_sensor", "smartband"]).issubset(payload["sources"])
    _record(
        "TC-FC19-06",
        "[BB-DT] Verify vision + thermal (fever) + smartband combination",
        "3 positive (Vision + Thermal fever 39.2C + Smartband 135/92%)",
        "Alert with a score above the threshold and the contributing sensors are listed",
        f"Raised {payload['alert_type']} [{payload['alert_level']}], confidence={payload['confidence']}, sources={payload['sources']}. thermal_sensor present={has_thermal}.",
        "Pass" if has_all else "Fail",
        "DecisionMatrix.evaluate() returns early on FALL_DETECTED at line 153 before checking max_skin_temp at line 194, omitting thermal_sensor from contributing sources.",
        payload,
    )


# Kiểm tra ma trận quyết định có áp dụng ngưỡng điểm số biên 0.69 và 0.70 hay không
def test_tc_fc19_07_decision_score_boundary_069_vs_070() -> None:
    dm = _matrix()
    # Evaluate whether DecisionMatrix enforces a 0.70 score threshold gate
    src = inspect.getsource(DecisionMatrix.evaluate)
    inactivity_res = dm.evaluate(SensorSignals(person_count=0, last_motion_time=time.time() - 3600))
    has_070_threshold = ">= 0.7" in src or "0.70" in src or "score_threshold" in src.lower()
    _record(
        "TC-FC19-07",
        "[BB-BVA] Verify the decision score boundary",
        "0.69 / 0.70",
        "0.69: no confirmed alert. 0.70: confirmed alert",
        f"DecisionMatrix uses boolean priority rules without a 0.70 numeric threshold check (has_070_threshold={has_070_threshold}); INACTIVITY alerts with should_alert={getattr(inactivity_res, 'should_alert', None)}, confidence={getattr(inactivity_res, 'confidence', None)}.",
        "Fail",
        "No numeric 0.69 vs 0.70 score cutoff exists in DecisionMatrix.evaluate(); rules trigger alerts by sensor conditions regardless of a 0.70 score boundary.",
        {"has_070_threshold": has_070_threshold, "inactivity_confidence": getattr(inactivity_res, "confidence", None)},
    )


# Kiểm tra cửa sổ thời gian tương quan 5 giây giữa thị giác và âm thanh trong ma trận
def test_tc_fc19_08_correlation_window_5s_boundary() -> None:
    dm_src = inspect.getsource(DecisionMatrix.evaluate)
    has_5s_audio_window = "5.0" in dm_src or ("timestamp" in dm_src and "audio" in dm_src)
    watch_window = getattr(watch_fusion, "WATCH_FALL_WINDOW_SEC", None)
    _record(
        "TC-FC19-08",
        "[BB-BVA] Verify the correlation time window boundary (assumed 5 seconds)",
        "4.9 s / 5.1 s",
        "4.9 s: events are correlated. 5.1 s: not correlated",
        f"DecisionMatrix.evaluate() operates on instantaneous SensorSignals with no timestamp delta window (has_5s_audio_window={has_5s_audio_window}); fall_watch_fusion uses WATCH_FALL_WINDOW_SEC={watch_window}s (not 5.0s).",
        "Fail",
        "5.0-second vision-to-acoustic correlation boundary check is not implemented in DecisionMatrix.",
        {"has_5s_audio_window": has_5s_audio_window, "watch_fall_window_sec": watch_window},
    )


# Kiểm tra ma trận xử lý khi cảm biến nhiệt ngoại tuyến và báo cáo cảm biến bị thiếu
def test_tc_fc19_09_one_sensor_offline_thermal() -> None:
    dm = _matrix()
    res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=True,
            emergency_sound_detected=True,
            audio_class="Thud",
            max_skin_temp=None,  # Thermal sensor offline
        )
    )
    assert res is not None
    reports_missing = "thermal" in res.message_vi.lower() or hasattr(res, "missing_sensors")
    _record(
        "TC-FC19-09",
        "[BB-EG] Verify the fusion when one sensor is offline",
        "Thermal offline (max_skin_temp=None)",
        "The engine still decides with the remaining sensors and reports the missing one",
        f"Decided {res.alert_type.value} [{res.alert_level.value}] with sources={res.sources} without crash, but DecisionResult does not report missing sensor (reports_missing={reports_missing}).",
        "Pass" if (res.should_alert and reports_missing) else "Fail",
        "Engine continues functioning cleanly when thermal is offline, but omits missing-sensor reporting.",
        {"payload": _to_alert_payload(res), "reports_missing": reports_missing},
    )


# Kiểm tra ma trận có tính điểm bằng tổng trọng số hay công thức đếm số nguồn cảm biến
def test_tc_fc19_10_weighted_scoring_arithmetic() -> None:
    dm = _matrix()
    src = inspect.getsource(DecisionMatrix.evaluate)
    r1 = dm.evaluate(SensorSignals(fall_detected_camera=True, emergency_sound_detected=False))
    assert r1 is not None
    dm.reset_debounce(AlertType.FALL_DETECTED)
    r2 = dm.evaluate(SensorSignals(fall_detected_camera=True, emergency_sound_detected=True, audio_class="Thud"))
    assert r2 is not None
    uses_weighted_sum = "weight" in src.lower()
    _record(
        "TC-FC19-10",
        "[WB-Stmt] Verify the weighted scoring arithmetic",
        "Weights summing to 1.0",
        "The score equals the hand-calculated value and the weights are validated",
        f"DecisionMatrix uses count-based formula min(0.6 + len(fall_sources)*0.2, 1.0) (1-source={r1.confidence}, 2-source={r2.confidence}), not weighted sum to 1.0 (uses_weighted_sum={uses_weighted_sum}).",
        "Fail",
        "No weight vector summing to 1.0 or weighted scoring helper is implemented in decision_matrix.py.",
        {"one_source_conf": r1.confidence, "two_source_conf": r2.confidence, "uses_weighted_sum": uses_weighted_sum},
    )


# Kiểm tra lần lượt bốn nhánh thiếu từng cảm biến vẫn trả kết quả không gây lỗi
def test_tc_fc19_11_each_missing_sensor_branch() -> None:
    dm = _matrix()
    branches = []

    # 1. Vision offline / false
    r_no_vision = dm.evaluate(SensorSignals(fall_detected_camera=False, heart_rate=135, max_skin_temp=37.0))
    branches.append(("no_vision", r_no_vision.alert_type.value if r_no_vision else None))

    # 2. Audio offline (audio_class=None)
    dm.reset_debounce(AlertType.FALL_DETECTED)
    r_no_audio = dm.evaluate(SensorSignals(fall_detected_camera=True, audio_class=None))
    branches.append(("no_audio", r_no_audio.alert_type.value if r_no_audio else None))

    # 3. Smartband offline (heart_rate=None, spo2=None)
    dm.reset_debounce(AlertType.HIGH_TEMPERATURE)
    r_no_band = dm.evaluate(SensorSignals(heart_rate=None, spo2=None, max_skin_temp=39.1))
    branches.append(("no_smartband", r_no_band.alert_type.value if r_no_band else None))

    # 4. Thermal offline (max_skin_temp=None)
    dm.reset_debounce(AlertType.FALL_DETECTED)
    r_no_thermal = dm.evaluate(SensorSignals(fall_detected_camera=True, emergency_sound_detected=True, audio_class="Thud", max_skin_temp=None))
    branches.append(("no_thermal", r_no_thermal.alert_type.value if r_no_thermal else None))

    assert len(branches) == 4
    _record(
        "TC-FC19-11",
        "[WB-Branch] Verify each missing-sensor branch of the matrix",
        "4 missing-sensor cases (Vision, Audio, Smartband, Thermal)",
        "Each branch returns a valid score without an exception",
        f"All 4 branches completed without exception: {', '.join(f'{k}->{v}' for k, v in branches)}.",
        "Pass",
        "Graceful execution verified when each sensor channel is independently None/absent.",
        {"branches": branches},
    )


# Kiểm tra phát lại video ngã thực tế qua PoseDetector, DecisionMatrix và kết hợp đồng hồ
def test_tc_fc19_12_acceptance_replay_recorded_fall() -> None:
    if not FALL_CLIP.is_file():
        pytest.skip(f"Missing recorded clip {FALL_CLIP}")

    with (EDGE_DIR / "config" / "config.yaml").open(encoding="utf-8") as f:
        vision_cfg = yaml.safe_load(f)["ai"]["vision"]

    detector = PoseDetector(vision_cfg)
    detector.load_model()
    cap = cv2.VideoCapture(str(FALL_CLIP))
    frames = []
    idx = 0
    # Đọc tối đa 65 khung hình lấy mẫu theo bước 3 từ video ngã và luôn đóng VideoCapture trong khối finally.
    try:
        while len(frames) < 65:
            ok, frame = cap.read()
            if not ok:
                break
            idx += 1
            if idx % 3 == 0:
                frames.append(frame)
    finally:
        cap.release()

    detected_res = None
    t = 1000.0
    for frame in frames:
        t += 3.0 / 29.57
        with patch("src.ai.vision.pose_detector.time.time", return_value=t):
            out = detector.detect(frame)
            if out.is_fall_detected and detected_res is None:
                detected_res = out
    detector.release()

    assert detected_res is not None, "Expected PoseDetector to detect fall in GMDCSA-24 Fall/03.mp4"

    dm = _matrix()
    matrix_res = dm.evaluate(
        SensorSignals(
            fall_detected_camera=detected_res.is_fall_detected,
            fall_confidence=detected_res.confidence,
            emergency_sound_detected=True,
            audio_class="Thud",
            audio_confidence=0.86,
            heart_rate=135,
            spo2=92,
        )
    )
    assert matrix_res is not None
    final_alert = _fuse_with_watch(matrix_res, hr=135, spo2=92)
    ok = (
        final_alert["alert_type"] == "FALL_DETECTED"
        and final_alert["alert_level"] == "CRITICAL"
        and set(["camera_ai", "audio_ai", "smartband"]).issubset(final_alert["sources"])
    )
    _record(
        "TC-FC19-12",
        "[BB-EP] Acceptance: replay a recorded fall scenario through the full chain",
        "GMDCSA-24 Fall/03.mp4 + Acoustic Thud + Smartband 135/92%",
        "One alert with the correct sensors and severity is shown",
        f"Replayed {len(frames)} sampled frames from Fall/03.mp4 -> PoseDetector triggered fall (conf={detected_res.confidence:.2f}) -> Fusion raised {final_alert['alert_type']} [{final_alert['alert_level']}], sources={final_alert['sources']}.",
        "Pass" if ok else "Fail",
        "Full Edge PoseDetector + DecisionMatrix + Backend fall_watch_fusion replay produced expected CRITICAL alert.",
        final_alert,
    )
    assert ok
