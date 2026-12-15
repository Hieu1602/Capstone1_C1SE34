# -*- coding: utf-8 -*-
"""Kiểm thử quy tắc tự động hủy lịch khám sau 24 giờ người nhà chưa xác nhận."""
from __future__ import annotations

import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-appointment-auto-cancel")

from app.api.rest.endpoints.care.patients import _execute_confirm_appointment  # noqa: E402
from app.crud.crud_appointment import (  # noqa: E402
    AUTO_CANCEL_UNCONFIRMED_REASON,
    FAMILY_CONFIRMED_TAG,
    crud_appointment,
    is_unconfirmed_doctor_appointment_expired,
)
from app.schemas.appointment import AppointmentStatusEnum  # noqa: E402
from app.services.redis import redis_service as _redis_svc  # noqa: E402


class _FakeScalarsResult:
    def __init__(self, items):
        self._items = list(items)

    def scalars(self):
        return self

    def all(self):
        return list(self._items)


class AppointmentAutoCancelTests(unittest.IsolatedAsyncioTestCase):
    def _make_apt(
        self,
        *,
        status: str = AppointmentStatusEnum.UPCOMING.value,
        doctor_id: uuid.UUID | None = None,
        created_by: uuid.UUID | None = None,
        clinical_notes: str | None = None,
        instructions: str | None = None,
        created_at: datetime | None = None,
        updated_at: datetime | None = None,
    ):
        now = datetime.now(timezone.utc)
        doc_id = doctor_id or uuid.uuid4()
        return SimpleNamespace(
            id=uuid.uuid4(),
            doctor_id=doc_id,
            patient_id=uuid.uuid4(),
            house_id=uuid.uuid4(),
            created_by=doc_id if created_by is None else created_by,
            status=status,
            cancellation_reason=None,
            clinical_notes=clinical_notes,
            instructions=instructions,
            scheduled_at=now + timedelta(days=2),
            duration_minutes=30,
            visit_type="HOME_VISIT",
            location="Tại nhà",
            exam_type="Khám định kỳ",
            created_at=created_at or (now - timedelta(hours=30)),
            updated_at=updated_at,
        )

    def test_expiry_helper_rules(self) -> None:
        now = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
        doc_id = uuid.uuid4()
        fam_id = uuid.uuid4()

        # 1. Bác sĩ đặt > 24h chưa có tag xác nhận -> hết hạn
        expired_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(hours=25),
            updated_at=now - timedelta(hours=25),
        )
        self.assertTrue(is_unconfirmed_doctor_appointment_expired(expired_apt, now=now))

        # 2. Bác sĩ đặt < 24h -> chưa hết hạn
        fresh_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(hours=23),
            updated_at=now - timedelta(hours=23),
        )
        self.assertFalse(is_unconfirmed_doctor_appointment_expired(fresh_apt, now=now))

        # 3. Đã có [ĐÃ XÁC NHẬN ĐÓN TIẾP] -> không tự hủy dù > 24h
        confirmed_tag_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            clinical_notes=f"{FAMILY_CONFIRMED_TAG} Gia đình ok",
            created_at=now - timedelta(hours=40),
            updated_at=now - timedelta(hours=40),
        )
        self.assertFalse(is_unconfirmed_doctor_appointment_expired(confirmed_tag_apt, now=now))

        # 4. Người nhà yêu cầu (created_by != doctor_id) -> không tự hủy bởi rule này
        family_req_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=fam_id,
            created_at=now - timedelta(hours=40),
            updated_at=now - timedelta(hours=40),
        )
        self.assertFalse(is_unconfirmed_doctor_appointment_expired(family_req_apt, now=now))

        # 5. Bác sĩ dời lịch (created_at 5 ngày trước, updated_at 2h trước) -> tính theo updated_at -> chưa hết hạn
        rescheduled_fresh = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(days=5),
            updated_at=now - timedelta(hours=2),
        )
        self.assertFalse(is_unconfirmed_doctor_appointment_expired(rescheduled_fresh, now=now))

        # Bác sĩ dời lịch và updated_at > 24h -> hết hạn
        rescheduled_expired = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(days=5),
            updated_at=now - timedelta(hours=25),
        )
        self.assertTrue(is_unconfirmed_doctor_appointment_expired(rescheduled_expired, now=now))

    async def test_expire_unconfirmed_doctor_appointments_cancels_reminders_and_incidents(self) -> None:
        now = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
        doc_id = uuid.uuid4()
        expired_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(hours=30),
            updated_at=now - timedelta(hours=30),
        )
        stale_inc = SimpleNamespace(
            id=uuid.uuid4(),
            alert_type="APPOINTMENT_SCHEDULED",
            notes=f"APT:{expired_apt.id}",
            is_acknowledged=False,
            acknowledged_at=None,
        )

        db = AsyncMock()
        db.execute = AsyncMock(
            side_effect=[
                _FakeScalarsResult([expired_apt]),
                MagicMock(),
                _FakeScalarsResult([stale_inc]),
            ]
        )

        with patch("app.services.appointment_history.record", AsyncMock()) as mock_rec, \
             patch.object(_redis_svc, "invalidate_incidents_cache", AsyncMock()):
            cancelled = await crud_appointment.expire_unconfirmed_doctor_appointments(db, now=now)

        self.assertEqual(len(cancelled), 1)
        self.assertEqual(expired_apt.status, AppointmentStatusEnum.CANCELLED.value)
        self.assertEqual(expired_apt.cancellation_reason, AUTO_CANCEL_UNCONFIRMED_REASON)
        self.assertTrue(stale_inc.is_acknowledged)
        self.assertEqual(stale_inc.acknowledged_at, now)
        db.commit.assert_awaited_once()
        mock_rec.assert_awaited_once()

    async def test_confirm_expired_appointment_auto_cancels_and_raises_400(self) -> None:
        now = datetime.now(timezone.utc)
        doc_id = uuid.uuid4()
        expired_apt = self._make_apt(
            doctor_id=doc_id,
            created_by=doc_id,
            created_at=now - timedelta(hours=30),
            updated_at=now - timedelta(hours=30),
        )
        cancelled_copy = SimpleNamespace(**{**expired_apt.__dict__, "status": "CANCELLED", "cancellation_reason": AUTO_CANCEL_UNCONFIRMED_REASON})

        db = AsyncMock()
        fake_user = SimpleNamespace(id=uuid.uuid4(), role="caregiver")
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=expired_apt)), \
             patch("app.api.rest.endpoints.care.patients._ensure_house_access", AsyncMock()), \
             patch.object(crud_appointment, "cancel_appointment", AsyncMock(return_value=cancelled_copy)) as mock_cancel, \
             patch("app.api.rest.endpoints.care.patients.appointment_history.record", AsyncMock()) as mock_hist:
            with self.assertRaises(HTTPException) as ctx:
                await _execute_confirm_appointment(
                    str(expired_apt.id),
                    fake_user,  # type: ignore[arg-type]
                    db,
                )
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("24 giờ", ctx.exception.detail)
        mock_cancel.assert_awaited_once()
        mock_hist.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
