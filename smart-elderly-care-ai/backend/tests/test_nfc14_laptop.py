"""Laptop-adapted concurrency & WebSocket stress test suite for Module NFC14.

Runs real concurrent WebSocket loads (100..500 ramp, 500 hold, 500 spike, 600 overload,
and recovery) against local FastAPI + Docker (Redis/TimescaleDB/EMQX), plus strict BVA
checks and container restart/OOM inspection via Docker CLI.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import subprocess
import time

import httpx
import pytest
import websockets

METRICS: dict[str, dict] = {}
WS_URL = os.getenv("NFC14_WS_URL", "ws://127.0.0.1:8000/ws/vitals/NFC14_PROBE")
HTTP_HEALTH_URL = os.getenv("NFC14_HTTP_URL", "http://127.0.0.1:8000/api/v1/chatbot/health")


def evaluate_error_rate(error_pct: float) -> bool:
    """TC-NFC14-03 boundary rule: strict '< 0.1%' passes; '>= 0.1%' fails."""
    return error_pct < 0.1


def _docker_snapshot() -> dict[str, dict]:
    """Read running status, restart count, OOMKilled, and memory/CPU stats for local SECA containers."""
    insp = subprocess.run(
        ["docker", "inspect", "--format", "{{.Name}}|{{.State.Status}}|{{.RestartCount}}|{{.State.OOMKilled}}",
         "elderly_care_redis", "elderly_care_emqx", "elderly_care_timescaledb"],
        capture_output=True, text=True, timeout=10,
    )
    stats = subprocess.run(
        ["docker", "stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}",
         "elderly_care_redis", "elderly_care_emqx", "elderly_care_timescaledb"],
        capture_output=True, text=True, timeout=10,
    )
    out: dict[str, dict] = {}
    for line in insp.stdout.strip().splitlines():
        parts = line.split("|")
        if len(parts) == 4:
            name = parts[0].lstrip("/")
            out[name] = {
                "status": parts[1],
                "restarts": int(parts[2]),
                "oom_killed": parts[3].lower() == "true",
            }
    for line in stats.stdout.strip().splitlines():
        parts = line.split("|")
        if len(parts) == 3 and parts[0] in out:
            out[parts[0]]["cpu"] = parts[1]
            out[parts[0]]["mem"] = parts[2]
    return out


# Gửi ping qua WebSocket, chờ phản hồi pong và đo thời gian khứ hồi theo mili giây.
async def _ws_ping_roundtrip(ws) -> float:
    t0 = time.perf_counter()
    await ws.send("ping")
    while True:
        msg = await asyncio.wait_for(ws.recv(), timeout=5.0)
        if msg == "pong":
            return (time.perf_counter() - t0) * 1000.0


async def _open_and_hold_ws(
    count: int,
    hold_sec: float = 0.0,
    ramp_batches: int = 1,
    batch_delay_sec: float = 0.0,
) -> dict:
    """Open `count` real concurrent WebSocket clients, measure connect/ping latency, hold, and close."""
    latencies_ms: list[float] = []
    errors = 0
    opened: list = []
    sem = asyncio.Semaphore(100 if ramp_batches > 1 else count)

    # Mở một kết nối WebSocket dưới giới hạn semaphore để đo độ trễ ping và thu thập socket cho bài tải.
    async def connect_one():
        nonlocal errors
        async with sem:
            t0 = time.perf_counter()
            # Bắt lỗi kết nối hoặc ping WebSocket thất bại để tăng bộ đếm lỗi và ghi nhận độ trễ thực tế.
            try:
                ws = await websockets.connect(WS_URL, proxy=None, open_timeout=10, close_timeout=5, ping_interval=None)
                lat = await _ws_ping_roundtrip(ws)
                latencies_ms.append(lat)
                opened.append(ws)
            except Exception:
                errors += 1
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)

    t_start = time.perf_counter()
    per_batch = max(1, count // ramp_batches)
    tasks = []
    remaining = count
    while remaining > 0:
        n = min(per_batch, remaining)
        remaining -= n
        batch = [asyncio.create_task(connect_one()) for _ in range(n)]
        tasks.extend(batch)
        if ramp_batches > 1:
            await asyncio.gather(*batch)
            if remaining > 0 and batch_delay_sec > 0:
                await asyncio.sleep(batch_delay_sec)
    if ramp_batches == 1:
        await asyncio.gather(*tasks)
    connect_wall_sec = time.perf_counter() - t_start

    hold_errors = 0
    if hold_sec > 0 and opened:
        deadline = time.perf_counter() + hold_sec
        while time.perf_counter() < deadline:
            # Sample heartbeat across up to 100 active sockets per tick so CPU stays realistic
            sample = opened[: min(100, len(opened))]
            results = await asyncio.gather(*(_ws_ping_roundtrip(w) for w in sample), return_exceptions=True)
            for res in results:
                if isinstance(res, Exception):
                    hold_errors += 1
                else:
                    latencies_ms.append(float(res))
            await asyncio.sleep(min(2.0, max(0.1, deadline - time.perf_counter())))

    await asyncio.gather(*(w.close() for w in opened), return_exceptions=True)
    total_attempts = count
    err_pct = (errors + hold_errors) * 100.0 / max(1, total_attempts)
    s_lat = sorted(latencies_ms) or [0.0]
    p95 = s_lat[max(0, int(len(s_lat) * 0.95) - 1)]
    return {
        "target_conns": count,
        "connected": len(opened),
        "connect_errors": errors,
        "hold_errors": hold_errors,
        "error_rate_pct": round(err_pct, 3),
        "connect_wall_sec": round(connect_wall_sec, 3),
        "avg_ms": round(sum(s_lat) / len(s_lat), 2),
        "p95_ms": round(p95, 2),
        "max_ms": round(max(s_lat), 2),
    }


# Fixture tự động xuất dữ liệu METRICS ra tệp JSON nếu biến môi trường được cấu hình.
@pytest.fixture(scope="module", autouse=True)
def dump_metrics_if_requested():
    yield
    out = os.getenv("NFC14_METRICS_PATH")
    if out:
        path = Path(out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(METRICS, indent=2, ensure_ascii=False), encoding="utf-8")


# Fixture cấp module chụp lại trạng thái ban đầu của các container Docker để đối chiếu.
@pytest.fixture(scope="module")
def docker_baseline() -> dict[str, dict]:
    return _docker_snapshot()


def test_tc_nfc14_01_and_05_500_concurrent_ws_hold_and_container_stability(docker_baseline: dict[str, dict]) -> None:
    """[BB-EP] Hold 500 concurrent WebSockets and verify Docker containers have 0 restarts/OOMs."""
    hold_sec = float(os.getenv("NFC14_HOLD_SEC", "15"))
    res = asyncio.run(_open_and_hold_ws(500, hold_sec=hold_sec, ramp_batches=5, batch_delay_sec=0.3))
    docker_after = _docker_snapshot()

    restarts = {
        name: docker_after[name]["restarts"] - docker_baseline[name]["restarts"]
        for name in docker_baseline
        if name in docker_after
    }
    ooms = {name: info["oom_killed"] for name, info in docker_after.items()}

    METRICS["TC-NFC14-01"] = {**res, "hold_sec": hold_sec}
    METRICS["TC-NFC14-05"] = {"restarts_delta": restarts, "oom_killed": ooms, "containers": docker_after}

    assert res["error_rate_pct"] < 0.1, f"Error rate >= 0.1%: {res}"
    assert res["max_ms"] < 1800.0, f"Latency >= 1.8s: {res}"
    assert all(v == 0 for v in restarts.values()), f"Container restarted: {restarts}"
    assert all(v is False for v in ooms.values()), f"Container OOMKilled: {ooms}"


def test_tc_nfc14_02_ramp_up_100_to_500_steps() -> None:
    """[BB-EP] Step ramp-up 100 -> 200 -> 300 -> 400 -> 500 concurrent WebSockets."""
    steps = []
    for n in (100, 200, 300, 400, 500):
        step_res = asyncio.run(_open_and_hold_ws(n, hold_sec=1.0, ramp_batches=max(1, n // 100), batch_delay_sec=0.1))
        steps.append(step_res)
        assert step_res["error_rate_pct"] < 0.1, f"Step {n} error rate failed: {step_res}"
        assert step_res["max_ms"] < 1800.0, f"Step {n} latency failed: {step_res}"

    METRICS["TC-NFC14-02"] = {"steps": steps}


def test_tc_nfc14_03_error_rate_boundary_values() -> None:
    """[BB-BVA] Evaluate strict '< 0.1%' pass/fail boundary at 0.09%, 0.10%, and 0.11%."""
    r09 = evaluate_error_rate(0.09)
    r10 = evaluate_error_rate(0.10)
    r11 = evaluate_error_rate(0.11)
    assert r09 is True
    assert r10 is False
    assert r11 is False
    METRICS["TC-NFC14-03"] = {"0.09%": r09, "0.10%": r10, "0.11%": r11}


def test_tc_nfc14_04_sudden_spike_500_within_10s() -> None:
    """[BB-EG] Connect 500 concurrent WebSocket users in a single <10s spike burst."""
    res = asyncio.run(_open_and_hold_ws(500, hold_sec=2.0, ramp_batches=1))
    METRICS["TC-NFC14-04"] = res
    assert res["connect_wall_sec"] < 10.0, f"Spike exceeded 10s: {res['connect_wall_sec']}s"
    assert res["error_rate_pct"] < 0.1, f"Spike error rate >= 0.1%: {res}"
    assert res["max_ms"] < 1800.0, f"Spike latency >= 1.8s: {res}"


def test_tc_nfc14_06_above_500_users_600_graceful_behavior() -> None:
    """[BB-EG] Push 600 concurrent connections and verify server stays alive and degrades cleanly."""
    res = asyncio.run(_open_and_hold_ws(600, hold_sec=2.0, ramp_batches=1))
    health_status = httpx.get(HTTP_HEALTH_URL, timeout=5.0, trust_env=False).status_code
    METRICS["TC-NFC14-06"] = {**res, "post_600_health_http": health_status}
    assert health_status == 200
    assert res["connected"] >= 500


def test_tc_nfc14_07_recovery_after_load_test() -> None:
    """[BB-EP] Wait cooldown after 600-user load and confirm normal REST + WS baseline latency."""
    cooldown = float(os.getenv("NFC14_RECOVERY_SEC", "5"))
    time.sleep(cooldown)

    t0 = time.perf_counter()
    http_status = httpx.get(HTTP_HEALTH_URL, timeout=5.0, trust_env=False).status_code
    http_ms = (time.perf_counter() - t0) * 1000.0

    ws_probe = asyncio.run(_open_and_hold_ws(10, hold_sec=0.0, ramp_batches=1))
    METRICS["TC-NFC14-07"] = {
        "cooldown_sec": cooldown,
        "http_health_status": http_status,
        "http_health_ms": round(http_ms, 2),
        "ws_probe": ws_probe,
    }
    assert http_status == 200
    assert http_ms < 1000.0
    assert ws_probe["error_rate_pct"] == 0.0
    assert ws_probe["max_ms"] < 500.0
