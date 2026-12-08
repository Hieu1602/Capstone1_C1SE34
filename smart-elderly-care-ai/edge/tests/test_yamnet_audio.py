"""Unit tests cho YAMNet ONNX SoundClassifier (Va đập & Kêu cứu)."""

from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock

import numpy as np

EDGE_DIR = Path(__file__).resolve().parents[1]
if str(EDGE_DIR) not in sys.path:
    sys.path.insert(0, str(EDGE_DIR))

from src.ai.audio.sound_classifier import (  # noqa: E402
    DISTRESS_CLASSES,
    IMPACT_CLASSES,
    SoundClassifier,
)


LOUD = (0.3 * np.sin(np.linspace(0, 2000, 16000))).astype(np.float32)


# Lớp kiểm thử bộ phân loại âm thanh khẩn cấp sử dụng mô hình YAMNet.
class SoundClassifierTests(unittest.TestCase):
    # Kiểm tra đọc danh sách 521 nhãn YAMNet xử lý đúng dấu phẩy trong ngoặc kép.
    def test_load_class_names_handles_quoted_commas(self):
        csv_path = EDGE_DIR / "src" / "ai" / "audio" / "models" / "yamnet_class_map.csv"
        if not csv_path.exists():
            self.skipTest("yamnet_class_map.csv not present")
        clf = SoundClassifier({"model_path": str(csv_path.parent / "yamnet.onnx")})
        names = clf._load_class_names()
        self.assertEqual(len(names), 521)
        self.assertIn("Crying, sobbing", names)
        self.assertIn("Thump, thud", names)
        self.assertIn("Smash, crash", names)
        self.assertIn("Screaming", names)

    # Hàm trợ giúp tạo SoundClassifier với phiên suy luận ONNX giả lập theo điểm số.
    def _clf(self, names, scores):
        clf = SoundClassifier({"alert_confidence_threshold": 0.25})
        clf._class_names = names
        clf._ort_input_name = "waveform"
        clf._ort_session = MagicMock()
        clf._ort_session.run.return_value = [np.array([scores], dtype=np.float32)]
        return clf

    # Kiểm tra âm thanh nhỏ không kích hoạt suy luận ONNX và không phát cảnh báo.
    def test_quiet_audio_never_alerts(self):
        clf = self._clf(["Speech", "Screaming"], [0.0, 0.95])
        self.assertIsNone(clf.classify_emergency(np.full(16000, 0.005, dtype=np.float32)))
        clf._ort_session.run.assert_not_called()

    # Kiểm tra các tiếng gõ cửa thông thường không bị nhận nhầm là va chạm.
    def test_everyday_knock_and_tap_are_not_impacts(self):
        clf = self._clf(["Knock", "Tap", "Slam", "Glass"], [0.9, 0.9, 0.9, 0.9])
        self.assertIsNone(clf.classify_emergency(LOUD))

    # Kiểm tra bỏ qua tiếng hét khi lẫn tiếng tivi hoặc lời nói bình thường.
    def test_shout_during_tv_or_normal_speech_is_ignored(self):
        names = ["Television", "Speech", "Shout"]
        self.assertIsNone(self._clf(names, [0.9, 0.1, 0.7]).classify_emergency(LOUD))
        self.assertIsNone(self._clf(names, [0.0, 0.8, 0.5]).classify_emergency(LOUD))

    # Kiểm tra âm thanh rên yếu cần lặp lại trong cửa sổ thời gian mới báo.
    def test_weak_distress_needs_repeat_within_window(self):
        clf = self._clf(["Speech", "Groan"], [0.05, 0.45])
        self.assertIsNone(clf.classify_emergency(LOUD, now=100.0))
        self.assertIsNone(clf.classify_emergency(LOUD, now=110.0))  # quá cửa sổ 4s
        ev = clf.classify_emergency(LOUD, now=112.0)
        self.assertIsNotNone(ev)
        self.assertEqual(ev.category, "DISTRESS")

    # Kiểm tra phân loại âm thanh phát hiện đúng sự kiện va chạm và cầu cứu.
    def test_classify_emergency_detects_impact_and_distress(self):
        clf = SoundClassifier({"alert_confidence_threshold": 0.40})
        clf._class_names = ["Speech", "Screaming", "Thump, thud"]
        clf._ort_input_name = "waveform"
        clf._ort_session = MagicMock()

        # Giả lập tiếng kêu cứu (Screaming = 0.82)
        clf._ort_session.run.return_value = [np.array([[0.10, 0.82, 0.08]], dtype=np.float32)]
        ev1 = clf.classify_emergency(LOUD)
        self.assertIsNotNone(ev1)
        self.assertEqual(ev1.class_name, "Screaming")
        self.assertEqual(ev1.category, "DISTRESS")
        self.assertIn(ev1.class_name, DISTRESS_CLASSES)

        # Giả lập tiếng va đập (Thump, thud = 0.71)
        clf._ort_session.run.return_value = [np.array([[0.15, 0.14, 0.71]], dtype=np.float32)]
        ev2 = clf.classify_emergency(LOUD)
        self.assertIsNotNone(ev2)
        self.assertEqual(ev2.class_name, "Thump, thud")
        self.assertEqual(ev2.category, "IMPACT")
        self.assertIn(ev2.class_name, IMPACT_CLASSES)

        # Giả lập âm thanh bình thường (Speech = 0.90) -> None
        clf._ort_session.run.return_value = [np.array([[0.90, 0.05, 0.05]], dtype=np.float32)]
        ev3 = clf.classify_emergency(LOUD)
        self.assertIsNone(ev3)


# Lớp kiểm thử chọn sự kiện âm thanh trong khoảng thời gian trước khi ngã.
class FallAudioWindowTests(unittest.TestCase):
    # Kiểm tra chọn đúng sự kiện âm thanh mạnh nhất nằm trong cửa sổ trước ngã.
    def test_picks_strongest_audio_event_in_window_before_fall(self):
        from types import SimpleNamespace
        from src.ai.audio.sound_classifier import AudioAlertEvent
        from src.services.tapo_camera import recent_audio_event
        events = [AudioAlertEvent(85.0, "Bang", 0.9, "IMPACT"),          # quá 10s trước
                  AudioAlertEvent(95.0, "Thump, thud", 0.5, "IMPACT"),
                  AudioAlertEvent(97.0, "Screaming", 0.7, "DISTRESS"),
                  AudioAlertEvent(101.0, "Bang", 0.99, "IMPACT")]       # sau thời điểm ngã
        det = SimpleNamespace(recent_events=events)
        self.assertEqual(recent_audio_event(det, 100.0).class_name, "Screaming")
        self.assertIsNone(recent_audio_event(SimpleNamespace(recent_events=[]), 100.0))
        self.assertIsNone(recent_audio_event(None, 100.0))
