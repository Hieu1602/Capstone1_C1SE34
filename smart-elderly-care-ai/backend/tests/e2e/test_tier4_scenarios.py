"""
TỔNG QUAN FILE: Tầng kiểm thử E2E 4 — Các kịch bản ứng dụng thực tế toàn trình (7 Scenarios: T4-01 .. T4-07).

- Vai trò: Mô phỏng đầy đủ các luồng nghiệp vụ thực tế từ đầu đến cuối (End-to-End) kết hợp đồng thời
  Backend API (PostgreSQL + Redis cache + WebSocket `/ws/alerts`), ChatbotContextBuilder,
  Node.js Client Contracts (Doctor Web & Mobile) và cổng kiểm tra kiểu TypeScript (`tsc --noEmit`).
- Đối tượng được kiểm thử / Fixture chính:
  + Fixtures từ `conftest.py`: `client`, `e2e_app`, `e2e_entities`, `fake_redis`, `ws_recorder`, `clean_schedule`.
  + Các hàm kiểm thử Frontend: `run_node_test`, `run_tsc_check`.
- Các nhóm test case:
  1. `test_t4_01_same_day_multi_patient_clinic_schedule_and_overlap_rejection`: Lịch đa bệnh nhân trong ngày, chặn trùng giờ và typecheck Doctor Web.
  2. `test_t4_02_cross_midnight_utc7_early_morning_workflow`: Luồng đặt lịch rạng sáng (00:30+07:00) vắt qua nửa đêm UTC và typecheck Mobile.
  3. `test_t4_03_full_two_way_confirmation_loop`: Bắt tay `/ws/alerts` thực, tạo lịch -> sự cố -> gia đình xác nhận -> cập nhật ghi chú & WS.
  4. `test_t4_04_family_request_doctor_reschedule_slot_release_and_cache_refresh`: Gia đình đặt lịch -> bác sĩ dời giờ -> giải phóng slot cũ -> cập nhật ngữ cảnh.
  5. `test_t4_05_cancellation_validation_slot_release_and_safe_deletion`: Ràng buộc lý do hủy (>= 3 ký tự), đặt lại slot, xóa an toàn không còi báo.
  6. `test_t4_06_multi_tenant_isolation_and_invalid_patient_id_rejection`: Cô lập dữ liệu đa hộ gia đình giữa Nhà 1 và Nhà 2.
  7. `test_t4_07_end_to_end_completion_guards_and_active_banner_progression`: Hoàn tất lịch, chặn sửa/hủy/xác nhận sau hoàn tất và chuyển tiếp lịch kế tiếp.
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.database import AsyncSessionFactory
from app.services.chatbot.context_builder import ChatbotContextBuilder, _STATIC_CARE_CACHE
from tests.e2e.conftest import (
    CLIENT_CONTRACTS_DIR,
    DOCTOR_WEB_DIR,
    E2EEntities,
    FakeRedis,
    MOBILE_DIR,
    RecorderWS,
    SMART_ELDERLY_ROOT,
    run_node_test,
    run_tsc_check,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

VN_TZ = timezone(timedelta(hours=7))
DOCTOR_WEB_CONTRACTS = CLIENT_CONTRACTS_DIR / "doctor_web_contracts.test.cjs"
MOBILE_CONTRACTS = CLIENT_CONTRACTS_DIR / "mobile_contracts.test.cjs"


def _vn_dt(days: int, hour: int, minute: int = 0) -> datetime:
    """Tạo đối tượng `datetime` theo múi giờ Việt Nam (`VN_TZ`, UTC+7) ở tương lai `days` ngày lúc `hour:minute`."""
    base = (datetime.now(VN_TZ) + timedelta(days=days)).replace(
        hour=hour, minute=minute, second=0, microsecond=0
    )
    return base


def _run_node_snippet(script: str, tz: str = "Asia/Ho_Chi_Minh") -> None:
    """Thực thi mã JavaScript qua `node -e` dưới múi giờ chỉ định (dự phòng cho các bước kiểm thử kịch bản Node)."""
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(SMART_ELDERLY_ROOT),
        env={**os.environ, "TZ": tz},
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=30,
    )
    if proc.returncode != 0:
        pytest.fail(f"Node scenario step failed:\n{proc.stdout}\n{proc.stderr}")


async def _create_apt(client, headers: dict, patient_id: uuid.UUID, scheduled_at: datetime, **extra):
    """Hàm trợ giúp gửi yêu cầu `POST /api/v1/doctor/appointments` với các trường mặc định cho kịch bản Tier 4."""
    return await client.post(
        "/api/v1/doctor/appointments",
        json={
            "patient_id": str(patient_id),
            "scheduled_at": scheduled_at.isoformat(),
            "duration_minutes": extra.pop("duration_minutes", 30),
            "visit_type": extra.pop("visit_type", "CLINIC"),
            "location": extra.pop("location", "Phòng khám SECA"),
            **extra,
        },
        headers=headers,
    )


async def test_t4_01_same_day_multi_patient_clinic_schedule_and_overlap_rejection(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """
    T4-01: Kịch bản bác sĩ sắp lịch khám trong ngày cho nhiều bệnh nhân qua nhiều hình thức (CLINIC, TELEHEALTH, HOME_VISIT),
    chặn trùng khung giờ (409), kiểm tra sắp xếp theo thời gian và chạy cổng TypeScript cho Doctor Web.
    """
    # 1. Đặt lịch BN1 lúc T+2d 09:00+07:00 (30 phút, CLINIC) -> thành công, trả về tên thật.
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _vn_dt(2, 9, 0), duration_minutes=30, visit_type="CLINIC")
    assert r1.status_code == 201
    assert r1.json()["patient_name"] == e2e_entities.patient_name

    # 2. Đặt lịch liền kề cho BN2 lúc T+2d 09:30+07:00 (30 phút, TELEHEALTH) -> được phép.
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, _vn_dt(2, 9, 30), duration_minutes=30, visit_type="TELEHEALTH")
    assert r2.status_code == 201
    assert r2.json()["visit_type"] == "TELEHEALTH"

    # 3. Cố đặt chen lúc 09:15+07:00 -> bị chặn 409 Conflict vì giao với khung 09:00-09:30.
    r_conflict = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, _vn_dt(2, 9, 15), duration_minutes=30)
    assert r_conflict.status_code == 409

    # 4. Đặt thêm lịch chiều cho BN1 lúc 14:00+07:00 (45 phút, HOME_VISIT).
    r3 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _vn_dt(2, 14, 0), duration_minutes=45, visit_type="HOME_VISIT")
    assert r3.status_code == 201

    # 5. GET status=ALL phải trả về đủ 3 lịch đã sắp xếp đúng thứ tự thời gian tăng dần.
    all_res = await client.get("/api/v1/doctor/appointments?status=ALL", headers=e2e_entities.doctor_headers)
    assert all_res.status_code == 200
    items = all_res.json()
    assert len(items) == 3
    times = [datetime.fromisoformat(a["scheduled_at"].replace("Z", "+00:00")) for a in items]
    assert times == sorted(times)

    # 6. Chạy contract test phía Doctor Web và kiểm tra biên dịch TypeScript (`tsc --noEmit`).
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T1-F09-02 |^T1-F09-05 |^T1-F10-04 ")
    run_tsc_check(DOCTOR_WEB_DIR)


async def test_t4_02_cross_midnight_utc7_early_morning_workflow(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """
    T4-02: Kịch bản đặt lịch lúc rạng sáng `00:30+07:00` (tương ứng `17:30Z` ngày hôm trước theo UTC),
    đảm bảo thông báo sự cố, Doctor Web, Mobile contracts và TypeScript gate cho Mobile đều xử lý đúng ngày Việt Nam.
    """
    # Đặt lịch lúc 00:30+07:00 ngày 20/12/2026 (= 17:30Z ngày 19/12/2026).
    early_dt = datetime(2026, 12, 20, 0, 30, tzinfo=VN_TZ)
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, early_dt)
    assert r1.status_code == 201
    apt_id = r1.json()["id"]

    # Kiểm tra thông báo gửi gia đình phải ghi "00:30 ngày 20/12/2026" thay vì lệch ngày UTC.
    incs = (await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)).json()
    inc = next(i for i in incs if f"APT:{apt_id}" in (i.get("notes") or ""))
    assert "00:30 ngày 20/12/2026" in inc["message"]

    # Kiểm tra hợp đồng ngày địa phương & dải giờ 00:00-08:00 trên Doctor Web, Mobile và chạy tsc cho Mobile.
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T1-F08-01 |^T1-F08-04 |^T1-F08-05 |^T2-F08-01 ", tz="Asia/Ho_Chi_Minh")
    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T2-F12-01 |^T1-F12-03 |^T1-F12-04 |^T1-F12-05 |^T2-F12-05 ", tz="Asia/Ho_Chi_Minh")
    run_tsc_check(MOBILE_DIR)


async def test_t4_03_full_two_way_confirmation_loop(
    client, e2e_app, e2e_entities: E2EEntities, fake_redis: FakeRedis, ws_recorder: RecorderWS, clean_schedule
):
    """
    T4-03: Kịch bản vòng lặp xác nhận hai chiều đầy đủ qua ASGI WebSocket thật (`/ws/alerts`), Redis cache và API:
    bác sĩ tạo lịch -> sinh sự cố -> gia đình xác nhận sự cố -> cập nhật ghi chú lịch & phát WS an toàn.
    """
    def _ws_handshake():
        """Kết nối WebSocket `/ws/alerts` qua TestClient đồng bộ để kiểm tra nhận `INITIAL_ALERTS` và `ping/pong`."""
        with TestClient(e2e_app).websocket_connect("/ws/alerts") as ws:
            init_msg = ws.receive_json()
            assert init_msg["type"] == "INITIAL_ALERTS"
            ws.send_text("ping")
            assert ws.receive_text() == "pong"

    # Chạy bước bắt tay WebSocket trong thread riêng để không xung đột event loop.
    await asyncio.to_thread(_ws_handshake)

    # 1. Nạp trước cache danh sách sự cố vào FakeRedis.
    await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)
    assert await fake_redis.keys("cache:incidents:*")

    # 2. Bác sĩ tạo lịch hẹn -> tự động sinh sự cố mới và xóa sạch cache Redis.
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _vn_dt(3, 9, 0))
    assert r1.status_code == 201
    apt_id = r1.json()["id"]
    assert await fake_redis.keys("cache:incidents:*") == []

    # 3. Gia đình lấy danh sách sự cố và thấy sự cố gắn với APT:{apt_id} chưa được xác nhận.
    fam_incs = (await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)).json()
    inc = next(i for i in fam_incs if f"APT:{apt_id}" in (i.get("notes") or ""))
    assert inc["is_acknowledged"] is False
    inc_id = inc["id"]
    ws_recorder.messages.clear()

    # 4. Gia đình xác nhận sự cố -> xóa cache, chèn "[ĐÃ XÁC NHẬN ĐÓN TIẾP]" vào clinical_notes và phát 2 sự kiện WS.
    ack = await client.post(f"/api/v1/incidents/{inc_id}/acknowledge", headers=e2e_entities.family_headers)
    assert ack.status_code == 200
    assert await fake_redis.keys("cache:incidents:*") == []

    apts = (await client.get(f"/api/v1/doctor/appointments?patient_id={e2e_entities.patient_id}", headers=e2e_entities.doctor_headers)).json()
    assert "[ĐÃ XÁC NHẬN ĐÓN TIẾP]" in (apts[0].get("clinical_notes") or "")

    assert any(m.get("type") == "INCIDENT_RESOLVED" and m.get("incident_id") == str(inc_id) for m in ws_recorder.messages)
    assert any(m.get("alert_type") == "APPOINTMENT_CONFIRMED" for m in ws_recorder.messages)

    # 5. Đảm bảo hợp đồng WebSocket của Doctor Web và Mobile xử lý sự kiện này mà không hú còi báo động.
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T2-F11-04 ")
    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T2-F13-02 ")


async def test_t4_04_family_request_doctor_reschedule_slot_release_and_cache_refresh(
    client, e2e_entities: E2EEntities, fake_redis: FakeRedis, ws_recorder: RecorderWS, clean_schedule
):
    """
    T4-04: Kịch bản gia đình chủ động gửi yêu cầu khám tại nhà -> bác sĩ dời sang khung giờ khác (15:00) ->
    khung giờ cũ (09:00) được giải phóng cho người khác -> ChatbotContextBuilder và PatientDetail tự động cập nhật.
    """
    # Gia đình gửi yêu cầu đặt lịch khám tại nhà lúc 09:00+07:00.
    slot_0900 = _vn_dt(3, 9, 0)
    req = await client.post(
        f"/api/v1/patients/{e2e_entities.patient_id}/appointments",
        json={
            "patient_id": str(e2e_entities.patient_id),
            "scheduled_at": slot_0900.isoformat(),
            "duration_minutes": 30,
            "visit_type": "HOME_VISIT",
            "location": "Tại nhà",
        },
        headers=e2e_entities.family_headers,
    )
    assert req.status_code == 201
    apt_id = req.json()["id"]

    # Kiểm tra hợp đồng Mobile về thông báo do chính người dùng khởi tạo.
    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T2-F13-03 ")

    # Bác sĩ dời lịch sang 15:00+07:00 với thời lượng 60 phút -> xóa cache và phát WS APPOINTMENT_RESCHEDULED.
    await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)
    ws_recorder.messages.clear()
    slot_1500 = _vn_dt(3, 15, 0)
    upd = await client.put(
        f"/api/v1/doctor/appointments/{apt_id}",
        json={"scheduled_at": slot_1500.isoformat(), "duration_minutes": 60},
        headers=e2e_entities.doctor_headers,
    )
    assert upd.status_code == 200
    assert upd.json()["patient_name"] == e2e_entities.patient_name
    assert await fake_redis.keys("cache:incidents:*") == []
    assert any(m.get("type") == "APPOINTMENT_RESCHEDULED" or m.get("alert_type") == "APPOINTMENT_RESCHEDULED" for m in ws_recorder.messages)

    # Khung giờ 09:00+07:00 cũ đã được giải phóng, có thể đặt cho BN2.
    rebook = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient2_id, slot_0900)
    assert rebook.status_code == 201

    # ChatbotContextBuilder và next_appointment của BN1 đều cập nhật đúng giờ mới 15:00.
    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    # Lấy ngữ cảnh chatbot sau khi bác sĩ dời lịch và luôn xóa _STATIC_CARE_CACHE ở finally để tránh dùng cache cũ.
    try:
        async with AsyncSessionFactory() as db:
            ctx = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    finally:
        _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    assert ctx["appointment"] is not None

    det = (await client.get(f"/api/v1/doctor/patients/{e2e_entities.patient_id}", headers=e2e_entities.doctor_headers)).json()
    expected_1500 = slot_1500.strftime("%H:%M ngày %d/%m/%Y")
    assert expected_1500 in (det.get("next_appointment") or "")
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T2-F11-03 ")


async def test_t4_05_cancellation_validation_slot_release_and_safe_deletion(
    client, e2e_entities: E2EEntities, fake_redis: FakeRedis, ws_recorder: RecorderWS, clean_schedule
):
    """
    T4-05: Kịch bản kiểm tra xác thực lý do hủy lịch (>= 3 ký tự), giải phóng khung giờ sau khi hủy,
    xóa lịch hẹn an toàn phát WS `APPOINTMENT_DELETED` (xóa lần 2 trả 404) và đối chiếu contract UI Web/Mobile.
    """
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T2-F07-01 |^T2-F07-02 |^T2-F07-03 ")

    slot = _vn_dt(4, 9, 0)
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, slot)
    assert r1.status_code == 201
    apt_id = r1.json()["id"]

    # Backend từ chối lý do hủy dưới 3 ký tự.
    bad_can = await client.post(
        f"/api/v1/doctor/appointments/{apt_id}/cancel",
        json={"cancellation_reason": "ab"},
        headers=e2e_entities.doctor_headers,
    )
    assert bad_can.status_code in (400, 422)

    # Hủy hợp lệ -> trạng thái CANCELLED và phát WS APPOINTMENT_CANCELLED.
    ws_recorder.messages.clear()
    ok_can = await client.post(
        f"/api/v1/doctor/appointments/{apt_id}/cancel",
        json={"cancellation_reason": "Bệnh nhân xin hoãn"},
        headers=e2e_entities.doctor_headers,
    )
    assert ok_can.status_code == 200
    assert ok_can.json()["status"] == "CANCELLED"
    assert any(m.get("alert_type") == "APPOINTMENT_CANCELLED" for m in ws_recorder.messages)

    # Hợp đồng UI Doctor Web: bỏ dấu chấm trên thanh tuần và hiển thị lý do hủy trên thẻ.
    run_node_test(DOCTOR_WEB_CONTRACTS, filter_pattern="^T2-F10-01 |^T2-F10-05 ")

    # Khung giờ vừa hủy có thể đặt lại bình thường.
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, slot)
    assert r2.status_code == 201

    # Xóa lịch an toàn: xóa cache, phát WS APPOINTMENT_DELETED không hú còi, xóa lần 2 trả 404.
    await client.get("/api/v1/incidents", headers=e2e_entities.family_headers)
    ws_recorder.messages.clear()
    del_res = await client.delete(f"/api/v1/doctor/appointments/{apt_id}", headers=e2e_entities.doctor_headers)
    assert del_res.status_code == 200
    assert await fake_redis.keys("cache:incidents:*") == []
    assert any(m.get("type") == "APPOINTMENT_DELETED" and m.get("alert_type") == "APPOINTMENT_DELETED" for m in ws_recorder.messages)

    rep_del = await client.delete(f"/api/v1/doctor/appointments/{apt_id}", headers=e2e_entities.doctor_headers)
    assert rep_del.status_code == 404
    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T2-F13-01 ")


async def test_t4_06_multi_tenant_isolation_and_invalid_patient_id_rejection(
    client, e2e_entities: E2EEntities, clean_schedule
):
    """
    T4-06: Kịch bản cô lập dữ liệu đa hộ gia đình (Multi-Tenant Isolation) và chặn `patient_id` sai định dạng/không tồn tại:
    đảm bảo Bác sĩ 1 và Người nhà 1 không bao giờ nhìn thấy lịch hẹn của Nhà 2 (Bác sĩ 2 / Bệnh nhân 3).
    """
    # Tạo lịch hẹn thuộc Nhà 2 dưới quyền của Bác sĩ 2 và Bệnh nhân 3.
    h2_apt = await _create_apt(client, e2e_entities.doctor2_headers, e2e_entities.patient3_id, _vn_dt(4, 10, 0))
    assert h2_apt.status_code == 201

    # Các ID không hợp lệ hoặc UUID không tồn tại bị từ chối với mã 400 hoặc 404.
    assert (await client.get("/api/v1/doctor/appointments?patient_id=1", headers=e2e_entities.doctor_headers)).status_code == 400
    assert (await client.get("/api/v1/doctor/appointments?patient_id=bad-uuid", headers=e2e_entities.doctor_headers)).status_code == 400
    assert (await client.get("/api/v1/patients/1/appointments", headers=e2e_entities.family_headers)).status_code == 400
    assert (
        await client.post(
            f"/api/v1/patients/{uuid.uuid4()}/appointments",
            json={"patient_id": str(uuid.uuid4()), "scheduled_at": _vn_dt(4, 11, 0).isoformat()},
            headers=e2e_entities.family_headers,
        )
    ).status_code == 404

    # Danh sách của Bác sĩ 1 không chứa bất kỳ lịch nào của Bệnh nhân 3 (Nhà 2).
    doc1_list = (await client.get("/api/v1/doctor/appointments?status=ALL", headers=e2e_entities.doctor_headers)).json()
    assert all(a["patient_id"] != str(e2e_entities.patient3_id) for a in doc1_list)

    # ChatbotContextBuilder của Người nhà 1 không bao giờ rò rỉ lịch hẹn của Nhà 2.
    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    # Kiểm tra ngữ cảnh chatbot cô lập đa hộ và luôn dọn _STATIC_CARE_CACHE ở finally để không lọt dữ liệu nhà khác.
    try:
        async with AsyncSessionFactory() as db:
            ctx = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    finally:
        _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    assert ctx["appointment"] is None

    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T1-F13-05 |^T2-F13-05 ")


async def test_t4_07_end_to_end_completion_guards_and_active_banner_progression(
    client, e2e_entities: E2EEntities, ws_recorder: RecorderWS, clean_schedule
):
    """
    T4-07: Kịch bản chuỗi 2 lịch hẹn kế tiếp: hoàn tất lịch 1 -> khóa mọi thao tác PUT/complete/cancel/confirm lên lịch 1 ->
    ChatbotContextBuilder tự chuyển sang hiển thị lịch 2 -> hoàn tất nốt lịch 2 -> không còn lịch UPCOMING (`None`).
    """
    r1 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _vn_dt(1, 9, 0))
    r2 = await _create_apt(client, e2e_entities.doctor_headers, e2e_entities.patient_id, _vn_dt(2, 9, 0))
    assert r1.status_code == 201 and r2.status_code == 201
    apt1_id, apt2_id = r1.json()["id"], r2.json()["id"]
    ws_recorder.messages.clear()

    # Hoàn tất lịch 1 kèm ghi chú lâm sàng -> phát WS APPOINTMENT_COMPLETED.
    cmp1 = await client.post(
        f"/api/v1/doctor/appointments/{apt1_id}/complete",
        json={"clinical_notes": "Sinh hiệu ổn định"},
        headers=e2e_entities.doctor_headers,
    )
    assert cmp1.status_code == 200
    assert cmp1.json()["status"] == "COMPLETED"
    assert "Sinh hiệu ổn định" in (cmp1.json().get("clinical_notes") or "")
    assert any(m.get("type") == "APPOINTMENT_COMPLETED" or m.get("alert_type") == "APPOINTMENT_COMPLETED" for m in ws_recorder.messages)

    # Các guard chuyển trạng thái phải chặn PUT, complete lại, cancel và family confirm trên lịch 1 đã COMPLETED.
    assert (await client.put(f"/api/v1/doctor/appointments/{apt1_id}", json={"location": "New"}, headers=e2e_entities.doctor_headers)).status_code in (400, 409)
    assert (await client.post(f"/api/v1/doctor/appointments/{apt1_id}/complete", headers=e2e_entities.doctor_headers)).status_code in (400, 409)
    assert (
        await client.post(
            f"/api/v1/doctor/appointments/{apt1_id}/cancel",
            json={"cancellation_reason": "Không thể hủy"},
            headers=e2e_entities.doctor_headers,
        )
    ).status_code in (400, 409)
    assert (
        await client.post(
            f"/api/v1/patients/{e2e_entities.patient_id}/appointments/{apt1_id}/confirm",
            headers=e2e_entities.family_headers,
        )
    ).status_code in (400, 409)

    # Lịch hẹn UPCOMING kế tiếp trong ChatbotContextBuilder tự động tiến tới lịch 2 (T+2d 09:00).
    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    async with AsyncSessionFactory() as db:
        ctx = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    expected_apt2 = _vn_dt(2, 9, 0).strftime("%H:%M ngày %d/%m/%Y")
    assert ctx["appointment"] and ctx["appointment"]["scheduled_at"] == expected_apt2

    # Hoàn tất nốt lịch 2 -> không còn lịch UPCOMING -> ChatbotContextBuilder trả về None.
    assert (await client.post(f"/api/v1/doctor/appointments/{apt2_id}/complete", headers=e2e_entities.doctor_headers)).status_code == 200
    _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    # Lấy ngữ cảnh chatbot sau khi hoàn tất hết lịch hẹn và luôn xóa _STATIC_CARE_CACHE ở finally để xác nhận trả None.
    try:
        async with AsyncSessionFactory() as db:
            ctx_empty = await ChatbotContextBuilder().get_realtime_context(db=db, user_id=e2e_entities.family_user_id)
    finally:
        _STATIC_CARE_CACHE.pop(str(e2e_entities.family_user_id), None)
    assert ctx_empty["appointment"] is None

    # Kiểm chứng Mobile contract xử lý dòng thời gian sau hoàn tất.
    run_node_test(MOBILE_CONTRACTS, filter_pattern="^T1-F13-03 |^T2-F13-04 ")
