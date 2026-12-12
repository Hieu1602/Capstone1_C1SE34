# -*- coding: utf-8 -*-
"""Kiểm thử logic dò sức khỏe Doctor Web Portal trong monitoring.py."""

import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.api.rest.endpoints.admin import monitoring  # noqa: E402


@pytest.mark.asyncio
async def test_doctor_portal_local_3001_healthy(monkeypatch):
    """Nếu localhost:3001 mở, trả healthy ngay và không gọi HTTP fallback."""
    http_called = False

    async def fake_tcp(host: str, port: int, timeout: float = 1.0):
        if host == "127.0.0.1" and port == 3001:
            return {"status": "healthy", "latency_ms": 2.4}
        return {"status": "down", "latency_ms": 0}

    async def fake_http(url: str, timeout: float = 2.0):
        nonlocal http_called
        http_called = True
        return {"status": "healthy", "latency_ms": 40.0}

    monkeypatch.setattr(monitoring, "_probe_tcp_port", fake_tcp)
    monkeypatch.setattr(monitoring, "_probe_http_url", fake_http)

    res = await monitoring._probe_doctor_portal()
    assert res == {"status": "healthy", "latency_ms": 2.4, "port": 3001}
    assert http_called is False


@pytest.mark.asyncio
async def test_doctor_portal_docker_host_healthy(monkeypatch):
    """Nếu chạy trong Docker backend và host máy chủ đang chạy cổng 3001, fallback sang host.docker.internal."""
    async def fake_tcp(host: str, port: int, timeout: float = 1.0):
        if host == "host.docker.internal" and port == 3001:
            return {"status": "healthy", "latency_ms": 5.1}
        return {"status": "down", "latency_ms": 0}

    monkeypatch.setattr(monitoring, "_probe_tcp_port", fake_tcp)

    res = await monitoring._probe_doctor_portal()
    assert res == {"status": "healthy", "latency_ms": 5.1, "port": 3001}


@pytest.mark.asyncio
async def test_doctor_portal_firebase_fallback_healthy(monkeypatch):
    """Khi :3001 không chạy cạnh backend (vd: trên EC2), dò URL Firebase DOCTOR_WEB_URL."""
    async def fake_tcp(host: str, port: int, timeout: float = 1.0):
        return {"status": "down", "latency_ms": 0}

    async def fake_http(url: str, timeout: float = 2.0):
        assert url == "https://smart-elderly-care-doctor.web.app"
        return {"status": "healthy", "latency_ms": 38.5}

    monkeypatch.setattr(monitoring, "_probe_tcp_port", fake_tcp)
    monkeypatch.setattr(monitoring, "_probe_http_url", fake_http)
    monkeypatch.setattr(monitoring.settings, "DOCTOR_WEB_URL", "https://smart-elderly-care-doctor.web.app")

    res = await monitoring._probe_doctor_portal()
    assert res == {"status": "healthy", "latency_ms": 38.5, "port": 443}


@pytest.mark.asyncio
async def test_doctor_portal_all_probes_down(monkeypatch):
    """Khi cả TCP lẫn HTTP đều thất bại, trả down với latency_ms=0 (không fake 3ms)."""
    async def fake_tcp(host: str, port: int, timeout: float = 1.0):
        return {"status": "down", "latency_ms": 0}

    async def fake_http(url: str, timeout: float = 2.0):
        return {"status": "down", "latency_ms": 0}

    monkeypatch.setattr(monitoring, "_probe_tcp_port", fake_tcp)
    monkeypatch.setattr(monitoring, "_probe_http_url", fake_http)
    monkeypatch.setattr(monitoring.settings, "DOCTOR_WEB_URL", "https://smart-elderly-care-doctor.web.app")

    res = await monitoring._probe_doctor_portal()
    assert res == {"status": "down", "latency_ms": 0, "port": 3001}
