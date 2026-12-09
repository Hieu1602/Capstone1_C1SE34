"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử bảo mật phòng thủ cho Module NFC15 (`TC-NFC15-03` .. `TC-NFC15-07`), xác minh kiểm tra đầu vào, chống IDOR, từ chối JWT lỗi/hết hạn/thu hồi, header bảo mật HTTP/CORS và giới hạn tốc độ truy vấn.
- Đối tượng kiểm thử / Mock sử dụng: Chạy HTTP request trực tiếp qua `httpx.AsyncClient` + `httpx.ASGITransport(app=app)` (trong bộ nhớ, không phát sinh tải mạng ngoài); dùng `app.dependency_overrides[get_db]` với `AsyncMock`, `patch`/`patch.object` cho `crud_user`, `crud_incident`, `crud_house`, `crud_elderly` và helper `_make_user`.
- Các nhóm test case:
  1. `TC-NFC15-03`: Validation Pydantic và định dạng phản hồi JSON cho các endpoint xác thực.
  2. `TC-NFC15-04`: Kiểm tra phân quyền chống truy cập chéo tài nguyên (IDOR) trên `incidents`, `houses`, `patients`.
  3. `TC-NFC15-05`: Từ chối token JWT bị sửa, `alg=none`, hết hạn, thu hồi (`token_version`), token demo cứng và token sai loại ở `/auth/refresh`.
  4. `TC-NFC15-06`: Kiểm tra security headers và chặn phản chiếu CORS Origin lạ khi phát sinh lỗi.
  5. `TC-NFC15-07`: Kiểm tra giới hạn tần suất (rate limit HTTP 429) trên `/auth/check-phone`.
"""
import base64
import json
import types
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from jose import jwt

from app.api.deps import get_db
from app.api.rest.endpoints.auth import auth as auth_ep
from app.api.rest.endpoints.care import houses as houses_ep
from app.api.rest.endpoints.care import incidents as incidents_ep
from app.api.rest.endpoints.care import patients as patients_ep
from app.core.config import settings
from app.core.security import create_access_token, hash_password
from app.main import app


def _make_user(role: str = "member", phone: str = "+84905123456", token_version: int = 1):
    """Tạo đối tượng người dùng giả lập (`SimpleNamespace`) với đầy đủ thuộc tính mặc định cho các test bảo mật."""
    # Khởi tạo đối tượng mô phỏng bản ghi User kèm mật khẩu băm, token_version và các cờ thông báo mặc định.
    return types.SimpleNamespace(
        id=uuid.uuid4(),
        full_name=f"User {role}",
        phone=phone,
        hashed_password=hash_password("Care@1234"),
        role=role,
        is_active=True,
        status="active",
        lock_reason=None,
        locked_at=None,
        lock_until=None,
        failed_login_attempts=0,
        token_version=token_version,
        two_factor_enabled=False,
        avatar_url=None,
        preferred_language="vi",
        font_size_mode="system",
        custom_font_scale=2,
        vibration_enabled=True,
        notifications_enabled=True,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
        last_login_at=None,
    )


@pytest.mark.asyncio
async def test_tc_nfc15_03_input_validation_and_parameterization():
    """TC-NFC15-03: Xác minh Pydantic từ chối dữ liệu xác thực sai định dạng (422) và API chỉ trả về JSON (không render HTML)."""
    # Mở AsyncClient gọi thẳng vào FastAPI app qua ASGITransport.
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Gửi OTP sai định dạng (không đủ 6 ký tự / chứa ký tự đặc biệt) -> kỳ vọng lỗi 422 và Content-Type JSON.
        res = await client.post("/api/v1/auth/verify-otp", json={"phone": "0905123456", "otp_code": "<x>"})
        assert res.status_code == 422
        assert res.headers.get("content-type", "").startswith("application/json")

        # Gửi mật khẩu yếu kèm chuỗi HTML ở full_name khi đăng ký -> kỳ vọng lỗi 422 và phản hồi JSON an toàn.
        res_reg = await client.post(
            "/api/v1/auth/register",
            json={"phone": "0905999888", "full_name": "<b>Test</b>", "password": "weak"},
        )
        assert res_reg.status_code == 422
        assert res_reg.headers.get("content-type", "").startswith("application/json")


@pytest.mark.asyncio
async def test_tc_nfc15_04_idor_checks_on_incidents_houses_and_patients():
    """TC-NFC15-04: Xác minh cơ chế chặn truy cập trái phép (IDOR) trên incidents.py, houses.py và patients.py."""
    # Chuẩn bị hai người dùng A, B cùng các tài nguyên thuộc về nhà A.
    user_a = _make_user(role="member", phone="+84901111111")
    user_b = _make_user(role="member", phone="+84902222222")
    house_a_id = uuid.uuid4()
    incident_a_id = uuid.uuid4()
    patient_a_id = uuid.uuid4()

    house_a = types.SimpleNamespace(
        id=house_a_id,
        name="House A",
        owner_id=user_a.id,
        security_mode="HOME",
        invite_code="INV123",
        created_at=datetime.now(timezone.utc),
    )
    incident_a = types.SimpleNamespace(
        id=incident_a_id,
        device_id=uuid.uuid4(),
        alert_type="FALL_DETECTED",
        alert_level="CRITICAL",
        message="Phát hiện té ngã Nhà A",
        confidence=0.92,
        sources="[]",
        video_clip_url="https://example.com/private-clip.mp4",
        thumbnail_url="https://example.com/private-thumb.jpg",
        is_acknowledged=False,
        acknowledged_by=None,
        acknowledged_by_name=None,
        acknowledged_at=None,
        notes=None,
        created_at=datetime.now(timezone.utc),
    )
    patient_a = types.SimpleNamespace(id=patient_a_id, house_id=house_a_id, full_name="Cụ A")

    # Ghi đè dependency get_db bằng AsyncMock để không chạm CSDL thật.
    fake_db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: fake_db
    # Thực thi kiểm thử chống IDOR trả về 401/403 rồi luôn dọn sạch dependency_overrides trong khối finally.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. GET /incidents/{id} yêu cầu đăng nhập -> từ chối 401 khi không có token.
            with patch.object(incidents_ep.crud_incident, "get", AsyncMock(return_value=incident_a)):
                r_inc = await client.get(f"/api/v1/incidents/{incident_a_id}")
                assert r_inc.status_code == 401

            # 2. GET /houses/{house_a_id}/members từ chối User B (không phải thành viên nhà A) -> 403.
            tok_b = create_access_token(user_b.id, token_version=1)
            with (
                patch("app.api.deps.crud_user.get", AsyncMock(return_value=user_b)),
                patch.object(houses_ep.crud_house, "get_by_id", AsyncMock(return_value=house_a)),
                patch.object(houses_ep.crud_house, "get_member_by_user", AsyncMock(return_value=None)),
            ):
                r_house = await client.get(
                    f"/api/v1/houses/{house_a_id}/members",
                    headers={"Authorization": f"Bearer {tok_b}"},
                )
                assert r_house.status_code == 403

            # 3. GET /patients/{patient_a_id}/medical-record từ chối người dùng chưa đăng nhập -> 401.
            fake_db.get = AsyncMock(return_value=patient_a)
            with patch.object(
                patients_ep.crud_elderly,
                "get_medical_record",
                AsyncMock(return_value={"id": str(patient_a_id), "name": "Cụ A"}),
            ):
                r_pat = await client.get(f"/api/v1/patients/{patient_a_id}/medical-record")
                assert r_pat.status_code == 401
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_tc_nfc15_05_jwt_and_session_vulnerabilities():
    """TC-NFC15-05: Kiểm thử từ chối JWT giả mạo/alg=none/hết hạn/đã thu hồi, từ chối token demo cứng và chặn dùng access token để refresh."""
    # Tạo user có token_version=2 để token phát hành với version=1 bị coi là đã thu hồi.
    user = _make_user(role="member", phone="+84905123456", token_version=2)
    valid_tok_v1 = create_access_token(user.id, token_version=1)
    # Làm hỏng 4 ký tự cuối của chữ ký để tạo JWT bị sửa nội dung.
    tampered_tok = valid_tok_v1[:-4] + ("aaaa" if valid_tok_v1[-4:] != "aaaa" else "bbbb")

    # Tự ghép JWT không chữ ký với header {"alg": "none"}.
    hdr = base64.urlsafe_b64encode(json.dumps({"alg": "none", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    pld = base64.urlsafe_b64encode(
        json.dumps({"sub": str(user.id), "type": "access", "exp": 4102444800}).encode()
    ).rstrip(b"=").decode()
    unsigned_tok = f"{hdr}.{pld}."

    # Tạo JWT hợp lệ về chữ ký nhưng đã hết hạn cách đây 60 giây.
    expired_tok = jwt.encode(
        {
            "sub": str(user.id),
            "type": "access",
            "token_version": 2,
            "exp": datetime.now(timezone.utc) - timedelta(seconds=60),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    fake_db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: fake_db
    # Kiểm thử từ chối các JWT lỗi với mã 401 và luôn khôi phục dependency_overrides khi kết thúc.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with (
                patch("app.api.deps.crud_user.get", AsyncMock(return_value=user)),
                patch("app.api.deps.crud_user.get_by_phone", AsyncMock(return_value=user)),
            ):
                # Tất cả token bị sửa, không chữ ký ('none'), hết hạn hoặc sai token_version đều phải trả về 401.
                for bad_tok in (tampered_tok, unsigned_tok, expired_tok, valid_tok_v1):
                    r = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {bad_tok}"})
                    assert r.status_code == 401

                # Chuỗi cứng "fake-jwt-token-demo" phải bị từ chối với mã 401.
                r_demo = await client.get("/api/v1/auth/me", headers={"Authorization": "Bearer fake-jwt-token-demo"})
                assert r_demo.status_code == 401

            # Endpoint /auth/refresh phải từ chối access token (type != 'refresh') với mã 401.
            with patch.object(auth_ep.crud_user, "get", AsyncMock(return_value=user)):
                r_ref = await client.post("/api/v1/auth/refresh", json={"refresh_token": valid_tok_v1})
                assert r_ref.status_code == 401
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_tc_nfc15_06_security_headers_and_cors_error_reflection():
    """TC-NFC15-06: Xác minh các HTTP security headers bắt buộc và đảm bảo không phản chiếu Origin lạ khi phát sinh lỗi."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Gọi /health để kiểm tra bộ HTTP security headers được middleware gắn vào phản hồi.
        r_ok = await client.get("/health")
        assert r_ok.status_code == 200
        lower_headers = {k.lower(): v for k, v in r_ok.headers.items()}
        assert "strict-transport-security" in lower_headers
        assert "content-security-policy" in lower_headers
        assert lower_headers.get("x-content-type-options") == "nosniff"
        assert lower_headers.get("x-frame-options") == "DENY"

        # Gửi yêu cầu lỗi kèm Origin lạ -> exception handler không được trả về Access-Control-Allow-Origin.
        r_err = await client.get("/api/v1/auth/me", headers={"Origin": "https://untrusted.example"})
        assert r_err.status_code == 401
        assert "access-control-allow-origin" not in {k.lower() for k in r_err.headers.keys()}


@pytest.mark.asyncio
async def test_tc_nfc15_07_check_phone_has_no_global_rate_limit():
    """TC-NFC15-07: Xác minh các yêu cầu liên tiếp tới /auth/check-phone bị giới hạn tần suất bằng HTTP 429."""
    # Xóa bộ đếm rate limit trong bộ nhớ trước khi bắt đầu bài kiểm thử.
    auth_ep._CHECK_PHONE_HITS.clear()
    fake_db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: fake_db
    # Bắn 15 request liên tiếp kiểm tra ngưỡng HTTP 429 và luôn dọn dependency_overrides sau khi xong.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with patch.object(auth_ep.crud_user, "get_by_phone", AsyncMock(return_value=None)):
                statuses = []
                for _ in range(15):
                    r = await client.post("/api/v1/auth/check-phone", json={"phone": "0905123456"})
                    statuses.append(r.status_code)
                # Khẳng định có ít nhất một request bị chặn với mã 429 (Too Many Requests).
                assert 429 in statuses
    finally:
        app.dependency_overrides.clear()
