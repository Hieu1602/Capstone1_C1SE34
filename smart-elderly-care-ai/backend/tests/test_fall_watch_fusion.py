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
  4. `AudioFusionTests`: Hợp nhất thêm tín hiệu âm thanh kêu cứu / va đập và thời gian trễ leo thang (45s/60s/90s).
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

    def test_normal_watch_vitals_suppress_even_with_audio(self):
        """Có nhịp tim đồng hồ bình thường -> KHÔNG phát cảnh báo nghi ngờ té ngã."""
        for cat, cls in (("DISTRESS", "Screaming"), ("IMPACT", "Thump, thud")):
            notes = json.dumps({"audio": {"category": cat, "class_name": cls}})
            payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
            confirmed = fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
            self.assertFalse(confirmed)
            self.assertTrue(payload["suppressed"])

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

    async def _dispatch_mqtt_alert(self, payload: dict):
        import asyncio
        from unittest.mock import MagicMock
        from app.services.mqtt.mqtt_handlers import create_mqtt_handlers

        loop = asyncio.get_running_loop()
        _, handle_alert = create_mqtt_handlers(loop)

        fake_session = SimpleNamespace(
            get=AsyncMock(return_value=None),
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

    async def test_unconfirmed_fall_never_creates_incident(self):
        payload = {"id": str(uuid4()), "device_id": "cam-1", "alert_type": "FALL_DETECTED", "sources": ["camera"], "message": "Ngã"}
        create_mock, fake_session = await self._dispatch_mqtt_alert(payload)
        create_mock.assert_not_awaited()
        fake_session.commit.assert_not_awaited()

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


if __name__ == "__main__":
    unittest.main()
