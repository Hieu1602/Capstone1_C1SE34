"""
================================================================================
TỔNG QUAN FILE: keyword_spotter.py (edge/src/ai/audio/)
================================================================================
- Vai trò: Nhận diện từ khóa kêu cứu tiếng Việt chạy hoàn toàn ngoại tuyến (Offline ASR)
  trên thiết bị Edge Hub bằng mô hình `sherpa-onnx` Zipformer.
- Nguyên tắc tiết kiệm CPU: Chỉ chạy khi âm thanh đủ to và không phải TV/nhạc;
  nếu thiếu thư viện hoặc thiếu file model sẽ tự vô hiệu hóa an toàn mà không làm sập Edge Hub.
================================================================================
"""

from collections import deque
import logging
import os
from pathlib import Path
import re
import time
import unicodedata
from typing import Deque, List, Optional, Tuple

import numpy as np

logger = logging.getLogger(__name__)

# Bộ từ khóa cầu cứu tiếng Việt mặc định khi không cấu hình biến môi trường VN_EMERGENCY_KEYWORDS
DEFAULT_VI_KEYWORDS: Tuple[str, ...] = (
    "cứu tôi",
    "cứu với",
    "giúp tôi",
    "cứu cứu",
    "đau quá",
    "ngã rồi",
    "bị ngã",
    "té rồi",
    "bị té",
    "đỡ tôi dậy",
    "không đứng dậy được",
    "có ai không",
    "gọi cấp cứu",
    "gọi bác sĩ",
    "không thở được",
    "khó thở quá",
    "chóng mặt quá",
)


def normalize_audio_gain(audio_chunk: np.ndarray) -> np.ndarray:
    """
    Chuẩn hóa âm thanh về dạng float32 mono và khuếch đại nhẹ nếu người cao tuổi nói nhỏ ở xa micro.
    - Tham số `audio_chunk`: Mảng mẫu PCM 1D hoặc 2D.
    - Trả về: Mảng 1D float32 đã giới hạn biên độ trong `[-1.0, 1.0]`.
    """
    waveform = np.asarray(audio_chunk, dtype=np.float32)
    # Trộn đa kênh về mono rồi tính RMS và biên độ đỉnh để bù gain cho giọng nói nhỏ ở xa micro
    if waveform.ndim > 1:
        waveform = waveform.mean(axis=1)
    rms = float(np.sqrt(np.mean(waveform ** 2))) if waveform.size else 0.0
    peak = float(np.max(np.abs(waveform))) if waveform.size else 0.0
    if rms > 0.002 and 0 < peak < 0.35:
        waveform = waveform * min(0.5 / peak, 15.0)
    return np.clip(waveform, -1.0, 1.0)


# Tập 5 dấu thanh Unicode tiếng Việt (huyền, sắc, ngã, hỏi, nặng) dùng khi chuẩn hóa NFD
_TONE_MARKS = frozenset("\u0300\u0301\u0303\u0309\u0323")


def normalize_vi_text(text: str) -> str:
    """
    Chuẩn hóa chuỗi tiếng Việt về chữ thường, bỏ dấu thanh (sắc/huyền/hỏi/ngã/nặng) nhưng GIỮ dấu chữ (ă, â, đ, ê, ô, ơ, ư).
    - Tham số `text`: Văn bản cần chuẩn hóa.
    - Trả về: Chuỗi từ cách nhau bởi 1 khoảng trắng để so khớp từ khóa ổn định hơn.
    """
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFD", text.lower())
    no_tones = unicodedata.normalize("NFC", "".join(ch for ch in decomposed if ch not in _TONE_MARKS))
    cleaned = re.sub(r"[^\w\s]|_", " ", no_tones, flags=re.UNICODE)
    return " ".join(cleaned.split())


class VietnameseKeywordSpotter:
    """Nhận diện cụm từ khóa khẩn cấp tiếng Việt offline từ luồng PCM 16kHz."""

    # Khởi tạo đường dẫn model Zipformer tiếng Việt, tần số mẫu, thời gian cửa sổ và danh sách từ khóa.
    def __init__(self, config: Optional[dict] = None):
        """
        Khởi tạo bộ bắt từ khóa tiếng Việt.
        - `config`: Dict cấu hình tùy chọn (`keyword_model_dir`, `sample_rate`, `keyword_window_sec`, `keyword_cooldown_sec`, `vi_keywords`).
        """
        cfg = config or {}
        default_dir = Path(__file__).resolve().parent / "models" / "zipformer-vi"
        self.model_dir = Path(
            cfg.get("keyword_model_dir")
            or os.getenv("VN_KEYWORD_MODEL_DIR")
            or str(default_dir)
        )
        self.sample_rate: int = int(cfg.get("sample_rate", 16000))
        self.window_sec: float = float(cfg.get("keyword_window_sec", 3.5))
        self.cooldown_sec: float = float(cfg.get("keyword_cooldown_sec", 4.0))
        self.num_threads: int = max(1, int(cfg.get("keyword_num_threads", os.getenv("AI_NUM_THREADS", "2"))))

        raw_keywords = cfg.get("vi_keywords") or os.getenv("VN_EMERGENCY_KEYWORDS", "")
        if isinstance(raw_keywords, str):
            phrases = [p.strip() for p in raw_keywords.split(",") if p.strip()] or list(DEFAULT_VI_KEYWORDS)
        else:
            phrases = [str(p).strip() for p in raw_keywords if str(p).strip()] or list(DEFAULT_VI_KEYWORDS)

        # Tiền xử lý sẵn từng từ khóa để khớp nhanh theo ranh giới khoảng trắng lúc chạy thực tế
        self.keywords: List[Tuple[str, str]] = [
            (p, normalize_vi_text(p)) for p in phrases if normalize_vi_text(p)
        ]
        # Bộ đệm trượt lưu cặp (timestamp, chunk) và mốc kích hoạt gần nhất để chống spam
        self._recognizer = None
        self._chunks: Deque[Tuple[float, np.ndarray]] = deque()
        self._last_trigger_at: float = -1e9
        self.last_transcript: Optional[str] = None
        self.last_audio_window: Optional[np.ndarray] = None

    # Kiểm tra mô hình nhận diện từ khóa Zipformer đã được nạp sẵn sàng để suy luận hay chưa.
    @property
    def ready(self) -> bool:
        return self._recognizer is not None

    def load_model(self) -> bool:
        """Nạp mô hình Zipformer tiếng Việt; trả False nếu thiếu thư viện hoặc file model."""
        required = ("tokens.txt", "encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx")
        if not all((self.model_dir / name).is_file() for name in required):
            logger.info("[KeywordSpotter] Chưa có model tại %s — bỏ qua bắt từ khóa tiếng Việt.", self.model_dir)
            return False
        # Bắt lỗi thiếu thư viện sherpa-onnx hoặc file model hỏng để tắt bắt từ khóa, chỉ chạy YAMNet.
        try:
            import sherpa_onnx  # type: ignore
            self._recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
                tokens=str(self.model_dir / "tokens.txt"),
                encoder=str(self.model_dir / "encoder.int8.onnx"),
                decoder=str(self.model_dir / "decoder.onnx"),
                joiner=str(self.model_dir / "joiner.int8.onnx"),
                num_threads=self.num_threads,
                sample_rate=self.sample_rate,
                feature_dim=80,
                decoding_method="greedy_search",
            )
            logger.info("[KeywordSpotter] Zipformer tiếng Việt sẵn sàng (%d từ khóa).", len(self.keywords))
            return True
        except Exception as exc:  # noqa: BLE001
            logger.error("[KeywordSpotter] Không nạp được sherpa-onnx (%s): KHÔNG nghe được câu \"cứu tôi\", cần build lại image camera.", exc)
            self._recognizer = None
            return False

    def match_keyword(self, transcript: str) -> Optional[str]:
        """
        Kiểm tra câu nhận dạng `transcript` có chứa từ khóa khẩn cấp nào khớp nguyên cụm từ hay không.
        - Trả về: Từ khóa gốc đầu tiên tìm thấy, hoặc `None` nếu không khớp.
        """
        norm_text = normalize_vi_text(transcript)
        if not norm_text:
            return None
        # Đệm hai đầu dấu cách để bảo đảm chỉ khớp nguyên cụm từ, tránh trùng từ con bên trong
        padded = f" {norm_text} "
        for display_kw, norm_kw in self.keywords:
            if f" {norm_kw} " in padded:
                return display_kw
        return None

    # Chuyển đổi đoạn sóng âm thanh đầu vào thành văn bản tiếng Việt bằng bộ giải mã Zipformer ngoại tuyến.
    def _transcribe(self, waveform: np.ndarray) -> str:
        if self._recognizer is None:
            return ""
        stream = self._recognizer.create_stream()
        stream.accept_waveform(self.sample_rate, waveform)
        self._recognizer.decode_stream(stream)
        return str(stream.result.text or "")

    def detect(self, audio_chunk: np.ndarray, now: Optional[float] = None) -> Optional[str]:
        """
        Đưa đoạn âm thanh 16kHz mới vào cửa sổ trượt và trả về từ khóa khẩn cấp nếu phát hiện.
        - `audio_chunk`: Mảng PCM mới thu từ micro.
        - `now`: Timestamp tùy chọn phục vụ kiểm thử (mặc định dùng `time.time()`).
        - Trả về: Tên từ khóa phát hiện được hoặc `None` (hoặc đang trong thời gian chờ cooldown).
        """
        if not self.ready or audio_chunk is None or audio_chunk.size == 0:
            return None
        now = time.time() if now is None else now
        # Bỏ qua suy luận trong thời gian hồi (cooldown) ngay sau khi vừa phát hiện một từ khóa
        if now - self._last_trigger_at < self.cooldown_sec:
            return None

        wav = np.asarray(audio_chunk, dtype=np.float32)
        if wav.ndim > 1:
            wav = wav.mean(axis=1)

        # Nạp chunk mới vào hàng đợi và loại bỏ các đoạn cũ vượt quá độ dài cửa sổ trượt (window_sec)
        self._chunks.append((now, wav))
        while self._chunks and (now - self._chunks[0][0]) > self.window_sec:
            self._chunks.popleft()

        # Ghép cửa sổ âm thanh, bù độ lợi và nhận dạng văn bản bằng Zipformer offline
        buf = normalize_audio_gain(np.concatenate([chunk for _, chunk in self._chunks]))

        transcript = self._transcribe(buf)
        clean_transcript = transcript.strip() or None
        self.last_transcript = clean_transcript
        if transcript:
            logger.debug("[KeywordSpotter] Transcript: %s", transcript)
        matched = self.match_keyword(transcript)
        if matched:
            # Lưu lại đoạn âm thanh đầy đủ của câu nói trước khi xóa bộ đệm làm bằng chứng
            self.last_audio_window = np.concatenate([chunk for _, chunk in self._chunks]).astype(np.float32, copy=True)
            # Xóa bộ đệm ngay sau khi khớp để tránh kích hoạt lặp lại trên cùng một câu kêu cứu
            self._chunks.clear()
            self._last_trigger_at = now
            return matched
        return None

    def transcribe_waveform(self, audio: np.ndarray) -> Tuple[Optional[str], Optional[str]]:
        """Nhận dạng trực tiếp một đoạn PCM 16kHz làm bằng chứng văn bản (không dùng bộ đệm trượt)."""
        if not self.ready or audio is None or audio.size == 0:
            return None, None
        buf = normalize_audio_gain(audio)
        transcript = self._transcribe(buf).strip()
        if not transcript:
            return None, None
        return self.match_keyword(transcript), transcript
