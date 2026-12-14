r"""
Công cụ đánh giá toàn diện hệ thống Audio Fall Detection:
1. YAMNet Sound Classification (`yamnet_report.json`)
2. Zipformer Emergency Keyword Spotting (`zipformer_report.json`)
3. Full Audio Pipeline: Mic -> YAMNet -> Speech Gate -> Zipformer -> AudioAlertEvent (`audio_pipeline_report.json`, `confusion_matrix.csv`)

Tái sử dụng trực tiếp `SoundClassifier` và `VietnameseKeywordSpotter` từ `edge/src/ai/audio/`.

Chạy:
    .\.venv\Scripts\python.exe edge\training\evaluate_audio.py
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
import json
import logging
from math import gcd
from pathlib import Path
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

EDGE_ROOT = Path(__file__).resolve().parents[1]
if str(EDGE_ROOT) not in sys.path:
    sys.path.insert(0, str(EDGE_ROOT))

from src.ai.audio.keyword_spotter import DEFAULT_VI_KEYWORDS, VietnameseKeywordSpotter  # noqa: E402
from src.ai.audio.sound_classifier import (  # noqa: E402
    CLASS_THRESHOLDS,
    DISTRESS_CLASSES,
    DISTRESS_INSTANT_SCORE,
    IMPACT_CLASSES,
    MEDIA_CLASSES,
    SoundClassifier,
)

VALID_LABELS = {
    "impact",
    "scream",
    "groaning",
    "crying",
    "emergency_keyword",
    "crash",
    "normal",
    "normal_speech",
}
POSITIVE_LABELS = {"impact", "scream", "groaning", "crying", "emergency_keyword", "crash"}
NEGATIVE_LABELS = {"normal", "normal_speech"}
TARGET_SR = 16000


def load_metadata(dataset_dir: Path) -> Tuple[List[Dict[str, str]], List[str]]:
    """Đọc metadata.csv, kiểm tra trùng lặp, thiếu file và nhãn hợp lệ."""
    meta_path = dataset_dir / "metadata.csv"
    if not meta_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy metadata.csv tại {meta_path}")

    items: List[Dict[str, str]] = []
    errors: List[str] = []
    seen = set()

    with open(meta_path, "r", encoding="utf-8", newline="") as f:
        for line_no, row in enumerate(csv.DictReader(f), start=2):
            fname = (row.get("filename") or "").strip()
            gt = (row.get("ground_truth") or "").strip()
            scenario = (row.get("scenario") or "").strip()
            notes = (row.get("notes") or "").strip()

            if not fname:
                errors.append(f"Line {line_no}: missing filename")
                continue
            if fname in seen:
                errors.append(f"Line {line_no}: duplicate filename {fname}")
                continue
            seen.add(fname)

            if gt not in VALID_LABELS:
                errors.append(f"Line {line_no}: invalid ground_truth '{gt}' for {fname}")
                continue

            wav_path = dataset_dir / fname
            if not wav_path.is_file():
                errors.append(f"Line {line_no}: missing file {wav_path}")
                continue

            items.append({
                "filename": fname,
                "ground_truth": gt,
                "scenario": scenario,
                "notes": notes,
                "path": str(wav_path),
            })

    return items, errors


def read_and_validate_wav(path: Path, target_sr: int = TARGET_SR) -> Tuple[np.ndarray, Dict[str, Any]]:
    """Đọc WAV, kiểm tra sample rate / channels / duration và chuẩn hóa về 16kHz mono float32."""
    sr, data = wavfile.read(str(path))
    channels = 1 if data.ndim == 1 else int(data.shape[1])
    duration_sec = float(data.shape[0]) / float(sr) if sr > 0 else 0.0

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
    if sr != target_sr and audio.size > 0:
        g = gcd(sr, target_sr)
        audio = resample_poly(audio, target_sr // g, sr // g).astype(np.float32)

    audio = np.clip(audio, -1.0, 1.0)
    info = {
        "orig_sample_rate": int(sr),
        "orig_channels": channels,
        "duration_sec": round(duration_sec, 3),
        "resampled": sr != target_sr,
    }
    return audio, info


def compute_binary_metrics(records: List[Dict[str, Any]], pred_key: str = "predicted_positive") -> Dict[str, Any]:
    """Tính Accuracy, Precision, Recall, F1, TP, FP, FN, TN."""
    tp = sum(1 for r in records if r["actual_positive"] and r[pred_key])
    fp = sum(1 for r in records if not r["actual_positive"] and r[pred_key])
    fn = sum(1 for r in records if r["actual_positive"] and not r[pred_key])
    tn = sum(1 for r in records if not r["actual_positive"] and not r[pred_key])
    total = len(records)
    acc = (tp + tn) / total if total else 0.0
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    return {
        "total": total,
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "accuracy": round(acc, 4),
        "precision": round(prec, 4),
        "recall": round(rec, 4),
        "f1_score": round(f1, 4),
        "false_positive_rate": round(fpr, 4),
    }


def latency_stats(times_ms: List[float]) -> Dict[str, float]:
    if not times_ms:
        return {"count": 0, "avg_ms": 0.0, "p95_ms": 0.0, "max_ms": 0.0}
    arr = np.asarray(times_ms, dtype=np.float64)
    return {
        "count": int(arr.size),
        "avg_ms": round(float(np.mean(arr)), 3),
        "p95_ms": round(float(np.percentile(arr, 95)), 3),
        "max_ms": round(float(np.max(arr)), 3),
    }


def chunk_audio(audio: np.ndarray, chunk_len: int = TARGET_SR, hop_len: Optional[int] = None) -> List[np.ndarray]:
    """Chia audio thành các cửa sổ 1.0s theo bước nhảy `hop_len` (mặc định 0.5s overlap)."""
    if audio.size == 0:
        return []
    hop = hop_len if hop_len and hop_len > 0 else chunk_len
    chunks = []
    for start in range(0, len(audio), hop):
        c = audio[start : start + chunk_len]
        if c.size < chunk_len:
            c = np.pad(c, (0, chunk_len - c.size))
        chunks.append(c)
        if start + chunk_len >= len(audio):
            break
    return chunks


def evaluate_all(dataset_dir: Path, results_dir: Path, hop_sec: Optional[float] = None) -> None:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")
    results_dir.mkdir(parents=True, exist_ok=True)

    items, validation_errors = load_metadata(dataset_dir)
    if not items:
        raise RuntimeError("Không có mẫu hợp lệ nào trong metadata.csv")

    # Khởi tạo đúng cấu hình production mặc định (không chỉnh threshold trên test set)
    clf_yamnet = SoundClassifier({"keyword_detection_enabled": False})
    clf_yamnet.load_model()

    spotter = VietnameseKeywordSpotter({})
    spotter_ready = spotter.load_model()

    clf_full = SoundClassifier({"keyword_detection_enabled": True})
    clf_full.load_model()

    config_snapshot = {
        "yamnet_model_path": clf_full.model_path,
        "yamnet_classes_count": len(clf_full._class_names),
        "sample_rate": clf_full.sample_rate,
        "chunk_duration_sec": clf_full.chunk_duration,
        "chunk_hop_sec": hop_sec if hop_sec is not None else clf_full.chunk_hop,
        "min_peak": clf_full.min_peak,
        "alert_threshold": clf_full.alert_threshold,
        "confirm_window_sec": clf_full.confirm_window_sec,
        "speech_gate_threshold": clf_full.speech_gate_threshold,
        "distress_instant_score": DISTRESS_INSTANT_SCORE,
        "class_thresholds": CLASS_THRESHOLDS,
        "impact_classes": sorted(IMPACT_CLASSES),
        "distress_classes": sorted(DISTRESS_CLASSES),
        "media_classes": sorted(MEDIA_CLASSES),
        "zipformer_ready": spotter_ready,
        "zipformer_model_dir": str(spotter.model_dir),
        "zipformer_window_sec": spotter.window_sec,
        "zipformer_cooldown_sec": spotter.cooldown_sec,
        "default_vi_keywords": list(DEFAULT_VI_KEYWORDS),
    }

    yamnet_records: List[Dict[str, Any]] = []
    yamnet_times_ms: List[float] = []
    zipformer_records: List[Dict[str, Any]] = []
    zipformer_times_ms: List[float] = []
    pipeline_records: List[Dict[str, Any]] = []
    pipeline_times_ms: List[float] = []
    wav_issues: List[str] = []

    effective_hop = hop_sec if hop_sec is not None else clf_full.chunk_hop
    hop_len = max(1, int(round(TARGET_SR * effective_hop)))
    t_sim = 1000.0
    for item in items:
        wav_path = Path(item["path"])
        audio, wav_info = read_and_validate_wav(wav_path, TARGET_SR)
        if wav_info["duration_sec"] < 0.5:
            wav_issues.append(f"{item['filename']}: short duration {wav_info['duration_sec']}s")
        chunks = chunk_audio(audio, TARGET_SR, hop_len=hop_len)
        if not chunks:
            wav_issues.append(f"{item['filename']}: empty audio")
            continue

        gt = item["ground_truth"]
        actual_pos = gt in POSITIVE_LABELS

        # --- A. YAMNet Sound Classification ---
        best_top1: Tuple[str, float] = ("", 0.0)
        best_alert_match: Optional[Tuple[str, float]] = None
        for c in chunks:
            t0 = time.perf_counter()
            res = clf_yamnet.classify(c)
            yamnet_times_ms.append((time.perf_counter() - t0) * 1000.0)
            if res and res[0][1] > best_top1[1]:
                best_top1 = res[0]
            for cname, score in res[:10]:
                if cname in clf_yamnet.alert_classes and score >= max(
                    clf_yamnet.alert_threshold, CLASS_THRESHOLDS.get(cname, 0.0)
                ):
                    if best_alert_match is None or score > best_alert_match[1]:
                        best_alert_match = (cname, score)

        yamnet_records.append({
            "filename": item["filename"],
            "ground_truth": gt,
            "scenario": item["scenario"],
            "actual_positive": actual_pos,
            "predicted_positive": best_alert_match is not None,
            "top1_class": best_top1[0],
            "top1_score": round(best_top1[1], 4),
            "matched_alert_class": best_alert_match[0] if best_alert_match else None,
            "matched_alert_score": round(best_alert_match[1], 4) if best_alert_match else 0.0,
            **wav_info,
        })

        # --- B. Zipformer Keyword Spotting (chạy trên emergency_keyword & normal_speech) ---
        if spotter_ready and gt in {"emergency_keyword", "normal_speech"}:
            spotter._chunks.clear()
            spotter._last_trigger_at = -1e9
            kw_hit: Optional[str] = None
            transcripts: List[str] = []
            for idx, c in enumerate(chunks):
                t0 = time.perf_counter()
                # Gọi detect() để đo đúng cửa sổ trượt + cooldown của production
                hit = spotter.detect(c, now=t_sim + idx)
                zipformer_times_ms.append((time.perf_counter() - t0) * 1000.0)
                if hit and kw_hit is None:
                    kw_hit = hit
            # Ghi nhận transcript toàn clip để phân tích lỗi nếu không match
            transcripts.append(spotter._transcribe(audio))
            zipformer_records.append({
                "filename": item["filename"],
                "ground_truth": gt,
                "actual_positive": gt == "emergency_keyword",
                "predicted_positive": kw_hit is not None,
                "matched_keyword": kw_hit,
                "full_clip_transcript": transcripts[0],
            })

        # --- C. Full Audio Pipeline (Mic -> YAMNet -> Speech Gate -> Zipformer -> AudioAlertEvent) ---
        clf_full._distress_hits.clear()
        if clf_full._keyword_spotter is not None:
            clf_full._keyword_spotter._chunks.clear()
            clf_full._keyword_spotter._last_trigger_at = -1e9

        events = []
        peak = float(np.max(np.abs(audio))) if audio.size else 0.0
        for idx, c in enumerate(chunks):
            t0 = time.perf_counter()
            ev = clf_full.classify_emergency(c, now=t_sim + idx * effective_hop)
            pipeline_times_ms.append((time.perf_counter() - t0) * 1000.0)
            if ev is not None:
                events.append({
                    "t_sec": idx,
                    "category": ev.category,
                    "class_name": ev.class_name,
                    "confidence": round(float(ev.confidence), 4),
                })

        t_sim += 60.0
        pred_cat = events[0]["category"] if events else "NO_ALERT"
        pipeline_records.append({
            "filename": item["filename"],
            "ground_truth": gt,
            "scenario": item["scenario"],
            "actual_positive": actual_pos,
            "predicted_positive": bool(events),
            "predicted_category": pred_cat,
            "peak": round(peak, 4),
            "events": events,
            **wav_info,
        })

    # Kiểm tra cooldown của KeywordSpotter trên chuỗi giả lập lặp lại
    cooldown_check = {"tested": False}
    if spotter_ready and items:
        sample_speech = next((r for r in pipeline_records if r["ground_truth"] == "normal_speech"), None)
        if sample_speech:
            spotter._chunks.clear()
            spotter._last_trigger_at = 100.0  # vừa kích hoạt ở t=100
            a, _ = read_and_validate_wav(dataset_dir / sample_speech["filename"], TARGET_SR)
            blocked_within_cooldown = spotter.detect(a[:TARGET_SR], now=101.0) is None
            cooldown_check = {
                "tested": True,
                "cooldown_sec": spotter.cooldown_sec,
                "blocked_within_cooldown": blocked_within_cooldown,
            }

    # Tổng hợp theo từng lớp ground_truth
    def group_breakdown(recs: List[Dict[str, Any]]) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        for gt in sorted(VALID_LABELS):
            sub = [r for r in recs if r["ground_truth"] == gt]
            if not sub:
                out[gt] = {"count": 0, "status": "NO_DATA"}
                continue
            pred_pos = sum(1 for r in sub if r["predicted_positive"])
            correct = sum(1 for r in sub if r["actual_positive"] == r["predicted_positive"])
            out[gt] = {
                "count": len(sub),
                "expected": "positive" if gt in POSITIVE_LABELS else "negative",
                "predicted_positive": pred_pos,
                "correct": correct,
                "group_accuracy": round(correct / len(sub), 4),
            }
        return out

    # 1. Lưu yamnet_report.json
    yamnet_report = {
        "config": config_snapshot,
        "dataset_validation": {
            "total_evaluated": len(yamnet_records),
            "metadata_errors": validation_errors,
            "wav_issues": wav_issues,
            "class_counts": dict(Counter(r["ground_truth"] for r in yamnet_records)),
        },
        "overall_binary_metrics": compute_binary_metrics(yamnet_records),
        "per_group": group_breakdown(yamnet_records),
        "inference_latency": latency_stats(yamnet_times_ms),
        "records": yamnet_records,
    }
    (results_dir / "yamnet_report.json").write_text(
        json.dumps(yamnet_report, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # 2. Lưu zipformer_report.json
    kw_pos = [r for r in zipformer_records if r["actual_positive"]]
    kw_neg = [r for r in zipformer_records if not r["actual_positive"]]
    far = (sum(1 for r in kw_neg if r["predicted_positive"]) / len(kw_neg)) if kw_neg else None
    kw_rec = (sum(1 for r in kw_pos if r["predicted_positive"]) / len(kw_pos)) if kw_pos else None
    zipformer_report = {
        "zipformer_ready": spotter_ready,
        "emergency_keyword_samples": len(kw_pos),
        "normal_speech_samples": len(kw_neg),
        "keyword_recall": round(kw_rec, 4) if kw_rec is not None else "NOT_EVALUATED_NO_DATA",
        "missed_keyword_rate": round(1.0 - kw_rec, 4) if kw_rec is not None else "NOT_EVALUATED_NO_DATA",
        "false_activation_rate_on_normal_speech": round(far, 4) if far is not None else "NOT_EVALUATED_NO_DATA",
        "inference_latency": latency_stats(zipformer_times_ms),
        "cooldown_check": cooldown_check,
        "records": zipformer_records,
    }
    (results_dir / "zipformer_report.json").write_text(
        json.dumps(zipformer_report, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # 3. Lưu audio_pipeline_report.json
    fp_list = [r for r in pipeline_records if not r["actual_positive"] and r["predicted_positive"]]
    fn_list = [r for r in pipeline_records if r["actual_positive"] and not r["predicted_positive"]]
    pipeline_report = {
        "config": config_snapshot,
        "overall_binary_metrics": compute_binary_metrics(pipeline_records),
        "per_group": group_breakdown(pipeline_records),
        "inference_latency": latency_stats(pipeline_times_ms),
        "false_positives": fp_list,
        "false_negatives": fn_list,
        "records": pipeline_records,
    }
    (results_dir / "audio_pipeline_report.json").write_text(
        json.dumps(pipeline_report, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # 4. Lưu confusion_matrix.csv (Ground truth vs Predicted AudioAlertEvent category)
    pred_cols = ["IMPACT", "DISTRESS", "NO_ALERT"]
    cm: Dict[str, Counter] = defaultdict(Counter)
    for r in pipeline_records:
        cm[r["ground_truth"]][r["predicted_category"]] += 1

    with open(results_dir / "confusion_matrix.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["ground_truth", *pred_cols, "total"])
        for gt in sorted(VALID_LABELS):
            counts_row = [cm[gt][c] for c in pred_cols]
            w.writerow([gt, *counts_row, sum(counts_row)])

    print(f"Evaluated {len(pipeline_records)} clips.")
    print("YAMNet binary metrics:", yamnet_report["overall_binary_metrics"])
    print("Full Pipeline binary metrics:", pipeline_report["overall_binary_metrics"])
    print("Zipformer summary:", {k: v for k, v in zipformer_report.items() if k != "records"})
    print(f"Reports saved to: {results_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Comprehensive Audio Fall Detection Evaluator")
    parser.add_argument("--dataset-dir", default=str(EDGE_ROOT / "training" / "audio_test_dataset"))
    parser.add_argument("--results-dir", default=str(EDGE_ROOT / "training" / "results"))
    parser.add_argument("--hop-sec", type=float, default=None)
    args = parser.parse_args()
    evaluate_all(Path(args.dataset_dir), Path(args.results_dir), hop_sec=args.hop_sec)


if __name__ == "__main__":
    main()
