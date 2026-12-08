"""
test_fc11_thresholds.py – Verification suite for Vital Alert Threshold Configuration (FC11).

Covers:
- TC-FC11-10: Reading 120 bpm vs 100 bpm against saved HR max 110 (single-sample gating vs sustained >=45s trigger).
- TC-FC11-11: Server-side validation of update_device_config & DeviceConfigUpdate (valid, min > max, out-of-range).
- TC-FC11-12: Custom thresholds saved & matching HIGH_HEART_RATE / LOW_SPO2 alerts follow configured thresholds.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

backend_dir = Path(__file__).resolve().parent.parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from app.api.v1.endpoints.mobile.devices import update_device_config
from app.crud.crud_device import crud_device
from app.crud.crud_incident import crud_incident
from app.crud.crud_vital import crud_vital
from app.models.device_config import DeviceConfig
from app.schemas.device import DeviceConfigUpdate
from app.services.vital_thresholds import serialize_thresholds, validate_threshold_pairs


# Tạo kết quả truy vấn giả lập trả về một giá trị đơn và danh sách rỗng.
def _scalar_res(val):
    res = MagicMock()
    res.scalar_one_or_none.return_value = val
    res.fetchall.return_value = []
    res.scalars.return_value.all.return_value = []
    return res


# Tạo kết quả truy vấn giả lập trả về danh sách các dòng dữ liệu chỉ định.
def _rows_res(rows):
    res = MagicMock()
    res.fetchall.return_value = rows
    res.scalar_one_or_none.return_value = None
    return res


def test_fc11_11_server_validation_and_persistence():
    """TC-FC11-11: Verify valid, min > max, and out-of-range payloads on API + schema."""
    user = SimpleNamespace(id=uuid4(), role="owner", full_name="Owner")
    dev_id = uuid4()
    cfg = DeviceConfig(
        device_id=dev_id,
        hr_threshold_low=50,
        hr_threshold_high=120,
        spo2_threshold_low=90,
        updated_at=datetime.now(timezone.utc),
    )
    device = SimpleNamespace(id=dev_id, device_id="BLE_BAND_001", owner_id=user.id, house_id=None, config=cfg)

    db = AsyncMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()

    # Hàm giả lập db.refresh tự điền mốc updated_at khi còn None để đối tượng DeviceConfig hợp lệ sau khi cập nhật.
    async def fake_refresh(target):
        if getattr(target, "updated_at", None) is None:
            target.updated_at = datetime.now(timezone.utc)

    db.refresh = AsyncMock(side_effect=fake_refresh)

    # Hàm giả lập crud_device.update_config chỉ ghi đè các ngưỡng được gửi lên vào cấu hình cfg hiện tại trong bộ nhớ.
    async def fake_update_config(db_arg, device, config_in):
        data = config_in.model_dump(exclude_unset=True)
        for k, v in data.items():
            setattr(cfg, k, v)
        return cfg

    # 1. Valid payload -> succeeds (200 behavior)
    valid_payload = DeviceConfigUpdate(hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=92)
    with (
        patch("app.api.v1.endpoints.mobile.devices._get_device_or_404", AsyncMock(return_value=device)),
        patch.object(crud_device, "update_config", AsyncMock(side_effect=fake_update_config)),
    ):
        saved = asyncio.run(update_device_config("BLE_BAND_001", valid_payload, user, db))
    assert saved.hr_threshold_low == 50
    assert saved.hr_threshold_high == 110
    assert saved.spo2_threshold_low == 92

    # 2. min > max -> rejected by schema (422) AND domain validator
    with pytest.raises(ValidationError):
        DeviceConfigUpdate(hr_threshold_low=120, hr_threshold_high=100)
    assert validate_threshold_pairs({"hr_threshold_low": 80, "hr_threshold_high": 80, "spo2_threshold_low": 90}) is not None

    # 3. Out-of-range values -> rejected by schema (422)
    with pytest.raises(ValidationError):
        DeviceConfigUpdate(hr_threshold_low=29, hr_threshold_high=221, spo2_threshold_low=101)


# Hàm phụ trợ giả lập môi trường và gọi crud_vital.create để thu thập sự cố sinh ra.
def _run_vital_create(
    *,
    hr: int | None,
    spo2: int | None,
    cfg: DeviceConfig,
    prev_rows: list,
    win_rows: list,
):
    dev_uuid = cfg.device_id
    device = SimpleNamespace(
        id=dev_uuid,
        device_id="BLE_BAND_001",
        name="Xiaomi Smart Band 7",
        elderly_id=None,
        house_id=None,
        is_online=True,
        status_text="Trực tuyến",
        battery_level=90,
        config=cfg,
    )
    now = datetime.now(timezone.utc)

    db = AsyncMock()
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.get = AsyncMock(return_value=device)

    # Hàm giả lập db.refresh tự gán UUID và thời gian now cho bản ghi VitalSign mới trước khi đánh giá ngưỡng.
    async def fake_refresh(target):
        if getattr(target, "id", None) is None:
            target.id = uuid4()
        if getattr(target, "time", None) is None:
            target.time = now

    db.refresh = AsyncMock(side_effect=fake_refresh)
    # Giả lập hàm thực thi truy vấn DB để trả dữ liệu sinh hiệu theo cửa sổ thời gian hoặc bản ghi gần nhất.
    async def fake_execute(stmt, *args, **kwargs):
        sql_txt = str(stmt)
        if "vital_signs" in sql_txt and "vital_signs.time >=" in sql_txt:
            return _rows_res(win_rows)
        if "vital_signs" in sql_txt and "ORDER BY vital_signs.time DESC" in sql_txt:
            return _rows_res(prev_rows)
        return _scalar_res(None)

    db.execute = AsyncMock(side_effect=fake_execute)

    captured_incidents: list[dict] = []

    # Giả lập hàm tạo sự cố nhằm ghi lại dữ liệu cảnh báo đầu vào để đối chiếu trong kiểm thử ngưỡng.
    async def capture_incident(db_arg, data):
        captured_incidents.append(data)
        return SimpleNamespace(id=uuid4(), **data)

    payload = {
        "device_id": str(dev_uuid),
        "heart_rate": hr,
        "spo2": spo2,
        "time": now,
        "is_worn": True,
        "sqi": 1.0,
    }
    with (
        patch.object(crud_incident, "create", AsyncMock(side_effect=capture_incident)),
        patch("app.core.database.get_redis", AsyncMock(side_effect=RuntimeError("no redis in unit test"))),
        patch("app.services.escalation_service.check_recent_stood_down", AsyncMock(return_value=False)),
        patch("app.services.escalation_service.schedule_auto_escalation", MagicMock()),
    ):
        asyncio.run(crud_vital.create(db, data=payload))
    return captured_incidents


def test_fc11_10_single_vs_sustained_threshold_alert():
    """
    TC-FC11-10: Custom HR max = 110.
    - 100 bpm (<= 110) raises NO alert.
    - Single 120 bpm sample (> 110, < 125) is held by 45s/3-sample hysteresis gate (no false alert on 1 spike).
    - 3 consecutive 120 bpm samples spanning >= 45s raise HIGH_HEART_RATE citing threshold 110 bpm.
    """
    dev_uuid = uuid4()
    cfg = DeviceConfig(device_id=dev_uuid, hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=90)
    now = datetime.now(timezone.utc)

    # Normal reading 100 bpm -> 0 alerts
    alerts_100 = _run_vital_create(
        hr=100,
        spo2=97,
        cfg=cfg,
        prev_rows=[(98, now - timedelta(seconds=15), 97)],
        win_rows=[],
    )
    assert [a for a in alerts_100 if a["alert_type"] == "HIGH_HEART_RATE"] == []

    # Isolated single reading 120 bpm -> suppressed by 45s sustained filter
    alerts_120_single = _run_vital_create(
        hr=120,
        spo2=97,
        cfg=cfg,
        prev_rows=[(98, now - timedelta(seconds=15), 97)],
        win_rows=[(98, now - timedelta(seconds=15))],
    )
    assert [a for a in alerts_120_single if a["alert_type"] == "HIGH_HEART_RATE"] == []

    # Sustained 3 consecutive readings > 110 bpm spanning 50s -> triggers HIGH_HEART_RATE against custom threshold 110
    sustained_rows = [
        (115, now - timedelta(seconds=50)),
        (118, now - timedelta(seconds=25)),
    ]
    alerts_120_sustained = _run_vital_create(
        hr=120,
        spo2=97,
        cfg=cfg,
        prev_rows=[(118, now - timedelta(seconds=25), 97), (115, now - timedelta(seconds=50), 97)],
        win_rows=sustained_rows,
    )
    assert len(alerts_120_sustained) == 1
    assert alerts_120_sustained[0]["alert_type"] == "HIGH_HEART_RATE"
    assert "110 bpm" in alerts_120_sustained[0]["message"]


def test_fc11_12_acceptance_custom_hr_and_spo2_thresholds():
    """TC-FC11-12: Configure custom SpO2 min = 95% & HR max = 100 bpm and confirm alerts track custom bounds."""
    dev_uuid = uuid4()
    cfg = DeviceConfig(device_id=dev_uuid, hr_threshold_low=55, hr_threshold_high=100, spo2_threshold_low=95)
    now = datetime.now(timezone.utc)

    # Custom SpO2 min = 95%: sustained 93% (< 95%) raises LOW_SPO2 citing custom 95%
    alerts_spo2 = _run_vital_create(
        hr=75,
        spo2=93,
        cfg=cfg,
        prev_rows=[(75, now - timedelta(seconds=20), 93)],
        win_rows=[],
    )
    assert len(alerts_spo2) == 1
    assert alerts_spo2[0]["alert_type"] == "LOW_SPO2"
    assert "95%" in alerts_spo2[0]["message"]

    # HR = 108 (> custom 100 bpm, would be normal under default 120!) sustained >= 45s triggers HIGH_HEART_RATE citing 100 bpm
    alerts_hr = _run_vital_create(
        hr=108,
        spo2=97,
        cfg=cfg,
        prev_rows=[(106, now - timedelta(seconds=25), 97), (104, now - timedelta(seconds=50), 97)],
        win_rows=[(104, now - timedelta(seconds=50)), (106, now - timedelta(seconds=25))],
    )
    assert len(alerts_hr) == 1
    assert alerts_hr[0]["alert_type"] == "HIGH_HEART_RATE"
    assert "100 bpm" in alerts_hr[0]["message"]
