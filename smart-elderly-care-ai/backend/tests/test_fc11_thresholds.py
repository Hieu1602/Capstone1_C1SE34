"""
TỔNG QUAN FILE: Bộ kiểm thử chức năng cấu hình ngưỡng cảnh báo sinh hiệu cá nhân hóa (Module FC11).

- Vai trò: Xác minh cơ chế kiểm tra tính hợp lệ (server-side validation) khi cập nhật ngưỡng nhịp tim/SpO2,
  bộ lọc chống cảnh báo giả theo cửa sổ duy trì >= 45 giây (hysteresis gate), và đảm bảo cảnh báo
  `HIGH_HEART_RATE` / `LOW_SPO2` bám sát ngưỡng tùy chỉnh thay vì ngưỡng mặc định cứng.
- Đối tượng được kiểm thử / Fixture chính:
  + Endpoint `update_device_config` & schema `DeviceConfigUpdate` & hàm `validate_threshold_pairs`.
  + `crud_vital.create` (đánh giá sinh hiệu đầu vào và phát sinh sự cố qua `crud_incident.create`).
  + Helpers giả lập kết quả SQLAlchemy (`_scalar_res`, `_rows_res`) và hàm chạy quy trình (`_run_vital_create`).
- Các nhóm test case:
  1. `test_fc11_11_server_validation_and_persistence`: Kiểm tra TC-FC11-11 lưu cấu hình hợp lệ và chặn ngưỡng min >= max hoặc vượt biên.
  2. `test_fc11_10_single_vs_sustained_threshold_alert`: Kiểm tra TC-FC11-10 phân biệt 1 mẫu tăng đột ngột với 3 mẫu liên tiếp >= 45s.
  3. `test_fc11_12_acceptance_custom_hr_and_spo2_thresholds`: Kiểm tra TC-FC11-12 cảnh báo bám theo ngưỡng SpO2 tối thiểu (95%) và HR tối đa (100 bpm) tùy chỉnh.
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

from app.api.rest.endpoints.care.devices import update_device_config
from app.crud.crud_device import crud_device
from app.crud.crud_incident import crud_incident
from app.crud.crud_vital import crud_vital
from app.models.device_config import DeviceConfig
from app.schemas.device import DeviceConfigUpdate
from app.services.vital_thresholds import serialize_thresholds, validate_threshold_pairs


def _scalar_res(val):
    """Tạo đối tượng kết quả SQLAlchemy giả lập trả về một giá trị đơn (`scalar_one_or_none`) và danh sách rỗng."""
    res = MagicMock()
    res.scalar_one_or_none.return_value = val
    res.fetchall.return_value = []
    res.scalars.return_value.all.return_value = []
    return res


def _rows_res(rows):
    """Tạo đối tượng kết quả SQLAlchemy giả lập trả về danh sách bản ghi `rows` cho phương thức `fetchall()`."""
    res = MagicMock()
    res.fetchall.return_value = rows
    res.scalar_one_or_none.return_value = None
    return res


def test_fc11_11_server_validation_and_persistence():
    """
    TC-FC11-11: Kiểm tra xác thực và lưu trữ cấu hình ngưỡng sinh hiệu ở phía server.

    Bao gồm:
    - Payload hợp lệ (HR 50-110, SpO2 >= 92) cập nhật thành công qua `update_device_config`.
    - Payload có `min >= max` bị từ chối bởi Pydantic (`ValidationError`) và `validate_threshold_pairs`.
    - Payload có giá trị vượt ngoài biên cho phép bị Pydantic từ chối (`ValidationError`).
    """
    # Chuẩn bị dữ liệu người dùng, cấu hình ngưỡng ban đầu và thiết bị Smart Band mẫu.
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

    # Khởi tạo DB mock với commit/rollback giả lập.
    db = AsyncMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()

    async def fake_refresh(target):
        """Hàm giả lập db.refresh tự điền mốc updated_at khi còn None để đối tượng DeviceConfig hợp lệ sau khi cập nhật."""
        if getattr(target, "updated_at", None) is None:
            target.updated_at = datetime.now(timezone.utc)

    db.refresh = AsyncMock(side_effect=fake_refresh)

    async def fake_update_config(db_arg, device, config_in):
        """Hàm giả lập crud_device.update_config chỉ ghi đè các ngưỡng được gửi lên vào cấu hình cfg hiện tại trong bộ nhớ."""
        data = config_in.model_dump(exclude_unset=True)
        for k, v in data.items():
            setattr(cfg, k, v)
        return cfg

    # 1. Payload hợp lệ -> cập nhật thành công (tương ứng HTTP 200).
    valid_payload = DeviceConfigUpdate(hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=92)
    with (
        patch("app.api.rest.endpoints.care.devices._get_device_or_404", AsyncMock(return_value=device)),
        patch.object(crud_device, "update_config", AsyncMock(side_effect=fake_update_config)),
    ):
        saved = asyncio.run(update_device_config("BLE_BAND_001", valid_payload, user, db))
    assert saved.hr_threshold_low == 50
    assert saved.hr_threshold_high == 110
    assert saved.spo2_threshold_low == 92

    # 2. min >= max -> bị chặn ở schema Pydantic (HTTP 422) và cả hàm validate_threshold_pairs tầng domain.
    with pytest.raises(ValidationError):
        DeviceConfigUpdate(hr_threshold_low=120, hr_threshold_high=100)
    assert validate_threshold_pairs({"hr_threshold_low": 80, "hr_threshold_high": 80, "spo2_threshold_low": 90}) is not None

    # 3. Giá trị vượt biên vật lý -> bị chặn bởi schema Pydantic (HTTP 422).
    with pytest.raises(ValidationError):
        DeviceConfigUpdate(hr_threshold_low=29, hr_threshold_high=221, spo2_threshold_low=101)


def _run_vital_create(
    *,
    hr: int | None,
    spo2: int | None,
    cfg: DeviceConfig,
    prev_rows: list,
    win_rows: list,
):
    """
    Hàm trợ giúp giả lập DB, Redis và dịch vụ leo thang để gọi `crud_vital.create`
    và thu thập toàn bộ cảnh báo (`Incident`) sinh ra trong bộ nhớ.
    """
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

    # Khởi tạo phiên DB giả lập và gán thiết bị mẫu cho db.get().
    db = AsyncMock()
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.get = AsyncMock(return_value=device)

    async def fake_refresh(target):
        """Hàm giả lập db.refresh tự gán UUID và thời gian now cho bản ghi VitalSign mới trước khi đánh giá ngưỡng."""
        if getattr(target, "id", None) is None:
            target.id = uuid4()
        if getattr(target, "time", None) is None:
            target.time = now

    db.refresh = AsyncMock(side_effect=fake_refresh)

    async def fake_execute(stmt, *args, **kwargs):
        """Giả lập hàm thực thi truy vấn DB để trả dữ liệu sinh hiệu theo cửa sổ thời gian hoặc bản ghi gần nhất."""
        sql_txt = str(stmt)
        if "vital_signs" in sql_txt and "vital_signs.time >=" in sql_txt:
            return _rows_res(win_rows)
        if "vital_signs" in sql_txt and "ORDER BY vital_signs.time DESC" in sql_txt:
            return _rows_res(prev_rows)
        return _scalar_res(None)

    db.execute = AsyncMock(side_effect=fake_execute)

    captured_incidents: list[dict] = []

    async def capture_incident(db_arg, data):
        """Giả lập hàm tạo sự cố nhằm ghi lại dữ liệu cảnh báo đầu vào để đối chiếu trong kiểm thử ngưỡng."""
        captured_incidents.append(data)
        return SimpleNamespace(id=uuid4(), **data)

    # Tạo payload sinh hiệu đầu vào và patch Redis/escalation_service để chạy độc lập unit test.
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
    TC-FC11-10: Kiểm tra cổng lọc nhiễu 45 giây / 3 mẫu với ngưỡng nhịp tim tối đa tùy chỉnh `110 bpm`.

    - Nhịp tim 100 bpm (<= 110): không phát sinh cảnh báo.
    - 1 mẫu đơn lẻ 120 bpm (> 110 nhưng < 125): bị giữ lại bởi bộ lọc duy trì 45s (tránh báo động giả).
    - 3 mẫu liên tiếp vượt 110 bpm kéo dài >= 45s (50s): phát sinh cảnh báo `HIGH_HEART_RATE` ghi rõ ngưỡng `110 bpm`.
    """
    dev_uuid = uuid4()
    cfg = DeviceConfig(device_id=dev_uuid, hr_threshold_low=50, hr_threshold_high=110, spo2_threshold_low=90)
    now = datetime.now(timezone.utc)

    # 1. Nhịp tim bình thường 100 bpm -> 0 cảnh báo.
    alerts_100 = _run_vital_create(
        hr=100,
        spo2=97,
        cfg=cfg,
        prev_rows=[(98, now - timedelta(seconds=15), 97)],
        win_rows=[],
    )
    assert [a for a in alerts_100 if a["alert_type"] == "HIGH_HEART_RATE"] == []

    # 2. Một mẫu tăng đơn lẻ 120 bpm -> bị bộ lọc duy trì 45s giữ lại, không tạo cảnh báo.
    alerts_120_single = _run_vital_create(
        hr=120,
        spo2=97,
        cfg=cfg,
        prev_rows=[(98, now - timedelta(seconds=15), 97)],
        win_rows=[(98, now - timedelta(seconds=15))],
    )
    assert [a for a in alerts_120_single if a["alert_type"] == "HIGH_HEART_RATE"] == []

    # 3. 3 mẫu liên tiếp > 110 bpm trong 50 giây -> kích hoạt HIGH_HEART_RATE với thông điệp chứa ngưỡng 110 bpm.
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
    """
    TC-FC11-12: Kiểm thử chấp nhận (Acceptance) khi cấu hình ngưỡng riêng SpO2 tối thiểu = 95% và HR tối đa = 100 bpm.

    Xác nhận cả cảnh báo `LOW_SPO2` và `HIGH_HEART_RATE` đều đánh giá theo ngưỡng tùy chỉnh mới thay vì mặc định.
    """
    dev_uuid = uuid4()
    cfg = DeviceConfig(device_id=dev_uuid, hr_threshold_low=55, hr_threshold_high=100, spo2_threshold_low=95)
    now = datetime.now(timezone.utc)

    # Khi SpO2 min tùy chỉnh = 95%: mẫu 93% duy trì (< 95%) phải kích hoạt LOW_SPO2 và trích dẫn mốc 95%.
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

    # Khi HR = 108 bpm (> ngưỡng tùy chỉnh 100 bpm, dù bình thường với mặc định 120!) duy trì >= 45s -> kích hoạt HIGH_HEART_RATE ghi mốc 100 bpm.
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
