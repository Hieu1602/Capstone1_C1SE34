"""
Defensive security verification tests for Module NFC15 (TC-NFC15-03 .. TC-NFC15-07).
All tests run in-process against local FastAPI ASGITransport with mocked DBs
(no external network load or offensive payloads).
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
from app.api.v1.endpoints.mobile import auth as auth_ep
from app.api.v1.endpoints.mobile import houses as houses_ep
from app.api.v1.endpoints.mobile import incidents as incidents_ep
from app.api.v1.endpoints.mobile import patients as patients_ep
from app.core.config import settings
from app.core.security import create_access_token, hash_password
from app.main import app


# Tạo đối tượng người dùng giả lập với đầy đủ thuộc tính mặc định cho kiểm thử bảo mật.
def _make_user(role: str = "member", phone: str = "+84905123456", token_version: int = 1):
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
    """Verify Pydantic validation rejects malformed auth fields and API returns JSON (not rendered HTML)."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # Malformed OTP format (non-6-char / special chars) -> HTTP 422 Pydantic rejection
        res = await client.post("/api/v1/auth/verify-otp", json={"phone": "0905123456", "otp_code": "<x>"})
        assert res.status_code == 422
        assert res.headers.get("content-type", "").startswith("application/json")

        # Weak / arbitrary string password on registration -> HTTP 422 rejection
        res_reg = await client.post(
            "/api/v1/auth/register",
            json={"phone": "0905999888", "full_name": "<b>Test</b>", "password": "weak"},
        )
        assert res_reg.status_code == 422
        assert res_reg.headers.get("content-type", "").startswith("application/json")


@pytest.mark.asyncio
async def test_tc_nfc15_04_idor_checks_on_incidents_houses_and_patients():
    """Verify real IDOR/access-control gaps in incidents.py, houses.py, and patients.py."""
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

    fake_db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: fake_db
    # Thực thi kiểm thử chống IDOR trả về 401 và 403 rồi dọn sạch dependency overrides khi kết thúc.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. GET /incidents/{id} requires auth -> 401 when unauthenticated
            with patch.object(incidents_ep.crud_incident, "get", AsyncMock(return_value=incident_a)):
                r_inc = await client.get(f"/api/v1/incidents/{incident_a_id}")
                assert r_inc.status_code == 401

            # 2. GET /houses/{house_a_id}/members rejects User B (non-member) -> 403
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

            # 3. GET /patients/{patient_a_id}/medical-record rejects unauthenticated -> 401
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
    """Test tampered/alg-none/expired/revoked JWT rejection AND check fake-jwt-token-demo & refresh gaps."""
    user = _make_user(role="member", phone="+84905123456", token_version=2)
    valid_tok_v1 = create_access_token(user.id, token_version=1)
    tampered_tok = valid_tok_v1[:-4] + ("aaaa" if valid_tok_v1[-4:] != "aaaa" else "bbbb")

    hdr = base64.urlsafe_b64encode(json.dumps({"alg": "none", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    pld = base64.urlsafe_b64encode(
        json.dumps({"sub": str(user.id), "type": "access", "exp": 4102444800}).encode()
    ).rstrip(b"=").decode()
    unsigned_tok = f"{hdr}.{pld}."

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
    # Kiểm thử từ chối token JWT giả mạo, hết hạn hoặc sai loại với mã 401 và khôi phục dependency.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with (
                patch("app.api.deps.crud_user.get", AsyncMock(return_value=user)),
                patch("app.api.deps.crud_user.get_by_phone", AsyncMock(return_value=user)),
            ):
                # Tampered, unsigned ('none'), expired, and revoked-version tokens must all be 401
                for bad_tok in (tampered_tok, unsigned_tok, expired_tok, valid_tok_v1):
                    r = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {bad_tok}"})
                    assert r.status_code == 401

                # Hardcoded "fake-jwt-token-demo" must be rejected -> 401
                r_demo = await client.get("/api/v1/auth/me", headers={"Authorization": "Bearer fake-jwt-token-demo"})
                assert r_demo.status_code == 401

            # /auth/refresh must reject an access token (type != 'refresh') -> 401
            with patch.object(auth_ep.crud_user, "get", AsyncMock(return_value=user)):
                r_ref = await client.post("/api/v1/auth/refresh", json={"refresh_token": valid_tok_v1})
                assert r_ref.status_code == 401
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_tc_nfc15_06_security_headers_and_cors_error_reflection():
    """Verify missing HTTP security headers & CORS origin reflection in FastAPI exception handler."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        r_ok = await client.get("/health")
        assert r_ok.status_code == 200
        lower_headers = {k.lower(): v for k, v in r_ok.headers.items()}
        assert "strict-transport-security" in lower_headers
        assert "content-security-policy" in lower_headers
        assert lower_headers.get("x-content-type-options") == "nosniff"
        assert lower_headers.get("x-frame-options") == "DENY"

        # Exception handler must NOT reflect arbitrary untrusted Origin
        r_err = await client.get("/api/v1/auth/me", headers={"Origin": "https://untrusted.example"})
        assert r_err.status_code == 401
        assert "access-control-allow-origin" not in {k.lower() for k in r_err.headers.keys()}


@pytest.mark.asyncio
async def test_tc_nfc15_07_check_phone_has_no_global_rate_limit():
    """Verify rapid requests to /auth/check-phone are rate-limited with HTTP 429."""
    auth_ep._CHECK_PHONE_HITS.clear()
    fake_db = AsyncMock()
    app.dependency_overrides[get_db] = lambda: fake_db
    # Bắn 15 request liên tiếp kiểm tra giới hạn tần suất HTTP 429 và luôn dọn dependency overrides sau kiểm thử.
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with patch.object(auth_ep.crud_user, "get_by_phone", AsyncMock(return_value=None)):
                statuses = []
                for _ in range(15):
                    r = await client.post("/api/v1/auth/check-phone", json={"phone": "0905123456"})
                    statuses.append(r.status_code)
                assert 429 in statuses
    finally:
        app.dependency_overrides.clear()
