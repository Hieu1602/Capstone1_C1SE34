"""
extract_vision_features.py
Trích xuất song song (multi-process) đặc trưng khung hình (8 chiều cho `train_fall_detector.py`)
và chuỗi thời gian 24 frame (12 chiều cho `train_fall_sequence.py`) trong 1 lượt quét duy nhất
trên toàn bộ video GMDCSA-24, UBFC-ImViA và custom.
"""

from __future__ import annotations

import argparse
from collections import deque
from concurrent.futures import ProcessPoolExecutor, as_completed
import logging
import os
from pathlib import Path
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

EDGE_ROOT = Path(__file__).resolve().parent.parent
if str(EDGE_ROOT) not in sys.path:
    sys.path.insert(0, str(EDGE_ROOT))
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from fall_dataset import get_fall_intervals_sec, list_videos  # noqa: E402
from src.ai.vision.kinematics import compute_seq_frame_features  # noqa: E402
from src.ai.vision.pose_detector import PoseDetector  # noqa: E402
from train_fall_detector import compute_kinematic_features  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("VisionExtractor")

SEQ_LEN = 24
_WORKER_DETECTOR: Optional[PoseDetector] = None


def _init_worker(pose_model_path: str, threads_per_worker: int) -> None:
    global _WORKER_DETECTOR
    os.environ["AI_NUM_THREADS"] = str(threads_per_worker)
    det = PoseDetector({
        "model_path": pose_model_path,
        "fallback_model": pose_model_path,
        "confidence_threshold": 0.25,
        "face_blurring": False,
    })
    det.load_model()
    _WORKER_DETECTOR = det


def _process_video(task: Tuple[str, int, str, float, int]) -> Dict[str, Any]:
    vpath_str, vid_label, category, target_fps, seq_stride = task
    vpath = Path(vpath_str)
    det = _WORKER_DETECTOR
    assert det is not None

    cap = cv2.VideoCapture(vpath_str)
    if not cap.isOpened():
        return {"video": vpath_str, "error": "cannot_open"}

    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    spans, src_fmt = get_fall_intervals_sec(vpath, fps) if vid_label == 1 else ([], "generic")
    first_t0 = min((t0 for t0, _ in spans), default=0.0)
    last_t1 = max((t1 for _, t1 in spans), default=0.0)
    step = max(1, round(fps / target_fps))
    eff_fps = fps / step

    frame_x: List[np.ndarray] = []
    frame_y: List[int] = []
    frame_cats: List[str] = []

    seq_x: List[np.ndarray] = []
    seq_y: List[int] = []
    seq_cats: List[str] = []

    win: deque = deque(maxlen=SEQ_LEN)
    prev_hip_y: Optional[float] = None
    prev_seq_state: Optional[dict] = None
    prev_t = 0.0
    f_idx = 0
    kept = 0

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if f_idx % step == 0:
            t = f_idx / fps
            if vid_label == 1 and spans and src_fmt == "imvia" and t > last_t1 + 2.0:
                break

            raw_out = det._infer_onnx(det._preprocess(frame))
            bboxes, kps_list, scores = det._postprocess(raw_out, frame.shape)
            if not bboxes or scores[0] < 0.25:
                prev_hip_y = None
                f_idx += 1
                continue

            bbox = bboxes[0]
            kps = [(kp.x, kp.y, kp.confidence) for kp in kps_list[0]]

            # 1) Đặc trưng 8 chiều cho fall_classifier.pkl (ngưỡng pose >= 0.45 như script gốc)
            if scores[0] >= 0.45:
                feat8, hip_y = compute_kinematic_features(kps, bbox, prev_hip_y, eff_fps)
                prev_hip_y = hip_y
                if feat8 is not None:
                    if vid_label == 1 and spans and t < first_t0:
                        f_lbl, f_cat = 0, "pre_fall"
                    else:
                        f_lbl, f_cat = vid_label, category
                    frame_x.append(feat8)
                    frame_y.append(f_lbl)
                    frame_cats.append(f_cat)
            else:
                prev_hip_y = None

            # 2) Đặc trưng chuỗi 24x12 cho fall_seq.onnx
            if len(kps) >= 15 and not (vid_label == 1 and spans and src_fmt == "imvia" and t > last_t1 + 1.2):
                vec12, prev_seq_state = compute_seq_frame_features(
                    kps, bbox, frame.shape[0], prev_seq_state, t - prev_t
                )
                prev_t = t
                win.append(vec12)
                if len(win) == SEQ_LEN and (kept % seq_stride == 0):
                    if vid_label == 0:
                        s_lbl, s_cat = 0, category
                    elif spans:
                        if any((t0 + 0.3) <= t <= (t1 + 1.0) for t0, t1 in spans):
                            s_lbl, s_cat = 1, category
                        elif t < first_t0:
                            s_lbl, s_cat = 0, "pre_fall"
                        else:
                            s_lbl = -1
                            s_cat = ""
                    else:
                        s_lbl, s_cat = 1, category

                    if s_lbl >= 0:
                        seq_x.append(np.stack(win))
                        seq_y.append(s_lbl)
                        seq_cats.append(s_cat)
                kept += 1
        f_idx += 1

    cap.release()
    return {
        "video": vpath_str,
        "category": category,
        "frame_x": frame_x,
        "frame_y": frame_y,
        "frame_cats": frame_cats,
        "seq_x": seq_x,
        "seq_y": seq_y,
        "seq_cats": seq_cats,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Trích xuất song song cả feature khung hình và chuỗi cho Vision AI")
    parser.add_argument("--dataset-dir", nargs="+", default=["data/raw/GMDCSA-24", "data/raw/UBFC-ImViA-Fall-Detection", "data/raw/custom"])
    parser.add_argument("--pose-model", default="edge/src/ai/vision/models/yolov8n-pose.onnx")
    parser.add_argument("--target-fps", type=float, default=15.0)
    parser.add_argument("--seq-stride", type=int, default=2)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--threads-per-worker", type=int, default=2)
    args = parser.parse_args()

    root = Path("smart-elderly-care-ai") if Path("smart-elderly-care-ai").exists() else Path(".")
    videos = []
    for d in args.dataset_dir:
        p = root / d
        if p.exists():
            videos.extend(list_videos(p))

    pose_model = str(root / args.pose_model)
    logger.info("Bắt đầu trích xuất song song %d video (%d workers, model %s)...", len(videos), args.workers, Path(pose_model).name)
    t0 = time.time()

    fx, fy, fg, fc = [], [], [], []
    sx, sy, sg, sc = [], [], [], []
    tasks = [(str(vp), lbl, cat, args.target_fps, args.seq_stride) for vp, lbl, cat in videos]

    done = 0
    with ProcessPoolExecutor(
        max_workers=args.workers,
        initializer=_init_worker,
        initargs=(pose_model, args.threads_per_worker),
    ) as pool:
        futures = [pool.submit(_process_video, t) for t in tasks]
        for fut in as_completed(futures):
            res = fut.result()
            done += 1
            if "error" in res:
                logger.warning("Bỏ qua %s: %s", res["video"], res["error"])
                continue
            v = res["video"]
            for arr, lbl, cat in zip(res["frame_x"], res["frame_y"], res["frame_cats"]):
                fx.append(arr)
                fy.append(lbl)
                fg.append(v)
                fc.append(cat)
            for arr, lbl, cat in zip(res["seq_x"], res["seq_y"], res["seq_cats"]):
                sx.append(arr)
                sy.append(lbl)
                sg.append(v)
                sc.append(cat)
            if done % 30 == 0 or done == len(tasks):
                logger.info("[%d/%d] Đã thu %d mẫu khung hình | %d chuỗi thời gian (%.1fs)",
                            done, len(tasks), len(fy), len(sy), time.time() - t0)

    out_frame = root / "data/processed/features_cache.npz"
    out_frame.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out_frame,
        X=np.asarray(fx, dtype=np.float32),
        y=np.asarray(fy, dtype=np.int64),
        groups=np.asarray(fg),
        categories=np.asarray(fc),
    )
    out_seq = root / "data/processed/seq_features.npz"
    np.savez_compressed(
        out_seq,
        X=np.asarray(sx, dtype=np.float32),
        y=np.asarray(sy, dtype=np.int64),
        groups=np.asarray(sg),
        cats=np.asarray(sc),
    )
    logger.info("Hoàn tất trong %.1fs! Đã lưu %s (%d mẫu) và %s (%d chuỗi).",
                time.time() - t0, out_frame, len(fy), out_seq, len(sy))


if __name__ == "__main__":
    main()
