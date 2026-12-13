"""
================================================================================
TỔNG QUAN FILE: appointment_history.py (backend/app/services/scheduler/)
================================================================================
- Vai trò: Lưu vết lịch sử mọi thao tác lên lịch hẹn khám (CREATED, REQUESTED, UPDATED,
  RESCHEDULED, CONFIRMED, COMPLETED, CANCELLED, DELETED) vào bảng `appointment_events`.
- Quy tắc an toàn: Lỗi ghi log lịch sử chỉ ghi cảnh báo (`logger.warning`), không làm hỏng
  thao tác chính (tạo/sửa/hủy lịch).
- Ai gọi: Endpoint Bác sĩ (`doctor.py`) và Gia đình (`patients.py`).
================================================================================
"""

from __future__ import annotations

import json
import logging
import uuid
from datetime import datetime
from typing import Any, Iterable, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.activity_log import AppointmentEvent

logger = logging.getLogger(__name__)

# Trường được theo dõi khi so sánh trước/sau một lần sửa
TRACKED_FIELDS = ("scheduled_at", "duration_minutes", "visit_type", "location", "exam_type", "instructions", "status")


# Chuyển đổi giá trị datetime và UUID sang dạng chuỗi để so sánh lịch sử.
def _plain(value: Any) -> Any:
    """Chuẩn hóa `datetime`/`UUID` thành chuỗi ISO/str để lưu JSON so sánh trước-sau."""
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def snapshot(apt: Any) -> dict:
    """
    Chụp lại các trường quan trọng (`TRACKED_FIELDS`) của lịch hẹn `apt` TRƯỚC khi cập nhật để lát nữa so sánh diff.
    - Tham số `apt`: Object `Appointment` đang thao tác.
    - Trả về: Dict `{tên_trường: giá_trị_chuẩn_hóa}`.
    """
    return {f: _plain(getattr(apt, f, None)) for f in TRACKED_FIELDS}


# So sánh và trả về các trường thay đổi giữa hai trạng thái lịch hẹn.
def diff(before: dict, after: dict) -> dict:
    """
    So sánh 2 bản chụp `before` và `after` để tìm các trường đã bị thay đổi.
    - Trả về: Dict dạng `{tên_trường: [giá_trị_cũ, giá_trị_mới]}`.
    """
    return {f: [before.get(f), after.get(f)] for f in TRACKED_FIELDS if before.get(f) != after.get(f)}


# Xác định hành động cập nhật lịch hẹn là dời lịch hay chỉnh sửa thông thường.
def resolve_update_action(changes: dict) -> str:
    """Trả về `'RESCHEDULED'` nếu `scheduled_at` bị đổi, ngược lại trả về `'UPDATED'`."""
    return "RESCHEDULED" if "scheduled_at" in changes else "UPDATED"


async def record(
    db: AsyncSession,
    apt: Any,
    action: str,
    actor: Any = None,
    *,
    before: Optional[dict] = None,
    note: Optional[str] = None,
) -> None:
    """
    Ghi 1 sự kiện lịch sử thao tác lịch hẹn vào CSDL.
    - `db`: Phiên PostgreSQL (`AsyncSession`).
    - `apt`: Lịch hẹn vừa được thao tác.
    - `action`: Tên hành động (`CREATED`, `UPDATED`, `CANCELLED`...).
    - `actor`: Tài khoản thực hiện thao tác (bác sĩ/người nhà).
    - `before`: Ảnh chụp trước khi sửa (nếu có) để tự tính các trường đổi và tự đổi thành `RESCHEDULED` nếu đổi giờ.
    - `note`: Ghi chú bổ sung (ví dụ lý do hủy).
    """
    # Bắt lỗi ghi log lịch sử thao tác lịch hẹn và rollback phiên DB để không làm hỏng nghiệp vụ cập nhật chính.
    try:
        changes = None
        if before is not None:
            changes = diff(before, snapshot(apt))
            if action == "UPDATED":
                action = resolve_update_action(changes)
        db.add(
            AppointmentEvent(
                appointment_id=apt.id,
                patient_id=getattr(apt, "patient_id", None),
                action=action,
                actor_id=getattr(actor, "id", None),
                actor_name=getattr(actor, "full_name", None),
                actor_role=getattr(actor, "role", None),
                changes_json=json.dumps(changes, ensure_ascii=False) if changes else None,
                note=(note or None),
            )
        )
        await db.commit()
    except Exception as e:  # pragma: no cover - phòng vệ
        logger.warning("[APPOINTMENT HISTORY] Không ghi được sự kiện %s cho %s: %s", action, getattr(apt, "id", None), e)
        # Thực hiện rollback session DB an toàn sau khi ghi lịch sử lịch hẹn thất bại, bỏ qua ngoại lệ phát sinh thêm.
        try:
            await db.rollback()
        except Exception:
            pass


# Chuyển bản ghi sự kiện lịch hẹn thành từ điển kèm chi tiết thay đổi.
def to_dict(ev: AppointmentEvent) -> dict:
    """Chuyển 1 bản ghi ORM `AppointmentEvent` thành `dict` trả về API (tự parse JSON `changes`)."""
    changes = None
    if ev.changes_json:
        # Bắt ValueError khi parse chuỗi JSON chi tiết thay đổi của sự kiện lịch hẹn bị lỗi, gán về None an toàn.
        try:
            changes = json.loads(ev.changes_json)
        except ValueError:
            changes = None
    return {
        "id": str(ev.id),
        "appointment_id": str(ev.appointment_id),
        "action": ev.action,
        "actor_id": str(ev.actor_id) if ev.actor_id else None,
        "actor_name": ev.actor_name,
        "actor_role": ev.actor_role,
        "changes": changes,
        "note": ev.note,
        "created_at": ev.created_at,
    }


# Truy vấn danh sách sự kiện của lịch hẹn sắp xếp theo thời gian tăng dần.
async def list_events(db: AsyncSession, appointment_id: uuid.UUID) -> list[dict]:
    """Lấy toàn bộ lịch sử thao tác của 1 lịch hẹn `appointment_id` (sắp xếp cũ -> mới)."""
    res = await db.execute(
        select(AppointmentEvent)
        .where(AppointmentEvent.appointment_id == appointment_id)
        .order_by(AppointmentEvent.created_at.asc())
    )
    return [to_dict(e) for e in res.scalars().all()]


async def latest_events_map(db: AsyncSession, appointment_ids: Iterable[Any]) -> dict[str, dict]:
    """
    Lấy sự kiện mới nhất của nhiều lịch hẹn chỉ bằng 1 truy vấn SQL để gắn vào danh sách thẻ lịch.
    - Tham số `db`: Phiên PostgreSQL.
    - Tham số `appointment_ids`: Danh sách UUID lịch hẹn cần tra cứu.
    - Trả về: Dict `{appointment_id_str: event_dict}`.
    """
    ids = [uuid.UUID(str(i)) for i in appointment_ids if i]
    if not ids:
        return {}
    latest = (
        select(AppointmentEvent.appointment_id, func.max(AppointmentEvent.created_at).label("mx"))
        .where(AppointmentEvent.appointment_id.in_(ids))
        .group_by(AppointmentEvent.appointment_id)
        .subquery()
    )
    res = await db.execute(
        select(AppointmentEvent).join(
            latest,
            (AppointmentEvent.appointment_id == latest.c.appointment_id)
            & (AppointmentEvent.created_at == latest.c.mx),
        )
    )
    return {str(e.appointment_id): to_dict(e) for e in res.scalars().all()}


async def attach_last_events(db: AsyncSession, responses: list) -> list:
    """
    Gắn trường `last_event` (ai vừa thao tác gì, lúc nào) vào từng phần tử `AppointmentResponse`.
    - Tham số `db`: Phiên PostgreSQL.
    - Tham số `responses`: Danh sách object phản hồi API danh sách lịch hẹn.
    - Trả về: Chính danh sách `responses` đã được gắn thêm `last_event`.
    """
    # Bắt lỗi tải sự kiện gần nhất gắn vào danh sách lịch hẹn, chỉ log cảnh báo để API danh sách vẫn trả kết quả.
    try:
        events = await latest_events_map(db, [r.id for r in responses])
        for r in responses:
            ev = events.get(str(r.id))
            if ev:
                r.last_event = ev
    except Exception as e:  # pragma: no cover
        logger.warning("[APPOINTMENT HISTORY] Không tải được last_event: %s", e)
    return responses
