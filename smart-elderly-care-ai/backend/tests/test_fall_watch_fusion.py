import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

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


class ApplyTests(unittest.TestCase):
    def test_abnormal_vitals_confirm_critical(self):
        payload = {"alert_level": "CRITICAL", "confidence": 0.7, "message": "Ngã", "sources": ["camera"], "notes": '{"a": 1}'}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(hr=135, spo2=91), NOW))
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertEqual(payload["sources"], ["camera", "smartband"])
        self.assertIn("SpO2 91%", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["a"], 1)

    def test_normal_vitals_lower_level_but_keep_alert(self):
        payload = {"alert_level": "CRITICAL", "message": "Ngã", "notes": "not json"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW))
        self.assertEqual(payload["alert_level"], "HIGH")
        self.assertIn("bình thường", payload["message"])
        self.assertEqual(json.loads(payload["notes"])["raw_notes"], "not json")


class FuseTests(unittest.IsolatedAsyncioTestCase):
    async def run_fuse(self, watches, cache, payload, watch_fell=False):
        camera = SimpleNamespace(house_id=uuid4())
        session = SimpleNamespace(get=AsyncMock(return_value=camera), execute=AsyncMock(side_effect=[
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: watches)),
            SimpleNamespace(first=lambda: ("t",) if watch_fell else None),  # truy vấn vital_signs.fall_detected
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

    async def test_unknown_person_with_two_active_watches_is_unchanged(self):
        a, b = SimpleNamespace(id=uuid4(), elderly_id=None), SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse([a, b], {str(a.id): vitals(), str(b.id): vitals()}, {"device_id": uuid4(), "alert_level": "CRITICAL"})
        self.assertEqual(p, {"device_id": p["device_id"], "alert_level": "CRITICAL"})

    async def test_watch_fall_flag_confirms_even_with_normal_vitals(self):
        w = SimpleNamespace(id=uuid4(), elderly_id=None)
        p = await self.run_fuse([w], {str(w.id): vitals()}, {"device_id": uuid4(), "alert_level": "CRITICAL",
                                                             "sources": ["camera"]}, watch_fell=True)
        self.assertEqual(p["alert_level"], "CRITICAL")
        self.assertIn("smartband", p["sources"])
        self.assertIn("Đồng hồ phát hiện cú ngã", p["message"])


class AudioFusionTests(unittest.TestCase):
    def test_audio_alone_confirms_critical_without_watch(self):
        payload = {"alert_level": "CRITICAL", "confidence": 0.6, "sources": ["camera", "audio_ai"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload["alert_level"], "CRITICAL")
        self.assertEqual(payload["confidence"], 0.95)
        self.assertEqual(json.loads(payload["notes"])["fusion"]["confirmations"], ["âm thanh"])

    def test_audio_prevents_downgrade_when_vitals_normal(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera", "audio_ai"], "message": "Ngã"}
        fusion.apply_to_alert(payload, fusion.assess_watch(vitals(), NOW))
        self.assertEqual(payload["alert_level"], "CRITICAL")

    def test_no_extra_signal_leaves_alert_unchanged(self):
        payload = {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"}
        fusion.apply_to_alert(payload, None)
        self.assertEqual(payload, {"alert_level": "CRITICAL", "sources": ["camera"], "message": "Ngã"})


if __name__ == "__main__":
    unittest.main()
