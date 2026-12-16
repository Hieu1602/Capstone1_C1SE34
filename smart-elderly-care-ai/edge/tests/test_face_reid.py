"""
TỔNG QUAN FILE:
Bộ kiểm thử đơn vị cho mô-đun nhận dạng khuôn mặt `FaceReIDManager` (`src/ai/vision/face_reid.py`).
Kiểm chứng vector đặc trưng 128 chiều, cắt chân dung, căn chỉnh khuôn mặt nghiêng 35 độ, lưu/lọc cache theo mô hình và từ chối ảnh không có mặt ở SFace.
"""
# Bộ kiểm thử đơn vị cho FaceReID kiểm tra embedding 128 chiều, căn chỉnh mặt nghiêng và bộ nhớ đệm.
import asyncio
import base64
import io
import json
import math
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import create_autospec, patch

import cv2
import numpy as np

from src.ai.vision import face_reid
from src.ai.vision.face_reid import (
    FaceReIDManager,
    compute_face_embedding,
    cosine_similarity,
    detect_face_in_portrait,
    extract_face_roi,
    extract_head_bbox_roi,
    sface_embedding,
)
from src.ai.vision.utils import draw_pose


def _draw_synthetic_face(size: int = 160, variant: int = 0) -> np.ndarray:
    """Tạo ảnh khuôn mặt giả lập với các đặc điểm mắt/mũi/miệng khác nhau theo variant."""
    img = np.full((size, size, 3), 210 if variant == 0 else 185, dtype=np.uint8)
    cx, cy = size // 2, size // 2
    cv2.ellipse(img, (cx, cy), (size // 3, int(size * 0.42)), 0, 0, 360, (170, 145, 130), -1)
    if variant == 0:
        cv2.circle(img, (cx - 18, cy - 14), 6, (30, 30, 30), -1)
        cv2.circle(img, (cx + 18, cy - 14), 6, (30, 30, 30), -1)
        cv2.line(img, (cx, cy - 8), (cx, cy + 12), (70, 50, 40), 3)
        cv2.ellipse(img, (cx, cy + 28), (16, 6), 0, 0, 180, (50, 40, 80), 3)
    else:
        cv2.rectangle(img, (cx - 26, cy - 22), (cx - 8, cy - 8), (20, 20, 20), -1)
        cv2.rectangle(img, (cx + 8, cy - 22), (cx + 26, cy - 8), (20, 20, 20), -1)
        cv2.circle(img, (cx, cy + 8), 8, (60, 60, 60), 2)
        cv2.line(img, (cx - 18, cy + 32), (cx + 18, cy + 26), (40, 40, 40), 4)
    return img


# Lớp kiểm thử đơn vị cho mô-đun nhận dạng khuôn mặt FaceReID và bộ nhớ đệm
class FaceReIDTests(unittest.TestCase):
    # Kiểm tra vector đặc trưng khuôn mặt đầu ra có đúng 128 chiều và chuẩn hóa đơn vị
    def test_embedding_is_128d_unit_vector(self):
        face = _draw_synthetic_face(120, variant=0)
        emb = compute_face_embedding(face)
        self.assertEqual(emb.shape, (128,))
        self.assertAlmostEqual(float(np.linalg.norm(emb)), 1.0, places=4)

    # Kiểm tra hàm cắt chân dung loại bỏ được phần nền thừa xung quanh khuôn mặt
    def test_portrait_crop_removes_outer_background(self):
        face = _draw_synthetic_face(160, variant=0)
        portrait = np.full((360, 360, 3), 40, dtype=np.uint8)
        portrait[80:240, 100:260] = face
        cropped = detect_face_in_portrait(portrait)
        self.assertLess(cropped.shape[0], portrait.shape[0])
        self.assertLess(cropped.shape[1], portrait.shape[1])

    # Kiểm tra trích xuất ROI căn chỉnh khuôn mặt nghiêng 35 độ vẫn giữ độ tương đồng cao
    def test_extract_face_roi_aligns_tilted_face(self):
        face = _draw_synthetic_face(160, variant=0)
        canvas = np.full((320, 320, 3), 120, dtype=np.uint8)
        canvas[80:240, 80:240] = face

        # Xoay cả ảnh 35 độ (mô phỏng đầu nghiêng khi té ngã)
        angle = 35.0
        mat = cv2.getRotationMatrix2D((160.0, 160.0), angle, 1.0)
        tilted = cv2.warpAffine(canvas, mat, (320, 320))

        # Xoay tọa độ điểm mốc khuôn mặt theo ma trận biến đổi 2D để tạo dữ liệu kiểm thử đầu nghiêng 35 độ.
        def rot_pt(x, y):
            nx = mat[0, 0] * x + mat[0, 1] * y + mat[0, 2]
            ny = mat[1, 0] * x + mat[1, 1] * y + mat[1, 2]
            return (nx, ny, 0.95)

        kps_upright = [
            (160.0, 160.0, 0.95),  # nose
            (178.0, 146.0, 0.95),  # left_eye
            (142.0, 146.0, 0.95),  # right_eye
            (205.0, 155.0, 0.90),  # left_ear
            (115.0, 155.0, 0.90),  # right_ear
        ]
        kps_tilted = [rot_pt(x, y) for (x, y, _) in kps_upright]

        roi_upright = extract_face_roi(canvas, kps_upright)
        roi_tilted = extract_face_roi(tilted, kps_tilted)
        self.assertIsNotNone(roi_upright)
        self.assertIsNotNone(roi_tilted)

        sim = cosine_similarity(
            compute_face_embedding(roi_upright),  # type: ignore[arg-type]
            compute_face_embedding(roi_tilted),   # type: ignore[arg-type]
        )
        self.assertGreater(sim, 0.70)

    # Kiểm tra nhận dạng phân biệt đúng hồ sơ đã đăng ký ngay cả khi ảnh tối hơn
    def test_identify_face_distinguishes_enrolled_profiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            mgr = FaceReIDManager(cache_file=str(Path(tmp) / "faces.json"), similarity_threshold=0.65, model="hog")
            face_a = _draw_synthetic_face(160, variant=0)
            face_b = _draw_synthetic_face(160, variant=1)
            mgr.enroll_from_image("id-a", "Cu An", face_a)
            mgr.enroll_from_image("id-b", "Cu Binh", face_b)

            # Thay đổi độ sáng nhẹ trên ảnh test của Cụ An
            face_a_dark = np.clip(face_a.astype(np.int16) - 35, 0, 255).astype(np.uint8)
            eid, name, score = mgr.identify_face(face_a_dark)
            self.assertEqual(eid, "id-a")
            self.assertEqual(name, "Cu An")
            self.assertGreaterEqual(score, 0.65)

    # Kiểm tra bộ nhớ đệm tự động loại bỏ embedding nếu được tạo từ mô hình khác
    def test_cache_drops_embeddings_from_other_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "faces.json")
            old = FaceReIDManager(cache_file=path, model="hog")
            old.enroll_elderly("id-a", "Cu An", [1.0] * 128)
            self.assertIn("id-a", FaceReIDManager(cache_file=path, model="hog").enrolled_elderly)
            self.assertEqual(FaceReIDManager(cache_file=path, model="sface").enrolled_elderly, {})

    # Kiểm tra mô hình SFace từ chối đăng ký và nhận dạng trên ảnh xám không có mặt người
    @unittest.skipUnless(face_reid._load_sface(), "Thiếu model YuNet/SFace")
    def test_sface_rejects_images_without_a_real_face(self):
        with tempfile.TemporaryDirectory() as tmp:
            mgr = FaceReIDManager(cache_file=str(Path(tmp) / "faces.json"))
            self.assertEqual(mgr.model, "sface")
            self.assertAlmostEqual(mgr.similarity_threshold, face_reid.SFACE_THRESHOLD)
            blank = np.full((200, 200, 3), 128, dtype=np.uint8)
            self.assertFalse(mgr.enroll_from_image("id-a", "Cu An", blank))
            mgr.enroll_elderly("id-a", "Cu An", np.ones(128, dtype=np.float32))
            self.assertEqual(mgr.identify_face(blank), (None, "Khách / Người nhà", 0.0))

    @unittest.skipUnless(face_reid._load_sface(), "Thiếu model YuNet/SFace")
    def test_sface_downscales_oversized_image_quickly(self):
        huge = np.full((2400, 2400, 3), 128, dtype=np.uint8)
        t0 = time.monotonic()
        self.assertIsNone(sface_embedding(huge))
        self.assertLess(time.monotonic() - t0, 1.5)

    def test_extract_head_bbox_roi_vertical_and_horizontal(self):
        frame = np.zeros((360, 640, 3), dtype=np.uint8)
        vert = extract_head_bbox_roi(frame, (100.0, 40.0, 220.0, 300.0))
        self.assertIsNotNone(vert)
        self.assertLess(vert.shape[0], 130)  # type: ignore[union-attr]
        horiz = extract_head_bbox_roi(frame, (100.0, 200.0, 340.0, 280.0))
        self.assertIsNotNone(horiz)
        self.assertEqual(horiz.shape[:2], (80, 240))  # type: ignore[union-attr]

    def test_draw_pose_matches_tracks_by_iou_not_index(self):
        frame = np.zeros((300, 400, 3), dtype=np.uint8)
        box_a = (20.0, 30.0, 120.0, 250.0)
        box_b = (240.0, 30.0, 340.0, 250.0)
        tr_a = SimpleNamespace(track_id=1, bbox=box_a, posture_state="STANDING", is_elderly=True, person_name="Cu An")
        tr_b = SimpleNamespace(track_id=2, bbox=box_b, posture_state="STANDING", is_elderly=False, person_name="Khách")
        # Đảo thứ tự tracks so với bboxes; nhãn Cu An vẫn phải vẽ ở vùng bên trái (x < 200)
        with patch("src.ai.vision.utils.draw_text_vi") as mock_draw:
            draw_pose(frame, [], [box_a, box_b], tracks=[tr_b, tr_a])
        calls = [(c.args[1], c.args[2][0]) for c in mock_draw.call_args_list]
        self.assertIn(("[Cu An] [STANDING]", 20), calls)
        self.assertIn(("ID:2 [Khách] [STANDING]", 240), calls)

    def test_draw_pose_colors_skeleton_by_person_even_when_fallen(self):
        box, kps = (10.0, 10.0, 190.0, 190.0), [(100.0, 60.0, 0.0)] * 17
        kps[5], kps[6] = (60.0, 100.0, 0.9), (140.0, 100.0, 0.9)  # chỉ vẽ đoạn nối hai vai
        people = {
            "Cu An": dict(is_elderly=True, color=(0, 255, 128)),
            "Người thân: Con B": dict(relative_id="u1", color=(255, 144, 30)),
            "Khách": dict(color=(210, 210, 210)),
        }
        for name, who in people.items():
            for state, box_color in (("STANDING", who["color"]), ("FALLEN", (0, 0, 255))):
                track = SimpleNamespace(
                    track_id=1, bbox=box, posture_state=state, person_name=name,
                    is_elderly=who.get("is_elderly", False), relative_id=who.get("relative_id"),
                )
                drawn = draw_pose(np.zeros((200, 200, 3), dtype=np.uint8), [kps], [box], tracks=[track])
                self.assertEqual(tuple(int(v) for v in drawn[100, 100]), who["color"])
                self.assertEqual(tuple(int(v) for v in drawn[189, 100]), box_color)

    def test_sync_enrolled_faces_uses_face_image_and_origin_fallback(self):
        from src.services.tapo.detectors import CameraFallDetector

        with tempfile.TemporaryDirectory() as tmp:
            cache_path = str(Path(tmp) / "faces.json")
            det = CameraFallDetector(camera_driver=None, recorder=None)
            det.face_manager = FaceReIDManager(cache_file=cache_path, model="hog")

            face_img = _draw_synthetic_face(160, variant=0)
            ok, encoded = cv2.imencode(".jpg", face_img)
            self.assertTrue(ok)
            b64_uri = "data:image/jpeg;base64," + base64.b64encode(encoded.tobytes()).decode("ascii")

            payload = [
                {"elderly_id": "e1", "full_name": "Cu A", "avatar_url": "/static/faces/e1.jpg?v=1", "face_image": b64_uri},
                {"elderly_id": "e2", "full_name": "Cu B", "avatar_url": "/static/faces/e2.jpg?v=1"},
            ]

            class _Resp(io.BytesIO):
                def __init__(self, data: bytes, status: int = 200):
                    super().__init__(data)
                    self.status = status
                def __enter__(self):
                    return self
                def __exit__(self, *args):
                    self.close()

            def fake_urlopen(req, timeout=10):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                if "/enrolled-faces" in url:
                    return _Resp(json.dumps(payload).encode("utf-8"))
                if url.startswith("http://cloud.example:8000/static/faces/e2.jpg"):
                    return _Resp(encoded.tobytes())
                raise OSError("404 on local")

            with patch.dict(os.environ, {
                "CAMERA_DEVICE_ID": "cam-1",
                "VIDEO_INGEST_TOKEN": "t" * 32,
                "EXPO_PUBLIC_API_URL": "http://cloud.example:8000/api/v1",
            }), patch("urllib.request.urlopen", side_effect=fake_urlopen):
                det.sync_enrolled_faces()

            self.assertIn("e1", det.face_manager.enrolled_elderly)
            self.assertIn("e2", det.face_manager.enrolled_elderly)


class GuestFallTests(unittest.IsolatedAsyncioTestCase):
    """Khách và người thân ngã cũng được báo, nhưng không bị ghi nhầm thành người cao tuổi."""

    def test_guest_fall_detected_and_drawn_red_when_elderly_enrolled(self):
        from src.ai.vision.kinematics import PostureState
        from src.ai.vision.pose_detector import Keypoint, PoseDetector
        from src.ai.vision.tracker import TrackedPerson

        det = PoseDetector({"face_blurring": False})
        det.model = object()
        det.backend = "onnx"
        det.tracker.face_manager.enrolled_elderly["e1"] = {"name": "Cu An", "embedding": [0.1] * 128}

        guest_box = (40.0, 120.0, 220.0, 240.0)
        guest_kps = [Keypoint(80.0, 160.0, 0.9) for _ in range(17)]
        guest_track = TrackedPerson(
            track_id=7,
            bbox=guest_box,
            posture_state=PostureState.FALLEN,
            is_fall_alerted=True,
            is_elderly=False,
            person_name="Khách / Người nhà",
        )
        det._preprocess = lambda f: f
        det._infer_onnx = lambda f: []
        det._postprocess = lambda raw, shape: ([guest_box], [guest_kps], [0.95])
        det.tracker.update = lambda *a, **kw: [guest_track]

        frame = np.zeros((300, 300, 3), dtype=np.uint8)
        res = det.detect(frame, now=100.0)
        self.assertEqual(len(res.tracks), 1)
        self.assertTrue(res.is_fall_detected)

        drawn = draw_pose(
            frame,
            [guest_kps],
            [guest_box],
            is_fall=True,
            tracks=[guest_track],
        )
        self.assertEqual(tuple(int(v) for v in drawn[120, 130]), (0, 0, 255))

    async def test_out_of_view_alert_uses_real_mqtt_client_api(self):
        from src.services.mqtt_client import MQTTClient
        from src.services.tapo.detectors import CameraFallDetector

        mqtt = create_autospec(MQTTClient, instance=True)  # gọi hàm không tồn tại sẽ lỗi như khi chạy thật
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        det = CameraFallDetector(camera_driver=None, recorder=SimpleNamespace(directory=Path(folder.name)), mqtt=mqtt)
        det.enabled = True
        # Ở nhà: không báo, và không làm mất lượt báo sau khi chuyển sang chế độ Xa.
        home = SimpleNamespace(tracks=[SimpleNamespace(is_elderly=True, elderly_id="e1", person_name="Cu An")])
        det.check_elderly_out_of_view(home, now=1.0)
        det.check_elderly_out_of_view(SimpleNamespace(tracks=[]), now=50.0)
        mqtt.publish_alert.assert_not_called()
        det.house_away = True
        seen = SimpleNamespace(tracks=[SimpleNamespace(is_elderly=True, elderly_id="e1", person_name="Cu An", face_similarity=0.7)])
        det.check_elderly_out_of_view(seen, now=100.0, frame=np.zeros((48, 64, 3), np.uint8))
        det.check_elderly_out_of_view(SimpleNamespace(tracks=[]), now=200.0)
        mqtt.publish_alert.assert_called_once()
        self.assertEqual(mqtt.publish_alert.call_args.args[0]["alert_type"], "ELDERLY_OUT_OF_VIEW")
        # Kèm ảnh cuối cùng còn thấy cụ
        self.assertTrue((Path(folder.name) / Path(mqtt.publish_alert.call_args.args[0]["thumbnail_url"]).name).is_file())

    async def test_stranger_reported_once_and_only_in_away_mode(self):
        from src.services.mqtt_client import MQTTClient
        from src.services.tapo.detectors import STRANGER_MIN_HITS, CameraFallDetector

        with tempfile.TemporaryDirectory() as tmp:
            mqtt = create_autospec(MQTTClient, instance=True)
            det = CameraFallDetector(camera_driver=None, recorder=SimpleNamespace(directory=Path(tmp)), mqtt=mqtt)
            det.face_manager = SimpleNamespace(enrolled_elderly={"e1": {}})
            frame = np.zeros((40, 40, 3), dtype=np.uint8)
            res = SimpleNamespace(tracks=[SimpleNamespace(stranger_hits=STRANGER_MIN_HITS)])
            det.check_stranger(res, frame, now=100.0)
            mqtt.publish_alert.assert_not_called()
            det.house_away = True
            det.check_stranger(SimpleNamespace(tracks=[SimpleNamespace(stranger_hits=1)]), frame, now=100.0)
            mqtt.publish_alert.assert_not_called()
            det.check_stranger(res, frame, now=100.0)
            det.check_stranger(res, frame, now=200.0)
            mqtt.publish_alert.assert_called_once()
            self.assertEqual(mqtt.publish_alert.call_args.args[0]["alert_type"], "STRANGER_DETECTED")

    def test_tracker_counts_only_clear_faces_unlike_everyone(self):
        from src.ai.vision.tracker import PersonTracker, TrackedPerson

        with tempfile.TemporaryDirectory() as tmp:
            tracker = PersonTracker(face_cache_file=str(Path(tmp) / "f.json"))
            hits = []
            # (điểm với người cao tuổi, với người thân, thấy rõ mặt) -> số lần tính là mặt lạ
            for elderly, relative, clear in ((-0.1, 0.1, True), (0.1, 0.1, True), (0.0, 0.0, True), (0.1, 0.1, False), (0.3, 0.1, True)):
                tracker.face_manager = SimpleNamespace(
                    model="sface", similarity_threshold=0.363, enrolled_elderly={"e": 1}, enrolled_relatives={"r": 1},
                    identify_face=lambda _c, s=elderly: (None, None, s), identify_relative=lambda _c, s=relative: (None, None, s),
                )
                track = TrackedPerson(track_id=1, bbox=(0, 0, 50, 50), stranger_hits=2)
                crop = np.zeros((30, 30, 3), dtype=np.uint8)
                with patch("src.ai.vision.tracker.extract_face_roi", return_value=crop if clear else None), \
                     patch("src.ai.vision.tracker.extract_head_bbox_roi", return_value=crop):
                    tracker._try_identify_face(track, track.bbox, [], 10.0, crop, force=True)
                hits.append(track.stranger_hits)
            self.assertEqual(hits, [3, 3, 2, 2, 0])

    async def test_on_fall_reports_guest_and_relative_without_hiding_elderly(self):
        from src.ai.vision.kinematics import PostureState
        from src.ai.vision.pose_detector import PoseResult
        from src.ai.vision.tracker import TrackedPerson
        from src.services.tapo.detectors import CameraFallDetector

        with tempfile.TemporaryDirectory() as tmp:
            det = CameraFallDetector(camera_driver=None, recorder=SimpleNamespace(directory=Path(tmp)))
            det.face_manager = FaceReIDManager(cache_file=str(Path(tmp) / "faces.json"), model="hog")
            det.face_manager.enrolled_elderly["e1"] = {"name": "Cu An", "embedding": [0.1] * 128}
            published = []
            det.mqtt = SimpleNamespace(publish_alert=lambda p: published.append(p))
            det._save_clip = lambda *a, **kw: None

            frame = np.zeros((240, 320, 3), dtype=np.uint8)
            guest_track = TrackedPerson(
                track_id=2,
                bbox=(10.0, 20.0, 200.0, 120.0),
                posture_state=PostureState.FALLEN,
                is_fall_alerted=True,
                is_elderly=False,
                person_name="Khách / Người nhà",
            )
            await det._on_fall(PoseResult(timestamp=10.0, person_count=1, is_fall_detected=True, tracks=[guest_track]), frame)
            self.assertEqual(len(published), 1)
            self.assertIn("Camera thấy khách", published[0]["message"])
            notes = json.loads(published[0]["notes"])
            self.assertEqual((notes["person_role"], notes["patient_id"], notes["is_patient_matched"]), ("guest", None, False))

            elderly_track = TrackedPerson(
                track_id=1,
                bbox=(10.0, 20.0, 200.0, 120.0),
                posture_state=PostureState.FALLEN,
                is_fall_alerted=True,
                is_elderly=True,
                elderly_id="e1",
                person_name="Cu An",
                face_similarity=0.82,
            )
            await det._on_fall(
                PoseResult(timestamp=11.0, person_count=2, is_fall_detected=True, tracks=[guest_track, elderly_track]),
                frame,
            )
            # Ngay sau cú ngã của khách (chưa hết 10s) người cao tuổi ngã vẫn phải được báo.
            self.assertEqual(len(published), 2)
            self.assertIn("Phát hiện Cu An té ngã", published[1]["message"])
            self.assertEqual(json.loads(published[1]["notes"])["person_role"], "elderly")

            # Người thân ngã khi người cao tuổi vẫn nằm đó: báo đúng người thân, rồi báo tiếp nếu nằm quá 15s.
            det.last_fall_time = 0.0
            relative = TrackedPerson(
                track_id=3, bbox=(10.0, 20.0, 200.0, 120.0), posture_state=PostureState.FALLEN,
                relative_id="u1", person_name="Người thân: Con B", unrecovered_floor_sec=16.0,
            )
            res = PoseResult(timestamp=30.0, person_count=2, is_fall_detected=True, tracks=[elderly_track, relative])
            await det._on_fall(res, frame)
            await det._check_unrecovered_floor(res)
            self.assertEqual(len(published), 4)
            for sent in published[2:]:
                self.assertIn("Camera thấy người thân Con B té ngã", sent["message"])
                self.assertEqual(json.loads(sent["notes"])["person_role"], "relative")
            self.assertEqual(published[2]["id"], published[3]["id"])

    def test_floor_time_stages_survive_lost_track_and_stop_when_person_stands(self):
        """<10s im lặng, 10s HIGH, 15s CRITICAL kể cả khi camera mất dấu người nằm; đứng dậy thì thôi."""
        from types import SimpleNamespace
        from src.ai.vision.kinematics import PostureState
        from src.ai.vision.tracker import TrackedPerson
        from src.services.tapo.detectors import CameraFallDetector

        def run(steps):
            sent = []
            det = CameraFallDetector.__new__(CameraFallDetector)
            det._open_falls, det.face_manager = {}, SimpleNamespace(enrolled_elderly={"e": 1})
            det._sensor_context = lambda: {}
            det.mqtt = SimpleNamespace(publish_alert=lambda p: sent.append((p["alert_level"], p["unrecovered_floor_sec"])))
            for at, tracks in steps:
                asyncio.run(det._check_unrecovered_floor(SimpleNamespace(tracks=tracks), now=100.0 + at))
            return sent

        box = (10.0, 20.0, 200.0, 120.0)
        lying = TrackedPerson(track_id=5, bbox=box, posture_state=PostureState.FALLEN, active_fall_event_id="ev", floor_enter_time=100.0)
        up = TrackedPerson(track_id=5, bbox=box)
        new_up = TrackedPerson(track_id=9, bbox=box)
        other = TrackedPerson(track_id=2, bbox=box)
        self.assertEqual(run([(1, [lying]), (9.9, [lying]), (10, [lying]), (14, [lying]), (15, [lying]), (40, [lying])]), [("HIGH", 10.0), ("CRITICAL", 15.0)])
        self.assertEqual(run([(1, [lying]), (4, []), (10, []), (15, [other])]), [("HIGH", 10.0), ("CRITICAL", 15.0)])
        self.assertEqual(run([(1, [lying]), (10, [lying]), (12, [up]), (16, [])]), [("HIGH", 10.0)])
        self.assertEqual(run([(1, [lying]), (5, [new_up]), (16, [])]), [])

    def test_no_enrolled_elderly_preserves_fallback_fall_detection(self):
        from src.ai.vision.kinematics import PostureState
        from src.ai.vision.pose_detector import Keypoint, PoseDetector
        from src.ai.vision.tracker import TrackedPerson

        det = PoseDetector({"face_blurring": False})
        det.model = object()
        det.backend = "onnx"
        det.tracker.face_manager.enrolled_elderly.clear()

        box = (40.0, 120.0, 220.0, 240.0)
        kps = [Keypoint(80.0, 160.0, 0.9) for _ in range(17)]
        tr = TrackedPerson(track_id=1, bbox=box, posture_state=PostureState.FALLEN, is_fall_alerted=True, is_elderly=False)
        det._preprocess = lambda f: f
        det._infer_onnx = lambda f: []
        det._postprocess = lambda raw, shape: ([box], [kps], [0.95])
        det.tracker.update = lambda *a, **kw: [tr]

        res = det.detect(np.zeros((300, 300, 3), dtype=np.uint8), now=100.0)
        self.assertTrue(res.is_fall_detected)

    # Người thân được hiện tên nhưng không thành người cao tuổi (té ngã báo riêng theo tên họ); gỡ ảnh thì về lại khách.
    def test_relative_avatar_labels_track_without_becoming_elderly(self):
        from src.ai.vision.tracker import PersonTracker

        def uri(image):
            return "data:image/png;base64," + base64.b64encode(cv2.imencode(".png", image)[1].tobytes()).decode()

        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp) / "faces.json"
            tracker = PersonTracker(face_cache_file=str(cache))
            mgr = tracker.face_manager = FaceReIDManager(cache_file=str(cache), similarity_threshold=0.95, model="hog")
            elder, child = _draw_synthetic_face(160, variant=0), _draw_synthetic_face(160, variant=1)
            mgr.enroll_from_image("elder", "Cụ A", elder)
            person = {"user_id": "u1", "full_name": "Con B", "face_image": uri(child)}
            mgr.set_relatives([person, {"user_id": "u2", "full_name": "Ảnh hỏng", "face_image": "data:image/png;base64,AA=="}])
            self.assertNotIn("Con B", cache.read_text(encoding="utf-8"))

            kps = [(80.0, 80.0, 0.9)] * 17
            box = (0.0, 0.0, 160.0, 160.0)
            frame = np.zeros((200, 200, 3), dtype=np.uint8)

            def see(face):
                with patch("src.ai.vision.tracker.extract_face_roi", return_value=detect_face_in_portrait(face)):
                    track = tracker.update([box], [kps], raw_frame=frame)[0]
                    track.face_checked_at = 0.0
                    return track

            track = see(child)
            self.assertEqual((track.person_name, track.is_elderly, track.elderly_id), ("Người thân: Con B", False, None))
            mgr.set_relatives([])
            self.assertEqual(see(child).person_name, "Khách / Người nhà")

            # Người cao tuổi cũng có tài khoản kèm avatar: vẫn phải là người cao tuổi để còn báo động.
            mgr.set_relatives([{**person, "face_image": uri(elder)}])
            track = see(elder)
            self.assertEqual((track.person_name, track.is_elderly), ("Cụ A", True))


if __name__ == "__main__":
    unittest.main()
