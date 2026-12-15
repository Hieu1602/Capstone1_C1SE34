"""
train_fall_sequence.py
Huấn luyện mô hình chuỗi thời gian (1D-CNN + GRU) trên cửa sổ 24 frame keypoints (~1.6s @ 15fps)
từ GMDCSA-24 để phân biệt té ngã thật với nằm ngủ / tập thể dục / cúi người, rồi export sang ONNX.

Đầu ra:
- edge/src/ai/vision/models/fall_seq.onnx
- edge/src/ai/vision/models/fall_seq_meta.json
- data/processed/seq_features.npz (cache đặc trưng chuỗi để train lại nhanh)
"""

import argparse
from collections import defaultdict, deque
import csv
import json
import logging
import re
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import torch
import torch.nn as nn
from sklearn.model_selection import StratifiedGroupKFold
from torch.utils.data import DataLoader, TensorDataset

EDGE_ROOT = Path(__file__).resolve().parent.parent
if str(EDGE_ROOT) not in sys.path:
    sys.path.insert(0, str(EDGE_ROOT))
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from fall_dataset import get_fall_intervals_sec, list_videos  # noqa: E402
from src.ai.vision.kinematics import compute_seq_frame_features  # noqa: E402
from src.ai.vision.pose_detector import PoseDetector  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("SeqFallTrainer")

SEQ_LEN = 24
FEAT_DIM = 12


def extract_sequences(
    dataset_dirs: List[Path],
    target_fps: float = 15.0,
    stride: int = 2,
    pose_model: Optional[str] = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Quét video ở target_fps bằng YOLOv8-pose và cắt thành các cửa sổ (N, SEQ_LEN, FEAT_DIM)."""
    n_onnx = EDGE_ROOT / "src/ai/vision/models/yolov8n-pose.onnx"
    s_onnx = EDGE_ROOT / "src/ai/vision/models/yolov8s-pose.onnx"
    model_path = pose_model or str(n_onnx if n_onnx.exists() else s_onnx)
    detector = PoseDetector({
        "model_path": model_path,
        "fallback_model": model_path,
        "confidence_threshold": 0.25,
        "face_blurring": False,
    })
    detector.load_model()

    videos = [v for d in dataset_dirs if d.exists() for v in list_videos(d)]
    logger.info("Bắt đầu trích xuất chuỗi từ %d video (model: %s)...", len(videos), Path(model_path).name)

    x_seqs, y_seqs, groups, cats = [], [], [], []
    for idx, (vpath, vid_label, cat) in enumerate(videos, 1):
        cap = cv2.VideoCapture(str(vpath))
        if not cap.isOpened():
            continue
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        spans, src_fmt = get_fall_intervals_sec(vpath, fps) if vid_label == 1 else ([], "generic")
        max_t1 = max((t1 for _, t1 in spans), default=0.0)
        step = max(1, round(fps / target_fps))
        win: deque = deque(maxlen=SEQ_LEN)
        prev_state = None
        prev_t = 0.0
        f_idx = 0
        kept = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if f_idx % step == 0:
                t = f_idx / fps
                if vid_label == 1 and spans and src_fmt == "imvia" and t > max_t1 + 1.2:
                    break
                raw_out = detector._infer_onnx(detector._preprocess(frame))
                bboxes, kps_list, scores = detector._postprocess(raw_out, frame.shape)
                if bboxes and scores[0] >= detector.conf_threshold:
                    kps = [(kp.x, kp.y, kp.confidence) for kp in kps_list[0]]
                    if len(kps) >= 15:
                        vec, prev_state = compute_seq_frame_features(
                            kps, bboxes[0], frame.shape[0], prev_state, t - prev_t
                        )
                        prev_t = t
                        win.append(vec)
                        if len(win) == SEQ_LEN and (kept % stride == 0):
                            if vid_label == 0:
                                label = 0
                                sample_cat = cat
                            elif spans:
                                is_fall_span = any((t0 + 0.3) <= t <= (t1 + 1.0) for t0, t1 in spans)
                                if is_fall_span:
                                    label, sample_cat = 1, cat
                                elif any(t < t0 for t0, _ in spans):
                                    label, sample_cat = 0, "pre_fall"
                                else:
                                    kept += 1
                                    f_idx += 1
                                    continue
                            else:
                                label, sample_cat = 1, cat
                            x_seqs.append(np.stack(win))
                            y_seqs.append(label)
                            groups.append(str(vpath))
                            cats.append(sample_cat)
                        kept += 1
            f_idx += 1
        cap.release()
        if idx % 20 == 0 or idx == len(videos):
            logger.info("[%d/%d] Đã thu %d chuỗi mẫu.", idx, len(videos), len(x_seqs))

    return (
        np.asarray(x_seqs, dtype=np.float32),
        np.asarray(y_seqs, dtype=np.int64),
        np.asarray(groups),
        np.asarray(cats),
    )


class FallSeqNet(nn.Module):
    """Mạng nhẹ Conv1D + GRU cho chuỗi keypoints (nhanh trên cả CPU Edge & GPU)."""

    def __init__(self, in_dim: int = FEAT_DIM, hidden: int = 32):
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv1d(in_dim, hidden, kernel_size=3, padding=1),
            nn.ReLU(),
            nn.Dropout(0.15),
        )
        self.gru = nn.GRU(hidden, hidden, batch_first=True)
        self.head = nn.Linear(hidden, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B, T, C)
        z = self.conv(x.transpose(1, 2)).transpose(1, 2)
        out, _ = self.gru(z)
        return self.head(out[:, -1, :]).squeeze(-1)


def train_and_export(
    X: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    cats: np.ndarray,
    out_onnx: Path,
    out_meta: Path,
    epochs: int = 25,
) -> dict:
    """Huấn luyện theo StratifiedGroupKFold (không rò rỉ video) và xuất ONNX."""
    splitter = StratifiedGroupKFold(n_splits=5)
    train_idx, val_idx = next(splitter.split(X, y, groups=groups))

    mean = X[train_idx].mean(axis=(0, 1), keepdims=True)
    std = np.maximum(X[train_idx].std(axis=(0, 1), keepdims=True), 1e-4)
    X_tr = (X[train_idx] - mean) / std
    X_va = (X[val_idx] - mean) / std

    torch.set_num_threads(4)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = FallSeqNet().to(device)
    pos_weight = torch.tensor([max(1.0, (y[train_idx] == 0).sum() / max((y[train_idx] == 1).sum(), 1))], device=device)
    criterion = nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-3)

    tr_loader = DataLoader(TensorDataset(torch.from_numpy(X_tr), torch.from_numpy(y[train_idx].astype(np.float32))), batch_size=64, shuffle=True)
    best_f1, best_state = -1.0, None
    for ep in range(1, epochs + 1):
        model.train()
        for bx, by in tr_loader:
            bx, by = bx.to(device), by.to(device)
            opt.zero_grad()
            loss = criterion(model(bx), by)
            loss.backward()
            opt.step()

        model.eval()
        with torch.no_grad():
            probs = torch.sigmoid(model(torch.from_numpy(X_va).to(device))).cpu().numpy()
        preds = (probs >= 0.5).astype(int)
        yv = y[val_idx]
        tp = int(((preds == 1) & (yv == 1)).sum())
        fp = int(((preds == 1) & (yv == 0)).sum())
        fn = int(((preds == 0) & (yv == 1)).sum())
        f1 = (2 * tp) / max(2 * tp + fp + fn, 1)
        if f1 > best_f1:
            best_f1 = f1
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    model.load_state_dict(best_state)
    model.cpu().eval()

    # Đánh giá theo từng video trong tập validation
    with torch.no_grad():
        val_probs = torch.sigmoid(model(torch.from_numpy(X_va))).numpy()
    vid_probs = defaultdict(list)
    vid_label, vid_cat = {}, {}
    for g, p, lbl, c in zip(groups[val_idx], val_probs, y[val_idx], cats[val_idx]):
        if c == "pre_fall":
            continue
        vid_probs[g].append(float(p))
        vid_label[g] = int(lbl)
        vid_cat[g] = str(c)

    by_cat = defaultdict(lambda: {"videos": 0, "alerted": 0})
    for g, ps in vid_probs.items():
        c = by_cat[vid_cat[g]]
        c["videos"] += 1
        c["alerted"] += int(max(ps) >= 0.65)

    # Export ONNX kèm Sigmoid
    class ExportWrapper(nn.Module):
        def __init__(self, core):
            super().__init__()
            self.core = core
        def forward(self, x):
            return torch.sigmoid(self.core(x))

    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    dummy = torch.zeros(1, SEQ_LEN, FEAT_DIM, dtype=torch.float32)
    torch.onnx.export(
        ExportWrapper(model),
        dummy,
        str(out_onnx),
        input_names=["seq"],
        output_names=["prob"],
        dynamic_axes={"seq": {0: "batch"}, "prob": {0: "batch"}},
        opset_version=14,
        dynamo=False,
    )
    meta = {
        "seq_len": SEQ_LEN,
        "feat_dim": FEAT_DIM,
        "target_fps": 15.0,
        "threshold": 0.65,
        "mean": mean.squeeze().tolist(),
        "std": std.squeeze().tolist(),
        "val_window_f1": round(best_f1, 4),
        "val_video_summary": dict(by_cat),
    }
    out_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    logger.info("Đã lưu ONNX: %s | Val window F1=%.3f | Val videos=%s", out_onnx, best_f1, dict(by_cat))
    return meta


def main():
    parser = argparse.ArgumentParser(description="Train temporal GRU+CNN fall detector and export ONNX")
    parser.add_argument("--dataset-dir", nargs="+", default=["data/raw/GMDCSA-24", "data/raw/UBFC-ImViA-Fall-Detection", "data/raw/custom"])
    parser.add_argument("--cache", default="data/processed/seq_features.npz")
    parser.add_argument("--from-cache", action="store_true")
    parser.add_argument("--target-fps", type=float, default=15.0)
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--out-onnx", default="edge/src/ai/vision/models/fall_seq.onnx")
    parser.add_argument("--out-meta", default="edge/src/ai/vision/models/fall_seq_meta.json")
    args = parser.parse_args()

    root = Path("smart-elderly-care-ai") if Path("smart-elderly-care-ai").exists() else Path(".")
    cache_path = root / args.cache
    if args.from_cache and cache_path.is_file():
        d = np.load(cache_path, allow_pickle=True)
        X, y, groups, cats = d["X"], d["y"], d["groups"], d["cats"]
        logger.info("Nạp cache chuỗi: %s (%d mẫu)", cache_path, len(y))
    else:
        X, y, groups, cats = extract_sequences([root / d for d in args.dataset_dir], target_fps=args.target_fps)
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(cache_path, X=X, y=y, groups=groups, cats=cats)
        logger.info("Đã lưu cache chuỗi: %s (%d mẫu)", cache_path, len(y))

    train_and_export(X, y, groups, cats, root / args.out_onnx, root / args.out_meta, epochs=args.epochs)


if __name__ == "__main__":
    main()
