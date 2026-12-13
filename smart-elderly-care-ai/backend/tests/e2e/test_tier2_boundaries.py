"""
TỔNG QUAN FILE: Tầng kiểm thử E2E 2 — Các trường hợp biên và góc cạnh (65 Tests: 5 test cho mỗi Feature F1–F13).

- Vai trò: Kiểm chứng khả năng chống chịu lỗi, kiểm tra ranh giới dữ liệu, ràng buộc chuyển trạng thái,
  tính lũy đẳng (idempotency) và dọn dẹp kết nối chết ánh xạ 1-1 từ `T2-F01-01` đến `T2-F13-05`.
- Đối tượng được kiểm thử / Fixture chính:
  + Fixtures từ `conftest.py`: `client`, `e2e_entities`, `fake_redis`, `ws_recorder`, `clean_schedule`.
  + Dịch vụ nội bộ: `ChatbotContextBuilder`, `AppointmentSchedulerService`, `alert_clients` (danh sách WebSocket).
  + Helper cục bộ: `_future_utc`, `_create_apt`.
- Các nhóm test case:
  + Feature 1 Boundaries (`T2-F01-*`): Biên khoảng thời gian (sát kề 30m, chồng lấn 15m, chênh lệch `+07:00` vs `Z`, lịch CANCELLED/COMPLETED không chặn slot, tự sửa không đụng chính mình).
  + Feature 2 Boundaries (`T2-F02-*`): Chặn `patient_id` sai định dạng UUID (`1`, `bad-uuid`) trả 400/422 và UUID không tồn tại trả 404.
  + Feature 3 Boundaries (`T2-F03-*`): Chặn cập nhật/hoàn thành/hủy sai trạng thái, lý do hủy quá ngắn/trống, xóa ID thiếu/sai định dạng.
  + Feature 4 Boundaries (`T2-F04-*`): Chặn xác nhận lịch đã hủy/hoàn tất, tách `APT:{uuid}` có pipe metadata, double confirm lũy đẳng, loại bỏ dead WebSocket, `acknowledge-all` xóa cache.
  + Feature 5 Boundaries (`T2-F05-*`): Mốc rạng sáng `00:15` UTC+7 vượt nửa đêm UTC, chatbot bỏ qua lịch quá khứ/đã hủy và cô lập nhà, scheduler hủy nhắc hẹn, `next_appointment` là `None`.
  + Feature 6 Boundaries (`T2-F06-*`): Chặn biên `duration_minutes` (0, 14, 241), `recurrence_occurrences` (0, 13), `scheduled_at` rỗng/sai, lịch lặp tự bỏ qua buổi trùng, chấp nhận alias `HOME`/`TELEHEALTH`.
  + Features 7–13 (`test_t2_doctor_web_contracts`, `test_t2_mobile_contracts`): Chạy 35 contract test biên phía Doctor Web & Mobile qua Node.js.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.api.websockets.vitals_ws import alert_clients
from app.core.database import AsyncSessionFactory
from app.models.appointment import Appointment, AppointmentReminder
from app.models.incident import Incident
from app.services.chatbot.context_builder import ChatbotContextBuilder, _STATIC_CARE_CACHE
from app.services.scheduler.appointment_scheduler import AppointmentSchedulerService
from tests.e2e.conftest import (
    CLIENT_CONTRACTS_DIR,
    E2EEntities,
    FakeRedis,
    RecorderWS,
    run_node_test,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

DOCTOR_WEB_CONTRACTS = CLIENT_CONTRACTS_DIR / "doctor_web_contracts.test.cjs"
MOBILE_CONTRACTS = CLIENT_CONTRACTS_DIR / "mobile_contracts.test.cjs"


def _future_utc(days: int = 2, hour: int = 9, minute: int = 0) -> datetime:
    """Tạo mốc thời gian UTC tương lai (cộng `days` ngày, đặt `hour:minute:00`) phục vụ kiểm thử biên."""
    return (datetime.now(timezone.utc) + timedelta(days=days)).replace(
        hour=hour, minute=minute, second=0, microsecond=0
    )


async def _create_apt(
    client,
    headers: dict,
    patient_id: uuid.UUID,
    scheduled_at: datetime | str,
    **extra,
):
    """Hàm trợ giúp gửi yêu cầu `POST /api/v1/doctor/appointments` với dữ liệu mặc định và ghi đè qua `**extra`."""
    iso = scheduled_at.isoformat() if isinstance(scheduled_at, datetime) else scheduled_at
    payload = {
        "patient_id": str(patient_id),
        "scheduled_at": iso,
        "duration_minutes": extra.pop("duration_minutes", 30),
        "visit_type": extra.pop("visit_type", "CLINIC"),
        "location": extra.pop("location", "Phòng khám SECA"),
        **extra,
    }
    return await client.post("/api/v1/doctor/appointments", json=payload, headers=headers)


# ============================================================================
# Feature 1 Boundaries: Interval Overlap & Strict Inequalities
# ============================================================================


async def test_t2_f01_01_back_to_back_slots_allowed(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F01-01: Kiểm tra 2 lịch nối tiếp sát nhau (`[09:00, 09:30)` và `[09:30, 10:00)`) dùng bất đẳng thức chặt nên không bị tính trùng."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(2, 9, 0), duration_minutes=30)
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(2, 9, 30), duration_minutes=30)
    assert r1.status_code == 201, r1.text
    assert r2.status_code == 201, r2.text


async def test_t2_f01_02_partial_overlap_inside_stored_60m_window_rejected(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F01-02: Kiểm tra lịch mới 09:15 gối một phần vào khung 60 phút (09:00–10:00) của lịch đã lưu phải bị từ chối 409."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(2, 9, 0), duration_minutes=60)
    assert r1.status_code == 201
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, _future_utc(2, 9, 15), duration_minutes=30)
    assert r2.status_code == 409


async def test_t2_f01_03_cross_timezone_offset_vs_z_overlap_detected(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F01-03: Kiểm tra phát hiện trùng lịch xuyên múi giờ khi lịch 1 dùng `+07:00` (`09:00+07:00`) và lịch 2 dùng `Z` (`02:15Z`)."""
    # 2026-12-10T09:00:00+07:00 tương đương với 2026-12-10T02:00:00Z -> trùng với 02:15Z
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, "2026-12-10T09:00:00+07:00", duration_minutes=30)
    assert r1.status_code == 201
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, "2026-12-10T02:15:00Z", duration_minutes=30)
    assert r2.status_code == 409


async def test_t2_f01_04_cancelled_and_completed_do_not_block_same_slot(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F01-04: Kiểm tra các lịch ở trạng thái `CANCELLED` hoặc `COMPLETED` không chặn việc đặt mới vào cùng khung giờ đó."""
    slot = _future_utc(2, 9, 0)
    # 1. Đặt lịch lần 1 rồi hủy -> đặt lại lần 2 cùng slot phải thành công.
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, slot)
    assert r1.status_code == 201
    can = await client.post(
        f"/api/v1/doctor/appointments/{r1.json()['id']}/cancel",
        json={"cancellation_reason": "Hủy để đặt lại"},
        headers=e2e_entities.doctor_headers,
    )
    assert can.status_code == 200

    # 2. Hoàn thành lịch lần 2 -> đặt lại lần 3 cùng slot vẫn phải thành công.
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, slot)
    assert r2.status_code == 201
    cmp_res = await client.post(
        f"/api/v1/doctor/appointments/{r2.json()['id']}/complete",
        headers=e2e_entities.doctor_headers,
    )
    assert cmp_res.status_code == 200

    r3 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, slot)
    assert r3.status_code == 201


async def test_t2_f01_05_put_exclude_id_allows_self_shift_blocks_neighbor(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F01-05: Kiểm tra khi `PUT` cập nhật lịch 1: cho phép tự dời chồng lên khung giờ cũ của chính mình (09:00 -> 09:15), nhưng chặn nếu kéo dài đè sang lịch 2 (10:00)."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(2, 9, 0), duration_minutes=30)
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, _future_utc(2, 10, 0), duration_minutes=30)
    assert r1.status_code == 201 and r2.status_code == 201

    # Dời 09:00 -> 09:15 (30p, kết thúc 09:45): chỉ trùng với giờ cũ của chính lịch 1 nên được phép (200).
    ok_put = await client.put(
        f"/api/v1/doctor/appointments/{r1.json()['id']}",
        json={"scheduled_at": _future_utc(2, 9, 15).isoformat()},
        headers=e2e_entities.doctor_headers,
    )
    assert ok_put.status_code == 200

    # Tăng thời lượng lên 60p -> [09:15, 10:15) đè vào [10:00, 10:30) của lịch 2 -> bị chặn 409.
    bad_put = await client.put(
        f"/api/v1/doctor/appointments/{r1.json()['id']}",
        json={"duration_minutes": 60},  # [09:15, 10:15) overlaps [10:00, 10:30)
        headers=e2e_entities.doctor_headers,
    )
    assert bad_put.status_code == 409


# ============================================================================
# Feature 2 Boundaries: Patient UUID Validation & Scoping
# ============================================================================


async def test_t2_f02_01_malformed_patient_id_rejected_on_doctor_get(
    client, e2e_entities: E2EEntities
):
    """T2-F02-01: Kiểm tra `GET /doctor/appointments` từ chối tham số `patient_id` sai định dạng UUID (`bad-uuid`, `1`) với mã 400."""
    for bad in ("bad-uuid", "1"):
        res = await client.get(f"/api/v1/doctor/appointments?patient_id={bad}", headers=e2e_entities.doctor_headers)
        assert res.status_code == 400, f"Expected 400 for patient_id={bad}, got {res.status_code}"


async def test_t2_f02_02_malformed_patient_id_rejected_on_doctor_post(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F02-02: Kiểm tra `POST /doctor/appointments` từ chối `patient_id` không phải UUID hợp lệ với mã 400 hoặc 422."""
    for bad in ("1", "bad-uuid"):
        res = await client.post(
            "/api/v1/doctor/appointments",
            json={
                "patient_id": bad,
                "scheduled_at": _future_utc(3, 9, 0).isoformat(),
                "visit_type": "CLINIC",
            },
            headers=e2e_entities.doctor_headers,
        )
        assert res.status_code in (400, 422), f"Expected 400/422 for patient_id={bad}, got {res.status_code}"


async def test_t2_f02_03_nonexistent_patient_uuid_rejected_on_doctor_post(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F02-03: Kiểm tra `POST /doctor/appointments` trả về 404 khi truyền UUID đúng định dạng nhưng không tồn tại trong DB."""
    res = await client.post(
        "/api/v1/doctor/appointments",
        json={
            "patient_id": str(uuid.uuid4()),
            "scheduled_at": _future_utc(3, 10, 0).isoformat(),
            "visit_type": "CLINIC",
        },
        headers=e2e_entities.doctor_headers,
    )
    assert res.status_code == 404


async def test_t2_f02_04_malformed_patient_id_rejected_on_patient_routes(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F02-04: Kiểm tra cả `GET` và `POST` trên route `/patients/{id}/appointments` đều từ chối ID sai định dạng (`1`, `not-a-uuid`)."""
    for bad in ("1", "not-a-uuid"):
        g = await client.get(f"/api/v1/patients/{bad}/appointments", headers=e2e_entities.family_headers)
        assert g.status_code == 400, f"GET /patients/{bad}/appointments returned {g.status_code}"
        p = await client.post(
            f"/api/v1/patients/{bad}/appointments",
            json={"patient_id": bad, "scheduled_at": _future_utc(3, 11, 0).isoformat()},
            headers=e2e_entities.family_headers,
        )
        assert p.status_code in (400, 422), f"POST /patients/{bad}/appointments returned {p.status_code}"


async def test_t2_f02_05_nonexistent_patient_uuid_returns_404_on_patient_post(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F02-05: Kiểm tra `POST /patients/{uuid}/appointments` trả về HTTP 404 nếu UUID bệnh nhân chưa tồn tại."""
    missing = str(uuid.uuid4())
    res = await client.post(
        f"/api/v1/patients/{missing}/appointments",
        json={"patient_id": missing, "scheduled_at": _future_utc(3, 12, 0).isoformat()},
        headers=e2e_entities.family_headers,
    )
    assert res.status_code == 404


# ============================================================================
# Feature 3 Boundaries: Status Transition Guards & Missing Resources
# ============================================================================


async def test_t2_f03_01_put_missing_appointment_returns_404(
    client, e2e_entities: E2EEntities
):
    """T2-F03-01: Kiểm tra gọi `PUT` cập nhật một `appointment_id` không tồn tại trả về HTTP 404."""
    res = await client.put(
        f"/api/v1/doctor/appointments/{uuid.uuid4()}",
        json={"location": "Missing"},
        headers=e2e_entities.doctor_headers,
    )
    assert res.status_code == 404


async def test_t2_f03_02_put_completed_or_cancelled_rejected_not_404(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F03-02: Kiểm tra `PUT` lên lịch đã `COMPLETED` hoặc `CANCELLED` phải bị từ chối với lỗi trạng thái 400/409 (không trả 404)."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(4, 9, 0))
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(4, 11, 0))
    assert r1.status_code == 201 and r2.status_code == 201
    await client.post(f"/api/v1/doctor/appointments/{r1.json()['id']}/complete", headers=e2e_entities.doctor_headers)
    await client.post(
        f"/api/v1/doctor/appointments/{r2.json()['id']}/cancel",
        json={"cancellation_reason": "Đã hủy trước"},
        headers=e2e_entities.doctor_headers,
    )

    u1 = await client.put(f"/api/v1/doctor/appointments/{r1.json()['id']}", json={"location": "X"}, headers=e2e_entities.doctor_headers)
    u2 = await client.put(f"/api/v1/doctor/appointments/{r2.json()['id']}", json={"location": "Y"}, headers=e2e_entities.doctor_headers)
    assert u1.status_code in (400, 409)
    assert u2.status_code in (400, 409)


async def test_t2_f03_03_complete_guard_and_404(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F03-03: Kiểm tra endpoint `complete` trả 404 khi thiếu ID và trả 400/409 khi hoàn tất lại lịch đã hoàn thành hoặc đã hủy."""
    miss = await client.post(f"/api/v1/doctor/appointments/{uuid.uuid4()}/complete", headers=e2e_entities.doctor_headers)
    assert miss.status_code == 404

    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(4, 13, 0))
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(4, 15, 0))
    await client.post(f"/api/v1/doctor/appointments/{r1.json()['id']}/complete", headers=e2e_entities.doctor_headers)
    await client.post(
        f"/api/v1/doctor/appointments/{r2.json()['id']}/cancel",
        json={"cancellation_reason": "Đã hủy trước"},
        headers=e2e_entities.doctor_headers,
    )

    re_cmp = await client.post(f"/api/v1/doctor/appointments/{r1.json()['id']}/complete", headers=e2e_entities.doctor_headers)
    can_cmp = await client.post(f"/api/v1/doctor/appointments/{r2.json()['id']}/complete", headers=e2e_entities.doctor_headers)
    assert re_cmp.status_code in (400, 409)
    assert can_cmp.status_code in (400, 409)


async def test_t2_f03_04_cancel_rejects_short_reason_and_completed_apt(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F03-04: Kiểm tra endpoint `cancel` từ chối lý do dưới 3 ký tự (`"ab"`) hoặc chỉ toàn khoảng trắng (`"   "`), và chặn hủy lịch đã hoàn thành."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(4, 16, 0))
    apt_id = r1.json()["id"]

    # Lý do quá ngắn hoặc toàn dấu cách -> lỗi validation 400/422.
    short = await client.post(
        f"/api/v1/doctor/appointments/{apt_id}/cancel",
        json={"cancellation_reason": "ab"},
        headers=e2e_entities.doctor_headers,
    )
    blank = await client.post(
        f"/api/v1/doctor/appointments/{apt_id}/cancel",
        json={"cancellation_reason": "   "},
        headers=e2e_entities.doctor_headers,
    )
    assert short.status_code in (400, 422)
    assert blank.status_code in (400, 422)

    # Sau khi hoàn tất -> không cho phép hủy nữa (400/409).
    await client.post(f"/api/v1/doctor/appointments/{apt_id}/complete", headers=e2e_entities.doctor_headers)
    after_cmp = await client.post(
        f"/api/v1/doctor/appointments/{apt_id}/cancel",
        json={"cancellation_reason": "Không thể hủy sau khi khám"},
        headers=e2e_entities.doctor_headers,
    )
    assert after_cmp.status_code in (400, 409)


async def test_t2_f03_05_delete_missing_or_invalid_uuid_returns_404_or_400(
    client, e2e_entities: E2EEntities
):
    """T2-F03-05: Kiểm tra `DELETE` trả về 404 với UUID không tồn tại và 400/404 với chuỗi ID sai định dạng."""
    miss = await client.delete(f"/api/v1/doctor/appointments/{uuid.uuid4()}", headers=e2e_entities.doctor_headers)
    assert miss.status_code == 404
    bad = await client.delete("/api/v1/doctor/appointments/invalid-id", headers=e2e_entities.doctor_headers)
    assert bad.status_code in (400, 404)


# ============================================================================
# Feature 4 Boundaries: Sync Guards, Regex, Idempotency & WS Pruning
# ============================================================================


async def test_t2_f04_01_confirm_blocked_on_cancelled_and_completed_appointments(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F04-01: Kiểm tra gia đình không thể gọi `confirm` lên lịch hẹn đã bị hủy (`CANCELLED`) hoặc đã hoàn thành (`COMPLETED`)."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 9, 0))
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 11, 0))
    id1, id2 = r1.json()["id"], r2.json()["id"]
    await client.post(f"/api/v1/doctor/appointments/{id1}/cancel", json={"cancellation_reason": "Hủy hẹn"}, headers=e2e_entities.doctor_headers)
    await client.post(f"/api/v1/doctor/appointments/{id2}/complete", headers=e2e_entities.doctor_headers)

    c1 = await client.post(f"/api/v1/patients/{e2e_entities.patient_id}/appointments/{id1}/confirm", headers=e2e_entities.family_headers)
    c2 = await client.post(f"/api/v1/patients/{e2e_entities.patient_id}/appointments/{id2}/confirm", headers=e2e_entities.family_headers)
    assert c1.status_code in (400, 409)
    assert c2.status_code in (400, 409)


async def test_t2_f04_02_incident_ack_extracts_apt_uuid_with_pipe_metadata(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F04-02: Kiểm tra biểu thức regex trích xuất `APT:{uuid}` hoạt động chính xác ngay cả khi `Incident.notes` chứa nhiều token phân cách bằng dấu `|`."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 14, 0))
    apt_id = r1.json()["id"]

    # Chèn trực tiếp Incident có chuỗi notes ghép nhiều trường: PATIENT:...|APT:...|EXTRA:1.
    async with AsyncSessionFactory() as db:
        inc = Incident(
            device_id=e2e_entities.device_id,
            alert_type="APPOINTMENT_SCHEDULED",
            alert_level="LOW",
            message="Lịch khám pipe test",
            is_acknowledged=False,
            notes=f"PATIENT:{e2e_entities.patient_id}|APT:{apt_id}|EXTRA:1",
        )
        db.add(inc)
        await db.commit()
        inc_id = inc.id

    ack = await client.post(f"/api/v1/incidents/{inc_id}/acknowledge", headers=e2e_entities.family_headers)
    assert ack.status_code == 200
    apts = (await client.get(f"/api/v1/doctor/appointments?patient_id={e2e_entities.patient_id}", headers=e2e_entities.doctor_headers)).json()
    target = next(a for a in apts if a["id"] == apt_id)
    assert "[ĐÃ XÁC NHẬN ĐÓN TIẾP]" in (target.get("clinical_notes") or "")


async def test_t2_f04_03_double_confirm_is_idempotent(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F04-03: Kiểm tra tính lũy đẳng (idempotent): gọi `confirm` 2 lần liên tiếp chỉ ghi đúng 1 lần tag `[ĐÃ XÁC NHẬN ĐÓN TIẾP]` và không nhân bản sự cố."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 15, 0))
    apt_id = r1.json()["id"]

    c1 = await client.post(f"/api/v1/patients/{e2e_entities.patient_id}/appointments/{apt_id}/confirm", headers=e2e_entities.family_headers)
    c2 = await client.post(f"/api/v1/patients/{e2e_entities.patient_id}/appointments/{apt_id}/confirm", headers=e2e_entities.family_headers)
    assert c1.status_code == 200 and c2.status_code == 200
    notes = c2.json().get("clinical_notes") or ""
    assert notes.count("[ĐÃ XÁC NHẬN ĐÓN TIẾP]") == 1

    doc_incs = (await client.get("/api/v1/incidents", headers=e2e_entities.doctor_headers)).json()
    conf_incs = [i for i in doc_incs if i["alert_type"] == "APPOINTMENT_CONFIRMED" and apt_id in (i.get("notes") or "")]
    assert len(conf_incs) <= 1


async def test_t2_f04_04_dead_ws_client_pruned_without_failing_live_clients(
    client, e2e_entities: E2EEntities, ws_recorder: RecorderWS, clean_schedule
):
    """T2-F04-04: Kiểm tra khi có WebSocket client chết (`fail_on_send=True`), Backend tự gỡ client lỗi khỏi `alert_clients` và vẫn gửi thông điệp tới client sống."""
    dead_ws = RecorderWS(fail_on_send=True)
    alert_clients.append(dead_ws)
    # Chạy kịch bản tạo và xóa lịch hẹn kèm WebSocket lỗi và luôn gỡ dead_ws ở finally để tránh làm bẩn alert_clients.
    try:
        # 1. Tạo lịch hẹn -> dead_ws bị loại khỏi alert_clients, ws_recorder vẫn nhận APPOINTMENT_SCHEDULED.
        r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 16, 0))
        assert r1.status_code == 201
        assert dead_ws not in alert_clients
        assert any(m.get("alert_type") == "APPOINTMENT_SCHEDULED" for m in ws_recorder.messages)

        # 2. Gắn lại dead_ws và xóa lịch -> dead_ws tiếp tục bị dọn sạch, ws_recorder nhận APPOINTMENT_DELETED.
        alert_clients.append(dead_ws)
        d1 = await client.delete(f"/api/v1/doctor/appointments/{r1.json()['id']}", headers=e2e_entities.doctor_headers)
        assert d1.status_code == 200
        assert dead_ws not in alert_clients
        assert any(m.get("alert_type") == "APPOINTMENT_DELETED" for m in ws_recorder.messages)
    finally:
        if dead_ws in alert_clients:
            alert_clients.remove(dead_ws)


async def test_t2_f04_05_acknowledge_all_invalidates_redis_cache(
    client, e2e_entities: E2EEntities, fake_redis: FakeRedis, clean_schedule
):
    """T2-F04-05: Kiểm tra `POST /incidents/acknowledge-all` xác nhận toàn bộ sự cố của gia đình và xóa sạch `cache:incidents:*` trên Redis."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _future_utc(5, 17, 0))
    assert r1.status_code == 201
    before = await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)
    assert any(not i["is_acknowledged"] for i in before.json())
    assert await fake_redis.keys("cache:incidents:*")

    ack_all = await client.post("/api/v1/incidents/acknowledge-all", headers=e2e_entities.family_headers)
    assert ack_all.status_code == 200
    assert await fake_redis.keys("cache:incidents:*") == []

    after = await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)
    assert all(i["is_acknowledged"] is True for i in after.json())


# ============================================================================
# Feature 5 Boundaries: Midnight UTC+7, Context Isolation & Scheduler Cancel
# ============================================================================


async def test_t2_f05_01_early_morning_utc7_crosses_utc_midnight_correctly(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F05-01: Kiểm tra lịch lúc `17:15Z` ngày 01/12 (tức `00:15` ngày 02/12 theo UTC+7) được thông báo đúng ngày 02/12/2026."""
    r1 = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient_id,
        "2026-12-01T17:15:00Z",  # 2026-12-02 00:15 UTC+7
    )
    assert r1.status_code == 201
    apt_id = r1.json()["id"]
    incs = (await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)).json()
    inc = next(i for i in incs if f"APT:{apt_id}" in (i.get("notes") or ""))
    assert "00:15 ngày 02/12/2026" in inc["message"]


async def test_t2_f05_02_chatbot_context_ignores_past_upcoming_and_cancelled(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F05-02: Kiểm tra `ChatbotContextBuilder` bỏ qua cả lịch `UPCOMING` đã trôi qua trong quá khứ lẫn lịch `CANCELLED` ở tương lai."""
    # Chèn trực tiếp vào DB 1 lịch quá khứ (-2h, status UPCOMING) và 1 lịch tương lai (+2h, status CANCELLED).
    async with AsyncSessionFactory() as db:
        past_apt = Appointment(
            doctor_id=e2e_entities.doctor_id,
            patient_id=e2e_entities.patient_id,
            house_id=e2e_entities.house_id,
            scheduled_at=datetime.now(timezone.utc) - timedelta(hours=2),
            duration_minutes=30,
            visit_type="CLINIC",
            location="Past",
            status="UPCOMING",
        )
        can_apt = Appointment(
            doctor_id=e2e_entities.doctor_id,
            patient_id=e2e_entities.patient_id,
            house_id=e2e_entities.house_id,
            scheduled_at=datetime.now(timezone.utc) + timedelta(hours=2),
            duration_minutes=30,
            visit_type="CLINIC",
            location="Cancelled",
            status="CANCELLED",
        )
        db.add_all([past_apt, can_apt])
        await db.commit()

    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    # Truy vấn ngữ cảnh chatbot và luôn xóa _STATIC_CARE_CACHE ở finally khi kiểm thử bỏ qua lịch quá khứ hoặc đã hủy.
    try:
        async with AsyncSessionFactory() as db:
            ctx = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    finally:
        _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)

    assert ctx["appointment"] is None


async def test_t2_f05_03_chatbot_context_isolates_across_houses(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F05-03: Kiểm tra cô lập giữa các hộ gia đình: lịch hẹn hợp lệ ở Nhà 2 không bao giờ lọt vào ngữ cảnh chatbot của Nhà 1."""
    h2_apt = await _create_apt(
        client,
        e2e_entities.doctor2_headers,
        e2e_entities.patient3_id,
        datetime.now(timezone.utc) + timedelta(hours=3),
    )
    assert h2_apt.status_code == 201

    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    # Truy vấn ngữ cảnh chatbot và luôn dọn _STATIC_CARE_CACHE ở finally khi xác minh cô lập lịch hẹn giữa hai nhà.
    try:
        async with AsyncSessionFactory() as db:
            ctx = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    finally:
        _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)

    assert ctx["appointment"] is None


async def test_t2_f05_04_scheduler_cancels_reminder_when_appointment_cancelled(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F05-04: Kiểm tra khi lịch khám đã bị hủy, nếu vẫn còn `AppointmentReminder` ở trạng thái `PENDING` thì scheduler sẽ tự chuyển nó sang `CANCELLED` thay vì gửi nhắc."""
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, datetime.now(timezone.utc) + timedelta(hours=1))
    assert r1.status_code == 201
    apt_uuid = uuid.UUID(r1.json()["id"])

    can = await client.post(
        f"/api/v1/doctor/appointments/{apt_uuid}/cancel",
        json={"cancellation_reason": "Hủy trước khi gửi nhắc"},
        headers=e2e_entities.doctor_headers,
    )
    assert can.status_code == 200

    # Chèn lời nhắc PENDING giả lập trễ hạn để kiểm tra scheduler tự hủy khi lịch cha đã CANCELLED.
    async with AsyncSessionFactory() as db:
        rem = AppointmentReminder(
            appointment_id=apt_uuid,
            reminder_type="BEFORE_2H",
            scheduled_time=datetime.now(timezone.utc) - timedelta(minutes=5),
            status="PENDING",
        )
        db.add(rem)
        await db.commit()
        rem_id = rem.id

    await AppointmentSchedulerService().process_due_reminders()

    async with AsyncSessionFactory() as db:
        refreshed = await db.get(AppointmentReminder, rem_id)
        assert refreshed is not None
        assert refreshed.status == "CANCELLED"


async def test_t2_f05_05_patient_detail_next_appointment_none_when_only_cancelled_or_past(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F05-05: Kiểm tra API chi tiết bệnh nhân trả về `next_appointment: None` khi bệnh nhân chỉ có lịch quá khứ hoặc lịch đã hủy."""
    async with AsyncSessionFactory() as db:
        db.add_all(
            [
                Appointment(
                    doctor_id=e2e_entities.doctor_id,
                    patient_id=e2e_entities.patient2_id,
                    house_id=e2e_entities.house_id,
                    scheduled_at=datetime.now(timezone.utc) - timedelta(hours=3),
                    duration_minutes=30,
                    visit_type="CLINIC",
                    location="Past",
                    status="UPCOMING",
                ),
                Appointment(
                    doctor_id=e2e_entities.doctor_id,
                    patient_id=e2e_entities.patient2_id,
                    house_id=e2e_entities.house_id,
                    scheduled_at=datetime.now(timezone.utc) + timedelta(days=2),
                    duration_minutes=30,
                    visit_type="CLINIC",
                    location="Cancelled",
                    status="CANCELLED",
                ),
            ]
        )
        await db.commit()

    res = await client.get(
        f"/api/v1/doctor/patients/{e2e_entities.patient2_id}",
        headers=e2e_entities.doctor_headers,
    )
    assert res.status_code == 200
    assert res.json().get("next_appointment") is None


# ============================================================================
# Feature 6 Boundaries: Schema Bounds, Recurrence Skip & Aliases
# ============================================================================


@pytest.mark.parametrize("bad_duration", [0, 14, 241])
async def test_t2_f06_01_duration_minutes_out_of_bounds_rejected(
    client, e2e_entities: E2EEntities, bad_duration: int
):
    """T2-F06-01: Kiểm tra biên `duration_minutes` nằm ngoài đoạn hợp lệ `[15, 240]` (0, 14, 241) bị từ chối với HTTP 422."""
    res = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient_id,
        _future_utc(7, 9, 0),
        duration_minutes=bad_duration,
    )
    assert res.status_code == 422


async def test_t2_f06_02_recurrence_occurrences_out_of_bounds_rejected(
    client, e2e_entities: E2EEntities
):
    """T2-F06-02: Kiểm tra biên số lần lặp `recurrence_occurrences` ngoài khoảng `[1, 12]` (0 và 13) bị từ chối với HTTP 422."""
    for bad_occ in (0, 13):
        res = await _create_apt(
            client,
            e2e_entities.doctor_headers,
            e2e_entities.patient_id,
            _future_utc(7, 9, 0),
            recurrence_pattern="WEEKLY",
            recurrence_occurrences=bad_occ,
        )
        assert res.status_code == 422


async def test_t2_f06_03_invalid_scheduled_at_rejected_with_422(
    client, e2e_entities: E2EEntities
):
    """T2-F06-03: Kiểm tra chuỗi thời gian `scheduled_at` rỗng (`""`) hoặc sai định dạng ISO (`"not-a-date"`) bị từ chối với HTTP 422."""
    for bad_dt in ("", "not-a-date"):
        res = await _create_apt(
            client,
            e2e_entities.doctor_headers,
            e2e_entities.patient_id,
            bad_dt,
        )
        assert res.status_code == 422


async def test_t2_f06_04_recurring_series_skips_conflicting_occurrence_cleanly(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F06-04: Kiểm tra khi tạo chuỗi lịch lặp 3 tuần mà tuần thứ 2 bị kẹt lịch khác, Backend bỏ qua êm buổi trùng và tạo đúng 2 buổi còn lại."""
    # Đặt trước 1 lịch chặn vào ngày T+10d lúc 09:00 cho bệnh nhân 2.
    blocker = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient2_id,
        _future_utc(10, 9, 0),
    )
    assert blocker.status_code == 201

    # Tạo chuỗi lặp 3 tuần từ T+3d (gồm T+3d, T+10d [trùng!], T+17d) -> chỉ được lưu 2 bản ghi (T+3d và T+17d).
    series = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient_id,
        _future_utc(3, 9, 0),
        recurrence_pattern="WEEKLY",
        recurrence_occurrences=3,  # T+3d, T+10d (conflict!), T+17d
    )
    assert series.status_code == 201, series.text
    root_id = uuid.UUID(series.json()["id"])

    async with AsyncSessionFactory() as db:
        rows = (
            await db.execute(
                select(Appointment).where(
                    (Appointment.id == root_id) | (Appointment.parent_recurring_id == root_id)
                )
            )
        ).scalars().all()
        assert len(rows) == 2


async def test_t2_f06_05_visit_type_home_alias_and_telehealth_accepted(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """T2-F06-05: Kiểm tra Backend chấp nhận cả bí danh `visit_type="HOME"` (ngoài `HOME_VISIT`) lẫn `TELEHEALTH`."""
    r_home = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient_id,
        _future_utc(7, 9, 0),
        visit_type="HOME",
    )
    r_tele = await _create_apt(
        client,
        e2e_entities.doctor_headers,
        e2e_entities.patient_id,
        _future_utc(7, 11, 0),
        visit_type="TELEHEALTH",
    )
    assert r_home.status_code == 201, r_home.text
    assert r_tele.status_code == 201, r_tele.text


# ============================================================================
# Features 7–13: Doctor Web & Mobile Client Contracts (Tier 2)
# ============================================================================


@pytest.mark.parametrize(
    "pattern",
    [
        "^T2-F07-01 ",
        "^T2-F07-02 ",
        "^T2-F07-03 ",
        "^T2-F07-04 ",
        "^T2-F07-05 ",
        "^T2-F08-01 ",
        "^T2-F08-02 ",
        "^T2-F08-03 ",
        "^T2-F08-04 ",
        "^T2-F08-05 ",
        "^T2-F09-01 ",
        "^T2-F09-02 ",
        "^T2-F09-03 ",
        "^T2-F09-04 ",
        "^T2-F09-05 ",
        "^T2-F10-01 ",
        "^T2-F10-02 ",
        "^T2-F10-03 ",
        "^T2-F10-04 ",
        "^T2-F10-05 ",
        "^T2-F11-01 ",
        "^T2-F11-02 ",
        "^T2-F11-03 ",
        "^T2-F11-04 ",
        "^T2-F11-05 ",
    ],
)
def test_t2_doctor_web_contracts(pattern: str):
    """Chạy 25 contract test biên phía Doctor Web (F07–F11) thuộc Tier 2 bằng Node.js dưới múi giờ `Asia/Ho_Chi_Minh`."""
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern=pattern, tz="Asia/Ho_Chi_Minh")


@pytest.mark.parametrize(
    "pattern",
    [
        "^T2-F12-01 ",
        "^T2-F12-02 ",
        "^T2-F12-03 ",
        "^T2-F12-04 ",
        "^T2-F12-05 ",
        "^T2-F13-01 ",
        "^T2-F13-02 ",
        "^T2-F13-03 ",
        "^T2-F13-04 ",
        "^T2-F13-05 ",
    ],
)
def test_t2_mobile_contracts(pattern: str):
    """Chạy 10 contract test biên phía Mobile App (F12–F13) thuộc Tier 2 bằng Node.js dưới múi giờ `Asia/Ho_Chi_Minh`."""
    run_node_test(MOBILE_CONTRACTS, filter_pattern=pattern, tz="Asia/Ho_Chi_Minh")
