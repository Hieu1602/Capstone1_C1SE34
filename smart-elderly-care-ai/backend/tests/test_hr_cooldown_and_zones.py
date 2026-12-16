# -*- coding: utf-8 -*-
"""Kiểm thử phân tầng vùng nhịp tim, cooldown sau xác nhận và leo thang khẩn cấp CRITICAL."""
from __future__ import annotations

import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-hr-cooldown-and-zones")

from app.crud.crud_incident import crud_incident  # noqa: E402
from app.crud.crud_vital import crud_vital  # noqa: E402


def _rows_res(rows):
    res = MagicMock()
    res.fetchall.return_value = rows
    res.scalar_one_or_none.return_value = None
    return res


def _scalar_res(val):
    res = MagicMock()
    res.scalar_one_or_none.return_value = val
    res.fetchall.return_value = []
    return res


class HeartRateCooldownAndZonesTests(unittest.IsolatedAsyncioTestCase):
    async def _run_create(
        self,
        *,
        hr: int,
        spo2: int,
        cfg: SimpleNamespace,
        prev_rows: list,
        win_rows: list,
        prev_incident=None,
        is_exercising: bool = False,
        fall_detected: bool = False,
        recurrent: dict | None = None,
        now: datetime | None = None,
    ):
        now_dt = now or datetime.now(timezone.utc)
        dev_uuid = cfg.device_id
        fake_dev = SimpleNamespace(
            id=dev_uuid,
            device_id=str(dev_uuid),
            name="Xiaomi Smart Band 7",
            location="Phòng ngủ",
            elderly_id=None,
            house_id=None,
            is_online=True,
            status_text="Trực tuyến",
            battery_level=90,
            config=cfg,
        )

        db = AsyncMock()
        db.get = AsyncMock(return_value=fake_dev)
        db.add = MagicMock()

        async def fake_refresh(target, *args, **kwargs):
            if not getattr(target, "id", None):
                target.id = uuid4()
            if not getattr(target, "time", None):
                target.time = now_dt

        db.refresh = AsyncMock(side_effect=fake_refresh)

        async def fake_execute(stmt, *args, **kwargs):
            sql_txt = str(stmt)
            if "vital_signs" in sql_txt and "vital_signs.time >=" in sql_txt:
                return _rows_res(win_rows)
            if "vital_signs" in sql_txt and "ORDER BY vital_signs.time DESC" in sql_txt:
                return _rows_res(prev_rows)
            if "incidents" in sql_txt:
                return _scalar_res(prev_incident)
            return _scalar_res(None)

        db.execute = AsyncMock(side_effect=fake_execute)

        captured_incidents: list[dict] = []

        async def capture_incident(db_arg, data):
            captured_incidents.append(data)
            return SimpleNamespace(id=uuid4(), **data)

        payload = {
            "device_id": str(dev_uuid),
            "heart_rate": hr,
            "spo2": spo2,
            "time": now_dt,
            "is_worn": True,
            "sqi": 1.0,
            "is_exercising": is_exercising,
            "fall_detected": fall_detected,
        }
        mock_esc = MagicMock()
        with (
            patch.object(crud_incident, "create", AsyncMock(side_effect=capture_incident)),
            patch("app.core.database.get_redis", AsyncMock(side_effect=RuntimeError("no redis"))),
            patch("app.services.escalation_service.check_recent_stood_down", return_value=False),
            patch("app.services.escalation_service.schedule_auto_escalation", mock_esc),
            patch("app.services.vitals.vital_state_machine.vital_state_machine.process_sample", AsyncMock(return_value=recurrent)),
        ):
            await crud_vital.create(db, data=payload)
        return captured_incidents, mock_esc

    async def test_acknowledged_alert_keeps_15m_cooldown_unless_worsening(self) -> None:
        now = datetime.now(timezone.utc)
        cfg = SimpleNamespace(device_id=uuid4(), hr_threshold_low=50, hr_threshold_high=90, spo2_threshold_low=90)
        ack_inc = SimpleNamespace(
            id=uuid4(),
            alert_type="HIGH_HEART_RATE",
            alert_level="HIGH",
            message="Cảnh báo: Nhịp tim đo được từ Xiaomi Smart Band 7 tăng cao liên tục (95 bpm)! Vượt ngưỡng an toàn (90 bpm).",
            is_acknowledged=True,
            created_at=now - timedelta(minutes=2),
        )

        # 1. Các mẫu 96, 97, 99, 104, 108 bpm trong vòng 15p sau khi đã xác nhận 95 bpm đều bị chặn spam
        for hr_val in (96, 97, 99, 104, 108):
            win = [(96, now - timedelta(seconds=50)), (hr_val - 1, now - timedelta(seconds=25))]
            alerts, mock_esc = await self._run_create(
                hr=hr_val,
                spo2=98,
                cfg=cfg,
                prev_rows=[(hr_val - 1, now - timedelta(seconds=25), 98)],
                win_rows=win,
                prev_incident=ack_inc,
                now=now,
            )
            self.assertEqual(alerts, [], f"HR {hr_val} should be suppressed by cooldown after ack")
            mock_esc.assert_not_called()

        # 2. Tăng >= +15 bpm (95 -> 110) hoặc vượt CRITICAL (> 110) phá cooldown
        alerts_jump, _ = await self._run_create(
            hr=110,
            spo2=98,
            cfg=cfg,
            prev_rows=[(108, now - timedelta(seconds=25), 98)],
            win_rows=[(105, now - timedelta(seconds=50)), (108, now - timedelta(seconds=25))],
            prev_incident=ack_inc,
            now=now,
        )
        self.assertEqual(len(alerts_jump), 1)
        self.assertEqual(alerts_jump[0]["alert_type"], "HIGH_HEART_RATE")

        # 3. Kèm tụt SpO2 < 90% phá cooldown
        alerts_hypox, _ = await self._run_create(
            hr=99,
            spo2=88,
            cfg=cfg,
            prev_rows=[(98, now - timedelta(seconds=25), 89)],
            win_rows=[(97, now - timedelta(seconds=50)), (98, now - timedelta(seconds=25))],
            prev_incident=ack_inc,
            now=now,
        )
        self.assertEqual(len(alerts_hypox), 1)

    async def test_exercise_buffer_and_critical_only_escalation(self) -> None:
        now = datetime.now(timezone.utc)
        cfg = SimpleNamespace(device_id=uuid4(), hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=90)

        # Vận động trong vùng đệm (120 <= 110+20) + SpO2 >= 92 -> bỏ qua push
        alerts_ex, esc_ex = await self._run_create(
            hr=120,
            spo2=98,
            cfg=cfg,
            prev_rows=[(118, now - timedelta(seconds=25), 98)],
            win_rows=[(115, now - timedelta(seconds=50)), (118, now - timedelta(seconds=25))],
            is_exercising=True,
            now=now,
        )
        self.assertEqual(alerts_ex, [])
        esc_ex.assert_not_called()

        # Vận động vượt quá > hr_high + 20 (132 > 130) -> CRITICAL ngay + bật leo thang 15s
        alerts_ex_crit, esc_ex_crit = await self._run_create(
            hr=132,
            spo2=98,
            cfg=cfg,
            prev_rows=[(128, now - timedelta(seconds=25), 98)],
            win_rows=[],
            is_exercising=True,
            now=now,
        )
        self.assertEqual(len(alerts_ex_crit), 1)
        self.assertEqual(alerts_ex_crit[0]["alert_level"], "CRITICAL")
        esc_ex_crit.assert_called_once()

        # Lúc nghỉ trong vùng rủi ro (115 bpm duy trì >= 45s) -> HIGH nhưng KHÔNG leo thang 15s
        alerts_rest_high, esc_rest_high = await self._run_create(
            hr=115,
            spo2=98,
            cfg=cfg,
            prev_rows=[(114, now - timedelta(seconds=25), 98)],
            win_rows=[(112, now - timedelta(seconds=50)), (114, now - timedelta(seconds=25))],
            is_exercising=False,
            now=now,
        )
        self.assertEqual(len(alerts_rest_high), 1)
        self.assertEqual(alerts_rest_high[0]["alert_level"], "HIGH")
        esc_rest_high.assert_not_called()

    async def test_custom_critical_margins_change_the_alert_level(self) -> None:
        now = datetime.now(timezone.utc)
        base = {"device_id": uuid4(), "hr_threshold_low": 60, "hr_threshold_high": 90, "spo2_threshold_low": 90}
        for margins, hr, level in (
            ({"hr_critical_margin_low": None, "hr_critical_margin_high": 10}, 105, "CRITICAL"),
            ({"hr_critical_margin_low": None, "hr_critical_margin_high": 20}, 105, "HIGH"),
            ({"hr_critical_margin_low": 5, "hr_critical_margin_high": None}, 52, "CRITICAL"),
            ({"hr_critical_margin_low": 15, "hr_critical_margin_high": None}, 52, "HIGH"),
        ):
            alerts, _ = await self._run_create(
                hr=hr, spo2=98, cfg=SimpleNamespace(**base, **margins), now=now,
                prev_rows=[(hr, now - timedelta(seconds=25), 98)],
                win_rows=[(hr, now - timedelta(seconds=50)), (hr, now - timedelta(seconds=25))],
            )
            self.assertEqual([a["alert_level"] for a in alerts], [level], (margins, hr))

    async def test_only_above_110_plus_15_escalates(self) -> None:
        now = datetime.now(timezone.utc)
        cfg = SimpleNamespace(
            device_id=uuid4(), hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=90,
            hr_critical_margin_low=5, hr_critical_margin_high=15,
        )
        for hr, levels in ((110, []), (114, ["HIGH"]), (125, ["HIGH"]), (126, ["CRITICAL"])):
            alerts, esc = await self._run_create(
                hr=hr, spo2=98, cfg=cfg, now=now,
                prev_rows=[(hr, now - timedelta(seconds=25), 98)],
                win_rows=[(hr, now - timedelta(seconds=50)), (hr, now - timedelta(seconds=25))],
            )
            self.assertEqual([a["alert_level"] for a in alerts], levels, hr)
            self.assertEqual(esc.called, levels == ["CRITICAL"], hr)

        # Nhịp tim cao lặp lại: chỉ leo thang khi đỉnh cơn vượt 125 hoặc kèm oxy máu thấp
        for peak, low_spo2, level in ((120, False, "HIGH"), (126, False, "CRITICAL"), (121, True, "CRITICAL")):
            alerts, esc = await self._run_create(
                hr=90, spo2=98, cfg=cfg, now=now, prev_rows=[], win_rows=[],
                recurrent={"level": 2, "reason": "nhịp tim tăng cao lặp lại 3 lần", "peak_hr": peak, "low_spo2": low_spo2},
            )
            self.assertEqual([a["alert_level"] for a in alerts], [level], peak)
            self.assertEqual(esc.called, level == "CRITICAL", peak)

    async def test_lower_threshold_critical_boundary_at_45(self) -> None:
        now = datetime.now(timezone.utc)
        cfg = SimpleNamespace(device_id=uuid4(), hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=90)

        # 47 bpm (45 <= 47 < 50) -> HIGH, không leo thang 15s
        alerts_low_high, esc_low_high = await self._run_create(
            hr=47,
            spo2=97,
            cfg=cfg,
            prev_rows=[(52, now - timedelta(seconds=25), 97)],
            win_rows=[],
            now=now,
        )
        self.assertEqual(len(alerts_low_high), 1)
        self.assertEqual(alerts_low_high[0]["alert_type"], "LOW_HEART_RATE")
        self.assertEqual(alerts_low_high[0]["alert_level"], "HIGH")
        esc_low_high.assert_not_called()

        # 44 bpm (< 45) -> CRITICAL + leo thang 15s
        alerts_low_crit, esc_low_crit = await self._run_create(
            hr=44,
            spo2=97,
            cfg=cfg,
            prev_rows=[(46, now - timedelta(seconds=25), 97)],
            win_rows=[],
            now=now,
        )
        self.assertEqual(len(alerts_low_crit), 1)
        self.assertEqual(alerts_low_crit[0]["alert_type"], "LOW_HEART_RATE")
        self.assertEqual(alerts_low_crit[0]["alert_level"], "CRITICAL")
        esc_low_crit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
