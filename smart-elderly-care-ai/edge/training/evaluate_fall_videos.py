"""
TỔNG QUAN FILE:
Script đánh giá toàn bộ pipeline YOLOv8-Pose + ByteTrack + luật động học/ML trên từng thư mục video GMDCSA-24 và dữ liệu tự quay, xuất thống kê recall và false_alarm_rate.

evaluate_fall_videos.py
Chạy toàn bộ pipeline YOLOv8-Pose + ByteTrack + luật té ngã trên từng video
và báo cáo theo loại hoạt động:
- fall: tỉ lệ phát hiện (recall) - video có ít nhất 1 cảnh báo ngã
- các loại còn lại (adl, sleeping, bending, sitting, ...): tỉ lệ báo nhầm

Ví dụ (chạy từ thư mục gốc repo hoặc smart-elderly-care-ai/):
    python edge/training/evaluate_fall_videos.py --dataset-dir data/raw/custom data/raw/GMDCSA-24
    python edge/training/evaluate_fall_videos.py --rule-only      # tắt model ML, chỉ đánh giá luật
"""

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import logging
import os
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Optional

for _stream in (sys.stdout, sys.stderr):
    _reconfigure = getattr(_stream, "reconfigure", None)
    if callable(_reconfigure):
        _reconfigure(encoding="utf-8")

import cv2

EDGE_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(EDGE_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    from edge.training.fall_dataset import list_videos  # noqa: E402
except ImportError:
    from fall_dataset import list_videos  # type: ignore[import-not-found]  # noqa: E402
from src.ai.vision.pose_detector import PoseDetector  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("FallEval")


def build_config(rule_only: bool) -> dict:
    """Giống cấu hình camera service (tapo_camera.py) để kết quả phản ánh lúc triển khai."""
    fall_cfg: dict[str, Any] = {
        "horizontal_ratio_threshold": 0.5,
        "consecutive_frames": 3,
        "drop_velocity_threshold": float(os.getenv("FALL_DROP_VELOCITY", "0.55")),
        "fallen_angle_threshold": float(os.getenv("FALL_ANGLE_THRESHOLD", "55.0")),
        "aspect_ratio_threshold": float(os.getenv("FALL_ASPECT_RATIO", "1.25")),
        "min_fallen_duration": float(os.getenv("FALL_MIN_DURATION", "1.5")),
        "max_fallen_wait_sec": float(os.getenv("FALL_MAX_WAIT_SEC", "2.2")),
    }
    if rule_only:
        fall_cfg["classifier_model"] = ""
        fall_cfg["seq_classifier_model"] = ""
    return {
        "model_path": str(EDGE_ROOT / "src/ai/vision/models/yolov8n-pose.rknn"),
        "fallback_model": str(EDGE_ROOT / "src/ai/vision/models/yolov8n-pose.onnx"),
        "confidence_threshold": float(os.getenv("POSE_CONF_THRESHOLD", "0.35")),
        "face_blurring": False,
        "fall_detection": fall_cfg,
    }


# Khởi tạo PoseDetector dùng model sẵn có để đánh giá phát hiện ngã trên video.
def evaluate_video(video: Path, cfg: dict, model, backend, target_fps: float = 0.0) -> dict:
    # Detector mới cho mỗi video để tracker/trạng thái không dính từ video trước; dùng lại model đã load.
    detector = PoseDetector(cfg)
    detector.model, detector.backend = model, backend
    setattr(detector.tracker.face_manager, "identify_face", lambda crop: (None, None, 0.0))  # không cần Face Re-ID khi đánh giá

    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        return {"error": "không mở được video"}
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    step = max(1, round(fps / target_fps)) if target_fps > 0 else 1
    frame_idx, processed, alerts = 0, 0, []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame_idx % step == 0:
            t = frame_idx / fps
            if detector.detect(frame, now=t).is_fall_detected:
                alerts.append(round(t, 2))
            processed += 1
        frame_idx += 1
    cap.release()
    return {"frames": processed, "fall_alert": bool(alerts), "alert_times_sec": alerts}


# Tổng hợp kết quả đánh giá theo danh mục để tính recall hoặc false_alarm_rate.
def summarize(results: list) -> dict:
    by_cat: dict[str, dict[str, Any]] = defaultdict(lambda: {"videos": 0, "alerted": 0})
    for r in results:
        if "error" in r:
            continue
        c = by_cat[r["category"]]
        c["videos"] += 1
        c["alerted"] += int(r["fall_alert"])
    for cat, c in by_cat.items():
        key = "recall" if cat == "fall" else "false_alarm_rate"
        c[key] = round(c["alerted"] / c["videos"], 3)
    return dict(sorted(by_cat.items()))


_WORKER_MODEL = None
_WORKER_BACKEND = None
_WORKER_CFG: Optional[dict] = None


def _init_eval_worker(cfg: dict) -> None:
    global _WORKER_MODEL, _WORKER_BACKEND, _WORKER_CFG
    _WORKER_CFG = cfg
    loader = PoseDetector(cfg)
    loader.load_model()
    _WORKER_MODEL, _WORKER_BACKEND = loader.model, loader.backend


def _eval_worker_task(item: tuple[str, int, str, float]) -> dict:
    video_str, label, category, target_fps = item
    assert _WORKER_CFG is not None
    r = {"video": video_str, "label": label, "category": category}
    r.update(evaluate_video(Path(video_str), _WORKER_CFG, _WORKER_MODEL, _WORKER_BACKEND, target_fps=target_fps))
    return r


# Phân tích tham số CLI để chạy đánh giá phát hiện té ngã trên tập video.
def main():
    parser = argparse.ArgumentParser(description="Đánh giá phát hiện té ngã trên thư mục video")
    parser.add_argument("--dataset-dir", nargs="+", default=["data/raw/custom", "data/raw/GMDCSA-24", "data/raw/UBFC-ImViA-Fall-Detection"])
    parser.add_argument("--output", default="data/processed/eval_report.json")
    parser.add_argument("--rule-only", action="store_true", help="Tắt model ML, chỉ đánh giá luật động học")
    parser.add_argument("--target-fps", type=float, default=0.0, help="Lấy mẫu về N fps (vd 15) để đánh giá nhanh hơn")
    parser.add_argument("--workers", type=int, default=1, help="Số tiến trình đánh giá song song")
    args = parser.parse_args()

    project_root = Path("smart-elderly-care-ai") if Path("smart-elderly-care-ai").exists() else Path(".")
    videos = []
    for d in args.dataset_dir:
        root = project_root / d
        if root.exists():
            videos += list_videos(root)
        else:
            logger.warning("Bỏ qua thư mục không tồn tại: %s", root)
    if not videos:
        logger.error("Không tìm thấy video nào.")
        sys.exit(1)

    cfg = build_config(args.rule_only)
    results = []
    if args.workers > 1:
        tasks = [(str(v), lbl, cat, args.target_fps) for v, lbl, cat in videos]
        with ProcessPoolExecutor(max_workers=args.workers, initializer=_init_eval_worker, initargs=(cfg,)) as pool:
            futs = [pool.submit(_eval_worker_task, t) for t in tasks]
            for i, fut in enumerate(as_completed(futs), 1):
                r = fut.result()
                results.append(r)
                logger.info("[%d/%d] %-10s %s -> %s", i, len(videos), r["category"], Path(r["video"]).name,
                            r.get("error") or ("BÁO NGÃ" if r["fall_alert"] else "không báo"))
    else:
        loader = PoseDetector(cfg)
        loader.load_model()
        for i, (video, label, category) in enumerate(videos, 1):
            r = {"video": str(video), "label": label, "category": category}
            r.update(evaluate_video(video, cfg, loader.model, loader.backend, target_fps=args.target_fps))
            results.append(r)
            logger.info("[%d/%d] %-10s %s -> %s", i, len(videos), category, video.name,
                        r.get("error") or ("BÁO NGÃ" if r["fall_alert"] else "không báo"))

    summary = summarize(results)
    out = project_root / args.output
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"rule_only": args.rule_only, "summary": summary, "videos": results},
                              ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n" + "=" * 60)
    print(f"{'Loại':<14}{'Video':>7}{'Báo ngã':>9}   Chỉ số")
    print("-" * 60)
    for cat, c in summary.items():
        metric = f"recall {c['recall']:.1%}" if cat == "fall" else f"báo nhầm {c['false_alarm_rate']:.1%}"
        print(f"{cat:<14}{c['videos']:>7}{c['alerted']:>9}   {metric}")
    print("=" * 60)
    print(f"Chi tiết từng video: {out}\n")


if __name__ == "__main__":
    main()
