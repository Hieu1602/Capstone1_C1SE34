"""
TỔNG QUAN FILE: Bộ kiểm thử hợp nhất đa phương thức cho cảnh báo té ngã (Sensor Fusion & Escalation).

- Vai trò: Kiểm chứng logic kết hợp cảnh báo té ngã từ Camera AI với chỉ số sinh hiệu từ đồng hồ thông minh,
  đường nền cá nhân (baseline HR/SpO2), tín hiệu âm thanh (tiếng kêu cứu DISTRESS / va đập IMPACT)
  và cơ chế đánh giá lại trước khi leo thang cảnh báo (`escalation_service`).
- Đối tượng được kiểm thử / Fixture chính:
  + `app.services.fall_watch_fusion`: Các hàm `assess_watch`, `apply_to_alert`, `fuse_fall_with_watch`.
  + `app.services.escalation_service`: Các hàm `get_fall_escalation_delay`, `recheck_vitals_recovery`.
  + Helper `vitals(...)` tạo dữ liệu sinh hiệu giả lập với mốc thời gian cố định `NOW = 1_000_000.0`.
- Các nhóm test case:
  1. `AssessWatchTests`: Đánh giá đồng hồ không hoạt động, ngưỡng HR/SpO2 tĩnh và biến động so với baseline.
  2. `ApplyTests`: Cập nhật mức độ cảnh báo (`CRITICAL` vs `HIGH`), độ tin cậy và cấu trúc `notes`.
  3. `FuseTests`: Truy vấn DB/Redis để ghép đúng đồng hồ theo bệnh nhân hoặc đa đồng hồ chưa rõ danh tính.
  4. `AudioFusionTests`: Hợp nhất thêm tín hiệu âm thanh kêu cứu / va đập và thời gian trễ leo thang.
  5. `EscalationRecheckTests`: Đánh giá lại sinh hiệu trước khi leo thang sự cố mức `HIGH` hoặc `CRITICAL`.
"""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from app.services import escalation_service
from app.services import fall_watch_fusion as fusion

NOW = 1_000_000.0


def vitals(hr=80, spo2=98, age=10, **extra):
    """Hàm trợ giúp tạo dict dữ liệu sinh hiệu giả lập từ đồng hồ tại thời điểm `NOW - age` giây."""
    return {"heart_rate": hr, "spo2": spo2, "cached_at": NOW - age, **extra}


class AssessWatchTests(unittest.TestCase):
    """Nhóm test kiểm tra hàm `assess_watch` phân tích tính hợp lệ và độ bất thường của dữ liệu đồng hồ."""

    def test_inactive_watch_is_ignored(self):
        """Kiểm tra `assess_watch` trả về `None` khi thiếu dữ liệu, dữ liệu quá cũ, không đeo hoặc thiếu cả HR và SpO2."""
        self.assertIsNone(fusion.assess_watch(None, NOW))
        self.assertIsNone(fusion.assess_watch(vitals(age=600), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(is_worn=False), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(hr=None, spo2=None), NOW))

    def test_abnormal_and_normal_vitals(self):
        """Kiểm tra phân loại sinh hiệu bình thường và bất thường theo các ngưỡng tĩnh (HR cao/thấp, SpO2 tụt)."""
        self.assertFalse(fusion.assess_watch(vitals(), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=135), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=45), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(spo2=91), NOW)["abnormal"])

    def test_baseline_delta_detects_sudden_hr_or_spo2_change(self):
        """Kiểm tra phát hiện biến động đột ngột HR hoặc SpO2 so với đường nền cá nhân dù chỉ số vẫn nằm trong ngưỡng tĩnh."""
        # HR 95 vẫn trong [50, 120] nhưng tăng +25 bpm so với nền 70 -> bất thường
        res_hr = fusion.assess_watch(vitals(hr=95, spo2=98), NOW, baseline_hr=70, baseline_spo2=98)
        self.assertTrue(res_hr["abnormal"])
        self.assertIn("biến động +25 bpm", res_hr["reasons"][0])

        # SpO2 95 >= 94 nhưng tụt 4% so với nền 99 -> bất thường
        res_spo2 = fusion.assess_watch(vitals(hr=75, spo2=95), NOW, baseline_hr=75, baseline_spo2=99)
        self.assertTrue(res_spo2["abnormal"])
        self.assertIn("SpO2 tụt 4%", res_spo2["reasons"][0])

        # Dao động nhỏ không kích hoạt
        res_ok = fusion.assess_watch(vitals(hr=80, spo2=97), NOW, baseline_hr=72, baseline_spo2=98)
        self.assertFalse(res_ok["abnormal"])

    def test_custom_device_thresholds_mark_hr_abnormal(self):
        """Kiểm tra ngưỡng tùy chỉnh (vd hr_high=90) đánh dấu HR=95 là bất thường."""
        res = fusion.assess_watch(vitals(hr=95, spo2=98), NOW, hr_low=50, hr_high=90, spo2_low=90)
        self.assertTrue(res["abnormal"])
        self.assertIn("nhịp tim 95 bpm", res["reasons"][0])
        self.assertEqual(res["thresholds"]["hr_high"], 90)


class ApplyTests(unittest.TestCase):
    """Nhóm test kiểm tra hàm `apply_to_alert` cập nhật payload cảnh báo dựa trên kết quả đánh giá đồng hồ."""

    def test_abnormal_vitals_confirm_critical(self):
        """Kiểm tra khi sinh hiệu bất thường: giữ nguyên mức `CRITICAL`, không bị lọc bỏ, gộp `smartband` và giữ field cũ trong `notes`."""
        payload = {"alert_level": "CRITICAL", "confidence": 0.7, "message": "Ngã", "sources": ["camera"], "notes": '{"a": 1}'}
        confirmed = fusion.apply_to_alert(payload, fusion.assess_watch(vitals(hr=135, spo2=91), NOW), watch_device_id="w-1")
        self.assertTrue(confirmed)
        self.assertFalse(payload["suppressed"])
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertEqual(payload["sources"], ["camera", "smartband"])
        self.assertIn("SpO2 91%", payload["message"])
        notes = json.loads(payload["notes"])
        self.assertEqual(notes["a"], 1)
        self.assertEqual(notes["fusion"]["watch_device_id"], "w-1")

    def test_normal_vitals_suppress_suspected_fall(self):
        """Kiểm tra khi có nhịp tim đồng hồ bình thường -> lọc bỏ cảnh báo nghi ngờ (`suppressed=True`) và giữ raw_notes."""
        payload = {"alert_level": "CRITICAL", "message": "Ngã", "notes": "not json"}
        confirmed = fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertFalse(confirmed)
        self.assertTrue(payload["suppressed"])
        notes = json.loads(payload["notes"])
        self.assertEqual(notes["raw_notes"], "not json")
        self.assertEqual(notes["fusion"]["suppression_reason"], "watch_vitals_normal")


class FuseTests(unittest.IsolatedAsyncioTestCase):
    """Nhóm test bất đồng bộ kiểm tra hàm `fuse_fall_with_watch` với DB session và Redis cache được giả lập."""

    async def run_fuse(self, watches, cache, payload, baseline_rows=None):
        """Hàm phụ trợ mock camera, danh sách đồng hồ, các dòng baseline trong DB, Redis `get_latest_vitals` và thời gian `NOW`."""
        # Giả lập camera và DB session trả về lần lượt danh sách đồng hồ và dữ liệu baseline.
        camera = SimpleNamespace(house_id=uuid4())
        session = SimpleNamespace(get=AsyncMock(return_value=camera), execute=AsyncMock(side_effect=[
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: watches)),
            SimpleNamespace(all=lambda: baseline_rows or []),
        ]))
        from app.services.redis import redis_service
        # Patch Redis get_latest_vitals đọc từ dict `cache` và cố định time.time() = NOW.
        with patch.object(redis_service, "get_latest_vitals", AsyncMock(side_effect=lambda i: cache.get(i))), \
             patch.object(fusion.time, "time", return_value=NOW):
            await fusion.fuse_fall_with_watch(session, payload)
        return payload

    async def test_prefers_watch_of_identified_patient(self):
        """Kiểm tra khi camera nhận diện được `patient_id`, hệ thống ưu tiên ghép đúng đồng hồ của bệnh nhân đó thay vì đồng hồ khác trong nhà."""
        patient = uuid4()
        mine, other = SimpleNamespace(id=uuid4(), elderly_id=patient), SimpleNamespace(id=uuid4(), elderly_id=uuid4())
        cache = {str(mine.id): vitals(hr=140), str(other.id): vitals()}
        p = await self.run_fuse([other, mine], cache, {"device_id": uuid4(), "patient_id": str(patient), "alert_level": "CRITICAL"})
        self.assertIn("nhịp tim 140", p["message"])
        self.assertEqual(json.loads(p["notes"])["fusion"]["watch_device_id"], str(mine.id))

    async def test_unknown_person_with_two_active_watches_suppresses_without_audio(self):
        """Kiểm tra chưa rõ danh tính mà nhà có nhiều đồng hồ và không có âm thanh -> bỏ qua vì thiếu nhịp tim/âm thanh xác nhận."""
        a, b = SimpleNamespace(id=uuid4(), elderly_id=None), SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse([a, b], {str(a.id): vitals(), str(b.id): vitals()}, {"device_id": uuid4(), "alert_level": "CRITICAL"})
        self.assertTrue(p["suppressed"])
        self.assertEqual(json.loads(p["notes"])["fusion"]["suppression_reason"], "missing_hr_and_audio")

    async def test_baseline_spike_confirms_critical_even_within_static_range(self):
        """Kiểm tra nhịp tim 100 bpm (vẫn nằm trong ngưỡng tĩnh) nhưng tăng +29 bpm so với nền ~71 bpm vẫn xác nhận `CRITICAL`."""
        w = SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse(
            [w],
            {str(w.id): vitals(hr=100, spo2=98)},
            {"device_id": uuid4(), "alert_level": "CRITICAL", "sources": ["camera"]},
            baseline_rows=[(70, 98), (72, 98)],
        )
        self.assertEqual(p["alert_level"], "CRITICAL")
        self.assertIn("smartband", p["sources"])
        self.assertIn("biến động +29 bpm", p["message"])

    async def test_fuse_uses_custom_device_config_thresholds(self):
        """Kiểm tra `fuse_fall_with_watch` đọc ngưỡng tùy chỉnh từ `DeviceConfig` (hr_high=90 -> HR=95 xác nhận CRITICAL)."""
        from app.models.device import Device
        from app.models.device_config import DeviceConfig

        house_id = uuid4()
        cam_id = uuid4()
        watch_id = uuid4()
        patient_id = uuid4()
        camera = SimpleNamespace(id=cam_id, house_id=house_id)
        watch_dev = SimpleNamespace(id=watch_id, elderly_id=patient_id)
        watch_cfg = SimpleNamespace(
            hr_threshold_low=50,
            hr_threshold_high=90,
            spo2_threshold_low=90,
            is_custom_thresholds=True,
        )

        async def _fake_get(model, key):
            if model is Device:
                return camera
            if model is DeviceConfig:
                return watch_cfg
            return None

        session = SimpleNamespace(
            get=AsyncMock(side_effect=_fake_get),
            execute=AsyncMock(side_effect=[
                SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [watch_dev])),
                SimpleNamespace(all=lambda: [(82, 99)]),
            ]),
        )
        payload = {"device_id": cam_id, "patient_id": str(patient_id), "alert_level": "CRITICAL", "sources": ["camera"]}
        from app.services.redis import redis_service
        with patch.object(redis_service, "get_latest_vitals", AsyncMock(return_value=vitals(hr=95, spo2=99))), \
             patch.object(fusion.time, "time", return_value=NOW):
            confirmed = await fusion.fuse_fall_with_watch(session, payload)

        self.assertTrue(confirmed)
        self.assertFalse(payload["suppressed"])
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("nhịp tim 95 bpm", payload["message"])


class AudioFusionTests(unittest.TestCase):
    """Nhóm test kiểm tra hợp nhất tín hiệu âm thanh (`audio_ai`) cùng sinh hiệu đồng hồ và độ trễ leo thang tương ứng."""

    def test_audio_alone_confirms_critical_without_watch_and_keeps_evidence(self):
        """Không có đồng hồ + có âm thanh kêu cứu (kèm transcript & .wav) -> xác nhận CRITICAL kèm bằng chứng âm thanh."""
        notes = json.dumps({
            "audio": {
                "category": "DISTRESS",
                "class_name": "Từ khóa: cứu tôi",
                "vi_label": "Từ khóa: cứu tôi",
                "keyword": "cứu tôi",
                "transcript": "cứu tôi với tôi bị ngã",
                "audio_url": "/recordings/audio_1.wav",
            }
        })
        payload = {"alert_level": "CRITICAL", "confidence": 0.6, "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        confirmed = fusion.apply_to_alert(payload, None)
        self.assertTrue(confirmed)
        self.assertFalse(payload["suppressed"])
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.90)
        self.assertIn("Không có dữ liệu nhịp tim", payload["message"])
        self.assertIn("cứu tôi với tôi bị ngã", payload["message"])
        parsed = json.loads(payload["notes"])
        self.assertEqual(parsed["fusion"]["confirmations"], ["âm thanh kêu cứu"])
        self.assertEqual(parsed["audio"]["audio_url"], "/recordings/audio_1.wav")

    def test_impact_audio_confirms_critical_without_watch(self):
        """Không có nhịp tim đồng hồ + có tiếng va đập (`IMPACT`) -> xác nhận CRITICAL (không còn mức HIGH nghi ngờ)."""
        notes = json.dumps({"audio": {"category": "IMPACT", "class_name": "Thump, thud", "audio_url": "/recordings/impact.wav"}})
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        confirmed = fusion.apply_to_alert(payload, None)
        self.assertTrue(confirmed)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("Thump, thud", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["fusion"]["confirmations"], ["âm thanh va đập"])

    def test_cam_and_mic_override_normal_watch_2_of_3_quorum(self):
        """Plan v2 (2/3 Quorum): Cam + Mic đồng thuận vẫn báo dù nhịp tim đồng hồ bình thường (không bị phủ quyết oan)."""
        notes_distress = json.dumps({"audio": {"category": "DISTRESS", "class_name": "Screaming"}})
        p1 = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes_distress}
        self.assertTrue(fusion.apply_to_alert(p1, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1"))
        self.assertFalse(p1["suppressed"])
        self.assertEqual(p1["alert_level"], "CRITICAL")

        notes_impact = json.dumps({"audio": {"category": "IMPACT", "class_name": "Thump, thud"}})
        p2 = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes_impact}
        self.assertTrue(fusion.apply_to_alert(p2, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1"))
        self.assertFalse(p2["suppressed"])
        self.assertEqual(p2["alert_level"], "HIGH")

    def test_more_agreeing_sources_shorten_the_wait(self):
        """1/2/3 nguồn đồng thuận -> chờ 15/10/5 giây; va đập + đồng hồ ổn thì giây 10 đã lên CRITICAL."""
        audio = {"category": "IMPACT", "vi_label": "Tiếng va đập"}
        for notes, watch, delay in (
            ({"vision": {"unrecovered_floor_sec": 15}}, None, 15),
            ({}, vitals(hr=150), 10),
            ({"audio": audio}, None, 10),
            ({"audio": audio, "vision": {"unrecovered_floor_sec": 10}}, vitals(), 10),
            ({"audio": audio}, vitals(hr=150), 5),
        ):
            payload = {"sources": ["camera"], "message": "Ngã", "notes": json.dumps(notes)}
            self.assertTrue(fusion.apply_to_alert(payload, fusion.assess_watch(watch, NOW), watch_device_id="w-1"))
            self.assertEqual(payload["alert_level"], "CRITICAL")
            incident = SimpleNamespace(alert_type="FALL_DETECTED", alert_level="CRITICAL", notes=payload["notes"])
            self.assertEqual(escalation_service.get_fall_escalation_delay(incident), delay)

    def test_no_watch_and_no_audio_is_suppressed(self):
        """Camera đơn lẻ (thiếu cả nhịp tim đồng hồ và âm thanh xác nhận) -> bị lọc bỏ."""
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        confirmed = fusion.apply_to_alert(payload, None)
        self.assertFalse(confirmed)
        self.assertTrue(payload["suppressed"])
        self.assertEqual(json.loads(payload["notes"])["fusion"]["suppression_reason"], "missing_hr_and_audio")

    def test_camera_valid_resource_allows_wav_and_blocks_traversal(self):
        """Kiểm tra proxy camera cho phép file .wav hợp lệ và chặn path traversal."""
        from app.api.rest.endpoints.camera.camera import valid_resource

        self.assertTrue(valid_resource("recordings/audio_123.wav"))
        self.assertFalse(valid_resource("recordings/../secret.wav"))


class MqttFallSuppressionTests(unittest.IsolatedAsyncioTestCase):
    """Kiểm tra `mqtt_handlers` chặn lưu DB/WS/FCM với té ngã chưa đủ xác nhận và cho qua khi đủ điều kiện."""

    async def _dispatch_mqtt_alert(self, payload: dict, session_get=None):
        import asyncio
        from unittest.mock import MagicMock
        from app.services.mqtt.mqtt_handlers import create_mqtt_handlers

        loop = asyncio.get_running_loop()
        _, handle_alert = create_mqtt_handlers(loop)

        fake_session = SimpleNamespace(
            get=AsyncMock(return_value=session_get),
            execute=AsyncMock(),
            commit=AsyncMock(),
        )

        class _SessionCtx:
            async def __aenter__(self):
                return fake_session

            async def __aexit__(self, *args):
                return False

        created_inc = SimpleNamespace(
            id=uuid4(),
            device_id=uuid4(),
            alert_type="FALL_DETECTED",
            alert_level="CRITICAL",
            message=payload.get("message", "Ngã"),
            video_clip_url="https://example.com/clip.mp4",
            thumbnail_url="https://example.com/thumb.jpg",
            notes=payload.get("notes"),
            created_at=None,
        )
        create_mock = AsyncMock(return_value=created_inc)
        with patch("app.core.database.AsyncSessionFactory", return_value=_SessionCtx()), \
             patch("app.crud.crud_vital.crud_vital.resolve_device_uuid", AsyncMock(return_value=uuid4())), \
             patch("app.crud.crud_incident.crud_incident.create_from_edge", create_mock), \
             patch("app.services.vitals.fall_watch_fusion.fuse_fall_with_watch", wraps=fusion.fuse_fall_with_watch):
            handle_alert(payload)
            await asyncio.sleep(0.05)
        return create_mock, fake_session

    async def test_unconfirmed_fall_saves_suppressed_audit_without_ws_or_fcm(self):
        """Té ngã chưa đủ xác nhận: lưu bản ghi SUPPRESSED (audit) nhưng tuyệt đối không phát WS, còi hay FCM."""
        payload = {"id": str(uuid4()), "device_id": "cam-1", "alert_type": "FALL_DETECTED", "sources": ["camera"], "message": "Ngã"}
        with patch("app.api.websockets.vitals_ws.manager.broadcast_to_device", AsyncMock()) as mock_ws, \
             patch("app.services.escalation_service.schedule_auto_escalation") as mock_esc, \
             patch("app.services.notification.fcm_service.FCMService") as mock_fcm:
            create_mock, fake_session = await self._dispatch_mqtt_alert(payload)
        create_mock.assert_awaited_once()
        saved_payload = create_mock.call_args.args[1]
        self.assertEqual(saved_payload["alert_level"], "SUPPRESSED")
        self.assertTrue(saved_payload["is_acknowledged"])
        fake_session.commit.assert_awaited_once()
        mock_ws.assert_not_awaited()
        mock_esc.assert_not_called()
        mock_fcm.assert_not_called()

    async def test_out_of_view_and_stranger_only_kept_in_away_mode(self):
        for alert_type in ("ELDERLY_OUT_OF_VIEW", "STRANGER_DETECTED"):
            for mode, saved in (("HOME", 0), ("DISARM", 0), ("AWAY", 1)):
                row = SimpleNamespace(id=uuid4(), house_id=uuid4(), current_mode=mode)
                payload = {"id": str(uuid4()), "device_id": "cam-1", "alert_type": alert_type, "alert_level": "MEDIUM",
                           "message": "x", "notes": json.dumps({"patient_name": "Lan"})}
                with patch("app.services.mqtt.mqtt_handlers.dispatch_incident_notifications", AsyncMock()) as notify:
                    create_mock, _ = await self._dispatch_mqtt_alert(payload, session_get=row)
                self.assertEqual((create_mock.await_count, notify.await_count), (saved, saved), (alert_type, mode))
                if saved:
                    self.assertIn("chế độ Xa", create_mock.call_args.args[1]["message"])

    async def test_camera_plus_audio_fall_creates_incident(self):
        notes = json.dumps({"audio": {"category": "DISTRESS", "class_name": "Từ khóa: cứu tôi", "transcript": "cứu tôi", "audio_url": "/recordings/a.wav"}})
        payload = {"id": str(uuid4()), "device_id": "cam-1", "alert_type": "FALL_DETECTED", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        with patch("app.services.mqtt.mqtt_handlers.logger"), \
             patch("app.api.websockets.vitals_ws.manager.broadcast_to_device", AsyncMock()), \
             patch("app.services.escalation_service.schedule_auto_escalation"), \
             patch("app.services.notification.fcm_service.FCMService"):
            create_mock, fake_session = await self._dispatch_mqtt_alert(payload)
        create_mock.assert_awaited_once()
        fake_session.commit.assert_awaited_once()


class NonElderlyFallTests(unittest.IsolatedAsyncioTestCase):
    """Khách/người thân ngã: vẫn báo khi đã xác nhận, nhưng không dùng đồng hồ của người cao tuổi để xét."""

    def _payload(self, role, floor=0.0, immobile=0.0, **notes):
        vision = {"unrecovered_floor_sec": floor, "immobile_sec": immobile}
        return {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Camera thấy người thân Con B té ngã!",
                "notes": json.dumps({"person_role": role, "vision": vision, **notes}, ensure_ascii=False)}

    def test_elderly_watch_neither_confirms_nor_lowers_their_fall(self):
        abnormal = fusion.assess_watch(vitals(hr=150), NOW)
        normal = fusion.assess_watch(vitals(), NOW)
        for role in ("guest", "relative"):
            self.assertFalse(fusion.evaluate_fall_matrix(self._payload(role), abnormal, "w-1"))
            for args, level in (((10.0, 0.0), "HIGH"), ((15.0, 0.0), "CRITICAL"), ((31.0, 16.0), "CRITICAL")):
                payload = self._payload(role, *args)
                self.assertTrue(fusion.evaluate_fall_matrix(payload, normal, "w-1"))
                self.assertEqual(payload["alert_level"], level)
                self.assertNotIn("đồng hồ", payload["message"].lower())
                self.assertIsNone(json.loads(payload["notes"])["fusion"]["watch_device_id"])
            payload = self._payload(role, audio={"category": "DISTRESS", "vi_label": "Tiếng kêu cứu"})
            self.assertTrue(fusion.evaluate_fall_matrix(payload, normal, "w-1"))
            self.assertEqual(payload["alert_level"], "CRITICAL")

    async def test_recheck_never_stands_down_from_elderly_vitals(self):
        session = SimpleNamespace(execute=AsyncMock())
        notes = self._payload("guest")["notes"] + "\nTAG|x"
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level="HIGH", device_id=uuid4(), notes=notes)
        recovered, _ = await escalation_service.recheck_vitals_recovery(session, inc)
        self.assertFalse(recovered)
        session.execute.assert_not_called()
        self.assertFalse(fusion.is_non_elderly_fall(json.dumps({"person_role": "elderly"})))
        self.assertFalse(fusion.is_non_elderly_fall(None))


class EscalationRecheckTests(unittest.IsolatedAsyncioTestCase):
    """Nhóm test bất đồng bộ kiểm tra hàm `recheck_vitals_recovery` đánh giá lại sinh hiệu trước khi leo thang."""

    def _incident(self, level="HIGH", watch_id=None, baseline_hr=72, baseline_spo2=98):
        """Tạo đối tượng sự cố té ngã giả lập kèm metadata đồng hồ và đường nền sinh hiệu trong `notes`."""
        notes = json.dumps({"fusion": {
            "watch_device_id": str(watch_id or uuid4()),
            "watch": {"baseline_hr": baseline_hr, "baseline_spo2": baseline_spo2},
        }})
        return SimpleNamespace(alert_type="FALL_DETECTED", alert_level=level, device_id=uuid4(), notes=notes)

    async def test_critical_fall_always_escalates(self):
        """Kiểm tra sự cố mức `CRITICAL` luôn trả về chưa hồi phục (`recovered=False`) để leo thang ngay mà không cần truy vấn lại DB."""
        session = SimpleNamespace(execute=AsyncMock())
        recovered, _ = await escalation_service.recheck_vitals_recovery(session, self._incident(level="CRITICAL"))
        self.assertFalse(recovered)
        session.execute.assert_not_called()

    async def test_high_fall_with_stable_watch_vitals_stands_down(self):
        """Kiểm tra sự cố mức `HIGH` nhưng các mẫu sinh hiệu sau đó ổn định sẽ trả về `recovered=True` để dừng leo thang."""
        samples = [SimpleNamespace(heart_rate=76, spo2=98), SimpleNamespace(heart_rate=74, spo2=98)]
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertTrue(recovered)
        self.assertIn("ổn định", reason)

    async def test_high_fall_turning_abnormal_upgrades_to_critical_and_escalates(self):
        """Kiểm tra sự cố mức `HIGH` nhưng sinh hiệu biến động bất thường (+35 bpm) sẽ tự nâng cấp lên `CRITICAL` và tiếp tục leo thang."""
        inc = self._incident(level="HIGH", baseline_hr=70)
        samples = [SimpleNamespace(heart_rate=105, spo2=98)]  # +35 bpm so với nền 70
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, inc)
        self.assertFalse(recovered)
        self.assertEqual(inc.alert_level, "CRITICAL")
        self.assertIn("bất thường", reason)

    async def test_high_fall_lost_watch_signal_escalates(self):
        """Kiểm tra sự cố mức `HIGH` bị mất tín hiệu đồng hồ (danh sách mẫu rỗng) vẫn trả về `recovered=False` để leo thang an toàn."""
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertFalse(recovered)
        self.assertIn("Mất tín hiệu", reason)


class SensorMatrix8StatesTests(unittest.IsolatedAsyncioTestCase):
    """Kiểm thử tham số hóa ma trận 8 trạng thái cảm biến, tính đơn điệu, 2 chiều fusion và lọc SUPPRESSED."""

    def test_monotonicity_across_all_camera_combinations_when_unrecovered_15s(self):
        """Tính đơn điệu: với ca nằm sàn chưa đứng dậy >= 15s, mọi tổ hợp có Camera đều phải phát (>= HIGH)."""
        combos = [
            ("#2 Cam-only", {"camera_active": True, "audio_active": False}, None, False),
            ("#4 Cam+Mic silent", {"camera_active": True, "audio_active": True}, None, False),
            ("#6 Cam+Watch normal", {"camera_active": True, "audio_active": False}, fusion.assess_watch(vitals(), NOW), False),
            ("#7e 1-1-1 Cam only + Watch normal", {"camera_active": True, "audio_active": True}, fusion.assess_watch(vitals(), NOW), False),
            ("#2b Cam-only immobile >= 15s", {"camera_active": True, "audio_active": False}, None, True),
        ]
        for label, s_ctx, watch_res, is_imm in combos:
            with self.subTest(combo=label):
                payload = {
                    "alert_level": "CRITICAL",
                    "sources": ["camera"],
                    "message": "Ngã",
                    "notes": json.dumps({
                        "sensor_context": s_ctx,
                        "vision": {"unrecovered_floor_sec": 16.0, "immobile_sec": 16.0 if is_imm else 0.0},
                    }),
                }
                ok = fusion.evaluate_fall_matrix(payload, watch_res, sensor_state=s_ctx)
                self.assertTrue(ok, f"{label} should NOT be suppressed when unrecovered >= 15s")
                self.assertFalse(payload["suppressed"])
                self.assertEqual(payload["alert_level"], "CRITICAL")
                for floor, level in ((9.9, None), (10.0, "HIGH"), (14.9, "HIGH"), (15.0, "CRITICAL")):
                    staged = {"sources": ["camera"], "message": "Ngã", "notes": json.dumps({"vision": {"unrecovered_floor_sec": floor}})}
                    self.assertEqual(fusion.evaluate_fall_matrix(staged, watch_res, sensor_state=s_ctx), level is not None)
                    if level:
                        self.assertEqual(staged["alert_level"], level)

    def test_short_unconfirmed_fall_under_15s_is_suppressed_uniformly(self):
        """Ngã thoáng qua < 15s không có audio & không có sinh hiệu bất thường -> lọc đồng nhất."""
        for label, s_ctx, watch_res in [
            ("#2 Cam-only short", {"camera_active": True, "audio_active": False}, None),
            ("#6 Cam+Watch normal short", {"camera_active": True, "audio_active": False}, fusion.assess_watch(vitals(), NOW)),
            ("#7e 1-1-1 Watch normal short", {"camera_active": True, "audio_active": True}, fusion.assess_watch(vitals(), NOW)),
        ]:
            with self.subTest(combo=label):
                payload = {
                    "alert_level": "CRITICAL",
                    "sources": ["camera"],
                    "message": "Ngã",
                    "notes": json.dumps({
                        "sensor_context": s_ctx,
                        "vision": {"unrecovered_floor_sec": 4.0, "immobile_sec": 0.0},
                    }),
                }
                self.assertFalse(fusion.evaluate_fall_matrix(payload, watch_res, sensor_state=s_ctx))
                self.assertTrue(payload["suppressed"])

    async def test_acoustic_impact_fusion_only_and_mic_watch_upgrade(self):
        """Tổ hợp #3 & #5: IMPACT đơn lẻ cache Redis 20s & skip DB; IMPACT + Watch bất thường nâng lên FALL_DETECTED CRITICAL."""
        from app.models.device import Device
        from app.services.redis import redis_service

        house_id = uuid4()
        cam_id = uuid4()
        watch_id = uuid4()
        camera = SimpleNamespace(id=cam_id, house_id=house_id)
        watch = SimpleNamespace(id=watch_id, elderly_id=None)

        async def _fake_get(model, key):
            return camera if model is Device else None

        # 1) Mic-only (#3): Watch không có -> skip_db_audit=True và lưu secai:recent_impact:{house_id}
        sess_1 = SimpleNamespace(
            get=AsyncMock(side_effect=_fake_get),
            execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))),
        )
        p_solo = {"device_id": cam_id, "alert_type": "ACOUSTIC_IMPACT", "fusion_only": True, "message": "Va đập", "notes": "{}"}
        set_mock = AsyncMock(return_value=True)
        with patch.object(redis_service, "get_latest_vitals", AsyncMock(return_value=None)), \
             patch.object(redis_service, "get_json_key", AsyncMock(return_value=None)), \
             patch.object(redis_service, "set_json_key", set_mock), \
             patch.object(fusion.time, "time", return_value=NOW):
            self.assertFalse(await fusion.fuse_acoustic_with_watch(sess_1, p_solo))
        self.assertTrue(p_solo["skip_db_audit"])
        set_mock.assert_awaited_once()

        # 2) Mic + Watch (#5): Watch bất thường -> nâng thành FALL_DETECTED CRITICAL
        sess_2 = SimpleNamespace(
            get=AsyncMock(side_effect=_fake_get),
            execute=AsyncMock(side_effect=[
                SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [watch])),
                SimpleNamespace(all=lambda: []),
            ]),
        )
        p_pair = {"device_id": cam_id, "alert_type": "ACOUSTIC_IMPACT", "fusion_only": True, "message": "Va đập", "sources": ["yamnet_audio"], "notes": "{}"}
        with patch.object(redis_service, "get_latest_vitals", AsyncMock(return_value=vitals(hr=135))), \
             patch.object(redis_service, "get_json_key", AsyncMock(return_value=None)), \
             patch.object(redis_service, "delete_key", AsyncMock()), \
             patch.object(fusion.time, "time", return_value=NOW):
            self.assertTrue(await fusion.fuse_acoustic_with_watch(sess_2, p_pair))
        self.assertEqual(p_pair["alert_type"], "FALL_DETECTED")
        self.assertEqual(p_pair["alert_level"], "CRITICAL")
        self.assertIn("smartband", p_pair["sources"])

    async def test_cry_for_help_needs_camera_or_watch(self):
        """Trẻ con la "cứu tôi": chỉ lưu, không báo. Có camera thấy té ngã hoặc đồng hồ bất thường mới báo."""
        from app.models.device import Device
        from app.services.redis import redis_service

        camera = SimpleNamespace(id=uuid4(), house_id=uuid4())
        watch = SimpleNamespace(id=uuid4(), elderly_id=None)

        async def _run(hr, redis_keys, in_view=True):
            async def _get(model, key):
                return camera if model is Device else None

            async def _json_key(key):
                return next((v for k, v in redis_keys.items() if k in key), None)

            session = SimpleNamespace(get=_get, execute=AsyncMock(side_effect=[
                SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [watch])),
                SimpleNamespace(all=lambda: []),
            ]))
            payload = {"device_id": camera.id, "alert_type": "ACOUSTIC_DISTRESS", "alert_level": "HIGH",
                       "message": "Cảnh báo âm thanh (Kêu cứu): cứu tôi", "id": "cry-1", "notes": json.dumps({"keyword": "cứu tôi", "person_in_view": in_view})}
            with patch.object(redis_service, "get_latest_vitals", AsyncMock(return_value=vitals(hr=hr))), \
                 patch.object(redis_service, "get_json_key", _json_key), \
                 patch.object(redis_service, "set_json_key", AsyncMock()), \
                 patch.object(fusion.time, "time", return_value=NOW):
                return await fusion.fuse_acoustic_with_watch(session, payload), payload

        # Chỉ có micro, kể cả kèm tiếng va đập (cũng do micro nghe) -> lưu lại, không báo
        sent, payload = await _run(80, {"recent_impact": {"server_ts": NOW - 2}})
        self.assertFalse(sent)
        self.assertNotIn("skip_db_audit", payload)
        self.assertEqual(json.loads(payload["notes"])["fusion"]["suppression_reason"], "mic_only")

        # Camera vừa thấy té ngã -> nâng mức chính sự cố té ngã đó; quá 10 giây thì không ghép
        sent, payload = await _run(80, {"pending_fall": {"server_ts": NOW - 5, "incident_id": "fall-1"}})
        self.assertEqual((sent, payload["upgrade_pending_incident_id"], payload["pending_audio_meta"]["category"]), (False, "fall-1", "DISTRESS"))
        _, payload = await _run(80, {"pending_fall": {"server_ts": NOW - 11, "incident_id": "fall-1"}})
        self.assertNotIn("upgrade_pending_incident_id", payload)

        # Camera không thấy ai -> nhờ kiểm tra nhẹ nhàng, 5 phút một lần; cùng sự kiện ở worker khác thì không bị chặn
        for recent, expected in ((None, True), ({"id": "cry-1"}, True), ({"id": "cry-0"}, False)):
            sent, payload = await _run(80, {"help_check": recent} if recent else {}, in_view=False)
            self.assertEqual(sent, expected)
            self.assertEqual((payload["alert_type"], payload["alert_level"]) == ("HELP_CALL_CHECK", "MEDIUM"), expected)

        # Đồng hồ bất thường -> báo khẩn cấp, kể cả khi ngoài khung hình
        sent, payload = await _run(135, {}, in_view=False)
        self.assertEqual((sent, payload["alert_level"]), (True, "CRITICAL"))

    async def test_crud_incident_list_hides_suppressed_by_default(self):
        """Điểm 6: crud_incident.list mặc định luôn lọc bỏ alert_level != 'SUPPRESSED', trừ khi include_suppressed=True."""
        from app.crud.crud_incident import crud_incident

        captured_sql = []

        async def _capture_exec(stmt):
            captured_sql.append(str(stmt.compile(compile_kwargs={"literal_binds": True})))
            return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))

        db = SimpleNamespace(execute=_capture_exec)
        await crud_incident.list(db, device_id=uuid4(), include_suppressed=False)
        await crud_incident.list(db, device_id=uuid4(), include_suppressed=True)
        self.assertIn("alert_level != 'SUPPRESSED'", captured_sql[0])
        self.assertNotIn("alert_level != 'SUPPRESSED'", captured_sql[1])

    def test_extra_settings_sensor_matrix_defaults_and_override(self):
        """Đọc cấu hình sensor_matrix từ DeviceConfig.extra_settings với fallback sạch."""
        defaults = fusion.get_sensor_matrix_config(None)
        self.assertEqual((defaults["unrecovered_floor_sec"], defaults["floor_critical_sec"]), (10.0, 15.0))
        custom = fusion.get_sensor_matrix_config(SimpleNamespace(extra_settings={"sensor_matrix": {"unrecovered_floor_sec": 20}}))
        self.assertEqual(custom["unrecovered_floor_sec"], 20.0)


if __name__ == "__main__":
    unittest.main()
