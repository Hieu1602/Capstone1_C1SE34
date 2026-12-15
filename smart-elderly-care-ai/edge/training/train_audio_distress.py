"""
train_audio_distress.py
Huấn luyện bộ phân loại âm thanh khẩn cấp (`audio_distress.onnx`) trên embedding 1024-D của YAMNet
từ hai bộ dữ liệu thực tế:
1. `data/raw/Nonverbal-Vocalization-Dataset/` (727 file .wav, 16 lớp: screaming/moaning/crying vs coughing/sighing/yawning/laughing/...)
2. `data/raw/fpt-open-speech-dataset-fosd-vietnamese/` (giọng nói tiếng Việt thường + transcriptAll.txt làm hard negative)

Đồng thời đánh giá tỷ lệ báo giả của `VietnameseKeywordSpotter` (Zipformer) trên giọng nói tiếng Việt FOSD.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import logging
from math import gcd
from pathlib import Path
import random
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import av
import numpy as np
import onnxruntime as ort
from scipy.io import wavfile
from scipy.signal import resample_poly
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import StratifiedGroupKFold
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset

EDGE_ROOT = Path(__file__).resolve().parent.parent
if str(EDGE_ROOT) not in sys.path:
    sys.path.insert(0, str(EDGE_ROOT))

from src.ai.audio.keyword_spotter import (  # noqa: E402
    DEFAULT_VI_KEYWORDS,
    VietnameseKeywordSpotter,
    normalize_audio_gain,
    normalize_vi_text,
)
from src.ai.audio.sound_classifier import CLASS_THRESHOLDS, DISTRESS_CLASSES, SoundClassifier  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("AudioTrainer")

TARGET_SR = 16000
CHUNK_LEN = 16000
HOP_LEN = 8000
EMB_DIM = 2048  # [mean(1024), max(1024)]
DISTRESS_DIR_NAMES = frozenset({"screaming", "moaning", "crying"})


def load_wav_16k(path: Path) -> np.ndarray:
    sr, data = wavfile.read(str(path))
    if data.dtype == np.int16:
        audio = data.astype(np.float32) / 32768.0
    elif data.dtype == np.int32:
        audio = data.astype(np.float32) / 2147483648.0
    elif data.dtype == np.uint8:
        audio = (data.astype(np.float32) - 128.0) / 128.0
    else:
        audio = data.astype(np.float32)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != TARGET_SR and audio.size > 0:
        g = gcd(sr, TARGET_SR)
        audio = resample_poly(audio, TARGET_SR // g, sr // g).astype(np.float32)
    return np.clip(audio, -1.0, 1.0)


def load_mp3_16k(path: Path) -> np.ndarray:
    chunks: List[np.ndarray] = []
    with av.open(str(path)) as container:
        resampler = av.AudioResampler(format="flt", layout="mono", rate=TARGET_SR)
        for frame in container.decode(audio=0):
            for rf in resampler.resample(frame):
                chunks.append(rf.to_ndarray().reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.clip(np.concatenate(chunks).astype(np.float32, copy=False), -1.0, 1.0)


def chunk_audio(audio: np.ndarray) -> List[np.ndarray]:
    if audio.size == 0:
        return []
    chunks = []
    for start in range(0, len(audio), HOP_LEN):
        c = audio[start : start + CHUNK_LEN]
        if c.size < CHUNK_LEN:
            c = np.pad(c, (0, CHUNK_LEN - c.size))
        if float(np.max(np.abs(c))) >= 0.008:
            chunks.append(c)
        if start + CHUNK_LEN >= len(audio):
            break
    return chunks


def collect_audio_items(
    nonverbal_dir: Path,
    fosd_dir: Path,
    max_speech: int,
    seed: int = 42,
) -> List[Tuple[Path, int, str, str]]:
    """Trả về [(path, label, category, transcript)]."""
    items: List[Tuple[Path, int, str, str]] = []

    ds_dir = nonverbal_dir / "dataset" if (nonverbal_dir / "dataset").is_dir() else nonverbal_dir
    if ds_dir.is_dir():
        for cls_dir in sorted(ds_dir.iterdir()):
            if not cls_dir.is_dir():
                continue
            cname = cls_dir.name.lower()
            lbl = 1 if cname in DISTRESS_DIR_NAMES else 0
            for wav in sorted(cls_dir.glob("*.wav")):
                items.append((wav, lbl, cname, ""))

    transcript_file = fosd_dir / "transcriptAll.txt"
    mp3_dir = fosd_dir / "mp3"
    if transcript_file.is_file() and mp3_dir.is_dir() and max_speech > 0:
        kw_norms = [normalize_vi_text(k) for k in DEFAULT_VI_KEYWORDS]
        speech_candidates: List[Tuple[Path, str]] = []
        seen_names = set()
        for line in transcript_file.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.split("|")
            if len(parts) < 2:
                continue
            fname = parts[0].strip()
            text = parts[1].strip()
            if not fname or fname in seen_names:
                continue
            seen_names.add(fname)
            norm = normalize_vi_text(text)
            if any(f" {kw} " in f" {norm} " for kw in kw_norms):
                continue
            p = mp3_dir / fname
            if p.is_file():
                speech_candidates.append((p, text))

        rng = random.Random(seed)
        if len(speech_candidates) > max_speech:
            speech_candidates = rng.sample(speech_candidates, max_speech)
        for p, text in sorted(speech_candidates, key=lambda x: x[0].name):
            items.append((p, 0, "fosd_normal_speech", text))

    return items


def extract_audio_features(
    items: List[Tuple[Path, int, str, str]],
    yamnet_onnx: Path,
    class_map_csv: Path,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Trích xuất embedding 2048-D từ `yamnet.onnx` và ghi lại dự đoán baseline của rule YAMNet."""
    sess_opts = ort.SessionOptions()
    sess_opts.intra_op_num_threads = 4
    sess = ort.InferenceSession(str(yamnet_onnx), sess_options=sess_opts, providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name

    clf_helper = SoundClassifier({"model_path": str(yamnet_onnx)})
    class_names = clf_helper._load_class_names()

    x_list, y_list, groups, cats, base_preds = [], [], [], [], []
    t0 = time.time()

    for idx, (path, lbl, cat, _) in enumerate(items, 1):
        try:
            audio = load_wav_16k(path) if path.suffix.lower() == ".wav" else load_mp3_16k(path)
        except Exception as exc:
            logger.warning("Bỏ qua %s: %s", path.name, exc)
            continue

        chunks = chunk_audio(audio)
        for c in chunks:
            norm_wave = normalize_audio_gain(c)
            outputs = sess.run(None, {input_name: norm_wave})
            scores = outputs[0]      # (T, 521)
            embeddings = outputs[1]  # (T, 1024)
            feat = np.concatenate([embeddings.mean(axis=0), embeddings.max(axis=0)], axis=0).astype(np.float32)

            peak_scores = scores.max(axis=0)
            top_idx = int(np.argmax(peak_scores))
            top_name = class_names[top_idx] if top_idx < len(class_names) else ""
            top_score = float(peak_scores[top_idx])
            base_hit = int(
                top_name in DISTRESS_CLASSES
                and top_score >= max(0.25, CLASS_THRESHOLDS.get(top_name, 0.0))
            )

            x_list.append(feat)
            y_list.append(lbl)
            groups.append(str(path))
            cats.append(cat)
            base_preds.append(base_hit)

        if idx % 200 == 0 or idx == len(items):
            logger.info("[%d/%d] Đã trích xuất %d chunk audio (%.1fs)", idx, len(items), len(y_list), time.time() - t0)

    return (
        np.asarray(x_list, dtype=np.float32),
        np.asarray(y_list, dtype=np.int64),
        np.asarray(groups),
        np.asarray(cats),
        np.asarray(base_preds, dtype=np.int64),
    )


class AudioDistressNet(nn.Module):
    """Mạng nhẹ phân loại 3 nhóm (speech / nonverbal khác / distress) từ embedding 2048-D của YAMNet."""

    def __init__(self, in_dim: int = EMB_DIM):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 128),
            nn.LayerNorm(128),
            nn.ReLU(),
            nn.Dropout(0.45),
            nn.Linear(128, 32),
            nn.ReLU(),
            nn.Dropout(0.30),
            nn.Linear(32, 3),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


def train_and_export(
    X: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    cats: np.ndarray,
    base_preds: np.ndarray,
    out_onnx: Path,
    out_meta: Path,
    out_metrics: Path,
    epochs: int = 35,
) -> Dict[str, Any]:
    splitter = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=42)
    train_idx, val_idx = next(splitter.split(X, y, groups=groups))

    mean = X[train_idx].mean(axis=0, keepdims=True)
    std = np.maximum(X[train_idx].std(axis=0, keepdims=True), 1e-4)
    X_tr = (X[train_idx] - mean) / std
    X_va = (X[val_idx] - mean) / std

    torch.manual_seed(42)
    torch.set_num_threads(4)
    model = AudioDistressNet(X.shape[1])

    # Nhãn 3 lớp để tách ranh giới rõ giữa speech (0), nonverbal bình thường (1: ngáp/thở dài/ho/cười), và distress (2)
    y3 = np.where(y == 1, 2, np.where(cats == "fosd_normal_speech", 0, 1)).astype(np.int64)
    counts3 = np.bincount(y3[train_idx], minlength=3).astype(np.float32)
    raw_w = counts3.sum() / np.maximum(counts3, 1.0)
    # Chuẩn hóa trọng số nhẹ, không đẩy quá mức vào distress để hạn chế báo nhầm yawning/sighing
    cls_weights = torch.tensor(np.sqrt(raw_w) / np.sqrt(raw_w).mean(), dtype=torch.float32)
    criterion = nn.CrossEntropyLoss(weight=cls_weights)
    opt = torch.optim.AdamW(model.parameters(), lr=8e-4, weight_decay=3e-2)

    loader = DataLoader(
        TensorDataset(torch.from_numpy(X_tr), torch.from_numpy(y3[train_idx])),
        batch_size=64,
        shuffle=True,
    )

    best_f1, best_state = -1.0, None
    for _ep in range(1, epochs + 1):
        model.train()
        for bx, by in loader:
            opt.zero_grad()
            loss = criterion(model(bx), by)
            loss.backward()
            opt.step()

        model.eval()
        with torch.no_grad():
            probs = torch.softmax(model(torch.from_numpy(X_va)), dim=-1)[:, 2].numpy()
        preds = (probs >= 0.5).astype(int)
        f1 = f1_score(y[val_idx], preds, zero_division=0)
        if f1 > best_f1:
            best_f1 = f1
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    assert best_state is not None
    model.load_state_dict(best_state)
    model.eval()

    with torch.no_grad():
        val_probs = torch.softmax(model(torch.from_numpy(X_va)), dim=-1)[:, 2].numpy()

    # Tổng hợp theo từng file âm thanh (clip-level) để đo chính xác hiệu quả thực tế
    clip_probs: Dict[str, List[float]] = defaultdict(list)
    clip_base: Dict[str, int] = defaultdict(int)
    clip_lbl: Dict[str, int] = {}
    clip_cat: Dict[str, str] = {}
    for g, p, bp, lbl, c in zip(groups[val_idx], val_probs, base_preds[val_idx], y[val_idx], cats[val_idx]):
        clip_probs[str(g)].append(float(p))
        clip_base[str(g)] = max(clip_base[str(g)], int(bp))
        clip_lbl[str(g)] = int(lbl)
        clip_cat[str(g)] = str(c)

    # Chọn ngưỡng tốt nhất trên validation clip-level trong [0.45 .. 0.90]
    y_clip = np.array([clip_lbl[g] for g in clip_probs])
    max_probs = np.array([max(ps) for ps in clip_probs.values()])
    best_thresh = 0.65
    best_clip_f1 = -1.0
    for th in (0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90):
        pred_c = (max_probs >= th).astype(int)
        cf1 = f1_score(y_clip, pred_c, zero_division=0)
        if cf1 > best_clip_f1:
            best_clip_f1 = cf1
            best_thresh = th

    y_clip_pred = (max_probs >= best_thresh).astype(int)
    y_clip_base = np.array([clip_base[g] for g in clip_probs])

    per_cat: Dict[str, Dict[str, Any]] = {}
    clip_keys = list(clip_probs.keys())
    for cat in sorted(set(clip_cat.values())):
        idxs = [i for i, g in enumerate(clip_keys) if clip_cat[g] == cat]
        sub_y = y_clip[idxs]
        sub_p = y_clip_pred[idxs]
        sub_b = y_clip_base[idxs]
        is_pos = int(sub_y[0]) == 1
        per_cat[cat] = {
            "clips": len(idxs),
            "expected": "DISTRESS" if is_pos else "NON_DISTRESS",
            "ml_alerted": int(sub_p.sum()),
            "baseline_yamnet_alerted": int(sub_b.sum()),
            "ml_rate": round(float(sub_p.mean()), 4),
            "baseline_rate": round(float(sub_b.mean()), 4),
        }

    # Export ONNX kèm chuẩn hóa (x - mean) / std và Sigmoid
    class ExportWrapper(nn.Module):
        def __init__(self, core: nn.Module, m: np.ndarray, s: np.ndarray):
            super().__init__()
            self.core = core
            self.register_buffer("mean", torch.from_numpy(m.astype(np.float32)))
            self.register_buffer("std", torch.from_numpy(s.astype(np.float32)))

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            z = (x - self.mean) / self.std
            return torch.softmax(self.core(z), dim=-1)[:, 2]

    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    dummy = torch.zeros(1, X.shape[1], dtype=torch.float32)
    torch.onnx.export(
        ExportWrapper(model, mean, std),
        dummy,
        str(out_onnx),
        input_names=["embedding"],
        output_names=["prob"],
        dynamic_axes={"embedding": {0: "batch"}, "prob": {0: "batch"}},
        opset_version=14,
        dynamo=False,
    )

    metrics = {
        "total_clips": len(set(groups)),
        "total_chunks": int(len(y)),
        "train_clips": len(set(groups[train_idx])),
        "val_clips": len(clip_keys),
        "threshold": best_thresh,
        "clip_level_ml": {
            "accuracy": round(float(accuracy_score(y_clip, y_clip_pred)) * 100, 2),
            "precision": round(float(precision_score(y_clip, y_clip_pred, zero_division=0)) * 100, 2),
            "recall": round(float(recall_score(y_clip, y_clip_pred, zero_division=0)) * 100, 2),
            "f1_score": round(float(f1_score(y_clip, y_clip_pred, zero_division=0)) * 100, 2),
            "confusion_matrix": confusion_matrix(y_clip, y_clip_pred).tolist(),
        },
        "clip_level_baseline_yamnet": {
            "accuracy": round(float(accuracy_score(y_clip, y_clip_base)) * 100, 2),
            "precision": round(float(precision_score(y_clip, y_clip_base, zero_division=0)) * 100, 2),
            "recall": round(float(recall_score(y_clip, y_clip_base, zero_division=0)) * 100, 2),
            "f1_score": round(float(f1_score(y_clip, y_clip_base, zero_division=0)) * 100, 2),
            "confusion_matrix": confusion_matrix(y_clip, y_clip_base).tolist(),
        },
        "per_category_val": per_cat,
    }

    meta = {
        "input_dim": int(X.shape[1]),
        "threshold": best_thresh,
        "veto_threshold": 0.25,
        "confirm_threshold": min(0.80, max(0.70, best_thresh)),
        "distress_classes": sorted(DISTRESS_DIR_NAMES),
        "clip_level_ml": metrics["clip_level_ml"],
    }
    out_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    out_metrics.parent.mkdir(parents=True, exist_ok=True)
    out_metrics.write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    logger.info("Đã lưu Audio ONNX: %s | Val Clip ML F1=%.2f%% vs Baseline YAMNet F1=%.2f%%",
                out_onnx, metrics["clip_level_ml"]["f1_score"], metrics["clip_level_baseline_yamnet"]["f1_score"])
    return metrics


def eval_zipformer_on_fosd(
    fosd_items: List[Tuple[Path, int, str, str]],
    out_path: Path,
    limit: int = 300,
) -> Dict[str, Any]:
    """Đánh giá tỷ lệ kích hoạt nhầm của Zipformer KeywordSpotter trên hội thoại tiếng Việt thật FOSD."""
    spotter = VietnameseKeywordSpotter({})
    if not spotter.load_model():
        return {"zipformer_ready": False}

    sample = [it for it in fosd_items if it[2] == "fosd_normal_speech"][:limit]
    false_hits = []
    latencies_ms = []
    for path, _, _, text in sample:
        audio = load_mp3_16k(path)
        t0 = time.perf_counter()
        kw, pred_text = spotter.transcribe_waveform(audio)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        if kw:
            false_hits.append({"file": path.name, "gt_transcript": text, "asr_transcript": pred_text, "matched_kw": kw})

    report = {
        "zipformer_ready": True,
        "evaluated_clips": len(sample),
        "false_activations": len(false_hits),
        "false_activation_rate": round(len(false_hits) / max(len(sample), 1), 4),
        "avg_latency_ms": round(float(np.mean(latencies_ms)) if latencies_ms else 0.0, 2),
        "false_hit_samples": false_hits[:20],
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    logger.info("Đánh giá Zipformer trên %d mẫu FOSD: false_activation_rate=%.2f%% (avg %.1fms)",
                report["evaluated_clips"], report["false_activation_rate"] * 100, report["avg_latency_ms"])
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Train YAMNet embedding audio distress classifier (ONNX)")
    parser.add_argument("--nonverbal-dir", default="data/raw/Nonverbal-Vocalization-Dataset")
    parser.add_argument("--fosd-dir", default="data/raw/fpt-open-speech-dataset-fosd-vietnamese")
    parser.add_argument("--max-speech", type=int, default=1200)
    parser.add_argument("--cache", default="data/processed/audio_features.npz")
    parser.add_argument("--from-cache", action="store_true")
    parser.add_argument("--epochs", type=int, default=35)
    parser.add_argument("--eval-zipformer", action="store_true")
    args = parser.parse_args()

    root = Path("smart-elderly-care-ai") if Path("smart-elderly-care-ai").exists() else Path(".")
    items = collect_audio_items(root / args.nonverbal_dir, root / args.fosd_dir, max_speech=args.max_speech)
    logger.info("Thu thập %d tệp audio: %s", len(items), dict(Counter(c for _, _, c, _ in items)))

    cache_path = root / args.cache
    if args.from_cache and cache_path.is_file():
        d = np.load(cache_path, allow_pickle=True)
        X, y, groups, cats, base_preds = d["X"], d["y"], d["groups"], d["cats"], d["base_preds"]
        logger.info("Nạp cache audio: %s (%d chunks)", cache_path, len(y))
    else:
        yamnet_onnx = root / "edge/src/ai/audio/models/yamnet.onnx"
        class_csv = root / "edge/src/ai/audio/models/yamnet_class_map.csv"
        X, y, groups, cats, base_preds = extract_audio_features(items, yamnet_onnx, class_csv)
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(cache_path, X=X, y=y, groups=groups, cats=cats, base_preds=base_preds)
        logger.info("Đã lưu cache audio: %s (%d chunks)", cache_path, len(y))

    train_and_export(
        X, y, groups, cats, base_preds,
        out_onnx=root / "edge/src/ai/audio/models/audio_distress.onnx",
        out_meta=root / "edge/src/ai/audio/models/audio_distress_meta.json",
        out_metrics=root / "data/processed/audio_training_metrics.json",
        epochs=args.epochs,
    )

    if args.eval_zipformer:
        eval_zipformer_on_fosd(items, root / "data/processed/fosd_zipformer_eval.json")


if __name__ == "__main__":
    main()
