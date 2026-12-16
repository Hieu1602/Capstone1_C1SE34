"""
TỔNG QUAN FILE: sound_classifier.py (edge/src/ai/audio)
- Vai trò: Bộ phân loại âm thanh khẩn cấp dựa trên YAMNet (`SoundClassifier`), ưu tiên chạy `yamnet.onnx` qua ONNX Runtime và fallback TFLite.
- Ai gọi / Nơi sử dụng: `EdgeApp` và dịch vụ xử lý âm thanh `tapo-service` trên Edge.
- Luồng dữ liệu: Nhận chunk PCM 16kHz -> chuẩn hóa âm lượng (`normalize_audio_gain`) -> suy luận điểm các lớp âm thanh va đập/kêu cứu -> lọc báo giả (TV/nhạc/giọng nói) -> phát `AudioAlertEvent`.
"""

import asyncio
from collections import deque
import csv
from dataclasses import dataclass
import inspect
import json
import logging
import os
from pathlib import Path
import time
from typing import Any, Callable, List, Optional, Tuple

import numpy as np

from .keyword_spotter import VietnameseKeywordSpotter, normalize_audio_gain

logger = logging.getLogger(__name__)

DISTRESS_CLASSES = frozenset({
    "Screaming", "Shout", "Yell", "Crying, sobbing", "Wail, moan", "Groan"
})
# Bỏ "Tap", "Knock", "Slam", "Glass": gõ cửa, đóng cửa, chạm ly xảy ra hằng ngày, gây báo động giả.
IMPACT_CLASSES = frozenset({
    "Thump, thud", "Smash, crash", "Shatter", "Breaking", "Bang"
})
# Ngưỡng riêng: lớp dễ nhầm với sinh hoạt (tiếng chó/mèo, còi, nói to, TV) cần điểm cao hơn.
CLASS_THRESHOLDS = {
    "Screaming": 0.55, "Crying, sobbing": 0.55, "Wail, moan": 0.55, "Groan": 0.44,
    "Shout": 0.60, "Yell": 0.60,
    "Thump, thud": 0.45, "Smash, crash": 0.45, "Shatter": 0.45, "Breaking": 0.45, "Bang": 0.50,
}
# Âm thanh phát từ loa/TV: tiếng hét trong phim không phải người thật kêu cứu.
MEDIA_CLASSES = frozenset({"Music", "Television", "Radio"})
# Nhóm âm thanh môi trường / thú nuôi / thiết bị hay bị YAMNet nhầm lẫn với tiếng hét hoặc rên.
CONFOUNDING_CLASSES = frozenset({
    "Animal", "Domestic animals, pets", "Dog", "Bark", "Yip", "Howl", "Bow-wow", "Growling", "Whimper (dog)",
    "Cat", "Purr", "Meow", "Pig", "Oink", "Bird", "Wild animals", "Roaring cats (lions, tigers)",
    "Owl", "Whale vocalization", "Alarm", "Buzzer", "Siren", "Police car (siren)", "Fire alarm",
    "Squeak", "Whistling", "Laughter", "Giggle", "Belly laugh", "Chuckle, chortle",
    "Baby cry, infant cry", "Cough", "Sneeze", "Sniff", "Throat clearing",
    "Water", "Toilet flush", "Gurgling", "Singing", "Choir", "Burping, eructation",
    "Hands", "Clapping", "Applause", "Cheering", "Crowd", "Chatter",
    "Synthetic singing", "Humming", "Speech synthesizer",
})
CONFOUNDING_VETO_SCORE = 0.15
# Kêu cứu đạt điểm rất cao (>= 0.80) mới báo ngay; thấp hơn phải lặp lại trong cửa sổ xác nhận.
DISTRESS_INSTANT_SCORE = 0.80

CLASS_VI_LABELS = {
    "Screaming": "Tiếng hét thất thanh",
    "Shout": "Tiếng hô hoán / kêu cứu",
    "Yell": "Tiếng la lớn",
    "Crying, sobbing": "Tiếng khóc nức nở",
    "Wail, moan": "Tiếng rên rỉ đau đớn",
    "Groan": "Tiếng rên đau",
    "Whimper": "Tiếng rên nhỏ",
    "Thump, thud": "Tiếng va đập mạnh",
    "Smash, crash": "Tiếng đổ vỡ mạnh",
    "Glass": "Tiếng kính vỡ",
    "Shatter": "Tiếng vỡ vụn",
    "Breaking": "Tiếng gãy vỡ",
    "Bang": "Tiếng nổ / va chạm mạnh",
    "Slam": "Tiếng đóng sầm / va đập",
    "Knock": "Tiếng gõ / va chạm",
    "Tap": "Tiếng gõ nhẹ",
}


@dataclass
class AudioAlertEvent:
    """Sự kiện âm thanh khẩn cấp được phát hiện."""
    timestamp: float
    class_name: str
    confidence: float
    category: str = "DISTRESS"  # DISTRESS | IMPACT
    audio_snapshot: Optional[np.ndarray] = None  # raw PCM
    transcript: Optional[str] = None
    keyword: Optional[str] = None
    audio_url: Optional[str] = None
    audio_path: Optional[str] = None


class SoundClassifier:
    """YAMNet-based audio classifier chạy trên ONNX Runtime (ưu tiên) hoặc TFLite."""

    YAMNET_SAMPLE_RATE = 16000

    def __init__(self, config: Optional[dict] = None):
        """Khởi tạo cấu hình tần số 16kHz, ngưỡng phát hiện, đường dẫn model YAMNet và keyword spotter tiếng Việt."""
        config = config or {}
        self.config = config
        default_onnx = Path(__file__).resolve().parent / "models" / "yamnet.onnx"
        self.model_path: str = config.get("model_path") or (
            str(default_onnx) if default_onnx.exists() else "src/ai/audio/models/yamnet.onnx"
        )
        self.sample_rate: int = int(config.get("sample_rate", self.YAMNET_SAMPLE_RATE))
        self.chunk_duration: float = float(config.get("chunk_duration_sec", 1.0))
        self.chunk_hop: float = float(config.get("chunk_hop_sec", 0.5))
        self.alert_classes: List[str] = config.get(
            "alert_classes", sorted(DISTRESS_CLASSES | IMPACT_CLASSES)
        )
        self.alert_threshold: float = float(config.get("alert_confidence_threshold", 0.25))
        # Cổng âm lượng trên tín hiệu gốc (trước auto-gain): nền phòng đo được peak ~0.001-0.013.
        self.min_peak: float = float(config.get("min_peak", os.getenv("AUDIO_MIN_PEAK", "0.03")))
        self.confirm_window_sec: float = float(config.get("distress_confirm_window_sec", 4.0))
        self.speech_gate_threshold: float = float(
            config.get("speech_gate_threshold", os.getenv("VN_SPEECH_GATE", "0.25"))
        )
        kw_env = os.getenv("VN_KEYWORD_ENABLED", "true").lower() in ("1", "true", "yes")
        self.keyword_enabled: bool = bool(config.get("keyword_detection_enabled", kw_env))
        self._keyword_spotter: Optional[VietnameseKeywordSpotter] = (
            VietnameseKeywordSpotter(config) if self.keyword_enabled else None
        )
        self._distress_hits: List[float] = []
        self._recent_pcm: deque = deque(maxlen=5)

        self._ort_session: Any = None
        self._ort_input_name: Optional[str] = None
        self._distress_session: Any = None
        self._distress_input_name: Optional[str] = None
        self._distress_meta: dict = {}
        self.distress_model_path: str = config.get("distress_model_path", "")
        self._interpreter: Any = None
        self._class_names: List[str] = []
        self._running = False
        self._on_alert: Optional[Callable] = None

    def load_model(self) -> None:
        """Load YAMNet ONNX (hoặc TFLite fallback) và class map CSV."""
        if self.model_path.endswith(".onnx") or os.path.exists(self.model_path.replace(".tflite", ".onnx")):
            onnx_path = self.model_path if self.model_path.endswith(".onnx") else self.model_path.replace(".tflite", ".onnx")
            if os.path.exists(onnx_path):
                import onnxruntime as ort
                self._ort_session = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
                self._ort_input_name = self._ort_session.get_inputs()[0].name
                self.model_path = onnx_path
                self._class_names = self._load_class_names()
                logger.info("[SoundClassifier] YAMNet ONNX loaded: %s (%d classes)", onnx_path, len(self._class_names))
                self._load_distress_model(Path(onnx_path).parent)
                if self._keyword_spotter is not None:
                    self._keyword_spotter.load_model()
                return

        # Thử nạp tflite_runtime nhẹ trước rồi fallback sang tensorflow.lite hoặc báo lỗi nếu thiếu cả hai runtime.
        try:
            import tflite_runtime.interpreter as tflite  # type: ignore
        except ImportError:
            # Thử nạp TensorFlow Lite làm phương án dự phòng khi thiếu tflite_runtime và báo lỗi nếu cả hai đều thiếu.
            try:
                import tensorflow as tf  # type: ignore
                tflite = tf.lite
            except ImportError as exc:
                raise RuntimeError("Không tìm thấy yamnet.onnx và TFLite runtime không khả dụng.") from exc

        self._interpreter = tflite.Interpreter(model_path=self.model_path)
        self._interpreter.allocate_tensors()
        self._class_names = self._load_class_names()
        logger.info("[SoundClassifier] YAMNet TFLite loaded: %s", self.model_path)
        if self._keyword_spotter is not None:
            self._keyword_spotter.load_model()

    def _load_class_names(self) -> List[str]:
        """Load YAMNet class map CSV cạnh model file bằng csv.reader."""
        csv_path = os.path.join(os.path.dirname(self.model_path), "yamnet_class_map.csv")
        if not os.path.exists(csv_path):
            logger.warning("[SoundClassifier] Class map CSV not found: %s", csv_path)
            return []
        names: List[str] = []
        with open(csv_path, "r", encoding="utf-8", newline="") as f:
            reader = csv.reader(f)
            for row in reader:
                if len(row) >= 3 and row[0].isdigit():
                    names.append(row[2].strip())
        return names

    def _load_distress_model(self, model_dir: Path) -> None:
        """Nạp mô hình phân loại audio khẩn cấp ONNX (`audio_distress.onnx`) nếu tồn tại."""
        if self.distress_model_path == "":
            cand = model_dir / "audio_distress.onnx"
        else:
            cand = Path(self.distress_model_path)
        if not cand.is_file():
            return
        meta_path = cand.with_name(f"{cand.stem}_meta.json")
        try:
            import onnxruntime as ort
            sess = ort.InferenceSession(str(cand), providers=["CPUExecutionProvider"])
            self._distress_session = sess
            self._distress_input_name = sess.get_inputs()[0].name
            if meta_path.is_file():
                self._distress_meta = json.loads(meta_path.read_text(encoding="utf-8"))
            logger.info("[SoundClassifier] AudioDistress ONNX loaded: %s", cand)
        except Exception as exc:
            logger.warning("[SoundClassifier] Không nạp được audio_distress.onnx (%s)", exc)
            self._distress_session = None

    def _classify_with_distress(self, audio_chunk: np.ndarray) -> Tuple[List[tuple], Optional[float]]:
        """Phân loại YAMNet và tính xác suất DISTRESS từ embedding 2048-D (nếu có `audio_distress.onnx`)."""
        if self._ort_session is None and self._interpreter is None:
            raise RuntimeError("Model chưa load. Gọi load_model() trước.")

        waveform = normalize_audio_gain(audio_chunk)
        distress_prob: Optional[float] = None

        if self._ort_session is not None and self._ort_input_name:
            outputs = self._ort_session.run(None, {self._ort_input_name: waveform})
            scores = outputs[0]
            if (
                self._distress_session is not None
                and self._distress_input_name
                and len(outputs) >= 2
                and len(self._class_names) == 521
            ):
                try:
                    emb = outputs[1]
                    feat = np.concatenate([emb.mean(axis=0), emb.max(axis=0)], axis=0).astype(np.float32)
                    out = self._distress_session.run(None, {self._distress_input_name: feat[np.newaxis, :]})[0]
                    distress_prob = float(np.asarray(out).reshape(-1)[0])
                except Exception:
                    distress_prob = None
        else:
            input_details = self._interpreter.get_input_details()
            output_details = self._interpreter.get_output_details()
            self._interpreter.resize_tensor_input(input_details[0]["index"], [len(waveform)])
            self._interpreter.allocate_tensors()
            self._interpreter.set_tensor(input_details[0]["index"], waveform)
            self._interpreter.invoke()
            scores = self._interpreter.get_tensor(output_details[0]["index"])

        peak_scores = scores.max(axis=0)
        results = [
            (self._class_names[idx] if idx < len(self._class_names) else str(idx), float(score))
            for idx, score in enumerate(peak_scores)
        ]
        results.sort(key=lambda x: x[1], reverse=True)
        return results, distress_prob

    @property
    def keyword_ready(self) -> bool:
        """True khi bộ nghe câu kêu cứu tiếng Việt đã nạp được."""
        return self._keyword_spotter is not None and self._keyword_spotter.ready

    def classify(self, audio_chunk: np.ndarray) -> List[tuple]:
        """Phân loại đoạn âm thanh PCM 16kHz mono float32 -> list (class_name, score)."""
        results, _ = self._classify_with_distress(audio_chunk)
        return results

    def _build_clip_snapshot(self, fallback: np.ndarray) -> np.ndarray:
        """Ghép các chunk PCM gần nhất (~5s) để lưu đoạn bằng chứng âm thanh đầy đủ."""
        if self._recent_pcm:
            return np.concatenate(list(self._recent_pcm)).astype(np.float32, copy=False)
        return np.asarray(fallback, dtype=np.float32).reshape(-1)

    def _extract_speech_evidence(self, pcm: np.ndarray) -> tuple[Optional[str], Optional[str]]:
        """Trích xuất từ khóa và câu nói tiếng Việt từ đoạn âm thanh nếu Zipformer sẵn sàng."""
        if self._keyword_spotter is None or not self._keyword_spotter.ready:
            return None, None
        # Bắt lỗi nhận dạng phụ trợ để không làm gián đoạn phát hiện âm thanh chính của YAMNet.
        try:
            return self._keyword_spotter.transcribe_waveform(pcm)
        except Exception:
            return None, None

    def classify_emergency(self, audio_chunk: np.ndarray, now: Optional[float] = None) -> Optional[AudioAlertEvent]:
        """Kiểm tra chunk có chứa âm thanh Va đập hoặc Kêu cứu thật sự không.

        Lọc báo giả: cổng âm lượng gốc, ngưỡng riêng từng lớp, bỏ qua khi đang phát TV/nhạc,
        "Shout/Yell" phải nổi trội hơn "Speech", kêu cứu yếu phải lặp lại trong cửa sổ xác nhận.
        """
        now = time.time() if now is None else now
        waveform = np.asarray(audio_chunk, dtype=np.float32)
        if waveform.ndim > 1:
            waveform = waveform.mean(axis=1)
        if waveform.size > 0:
            self._recent_pcm.append(waveform.copy())
        peak = float(np.max(np.abs(waveform))) if waveform.size else 0.0
        if peak < self.min_peak:
            return None  # quá nhỏ: va đập/kêu cứu thật luôn to hơn nhiều so với nền phòng
        results, distress_prob = self._classify_with_distress(waveform)
        scores = dict(results)
        logger.info("[SoundClassifier] peak=%.3f distress_ml=%s top3=%s",
                    peak, f"{distress_prob:.2f}" if distress_prob is not None else "n/a",
                    [(n, round(s, 2)) for n, s in results[:3]])
        top_class = results[0][0] if results else ""
        is_media = top_class in MEDIA_CLASSES
        has_confounding = any(
            name in CONFOUNDING_CLASSES and sc >= CONFOUNDING_VETO_SCORE
            for name, sc in results[:5]
        )
        veto_thresh = float(self._distress_meta.get("veto_threshold", 0.25))
        confirm_thresh = float(self._distress_meta.get("confirm_threshold", 0.70))
        distress_triggered = False

        # Nghe từ khóa trước mọi nhánh khác và với mọi tiếng đủ to: tiếng kêu to sát micro hay bị YAMNet xếp nhầm
        # ("Crowd", "Burping", "Thump") nên không được chờ điểm "Speech". Mỗi giây chỉ tốn ~50 ms.
        if not is_media and self._keyword_spotter is not None and self._keyword_spotter.ready:
            kw = self._keyword_spotter.detect(waveform, now=now)
            if kw:
                win = self._keyword_spotter.last_audio_window
                clip = win if win is not None and win.size > 0 else self._build_clip_snapshot(waveform)
                return AudioAlertEvent(
                    now,
                    f"Từ khóa: {kw}",
                    0.90,
                    "DISTRESS",
                    clip,
                    transcript=self._keyword_spotter.last_transcript,
                    keyword=kw,
                )

        for class_name, score in results[:10]:
            if class_name not in self.alert_classes:
                continue
            if score < max(self.alert_threshold, CLASS_THRESHOLDS.get(class_name, 0.0)):
                continue
            if class_name in IMPACT_CLASSES:
                if is_media or top_class in CONFOUNDING_CLASSES:
                    continue
                clip = self._build_clip_snapshot(waveform)
                kw, tr = (
                    self._extract_speech_evidence(clip)
                    if scores.get("Speech", 0.0) >= self.speech_gate_threshold
                    else (None, None)
                )
                return AudioAlertEvent(now, class_name, score, "IMPACT", clip, transcript=tr, keyword=kw)
            # Kêu cứu phải là âm thanh đứng top 1, không lẫn tiếng thú nuôi/còi/nhiễu và vượt trội hơn Speech thông thường
            if is_media or has_confounding or top_class != class_name or score <= scores.get("Speech", 0.0):
                continue
            if distress_prob is not None and distress_prob < veto_thresh and score < DISTRESS_INSTANT_SCORE:
                logger.debug("[SoundClassifier] Veto %s (%.2f) vì audio_distress.onnx=%.2f < %.2f",
                             class_name, score, distress_prob, veto_thresh)
                continue
            self._distress_hits = [t for t in self._distress_hits if now - t <= self.confirm_window_sec] + [now]
            distress_triggered = True
            if score >= DISTRESS_INSTANT_SCORE or len(self._distress_hits) >= 2:
                self._distress_hits = []
                clip = self._build_clip_snapshot(waveform)
                kw, tr = self._extract_speech_evidence(clip)
                # Giữ nguyên điểm YAMNet thật để không đánh lừa cổng Screaming >= 0.75 khi audio_distress.onnx nhạy quá mức.
                return AudioAlertEvent(now, class_name, score, "DISTRESS", clip, transcript=tr, keyword=kw)
            break

        # Nhánh bổ trợ từ `audio_distress.onnx`: chỉ xét khi top-1 là âm thanh kêu cứu/rên và vượt trội hơn Speech.
        if (
            not distress_triggered
            and distress_prob is not None
            and distress_prob >= confirm_thresh
            and not is_media
            and not has_confounding
            and top_class in DISTRESS_CLASSES
        ):
            best_distress = max(
                ((c, scores.get(c, 0.0)) for c in DISTRESS_CLASSES),
                key=lambda x: x[1],
            )
            distress_sum = sum(scores.get(c, 0.0) for c in DISTRESS_CLASSES)
            if (
                best_distress[1] >= 0.25
                and distress_sum >= 0.35
                and best_distress[1] > scores.get("Speech", 0.0)
            ):
                self._distress_hits = [t for t in self._distress_hits if now - t <= self.confirm_window_sec] + [now]
                if len(self._distress_hits) >= 2:
                    self._distress_hits = []
                    clip = self._build_clip_snapshot(waveform)
                    kw, tr = self._extract_speech_evidence(clip)
                    return AudioAlertEvent(
                        now, best_distress[0], best_distress[1], "DISTRESS", clip, transcript=tr, keyword=kw
                    )

        return None

    async def start(self, on_alert: Callable[[AudioAlertEvent], None]) -> None:
        """Bắt đầu vòng lặp thu âm từ sounddevice (Edge Hub) và phân tích liên tục."""
        self._on_alert = on_alert
        self._running = True
        chunk_size = int(self.sample_rate * self.chunk_duration)
        hop_size = max(1, min(chunk_size, int(self.sample_rate * self.chunk_hop)))
        ring_buf = np.zeros(chunk_size, dtype=np.float32)

        # Bắt lỗi thiếu thư viện sounddevice để ghi log cảnh báo và tắt luồng thu âm thay vì làm sập Edge Hub.
        try:
            import sounddevice as sd  # type: ignore
        except ImportError:
            logger.error("[SoundClassifier] sounddevice not installed. Audio disabled.")
            return

        loop = asyncio.get_event_loop()

        # Nhận mẫu âm thanh từ luồng sounddevice và đẩy cửa sổ trượt 1.0s (bước nhảy 0.5s) vào event loop.
        def audio_callback(indata: np.ndarray, frames: int, time_info, status):
            nonlocal ring_buf
            if status:
                logger.warning("[SoundClassifier] Audio status: %s", status)
            new_samples = indata[:, 0].copy()
            if len(new_samples) >= chunk_size:
                window = new_samples[-chunk_size:]
            else:
                ring_buf = np.concatenate([ring_buf[len(new_samples):], new_samples])
                window = ring_buf.copy()
            loop.call_soon_threadsafe(asyncio.ensure_future, self._process_chunk(window))

        try:
            with sd.InputStream(
                samplerate=self.sample_rate,
                channels=1,
                dtype="float32",
                blocksize=hop_size,
                callback=audio_callback,
            ):
                while self._running:
                    await asyncio.sleep(0.1)
        except Exception as exc:  # noqa: BLE001
            self._running = False
            logger.warning("[SoundClassifier] Không mở được micro (%s). Audio disabled.", exc)

    # Phân loại đoạn âm thanh bất đồng bộ và gọi callback khi phát hiện sự cố.
    async def _process_chunk(self, audio_chunk: np.ndarray) -> None:
        # Bắt lỗi khi phân loại âm thanh hoặc gọi callback cảnh báo để giữ vòng lặp thu âm ổn định.
        try:
            event = self.classify_emergency(audio_chunk)
            if event is not None:
                logger.warning("[SoundClassifier] ALERT [%s]: %s (%.2f)", event.category, event.class_name, event.confidence)
                if self._on_alert:
                    if inspect.iscoroutinefunction(self._on_alert):
                        await self._on_alert(event)
                    else:
                        self._on_alert(event)
        except Exception as exc:  # noqa: BLE001
            logger.error("[SoundClassifier] Error processing chunk: %s", exc)

    # Đặt cờ dừng vòng lặp giám sát âm thanh và ghi log trạng thái.
    def stop(self) -> None:
        self._running = False
        logger.info("[SoundClassifier] Audio monitoring stopped.")
