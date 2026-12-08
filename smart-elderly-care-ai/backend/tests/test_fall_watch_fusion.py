# Bộ kiểm thử hợp nhất cảnh báo té ngã camera với sinh hiệu đồng hồ, ngưỡng nền và phát hiện âm thanh.
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from app.services import escalation_service
from app.services import fall_watch_fusion as fusion

NOW = 1_000_000.0


# Hàm tạo dữ liệu sinh hiệu mẫu từ đồng hồ với nhịp tim, SpO2 và thời gian đệm.
def vitals(hr=80, spo2=98, age=10, **extra):
    return {"heart_rate": hr, "spo2": spo2, "cached_at": NOW - age, **extra}


# Lớp kiểm thử đánh giá dữ liệu sinh hiệu từ đồng hồ khi kết hợp phát hiện té ngã.
class AssessWatchTests(unittest.TestCase):
    # Kiểm tra hàm assess_watch bỏ qua đồng hồ không hoạt động hoặc thiếu chỉ số sinh hiệu.
    def test_inactive_watch_is_ignored(self):
        self.assertIsNone(fusion.assess_watch(None, NOW))
        self.assertIsNone(fusion.assess_watch(vitals(age=600), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(is_worn=False), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(hr=None, spo2=None), NOW))

    # Kiểm tra phân loại sinh hiệu bình thường và bất thường theo ngưỡng HR và SpO2.
    def test_abnormal_and_normal_vitals(self):
        self.assertFalse(fusion.assess_watch(vitals(), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=135), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=45), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(spo2=91), NOW)["abnormal"])

    # Kiểm tra phát hiện biến động đột ngột nhịp tim hoặc SpO2 so với đường nền.
    def test_baseline_delta_detects_sudden_hr_or_spo2_change(self):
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


# Bộ test kiểm tra cập nhật cảnh báo té ngã dựa trên kết quả đánh giá đồng hồ.
class ApplyTests(unittest.TestCase):
    # Kiểm tra sinh hiệu bất thường giữ mức CRITICAL, tăng độ tin cậy và ghi chú đồng hồ.
    def test_abnormal_vitals_confirm_critical(self):
        payload = {"alert_level": "CRITICAL", "confidence": 0.7, "message": "Ngã", "sources": ["camera"], "notes": '{"a": 1}'}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(hr=135, spo2=91), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertEqual(payload["sources"], ["camera", "smartband"])
        self.assertIn("SpO2 91%", payload["message"])
        notes = json.loads(payload["notes"])
        self.assertEqual(notes["a"], 1)
        self.assertEqual(notes["fusion"]["watch_device_id"], "w-1")

    # Kiểm tra sinh hiệu bình thường hạ cảnh báo từ CRITICAL xuống HIGH và lưu ghi chú gốc.
    def test_normal_vitals_lower_level_but_keep_alert(self):
        payload = {"alert_level": "CRITICAL", "message": "Ngã", "notes": "not json"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        self.assertIn("bình thường", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["raw_notes"], "not json")


# Bộ test bất đồng bộ kiểm tra quy trình hợp nhất cảnh báo ngã với dữ liệu đồng hồ.
class FuseTests(unittest.IsolatedAsyncioTestCase):
    # Hàm phụ trợ giả lập database, Redis và thời gian để chạy fuse_fall_with_watch.
    async def run_fuse(self, watches, cache, payload, baseline_rows=None):
        camera = SimpleNamespace(house_id=uuid4())
        session = SimpleNamespace(get=AsyncMock(return_value=camera), execute=AsyncMock(side_effect=[
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: watches)),
            SimpleNamespace(all=lambda: baseline_rows or []),
        ]))
        from app.services.redis import redis_service
        with patch.object(redis_service, "get_latest_vitals", AsyncMock(side_effect=lambda i: cache.get(i))), \
             patch.object(fusion.time, "time", return_value=NOW):
            await fusion.fuse_fall_with_watch(session, payload)
        return payload

    # Kiểm tra ưu tiên ghép dữ liệu đồng hồ của đúng bệnh nhân được camera nhận diện.
    async def test_prefers_watch_of_identified_patient(self):
        patient = uuid4()
        mine, other = SimpleNamespace(id=uuid4(), elderly_id=patient), SimpleNamespace(id=uuid4(), elderly_id=uuid4())
        cache = {str(mine.id): vitals(hr=140), str(other.id): vitals()}
        p = await self.run_fuse([other, mine], cache, {"device_id": uuid4(), "patient_id": str(patient), "alert_level": "CRITICAL"})
        self.assertIn("nhịp tim 140", p["message"])
        self.assertEqual(json.loads(p["notes"])["fusion"]["watch_device_id"], str(mine.id))

    # Kiểm tra người chưa rõ danh tính kèm nhiều đồng hồ giữ CRITICAL và ghi chú thiếu đối chiếu.
    async def test_unknown_person_with_two_active_watches_sets_critical_missing_watch_note(self):
        a, b = SimpleNamespace(id=uuid4(), elderly_id=None), SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse([a, b], {str(a.id): vitals(), str(b.id): vitals()}, {"device_id": uuid4(), "alert_level": "CRITICAL"})
        self.assertEqual(p["alert_level"], "CRITICAL")
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", p["message"])

    # Kiểm tra nhịp tim tăng vọt so với nền vẫn xác nhận CRITICAL dù trong ngưỡng tĩnh.
    async def test_baseline_spike_confirms_critical_even_within_static_range(self):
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


# Bộ test kiểm tra hợp nhất cảnh báo té ngã kết hợp tín hiệu âm thanh và đồng hồ.
class AudioFusionTests(unittest.TestCase):
    # Kiểm tra chỉ có âm thanh kêu cứu vẫn xác nhận mức CRITICAL khi thiếu dữ liệu đồng hồ.
    def test_audio_alone_confirms_critical_without_watch(self):
        payload = {"alert_level": "CRITICAL", "confidence": 0.6, "sources": ["camera", "audio_ai"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["fusion"]["confirmations"], ["âm thanh kêu cứu"])

    # Kiểm tra âm thanh kêu cứu giữ nguyên mức CRITICAL ngay cả khi sinh hiệu bình thường.
    def test_distress_audio_keeps_critical_when_vitals_normal(self):
        notes = json.dumps({"audio": {"category": "DISTRESS", "class_name": "Screaming"}})
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("sinh hiệu bình thường", payload["message"])

    # Kiểm tra tiếng va đập kèm sinh hiệu bình thường đặt mức HIGH với độ trễ 60 giây.
    def test_impact_audio_with_normal_vitals_sets_high_and_60s_delay(self):
        notes = json.dumps({"audio": {"category": "IMPACT", "class_name": "Thump, thud"}})
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        self.assertIn("Có tiếng động va đập kèm theo", payload["message"])
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 60)

    # Kiểm tra sinh hiệu bình thường và không có âm thanh đặt mức HIGH với độ trễ 90 giây.
    def test_normal_vitals_without_audio_sets_90s_delay(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 90)

    # Kiểm tra thiếu cả đồng hồ và âm thanh giữ mức CRITICAL với độ trễ 45 giây.
    def test_no_watch_and_no_audio_stays_critical_with_note(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", payload["message"])
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 45)


# Bộ test bất đồng bộ kiểm tra đánh giá lại sinh hiệu trước khi leo thang cảnh báo ngã.
class EscalationRecheckTests(unittest.IsolatedAsyncioTestCase):
    # Tạo đối tượng sự cố té ngã giả lập kèm thông tin đồng hồ và sinh hiệu nền.
    def _incident(self, level="HIGH", watch_id=None, baseline_hr=72, baseline_spo2=98):
        notes = json.dumps({"fusion": {
            "watch_device_id": str(watch_id or uuid4()),
            "watch": {"baseline_hr": baseline_hr, "baseline_spo2": baseline_spo2},
        }})
        return SimpleNamespace(alert_type="FALL_DETECTED", alert_level=level, device_id=uuid4(), notes=notes)

    # Kiểm tra cảnh báo ngã mức CRITICAL luôn leo thang mà không truy vấn kiểm tra lại.
    async def test_critical_fall_always_escalates(self):
        session = SimpleNamespace(execute=AsyncMock())
        recovered, _ = await escalation_service.recheck_vitals_recovery(session, self._incident(level="CRITICAL"))
        self.assertFalse(recovered)
        session.execute.assert_not_called()

    # Kiểm tra sự cố HIGH có sinh hiệu đồng hồ ổn định sẽ được hủy leo thang.
    async def test_high_fall_with_stable_watch_vitals_stands_down(self):
        samples = [SimpleNamespace(heart_rate=76, spo2=98), SimpleNamespace(heart_rate=74, spo2=98)]
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertTrue(recovered)
        self.assertIn("ổn định", reason)

    # Kiểm tra sự cố HIGH chuyển sang sinh hiệu bất thường sẽ nâng lên CRITICAL và leo thang.
    async def test_high_fall_turning_abnormal_upgrades_to_critical_and_escalates(self):
        inc = self._incident(level="HIGH", baseline_hr=70)
        samples = [SimpleNamespace(heart_rate=105, spo2=98)]  # +35 bpm so với nền 70
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, inc)
        self.assertFalse(recovered)
        self.assertEqual(inc.alert_level, "CRITICAL")
        self.assertIn("bất thường", reason)

    # Kiểm tra sự cố HIGH bị mất tín hiệu đồng hồ sẽ tiếp tục leo thang cảnh báo.
    async def test_high_fall_lost_watch_signal_escalates(self):
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertFalse(recovered)
        self.assertIn("Mất tín hiệu", reason)


if __name__ == "__main__":
    unittest.main()
