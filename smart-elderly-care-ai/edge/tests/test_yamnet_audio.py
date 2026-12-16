"""
TỔNG QUAN FILE:
Bộ unit test cho bộ phân loại âm thanh khẩn cấp `SoundClassifier` (YAMNet ONNX) và nhận diện từ khóa tiếng Việt `VietnameseKeywordSpotter` (Zipformer).
Kiểm tra lọc tiếng TV/nói chuyện thường, lặp lại tiếng rên, cửa sổ âm thanh trước ngã và cooldown từ khóa.

Unit tests cho YAMNet ONNX SoundClassifier (Va đập & Kêu cứu).
"""

from pathlib import Path
import sys
import time
import unittest
from unittest.mock import MagicMock

import numpy as np

EDGE_DIR = Path(__file__).resolve().parents[1]
if str(EDGE_DIR) not in sys.path:
    sys.path.insert(0, str(EDGE_DIR))

from src.ai.audio.keyword_spotter import VietnameseKeywordSpotter, normalize_vi_text  # noqa: E402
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
        ev_recent = recent_audio_event(det, 100.0)
        assert ev_recent is not None
        self.assertEqual(ev_recent.class_name, "Screaming")
        self.assertIsNone(recent_audio_event(SimpleNamespace(recent_events=[]), 100.0))
        self.assertIsNone(recent_audio_event(None, 100.0))


# Bộ kiểm thử đơn vị xác minh chuẩn hóa tiếng Việt, khớp từ khóa khẩn cấp, cooldown và nhận diện Zipformer thực tế.
class VietnameseKeywordSpotterTests(unittest.TestCase):
    # Kiểm tra chuẩn hóa văn bản tiếng Việt bỏ dấu thanh nhưng giữ nguyên nguyên âm đặc trưng để phân biệt nghĩa.
    def test_normalize_vi_text_handles_tones_and_keeps_vowels(self):
        self.assertEqual(normalize_vi_text("  Đau quá, cứu tôi với! "), "đau qua cưu tôi vơi")
        self.assertNotEqual(normalize_vi_text("đầu quá"), normalize_vi_text("đau quá"))

    # Kiểm tra bộ khớp từ khóa chỉ kích hoạt đúng ranh giới từ hoàn chỉnh, tránh nhận nhầm các cụm từ ghép khác.
    def test_match_keyword_respects_word_boundaries(self):
        spotter = VietnameseKeywordSpotter({"vi_keywords": ["ngã rồi", "đau quá"]})
        self.assertEqual(spotter.match_keyword("Trời ơi tôi bị ngã rồi"), "ngã rồi")
        self.assertIsNone(spotter.match_keyword("Đi qua ngã tư đường"))
        self.assertIsNone(spotter.match_keyword("bắt đầu quá trình"))

        default_spotter = VietnameseKeywordSpotter({})
        self.assertEqual(default_spotter.match_keyword("Tôi bị ngã rồi"), "ngã rồi")
        self.assertEqual(default_spotter.match_keyword("Tôi bị ngã"), "bị ngã")
        self.assertEqual(default_spotter.match_keyword("Tôi không đứng dậy được"), "không đứng dậy được")
        self.assertEqual(default_spotter.match_keyword("Có ai không giúp với"), "có ai không")
        self.assertIsNone(default_spotter.match_keyword("Đi qua ngã tư đường"))

    # Kiểm tra nhận diện từ khóa khẩn cấp qua cửa sổ trượt và chặn lặp lại cảnh báo trong thời gian cooldown.
    def test_rolling_window_and_cooldown(self):
        spotter = VietnameseKeywordSpotter({"vi_keywords": ["cứu tôi"], "keyword_cooldown_sec": 4.0})
        spotter._recognizer = object()
        transcripts = iter(["cứu", "cứu tôi với", "cứu tôi với"])
        setattr(spotter, "_transcribe", lambda buf: next(transcripts))

        self.assertIsNone(spotter.detect(LOUD, now=10.0))
        self.assertEqual(spotter.detect(LOUD, now=11.0), "cứu tôi")
        # Trong thời gian cooldown không lặp lại báo động
        self.assertIsNone(spotter.detect(LOUD, now=12.0))

    # Kiểm tra bộ phân loại âm thanh bỏ qua tiếng TV khi nhận diện từ khóa và chỉ kích hoạt với tiếng người nói.
    def test_sound_classifier_gates_keyword_spotting_by_speech_and_media(self):
        clf = SoundClassifier({"alert_confidence_threshold": 0.25})
        clf._class_names = ["Television", "Speech", "Silence"]
        clf._ort_input_name = "waveform"
        clf._ort_session = MagicMock()

        spotter = VietnameseKeywordSpotter({"vi_keywords": ["cứu tôi"]})
        spotter._recognizer = object()
        setattr(spotter, "_transcribe", lambda buf: "CỨU TÔI VỚI")
        clf._keyword_spotter = spotter

        # Khi top class là Television -> bỏ qua cả keyword spotting
        clf._ort_session.run.return_value = [np.array([[0.85, 0.40, 0.05]], dtype=np.float32)]
        self.assertIsNone(clf.classify_emergency(LOUD, now=10.0))

        # Khi là tiếng nói bình thường (YAMNet không bắt Screaming) -> keyword spotter bắt "cứu tôi"
        clf._ort_session.run.return_value = [np.array([[0.05, 0.85, 0.10]], dtype=np.float32)]
        ev = clf.classify_emergency(LOUD, now=11.0)
        self.assertIsNotNone(ev)
        self.assertEqual(ev.category, "DISTRESS")
        self.assertEqual(ev.class_name, "Từ khóa: cứu tôi")

    def test_keyword_heard_when_yamnet_mislabels_the_shout(self):
        """Hét sát micro bị YAMNet xếp "Crowd"/"Thump" vẫn phải nghe ra "cứu tôi"."""
        for label in ("Crowd", "Thump, thud"):
            clf = SoundClassifier()
            clf._class_names = [label, "Speech"]
            clf._ort_input_name = "waveform"
            clf._ort_session = MagicMock()
            clf._ort_session.run.return_value = [np.array([[0.9, 0.04]], dtype=np.float32)]
            spotter = VietnameseKeywordSpotter({"vi_keywords": ["cứu tôi"]})
            spotter._recognizer = object()
            setattr(spotter, "_transcribe", lambda buf: "CỨU TÔI")
            clf._keyword_spotter = spotter
            ev = clf.classify_emergency(LOUD, now=11.0)
            self.assertEqual((ev.category, ev.keyword), ("DISTRESS", "cứu tôi"), label)

    def test_silent_camera_mic_is_reported_not_active(self):
        """Camera còn hình mà không gửi tiếng thì phải báo, không được coi là đang nghe."""
        from src.services.tapo import detectors as d
        cam = MagicMock()
        cam.is_connected.return_value = True
        ad = d.CameraAudioDetector.__new__(d.CameraAudioDetector)
        ad.enabled, ad.classifier = True, object()
        ad._last_chunk_at, ad._deaf_warned_at = time.monotonic(), float("-inf")
        fall = d.CameraFallDetector.__new__(d.CameraFallDetector)
        fall.enabled, fall.camera, fall.get_active_driver_fn, fall.audio_detector = True, cam, None, ad
        self.assertTrue(fall._sensor_context()["audio_active"])
        ad._last_chunk_at -= d.AUDIO_LOST_SEC + 1
        self.assertFalse(fall._sensor_context()["audio_active"])
        with self.assertLogs(d.LOG, "ERROR") as logs:
            ad._warn_if_deaf(cam)
            ad._warn_if_deaf(cam)
        self.assertEqual(len(logs.output), 1)

    # Kiểm thử đầu cuối mô hình Zipformer tiếng Việt với file wav mẫu nếu thư mục model tồn tại trên máy.
    def test_real_zipformer_end_to_end_if_model_present(self):
        import wave
        model_dir = EDGE_DIR / "src" / "ai" / "audio" / "models" / "zipformer-vi"
        wav_path = model_dir / "test_wavs" / "2.wav"
        if not wav_path.is_file():
            self.skipTest("zipformer-vi model/test_wavs not present")
        spotter = VietnameseKeywordSpotter({"keyword_model_dir": str(model_dir), "vi_keywords": ["âm lượng"]})
        self.assertTrue(spotter.load_model())
        with wave.open(str(wav_path), "rb") as wf:
            samples = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        self.assertEqual(spotter.detect(samples, now=50.0), "âm lượng")


class DecisionMatrixAudioMappingTests(unittest.TestCase):
    """Kiểm tra DecisionMatrix nhận đúng nhãn thực tế của SoundClassifier (YAMNet + Zipformer)."""

    def test_accepts_real_yamnet_and_keyword_labels_for_fall_confirmation(self):
        from src.fusion.decision_matrix import AlertLevel, AlertType, DecisionMatrix, SensorSignals

        for label in ("Thump, thud", "Breaking", "Groan", "Từ khóa: cứu tôi"):
            dm = DecisionMatrix({"fall_detection_min_sources": 2, "alert_debounce_sec": 0.0})
            res = dm.evaluate(
                SensorSignals(
                    fall_detected_camera=True,
                    emergency_sound_detected=True,
                    audio_class=label,
                    audio_confidence=0.8,
                )
            )
            self.assertIsNotNone(res)
            self.assertEqual(res.alert_type, AlertType.FALL_DETECTED)
            self.assertEqual(res.alert_level, AlertLevel.CRITICAL)
            self.assertIn("audio_ai", res.sources)


class AudioSystemResilienceTests(unittest.IsolatedAsyncioTestCase):
    """Kiểm thử vòng đời EdgeApp, lỗi micro mất kết nối, và độc lập với Camera AI."""

    async def test_sound_classifier_survives_unavailable_mic_and_chunk_error(self):
        import types
        clf = SoundClassifier({"keyword_detection_enabled": False})
        fake_sd = types.SimpleNamespace(
            InputStream=MagicMock(side_effect=RuntimeError("PortAudioError: No microphone"))
        )
        orig_import = __import__

        def _mock_import(name, *args, **kwargs):
            if name == "sounddevice":
                return fake_sd
            return orig_import(name, *args, **kwargs)

        with unittest.mock.patch("builtins.__import__", side_effect=_mock_import):
            await clf.start(lambda ev: None)
        self.assertFalse(clf._running)

        # Lỗi khi xử lý 1 chunk (vd: buffer hỏng) không làm sập vòng lặp
        clf.classify_emergency = MagicMock(side_effect=ValueError("corrupt chunk"))
        await clf._process_chunk(LOUD)

    async def test_edge_app_start_stop_and_camera_works_without_audio(self):
        import asyncio
        from unittest.mock import AsyncMock, patch
        from src.ai.audio.sound_classifier import AudioAlertEvent
        from src.app import EdgeApp
        from src.fusion.decision_matrix import AlertType

        cfg = {
            "camera": {"fps": 10, "resolution": {"width": 320, "height": 240}},
            "thermal": {"poll_interval_sec": 1.0},
            "ble": {"enabled": False},
            "ai": {"vision": {}, "audio": {"keyword_detection_enabled": False}},
            "fusion": {"fall_detection_min_sources": 1, "alert_debounce_sec": 0.0, "ring_buffer_duration_sec": 2},
            "thresholds": {},
            "mqtt": {},
            "speaker": {"reminder_schedule": []},
            "streaming": {"enabled": False},
        }
        with (
            patch("src.app.CameraDriver") as mock_cam,
            patch("src.app.ThermalAMG8833Driver"),
            patch("src.app.BLEBandDriver") as mock_ble,
            patch("src.app.PoseDetector"),
            patch("src.app.SoundClassifier") as mock_sc_cls,
            patch("src.app.MQTTClient"),
            patch("src.app.LocalSpeaker") as mock_spk,
            patch("src.app.RTSPStreamer"),
            patch("src.app.AlertDispatcher") as mock_disp,
        ):
            mock_cam.return_value.get_latest_frame.return_value = None
            mock_ble.return_value.disconnect = AsyncMock(return_value=None)
            mock_spk.return_value.run_scheduled_reminders = AsyncMock(return_value=None)
            mock_disp.return_value.dispatch = AsyncMock(return_value=None)

            sc_inst = mock_sc_cls.return_value
            async def _fake_sc_start(cb):
                while not app._shutdown_event.is_set():
                    await asyncio.sleep(0.02)
            sc_inst.start = AsyncMock(side_effect=_fake_sc_start)

            app = EdgeApp(cfg)
            app._thermal_loop = AsyncMock(return_value=None)
            app._heartbeat_loop = AsyncMock(return_value=None)

            task = asyncio.create_task(app.start())
            await asyncio.sleep(0.06)
            sc_inst.start.assert_called_once()

            # Camera vẫn phát hiện té ngã khi Audio AI không có tín hiệu
            app._signals.fall_detected_camera = True
            app._signals.emergency_sound_detected = False
            await app._evaluate_and_alert()
            dispatched = mock_disp.return_value.dispatch.call_args[0][0]
            self.assertEqual(dispatched.alert_type, AlertType.FALL_DETECTED)

            # Audio AI báo động -> cập nhật Signal và hết hạn sau >10s
            await app._on_audio_alert(AudioAlertEvent(1.0, "Screaming", 0.85, "DISTRESS"))
            self.assertTrue(app._signals.emergency_sound_detected)
            app._last_audio_alert_at = 0.0
            app._signals.fall_detected_camera = False
            await app._evaluate_and_alert()
            self.assertFalse(app._signals.emergency_sound_detected)

            await app.stop()
            await asyncio.wait_for(task, timeout=2.0)
            sc_inst.stop.assert_called_once()


class AudioEvidenceTests(unittest.TestCase):
    """Kiểm tra lưu file WAV bằng chứng, giữ nguyên văn lời nói và không hú còi sớm ở Edge."""

    def test_keyword_spotter_preserves_transcript_and_audio_window(self):
        spotter = VietnameseKeywordSpotter({"vi_keywords": ["cứu tôi"], "keyword_cooldown_sec": 0.0})
        spotter._recognizer = object()
        setattr(spotter, "_transcribe", lambda buf: "cứu tôi với tôi bị ngã")

        kw = spotter.detect(LOUD, now=100.0)
        self.assertEqual(kw, "cứu tôi")
        self.assertEqual(spotter.last_transcript, "cứu tôi với tôi bị ngã")
        self.assertIsNotNone(spotter.last_audio_window)
        self.assertEqual(len(spotter.last_audio_window), len(LOUD))

    def test_save_audio_wav_and_send_alert_evidence(self):
        import json
        import tempfile
        import wave
        from types import SimpleNamespace
        from src.ai.audio.sound_classifier import AudioAlertEvent
        from src.services.tapo.detectors import CameraFallDetector, _save_audio_wav

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            wav_file = tmp_dir / "sample.wav"
            self.assertTrue(_save_audio_wav(LOUD, wav_file))
            with wave.open(str(wav_file), "rb") as wf:
                self.assertEqual(wf.getnchannels(), 1)
                self.assertEqual(wf.getframerate(), 16000)
                self.assertEqual(wf.getnframes(), len(LOUD))

            published = []
            siren_called = False

            def _siren():
                nonlocal siren_called
                siren_called = True

            det = CameraFallDetector.__new__(CameraFallDetector)
            det.mqtt = SimpleNamespace(publish_alert=lambda p: published.append(p))
            det.recorder = SimpleNamespace(directory=tmp_dir)
            det.on_fall_alert = _siren
            det.audio_detector = SimpleNamespace(
                recent_events=[
                    AudioAlertEvent(
                        timestamp=998.0,
                        class_name="Từ khóa: cứu tôi",
                        confidence=0.92,
                        category="DISTRESS",
                        audio_snapshot=LOUD,
                        transcript="cứu tôi với",
                        keyword="cứu tôi",
                    )
                ]
            )

            det._send_alert(
                event_id="evt-1",
                confidence=0.9,
                timestamp=1000.0,
                clip_name="evt-1.mp4",
                clip_path=tmp_dir / "evt-1.mp4",
            )
            self.assertFalse(siren_called)
            self.assertEqual(len(published), 1)
            payload = published[0]
            self.assertEqual(payload["audio_url"], "/recordings/evt-1.wav")
            self.assertTrue((tmp_dir / "evt-1.wav").is_file())
            self.assertIn("cứu tôi với", payload["message"])
            audio_notes = json.loads(payload["notes"])["audio"]
            self.assertEqual(audio_notes["transcript"], "cứu tôi với")
            self.assertEqual(audio_notes["keyword"], "cứu tôi")
            self.assertEqual(audio_notes["audio_url"], "/recordings/evt-1.wav")


class FalsePositiveFilterRegressionTests(unittest.IsolatedAsyncioTestCase):
    """Kiểm thử hồi quy chặn âm thanh môi trường / thú nuôi / báo giả từ log thực tế Tapo."""

    def _clf_pairs(self, pairs):
        names = [n for n, _ in pairs]
        scores = [s for _, s in pairs]
        clf = SoundClassifier({"alert_confidence_threshold": 0.25})
        clf._class_names = names
        clf._ort_input_name = "waveform"
        clf._ort_session = MagicMock()
        clf._ort_session.run.return_value = [np.array([scores], dtype=np.float32)]
        return clf

    def test_ignores_real_log_false_positives_and_whimper(self):
        false_positives = [
            [("Pig", 0.75), ("Oink", 0.63), ("Screaming", 0.38)],
            [("Screaming", 0.81), ("Buzzer", 0.44), ("Alarm", 0.27)],
            [("Wail, moan", 0.62), ("Squeak", 0.44), ("Owl", 0.37)],
            [("Howl", 0.47), ("Screaming", 0.29), ("Dog", 0.27)],
            [("Whimper", 0.85), ("Speech", 0.05)],
        ]
        for pairs in false_positives:
            clf = self._clf_pairs(pairs)
            self.assertIsNone(clf.classify_emergency(LOUD, now=100.0), f"Should ignore {pairs}")
            self.assertIsNone(clf.classify_emergency(LOUD, now=101.0), f"Should ignore repeat {pairs}")

    async def test_standalone_gate_blocks_raw_groan_impact_and_single_scream(self):
        from types import SimpleNamespace
        from src.ai.audio.sound_classifier import AudioAlertEvent, CLASS_VI_LABELS
        from src.services.tapo.detectors import CameraAudioDetector

        det = CameraAudioDetector.__new__(CameraAudioDetector)
        published = []
        det.fall_detector = SimpleNamespace(
            mqtt=SimpleNamespace(publish_alert=lambda p: published.append(p)),
            frame_buffer=[],
            _compute_buffer_fps=lambda _: 10.0,
            _frame_times=[],
        )
        det.last_event_time = 0.0
        det.standalone_cooldown_sec = 120.0
        det._standalone_scream_hits = []
        det.event_count = 0

        # Va đập chỉ gửi gói fusion_only (không gửi cảnh báo độc lập); rên và Screaming 1 nhịp bị giữ lại
        await det._handle_audio_event(AudioAlertEvent(200.0, "Thump, thud", 0.80, "IMPACT"), CLASS_VI_LABELS, now=200.0)
        await det._handle_audio_event(AudioAlertEvent(201.0, "Groan", 0.85, "DISTRESS"), CLASS_VI_LABELS, now=201.0)
        await det._handle_audio_event(AudioAlertEvent(202.0, "Screaming", 0.85, "DISTRESS"), CLASS_VI_LABELS, now=202.0)
        standalone = [p for p in published if not p.get("fusion_only")]
        self.assertEqual(len(standalone), 0)
        self.assertEqual([p.get("alert_type") for p in published], ["ACOUSTIC_IMPACT"])

        # Nhịp Screaming thứ 2 trong 6s mới phát 1 cảnh báo độc lập; nhịp thứ 3 trong cooldown bị chặn
        await det._handle_audio_event(AudioAlertEvent(204.0, "Screaming", 0.85, "DISTRESS"), CLASS_VI_LABELS, now=204.0)
        await det._handle_audio_event(AudioAlertEvent(205.0, "Screaming", 0.85, "DISTRESS"), CLASS_VI_LABELS, now=205.0)
        standalone = [p for p in published if not p.get("fusion_only")]
        self.assertEqual(len(standalone), 1)

        # Từ khóa tiếng Việt sau khi hết cooldown phát ngay
        await det._handle_audio_event(
            AudioAlertEvent(350.0, "Từ khóa: cứu tôi", 0.90, "DISTRESS", keyword="cứu tôi", transcript="cứu tôi với"),
            CLASS_VI_LABELS,
            now=350.0,
        )
        standalone = [p for p in published if not p.get("fusion_only")]
        self.assertEqual(len(standalone), 2)
        self.assertIn("cứu tôi với", standalone[1]["message"])

        # Trong thời gian chờ vẫn gửi nếu camera đang thấy người nằm sàn, để xác nhận cú ngã
        cry = AudioAlertEvent(370.0, "Từ khóa: cứu tôi", 0.90, "DISTRESS", keyword="cứu tôi")
        await det._handle_audio_event(cry, CLASS_VI_LABELS, now=370.0)
        self.assertEqual(len([p for p in published if not p.get("fusion_only")]), 2)
        det.fall_detector._open_falls = {"fall-1": {}}
        await det._handle_audio_event(cry, CLASS_VI_LABELS, now=370.0)
        self.assertEqual(len([p for p in published if not p.get("fusion_only")]), 3)

    async def test_cry_alert_carries_photo_clip_and_recording(self):
        """Cảnh báo kêu cứu phải kèm ảnh, clip đúng mã sự cố và đoạn ghi âm."""
        import json
        import tempfile
        import threading
        from types import SimpleNamespace
        from src.ai.audio.sound_classifier import CLASS_VI_LABELS, AudioAlertEvent
        from src.services.tapo.detectors import CameraAudioDetector, CameraFallDetector

        published = []
        with tempfile.TemporaryDirectory() as tmp:
            fall = CameraFallDetector(None, SimpleNamespace(directory=Path(tmp)))
            fall.mqtt = SimpleNamespace(publish_alert=published.append)
            fall.frame_buffer.extend(np.full((48, 64, 3), i, np.uint8) for i in range(20))
            det = CameraAudioDetector.__new__(CameraAudioDetector)
            det.fall_detector, det.last_event_time, det.event_count = fall, 0.0, 0
            event = AudioAlertEvent(500.0, "Từ khóa: cứu tôi", 0.9, "DISTRESS", keyword="cứu tôi", audio_url="/recordings/audio_1.wav")
            await det._handle_audio_event(event, CLASS_VI_LABELS, now=500.0)
            for thread in threading.enumerate():
                if thread is not threading.current_thread() and getattr(thread, "_target", None) == fall._save_clip:
                    thread.join(20)

            alert = published[0]
            for field in ("thumbnail_url", "video_clip_url"):
                self.assertIn(alert["id"], alert[field])
                self.assertGreater((Path(tmp) / Path(alert[field]).name).stat().st_size, 0)
            notes = json.loads(alert["notes"])
            self.assertEqual((notes["audio_url"], notes["person_in_view"]), ("/recordings/audio_1.wav", False))

    def test_distress_ml_does_not_spoof_scream_from_speech_clapping_or_singing(self):
        clf = SoundClassifier({"alert_confidence_threshold": 0.25})
        cases = [
            ([("Speech", 0.34), ("Screaming", 0.28), ("Shout", 0.06)], 0.97),
            ([("Synthetic singing", 0.33), ("Alarm", 0.15), ("Siren", 0.14)], 0.99),
            ([("Hands", 0.55), ("Clapping", 0.33), ("Speech", 0.11)], 0.95),
            ([("Speech", 0.52), ("Inside, small room", 0.09), ("Screaming", 0.09)], 0.92),
        ]
        for pairs, ml_prob in cases:
            clf._classify_with_distress = MagicMock(return_value=(pairs, ml_prob))
            self.assertIsNone(clf.classify_emergency(LOUD, now=500.0), f"False positive on {pairs}")
            self.assertIsNone(clf.classify_emergency(LOUD, now=501.0), f"Repeat false positive on {pairs}")

        # Nếu Screaming thật đạt ngưỡng vừa phải (0.56) kèm distress_ml cao (0.95), confidence vẫn giữ nguyên 0.56 (< 0.75)
        clf._distress_hits = []
        clf._classify_with_distress = MagicMock(return_value=([("Screaming", 0.56), ("Speech", 0.10)], 0.95))
        self.assertIsNone(clf.classify_emergency(LOUD, now=600.0))
        ev = clf.classify_emergency(LOUD, now=601.0)
        self.assertIsNotNone(ev)
        self.assertEqual(ev.class_name, "Screaming")
        self.assertAlmostEqual(ev.confidence, 0.56, places=4)

    def test_real_audio_distress_onnx_loads_and_scores_with_yamnet(self):
        yamnet_onnx = EDGE_DIR / "src" / "ai" / "audio" / "models" / "yamnet.onnx"
        distress_onnx = EDGE_DIR / "src" / "ai" / "audio" / "models" / "audio_distress.onnx"
        if not yamnet_onnx.is_file() or not distress_onnx.is_file():
            self.skipTest("yamnet.onnx or audio_distress.onnx not present")

        clf = SoundClassifier({"keyword_detection_enabled": False})
        clf.load_model()
        self.assertIsNotNone(clf._distress_session)
        results, prob = clf._classify_with_distress(LOUD)
        self.assertEqual(len(results), 521)
        self.assertIsNotNone(prob)
        self.assertGreaterEqual(prob, 0.0)
        self.assertLessEqual(prob, 1.0)
