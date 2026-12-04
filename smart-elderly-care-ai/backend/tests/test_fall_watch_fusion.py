import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from app.services import escalation_service
from app.services import fall_watch_fusion as fusion

NOW = 1_000_000.0


def vitals(hr=80, spo2=98, age=10, **extra):
    return {"heart_rate": hr, "spo2": spo2, "cached_at": NOW - age, **extra}


class AssessWatchTests(unittest.TestCase):
    def test_inactive_watch_is_ignored(self):
        self.assertIsNone(fusion.assess_watch(None, NOW))
        self.assertIsNone(fusion.assess_watch(vitals(age=600), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(is_worn=False), NOW))
        self.assertIsNone(fusion.assess_watch(vitals(hr=None, spo2=None), NOW))

    def test_abnormal_and_normal_vitals(self):
        self.assertFalse(fusion.assess_watch(vitals(), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=135), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(hr=45), NOW)["abnormal"])
        self.assertTrue(fusion.assess_watch(vitals(spo2=91), NOW)["abnormal"])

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


class ApplyTests(unittest.TestCase):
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

    def test_normal_vitals_lower_level_but_keep_alert(self):
        payload = {"alert_level": "CRITICAL", "message": "Ngã", "notes": "not json"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        self.assertIn("bình thường", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["raw_notes"], "not json")


class FuseTests(unittest.IsolatedAsyncioTestCase):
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

    async def test_prefers_watch_of_identified_patient(self):
        patient = uuid4()
        mine, other = SimpleNamespace(id=uuid4(), elderly_id=patient), SimpleNamespace(id=uuid4(), elderly_id=uuid4())
        cache = {str(mine.id): vitals(hr=140), str(other.id): vitals()}
        p = await self.run_fuse([other, mine], cache, {"device_id": uuid4(), "patient_id": str(patient), "alert_level": "CRITICAL"})
        self.assertIn("nhịp tim 140", p["message"])
        self.assertEqual(json.loads(p["notes"])["fusion"]["watch_device_id"], str(mine.id))

    async def test_unknown_person_with_two_active_watches_sets_critical_missing_watch_note(self):
        a, b = SimpleNamespace(id=uuid4(), elderly_id=None), SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse([a, b], {str(a.id): vitals(), str(b.id): vitals()}, {"device_id": uuid4(), "alert_level": "CRITICAL"})
        self.assertEqual(p["alert_level"], "CRITICAL")
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", p["message"])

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


class AudioFusionTests(unittest.TestCase):
    def test_audio_alone_confirms_critical_without_watch(self):
        payload = {"alert_level": "CRITICAL", "confidence": 0.6, "sources": ["camera", "audio_ai"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["fusion"]["confirmations"], ["âm thanh kêu cứu"])

    def test_distress_audio_keeps_critical_when_vitals_normal(self):
        notes = json.dumps({"audio": {"category": "DISTRESS", "class_name": "Screaming"}})
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("sinh hiệu bình thường", payload["message"])

    def test_impact_audio_with_normal_vitals_sets_high_and_60s_delay(self):
        notes = json.dumps({"audio": {"category": "IMPACT", "class_name": "Thump, thud"}})
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã", "notes": notes}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        self.assertIn("Có tiếng động va đập kèm theo", payload["message"])
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 60)

    def test_normal_vitals_without_audio_sets_90s_delay(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW), watch_device_id="w-1")
        self.assertEqual(payload["alert_level"], "HIGH")
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 90)

    def test_no_watch_and_no_audio_stays_critical_with_note(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertIn("Chưa có dữ liệu đồng hồ đối chiếu", payload["message"])
        inc = SimpleNamespace(alert_type="FALL_DETECTED", alert_level=payload["alert_level"], notes=payload["notes"])
        self.assertEqual(escalation_service.get_fall_escalation_delay(inc), 45)


class EscalationRecheckTests(unittest.IsolatedAsyncioTestCase):
    def _incident(self, level="HIGH", watch_id=None, baseline_hr=72, baseline_spo2=98):
        notes = json.dumps({"fusion": {
            "watch_device_id": str(watch_id or uuid4()),
            "watch": {"baseline_hr": baseline_hr, "baseline_spo2": baseline_spo2},
        }})
        return SimpleNamespace(alert_type="FALL_DETECTED", alert_level=level, device_id=uuid4(), notes=notes)

    async def test_critical_fall_always_escalates(self):
        session = SimpleNamespace(execute=AsyncMock())
        recovered, _ = await escalation_service.recheck_vitals_recovery(session, self._incident(level="CRITICAL"))
        self.assertFalse(recovered)
        session.execute.assert_not_called()

    async def test_high_fall_with_stable_watch_vitals_stands_down(self):
        samples = [SimpleNamespace(heart_rate=76, spo2=98), SimpleNamespace(heart_rate=74, spo2=98)]
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertTrue(recovered)
        self.assertIn("ổn định", reason)

    async def test_high_fall_turning_abnormal_upgrades_to_critical_and_escalates(self):
        inc = self._incident(level="HIGH", baseline_hr=70)
        samples = [SimpleNamespace(heart_rate=105, spo2=98)]  # +35 bpm so với nền 70
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: samples))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, inc)
        self.assertFalse(recovered)
        self.assertEqual(inc.alert_level, "CRITICAL")
        self.assertIn("bất thường", reason)

    async def test_high_fall_lost_watch_signal_escalates(self):
        session = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))))
        recovered, reason = await escalation_service.recheck_vitals_recovery(session, self._incident(level="HIGH"))
        self.assertFalse(recovered)
        self.assertIn("Mất tín hiệu", reason)


if __name__ == "__main__":
    unittest.main()
