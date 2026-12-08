#!/usr/bin/env python3
"""
test_webcam_fall.py – Thử nhận diện té ngã bằng webcam (và micro nếu có) của laptop.

Dùng đúng PoseDetector / ngưỡng / Face Re-ID (SFace) / bộ lọc âm thanh như camera service,
nhưng CHẠY KHÔ: không gửi MQTT, không tạo sự cố, không gọi điện khẩn cấp.

Chạy (từ thư mục edge/):
    python scripts/test_webcam_fall.py              # webcam 0, có micro nếu cài sounddevice
    python scripts/test_webcam_fall.py --camera 1   # webcam khác
    python scripts/test_webcam_fall.py --no-audio
Phím: q / Esc để thoát.  Micro cần: pip install sounddevice
"""
import argparse
from collections import deque
import logging
import os
from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace

import cv2

EDGE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EDGE_DIR))

from src.ai.vision.pose_detector import PoseDetector  # noqa: E402
from src.ai.vision.utils import draw_pose, draw_text_vi  # noqa: E402
from src.services.tapo_camera import AUDIO_FALL_WINDOW_SEC, recent_audio_event  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
LOG = logging.getLogger("webcam-test")


def build_detector() -> PoseDetector:
    """Cấu hình giống CameraFallDetector.start() trong tapo_camera.py."""
    models = EDGE_DIR / "src" / "ai" / "vision" / "models"
    detector = PoseDetector({
        "model_path": str(models / "yolov8n-pose.rknn"),
        "fallback_model": str(models / "yolov8n-pose.onnx"),
        "confidence_threshold": float(os.getenv("POSE_CONF_THRESHOLD", "0.35")),
        "face_blurring": False,
        "fall_detection": {
            "horizontal_ratio_threshold": 0.5,
            "consecutive_frames": 3,
            "drop_velocity_threshold": float(os.getenv("FALL_DROP_VELOCITY", "0.55")),
            "fallen_angle_threshold": float(os.getenv("FALL_ANGLE_THRESHOLD", "55.0")),
            "aspect_ratio_threshold": float(os.getenv("FALL_ASPECT_RATIO", "1.25")),
            "min_fallen_duration": float(os.getenv("FALL_MIN_DURATION", "1.5")),
            "face_cache_file": os.getenv("FACE_CACHE_FILE") or str(EDGE_DIR / "config" / "enrolled_faces.json"),
        },
    })
    detector.load_model()
    return detector


def start_microphone(audio: SimpleNamespace) -> bool:
    """Thu micro 16 kHz, mỗi giây chạy SoundClassifier.classify_emergency như camera service."""
    # Bắt lỗi thiếu thư viện sounddevice hoặc hỏng micro để chuyển sang chế độ chỉ kiểm thử hình ảnh.
    try:
        import sounddevice as sd  # type: ignore
        from src.ai.audio.sound_classifier import SoundClassifier
        clf = SoundClassifier({"alert_confidence_threshold": float(os.getenv("YAMNET_CONFIDENCE_THRESHOLD", "0.25"))})
        clf.load_model()
    except Exception as e:
        LOG.warning("Không bật được micro (%s) -> chỉ test hình. Cài: pip install sounddevice", e)
        return False

    # Đọc âm thanh micro liên tục theo khối 1 giây, cập nhật biên độ đỉnh và phân loại sự cố khẩn cấp.
    def worker():
        with sd.InputStream(samplerate=16000, channels=1, dtype="float32", blocksize=16000) as stream:
            while not audio.stop:
                block, _ = stream.read(16000)
                wave = block[:, 0].copy()
                audio.peak = float(abs(wave).max())
                event = clf.classify_emergency(wave)
                if event is not None:
                    audio.recent_events.append(event)
                    LOG.warning("[ÂM THANH] %s %s (%.0f%%) peak=%.3f", event.category, event.class_name,
                                event.confidence * 100, audio.peak)

    threading.Thread(target=worker, daemon=True).start()
    LOG.info("Micro đang bật (ngưỡng âm lượng AUDIO_MIN_PEAK=%.3f).", clf.min_peak)
    return True


# Chạy thử nghiệm nhận diện té ngã bằng webcam và micro ở chế độ chạy khô.
def main() -> None:
    parser = argparse.ArgumentParser(description="Test nhận diện té ngã bằng webcam laptop (chạy khô, không gửi cảnh báo)")
    parser.add_argument("--camera", type=int, default=0, help="Chỉ số webcam (mặc định 0)")
    parser.add_argument("--no-audio", action="store_true", help="Không dùng micro")
    args = parser.parse_args()

    detector = build_detector()
    audio = SimpleNamespace(recent_events=deque(maxlen=20), peak=0.0, stop=False)
    has_audio = not args.no_audio and start_microphone(audio)

    cap = cv2.VideoCapture(args.camera, cv2.CAP_DSHOW) if os.name == "nt" else cv2.VideoCapture(args.camera)
    if not cap.isOpened():
        cap = cv2.VideoCapture(args.camera)
    if not cap.isOpened():
        LOG.error("Không mở được webcam %d. Thử --camera 1.", args.camera)
        return

    LOG.info("Đứng lùi ra xa để camera thấy toàn thân. Ngã/nằm xuống sàn >= %.1fs để kích hoạt. Nhấn q để thoát.",
             detector.tracker.kinematic_engine.min_fallen_duration)
    banner_until, banner, last_alert, falls = 0.0, "", 0.0, 0
    frames, started = 0, time.time()
    # Chạy vòng lặp đọc webcam nhận diện ngã và đảm bảo giải phóng camera, cửa sổ, detector khi thoát.
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                LOG.warning("Không đọc được khung hình từ webcam.")
                break
            frames += 1
            res = detector.detect(frame)
            now = time.time()

            if res.is_fall_detected and now - last_alert >= 10.0:  # cùng chống báo trùng 10s như camera
                last_alert, falls = now, falls + 1
                fallen = next((t for t in res.tracks or [] if getattr(t.posture_state, "value", "") == "FALLEN"), None)
                name = fallen.person_name if fallen and fallen.is_elderly else "Không nhận ra"
                snd = recent_audio_event(audio, now)
                sources = ["camera"] + (["audio_ai"] if snd else [])
                # Backend: có nguồn xác nhận (âm thanh) -> CRITICAL, độ tin cậy >= 95%.
                level, conf = ("CRITICAL", max(res.confidence, 0.95)) if snd else ("CRITICAL (chỉ camera)", res.confidence)
                banner = f"TÉ NGÃ #{falls}: {name} | {level} | {conf * 100:.0f}% | nguồn: {'+'.join(sources)}"
                if snd:
                    banner += f" | âm thanh: {snd.class_name} {snd.confidence * 100:.0f}%"
                banner_until = now + 6.0
                LOG.warning("[DRY-RUN] Sẽ gửi cảnh báo: %s", banner)

            vis = draw_pose(frame=frame, keypoints=res.keypoints, bboxes=res.bounding_boxes,
                            is_fall=res.is_fall_detected, tracks=res.tracks)
            states = {getattr(t.posture_state, "value", str(t.posture_state)) for t in (res.tracks or [])}
            state = "ĐÃ NGÃ" if "FALLEN" in states else ("Nghi ngờ... (đang xác nhận)" if "FALLING" in states else "Bình thường")
            fps = frames / max(now - started, 1e-6)
            draw_text_vi(vis, f"FPS {fps:.1f} | Người: {res.person_count} | Trạng thái: {state}", (15, 30), color=(0, 255, 255), font_size=20)
            if has_audio:
                recent = [e for e in audio.recent_events if now - e.timestamp <= AUDIO_FALL_WINDOW_SEC]
                last = f"{recent[-1].class_name} {recent[-1].confidence * 100:.0f}%" if recent else "không có"
                draw_text_vi(vis, f"Micro peak {audio.peak:.3f} | Âm thanh 10s gần nhất: {last}", (15, 58), color=(255, 255, 0), font_size=18)
            if now < banner_until:
                draw_text_vi(vis, banner, (15, vis.shape[0] - 40), color=(0, 0, 255), font_size=20)

            cv2.imshow("Test té ngã - webcam (DRY-RUN, không gửi cảnh báo)", vis)
            if cv2.waitKey(1) & 0xFF in (ord("q"), 27):
                break
    finally:
        audio.stop = True
        cap.release()
        cv2.destroyAllWindows()
        detector.release()
        LOG.info("Kết thúc: %d lần té ngã được xác nhận.", falls)


if __name__ == "__main__":
    main()
