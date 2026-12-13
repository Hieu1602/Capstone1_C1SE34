"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử tải đồng thời và chịu tải WebSocket trên môi trường laptop cho Module NFC14 (tăng tải bậc thang 100..500, giữ tải 500, tăng đột biến 500, quá tải 600, phục hồi sau tải, kiểm tra giá trị biên BVA và theo dõi restart/OOM của các container Docker).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử tích hợp trực tiếp với máy chủ FastAPI cục bộ (`WS_URL`, `HTTP_HEALTH_URL`) và Docker CLI (`elderly_care_redis`, `elderly_care_emqx`, `elderly_care_timescaledb`) không dùng mock; hàm `evaluate_error_rate` kiểm thử quy tắc biên tỷ lệ lỗi.
- Các nhóm test case:
  1. `TC-NFC14-01` & `TC-NFC14-05`: Giữ 500 kết nối WebSocket đồng thời và kiểm tra container ổn định (0 restart, 0 OOM).
  2. `TC-NFC14-02`: Tăng tải từng bước 100 -> 200 -> 300 -> 400 -> 500 kết nối.
  3. `TC-NFC14-03`: Kiểm tra giá trị biên (BVA) quy tắc tỷ lệ lỗi `< 0.1%`.
  4. `TC-NFC14-04`: Tăng tải đột ngột 500 kết nối trong vòng dưới 10 giây.
  5. `TC-NFC14-06` & `TC-NFC14-07`: Đẩy tải lên 600 kết nối kiểm tra server không sập và kiểm tra phục hồi độ trễ sau tải.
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
    """Quy tắc biên TC-NFC14-03: đạt khi tỷ lệ lỗi `< 0.1%` (strict), trượt khi `>= 0.1%`."""
    return error_pct < 0.1


def _docker_snapshot() -> dict[str, dict]:
    """Đọc trạng thái chạy, số lần restart, cờ OOMKilled và CPU/RAM hiện tại của các container SECA qua Docker CLI."""
    # Gọi `docker inspect` để lấy trạng thái, số lần khởi động lại và cờ OOMKilled.
    insp = subprocess.run(
        ["docker", "inspect", "--format", "{{.Name}}|{{.State.Status}}|{{.RestartCount}}|{{.State.OOMKilled}}",
         "elderly_care_redis", "elderly_care_emqx", "elderly_care_timescaledb"],
        capture_output=True, text=True, timeout=10,
    )
    # Gọi `docker stats --no-stream` để lấy mức tiêu thụ CPU và bộ nhớ tức thời.
    stats = subprocess.run(
        ["docker", "stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}",
         "elderly_care_redis", "elderly_care_emqx", "elderly_care_timescaledb"],
        capture_output=True, text=True, timeout=10,
    )
    out: dict[str, dict] = {}
    # Phân tích từng dòng đầu ra từ `docker inspect` vào từ điển theo tên container.
    for line in insp.stdout.strip().splitlines():
        parts = line.split("|")
        if len(parts) == 4:
            name = parts[0].lstrip("/")
            out[name] = {
                "status": parts[1],
                "restarts": int(parts[2]),
                "oom_killed": parts[3].lower() == "true",
            }
    # Ghép thêm thông số CPU và bộ nhớ từ `docker stats` vào đúng container tương ứng.
    for line in stats.stdout.strip().splitlines():
        parts = line.split("|")
        if len(parts) == 3 and parts[0] in out:
            out[parts[0]]["cpu"] = parts[1]
            out[parts[0]]["mem"] = parts[2]
    return out


async def _ws_ping_roundtrip(ws) -> float:
    """Gửi chuỗi `'ping'` qua WebSocket, chờ phản hồi `'pong'` (tối đa 5 giây) và trả về độ trễ khứ hồi theo mili giây."""
    # Bắt đầu bấm giờ ngay trước khi gửi gói ping.
    t0 = time.perf_counter()
    await ws.send("ping")
    # Đọc các bản tin nhận về cho đến khi gặp đúng phản hồi "pong".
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
    """Mở đồng thời `count` kết nối WebSocket thực tế, đo độ trễ kết nối/ping, giữ kết nối theo `hold_sec` rồi đóng và tổng hợp số liệu."""
    latencies_ms: list[float] = []
    errors = 0
    opened: list = []
    # Giới hạn tối đa 100 kết nối mở song song mỗi đợt khi tăng tải nhiều đợt để không quá tải local socket.
    sem = asyncio.Semaphore(100 if ramp_batches > 1 else count)

    async def connect_one():
        """Mở một kết nối WebSocket dưới sự điều phối của semaphore, đo ping đầu tiên và ghi nhận lỗi nếu thất bại."""
        nonlocal errors
        async with sem:
            t0 = time.perf_counter()
            # Thử bắt tay WebSocket (tắt proxy để kết nối thẳng localhost) và đo ping ban đầu.
            try:
                ws = await websockets.connect(WS_URL, proxy=None, open_timeout=10, close_timeout=5, ping_interval=None)
                lat = await _ws_ping_roundtrip(ws)
                latencies_ms.append(lat)
                opened.append(ws)
            except Exception:
                # Tăng biến đếm lỗi và vẫn lưu lại khoảng thời gian trước khi lỗi để phản ánh đúng độ trễ.
                errors += 1
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)

    # Khởi tạo và chạy các tác vụ kết nối theo từng đợt (ramp_batches) hoặc dồn 1 đợt duy nhất (spike).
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

    # Nếu có thời gian giữ tải (hold_sec), định kỳ gửi ping mẫu trên tối đa 100 socket đang mở.
    hold_errors = 0
    if hold_sec > 0 and opened:
        deadline = time.perf_counter() + hold_sec
        while time.perf_counter() < deadline:
            # Lấy mẫu tối đa 100 socket đang hoạt động mỗi nhịp để mức CPU kiểm thử sát thực tế.
            sample = opened[: min(100, len(opened))]
            results = await asyncio.gather(*(_ws_ping_roundtrip(w) for w in sample), return_exceptions=True)
            for res in results:
                if isinstance(res, Exception):
                    hold_errors += 1
                else:
                    latencies_ms.append(float(res))
            await asyncio.sleep(min(2.0, max(0.1, deadline - time.perf_counter())))

    # Đóng toàn bộ socket đã mở và tính toán các chỉ số thống kê (error_rate_pct, avg_ms, p95_ms, max_ms).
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


@pytest.fixture(scope="module", autouse=True)
def dump_metrics_if_requested():
    """Fixture cấp module tự động chạy sau tất cả test để xuất biến METRICS ra file JSON nếu cấu hình NFC14_METRICS_PATH."""
    # Nhường quyền chạy toàn bộ test case trong module trước khi ghi báo cáo.
    yield
    # Nếu có biến môi trường NFC14_METRICS_PATH, tạo thư mục cha nếu cần và ghi file JSON.
    out = os.getenv("NFC14_METRICS_PATH")
    if out:
        path = Path(out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(METRICS, indent=2, ensure_ascii=False), encoding="utf-8")


@pytest.fixture(scope="module")
def docker_baseline() -> dict[str, dict]:
    """Fixture cấp module chụp trạng thái Docker ban đầu trước bài tải để tính số lần restart phát sinh."""
    # Gọi snapshot một lần trước khi chạy stress test.
    return _docker_snapshot()


def test_tc_nfc14_01_and_05_500_concurrent_ws_hold_and_container_stability(docker_baseline: dict[str, dict]) -> None:
    """[BB-EP] TC-NFC14-01 & TC-NFC14-05: Giữ 500 WebSocket đồng thời và xác minh container Docker không bị restart hay OOM."""
    # Đọc thời gian giữ tải từ biến môi trường (mặc định 15 giây) và mở 500 kết nối theo 5 đợt.
    hold_sec = float(os.getenv("NFC14_HOLD_SEC", "15"))
    res = asyncio.run(_open_and_hold_ws(500, hold_sec=hold_sec, ramp_batches=5, batch_delay_sec=0.3))
    # Chụp lại trạng thái Docker sau khi chạy tải để so sánh độ chênh lệch số lần restart.
    docker_after = _docker_snapshot()

    restarts = {
        name: docker_after[name]["restarts"] - docker_baseline[name]["restarts"]
        for name in docker_baseline
        if name in docker_after
    }
    ooms = {name: info["oom_killed"] for name, info in docker_after.items()}

    # Lưu kết quả đo vào từ điển METRICS phục vụ xuất báo cáo cuối module.
    METRICS["TC-NFC14-01"] = {**res, "hold_sec": hold_sec}
    METRICS["TC-NFC14-05"] = {"restarts_delta": restarts, "oom_killed": ooms, "containers": docker_after}

    # Khẳng định tỷ lệ lỗi < 0.1%, độ trễ tối đa < 1800ms, 0 container restart và 0 container OOMKilled.
    assert res["error_rate_pct"] < 0.1, f"Error rate >= 0.1%: {res}"
    assert res["max_ms"] < 1800.0, f"Latency >= 1.8s: {res}"
    assert all(v == 0 for v in restarts.values()), f"Container restarted: {restarts}"
    assert all(v is False for v in ooms.values()), f"Container OOMKilled: {ooms}"


def test_tc_nfc14_02_ramp_up_100_to_500_steps() -> None:
    """[BB-EP] TC-NFC14-02: Tăng tải bậc thang từ 100 -> 200 -> 300 -> 400 -> 500 WebSocket đồng thời."""
    steps = []
    # Lần lượt chạy từng bậc tải và kiểm tra ngưỡng lỗi/độ trễ ngay sau mỗi bậc.
    for n in (100, 200, 300, 400, 500):
        step_res = asyncio.run(_open_and_hold_ws(n, hold_sec=1.0, ramp_batches=max(1, n // 100), batch_delay_sec=0.1))
        steps.append(step_res)
        # Khẳng định mỗi bậc tải đều giữ tỷ lệ lỗi < 0.1% và độ trễ tối đa < 1800ms.
        assert step_res["error_rate_pct"] < 0.1, f"Step {n} error rate failed: {step_res}"
        assert step_res["max_ms"] < 1800.0, f"Step {n} latency failed: {step_res}"

    # Lưu kết quả từng bậc vào METRICS.
    METRICS["TC-NFC14-02"] = {"steps": steps}


def test_tc_nfc14_03_error_rate_boundary_values() -> None:
    """[BB-BVA] TC-NFC14-03: Kiểm tra giá trị biên quy tắc `< 0.1%` tại các mốc 0.09%, 0.10% và 0.11%."""
    # Gọi hàm evaluate_error_rate với 3 mốc ngay dưới, tại và ngay trên ngưỡng biên 0.10%.
    r09 = evaluate_error_rate(0.09)
    r10 = evaluate_error_rate(0.10)
    r11 = evaluate_error_rate(0.11)
    # Khẳng định 0.09% đạt (True), còn 0.10% và 0.11% đều trượt (False).
    assert r09 is True
    assert r10 is False
    assert r11 is False
    METRICS["TC-NFC14-03"] = {"0.09%": r09, "0.10%": r10, "0.11%": r11}


def test_tc_nfc14_04_sudden_spike_500_within_10s() -> None:
    """[BB-EG] TC-NFC14-04: Tạo đỉnh tải đột ngột 500 WebSocket đồng thời trong 1 đợt dưới 10 giây."""
    # Mở toàn bộ 500 kết nối trong 1 batch duy nhất (ramp_batches=1) và giữ 2 giây.
    res = asyncio.run(_open_and_hold_ws(500, hold_sec=2.0, ramp_batches=1))
    METRICS["TC-NFC14-04"] = res
    # Khẳng định thời gian mở 500 kết nối < 10s, tỷ lệ lỗi < 0.1% và độ trễ tối đa < 1800ms.
    assert res["connect_wall_sec"] < 10.0, f"Spike exceeded 10s: {res['connect_wall_sec']}s"
    assert res["error_rate_pct"] < 0.1, f"Spike error rate >= 0.1%: {res}"
    assert res["max_ms"] < 1800.0, f"Spike latency >= 1.8s: {res}"


def test_tc_nfc14_06_above_500_users_600_graceful_behavior() -> None:
    """[BB-EG] TC-NFC14-06: Đẩy vượt ngưỡng lên 600 kết nối đồng thời để xác minh máy chủ không sập và suy giảm an toàn."""
    # Bắn 600 kết nối WebSocket đồng thời trong 1 đợt, giữ 2 giây.
    res = asyncio.run(_open_and_hold_ws(600, hold_sec=2.0, ramp_batches=1))
    # Kiểm tra endpoint health HTTP ngay sau đợt quá tải để chắc chắn FastAPI vẫn sống.
    health_status = httpx.get(HTTP_HEALTH_URL, timeout=5.0, trust_env=False).status_code
    METRICS["TC-NFC14-06"] = {**res, "post_600_health_http": health_status}
    # Khẳng định HTTP health vẫn trả 200 và số kết nối thành công đạt ít nhất 500.
    assert health_status == 200
    assert res["connected"] >= 500


def test_tc_nfc14_07_recovery_after_load_test() -> None:
    """[BB-EP] TC-NFC14-07: Chờ thời gian hạ nhiệt sau tải 600 người dùng và xác minh độ trễ REST + WebSocket trở lại bình thường."""
    # Chờ thời gian hồi phục cấu hình qua NFC14_RECOVERY_SEC (mặc định 5 giây).
    cooldown = float(os.getenv("NFC14_RECOVERY_SEC", "5"))
    time.sleep(cooldown)

    # Đo thời gian phản hồi của HTTP health check sau thời gian hạ nhiệt.
    t0 = time.perf_counter()
    http_status = httpx.get(HTTP_HEALTH_URL, timeout=5.0, trust_env=False).status_code
    http_ms = (time.perf_counter() - t0) * 1000.0

    # Thử mở lại 10 kết nối WebSocket thăm dò để kiểm tra tính ổn định sau phục hồi.
    ws_probe = asyncio.run(_open_and_hold_ws(10, hold_sec=0.0, ramp_batches=1))
    METRICS["TC-NFC14-07"] = {
        "cooldown_sec": cooldown,
        "http_health_status": http_status,
        "http_health_ms": round(http_ms, 2),
        "ws_probe": ws_probe,
    }
    # Khẳng định HTTP trả 200 dưới 1000ms, WebSocket thăm dò lỗi 0.0% và độ trễ tối đa < 500ms.
    assert http_status == 200
    assert http_ms < 1000.0
    assert ws_probe["error_rate_pct"] == 0.0
    assert ws_probe["max_ms"] < 500.0
