#!/usr/bin/env python3
"""
================================================================================
TỔNG QUAN FILE: virtual_smartwatch.py (backend/database/scripts/)
================================================================================
- Vai trò: Công cụ giả lập đồng hồ thông minh ảo SECA (phiên bản 2), hỗ trợ 2 chế độ:
    1. Tương tác trực tiếp (Interactive): người dùng bấm phím tắt trên bàn phím
       để chuyển trạng thái sinh lý theo thời gian thực (bình thường, tập thể dục,
       tim nhanh, tim chậm, tụt SpO2, sốt, té ngã, tháo vòng, tụt pin, mất BLE...).
    2. Chạy kịch bản kiểm thử tự động (`--scenario <tên|all>`): phát chuỗi dữ liệu
       theo timeline định sẵn, gọi lại API `/api/v1/incidents` của Backend để đối
       chiếu và in kết quả PASS/FAIL.
- Ai gọi / Nơi sử dụng:
    - Chạy thủ công từ terminal bởi lập trình viên / QA để test bộ lọc nhiễu, phát
      hiện loạn nhịp tái diễn, phát hiện té ngã, cảnh báo pin yếu và luồng leo thang
      khẩn cấp (Escalation) của Backend mà không cần phần cứng thật.
- Luồng dữ liệu:
    `generate()` (sinh đầy đủ chỉ số theo chế độ) -> `apply_profile()` (cắt bớt
    cảm biến theo hồ sơ phần cứng `my_watch`/`full`) -> `build_payload()` ->
    HTTP POST `{host}/api/v1/vitals` -> Backend phân tích AI/Rules -> (nếu chạy
    `--scenario`) chờ `settle` giây -> HTTP GET `{host}/api/v1/incidents` ->
    `evaluate()` / `evaluate_multi()` chấm điểm PASS/FAIL.

Khác bản cũ:
  1. Hồ sơ thiết bị (--profile): "my_watch" = HR + SpO2 + gia tốc kế (đúng đồng hồ thật của nhóm,
     KHÔNG có nhiệt độ/huyết áp), "full" = gửi thêm nhiệt độ + huyết áp như bản cũ.
  2. Cờ chưa biết: is_exercising mặc định "không rõ" (bỏ khỏi payload), không gửi sqi.
  3. Té ngã là SỰ KIỆN MỘT LẦN (1 mẫu fall_detected=True) rồi chuyển sang "nằm yên sau ngã".
  4. Kịch bản có timeline + kết quả kỳ vọng, tự gọi API incident để in PASS/FAIL (--scenario).
  5. Chạy được trên Windows/Linux/macOS (phím tắt đổi chế độ), có --seed, --dry-run.

Ví dụ:
  python virtual_smartwatch.py                              # chế độ tương tác, bấm phím đổi kịch bản
  python virtual_smartwatch.py --mode tachy                 # bắt đầu ở chế độ nhịp nhanh
  python virtual_smartwatch.py --list                       # liệt kê kịch bản kiểm thử
  python virtual_smartwatch.py --scenario single_sample_noise --token <JWT>
  python virtual_smartwatch.py --scenario recurrent_episode --dry-run --speed 200   # xem trước, không gửi

GIẢ ĐỊNH CẦN KIỂM TRA (sửa bằng tham số nếu khác):
  * Endpoint gửi mẫu:  {host}/api/v1/vitals           (giống bản cũ)
  * Endpoint incident: {host}/api/v1/incidents        (--incidents-url), trả về list hoặc {"items": [...]}
    mỗi phần tử có "alert_type" và "created_at". Nếu cần đăng nhập, dùng --token.
  * Endpoint thiết bị: {host}/api/v1/devices         (--devices-url), mỗi phần tử có "id" (UUID) và "device_id" (serial);
    chỉ dùng cho kịch bản two_devices_isolated để ánh xạ serial -> UUID.
  * Backend hiện lọc theo thời gian thực của server (dedup/cooldown dùng datetime.now()).
    --send-ts + --speed chỉ cho kết quả đúng khi backend dùng "time" của mẫu để tính cửa sổ.
  * Khi chạy kịch bản, hãy xóa/ACK incident cũ trước (chống trùng 5-15 phút làm sai kết quả).
================================================================================
"""

import argparse
import json
import math
import os
import random
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib import error, request

# ----------------------------------------------------------------------------
# 1. SINH DỮ LIỆU THEO CHẾ ĐỘ
# ----------------------------------------------------------------------------

# Bảng tra các chế độ sinh lý ổn định theo công thức chung.
# Cấu trúc tuple: (hr_base, hr_wave, spo2_base, spo2_delta_choices, temp_base, bp_sys, bp_dia, activity, motion)
STEADY = {
    "tachy":            (126, 4, 96, (0, 1),     36.9, 134, 86, "Ngồi nghỉ (Nhịp nhanh lúc nghỉ)", 0.03),
    "tachy_critical":   (146, 4, 94, (-1, 0, 1), 37.3, 162, 98, "Nằm nghỉ (Cơn nhịp nhanh kịch phát)", 0.02),
    "brady":            (44,  2, 93, (0, 1),     36.0, 84,  52, "Nghỉ ngơi (Nhịp tim chậm nguy hiểm)", 0.02),
    "hypoxia":          (102, 3, 87, (-1, 0),    36.5, 132, 84, "Nghỉ ngơi (Tụt SpO2)", 0.03),
    "exertion_hypoxia": (124, 3, 87, (-1, 0, 1), 37.3, 150, 92, "Vận động quá sức (Quá tải tim phổi)", 0.70),
    "fever":            (110, 3, 95, (0, 1),     38.6, 130, 82, "Nằm sốt cao", 0.02),
    "critical_triad":   (128, 3, 85, (-1, 0),    39.0, 144, 88, "Hôn mê / Nguy kịch (Tam chứng)", 0.01),
    "brady_hypoxia":    (44,  2, 87, (-1, 0),    36.0, 84,  52, "Nằm (Nhịp chậm + Tụt SpO2 / Trụy tim)", 0.02),
}

# Danh sách đầy đủ các chế độ hợp lệ cho tham số `--mode`.
MODES = ["normal", "exercise", *STEADY.keys(), "motion_noise", "fall", "lying",
         "off_wrist", "drain"]


def generate(step: int, mode: str, battery: int) -> dict:
    """
    Sinh một mẫu sinh hiệu đầy đủ mọi cảm biến tại bước thời gian `step` theo `mode`.
    Lưu ý: hàm luôn tạo đủ nhiệt độ và huyết áp; sau đó `apply_profile()` sẽ cắt bớt nếu chạy hồ sơ `my_watch`.

    Tham số:
        step: Số thứ tự mẫu trong phân đoạn hiện tại (dùng tạo sóng sin tự nhiên và độ dốc tăng dần khi tập).
        mode: Tên chế độ mô phỏng (thuộc `MODES`).
        battery: Phần trăm pin hiện tại của đồng hồ trước khi phát mẫu này.
    Trả về:
        Dict nội bộ chứa các chỉ số (`hr`, `spo2`, `temp`, `bp_sys`, `bp_dia`, `fall`, `battery`, `activity`, `is_worn`, `motion`, `exercising`).
    """
    # Dao động hình sin nhẹ theo bước đo để chỉ số trông giống tín hiệu sinh học thực, không bị phẳng lì.
    w = math.sin(step * 0.2)
    ri = random.randint
    # Khởi tạo khung dữ liệu mẫu mặc định cho một lần đọc cảm biến.
    s = dict(hr=0, spo2=0, temp=None, bp_sys=None, bp_dia=None, fall=False,
             battery=battery, activity="", is_worn=True, motion=0.05, exercising=False)
    # Hao pin chậm: giảm 1% sau mỗi 15 mẫu gửi đi.
    slow_bat = max(0, battery - (1 if step % 15 == 0 else 0))

    if mode == "normal":
        # Trạng thái nghỉ ngơi/sinh hoạt bình thường: HR ~74, SpO2 98-99%, thân nhiệt ~36.6°C, HA 120/80.
        s.update(hr=int(74 + w * 2 + ri(-1, 1)), spo2=int(98 + random.choice([0, 1])),
                 temp=round(36.6 + w * 0.08 + random.uniform(-0.03, 0.03), 1),
                 bp_sys=int(120 + w * 2), bp_dia=int(80 + w),
                 activity="Sinh hoạt / Nghỉ ngơi", motion=round(random.uniform(0.02, 0.10), 2),
                 battery=slow_bat)

    elif mode == "exercise":
        # Trạng thái vận động thể dục: HR tăng dần theo `step` (trần 122 bpm), gia tốc 0.35-0.65g và cờ `exercising=True`.
        s.update(hr=min(122, int(82 + min(step * 3.5, 36.0) + w * 2 + ri(-1, 1))),
                 spo2=max(95, min(99, int(98 - min(step * 0.25, 2.0) + w * 0.5))),
                 temp=round(min(37.4, 36.6 + min(step * 0.08, 0.7) + w * 0.08), 1),
                 bp_sys=min(144, int(120 + min(step * 2.2, 22.0) + w * 2)), bp_dia=int(80 + w * 2),
                 activity="Vận động thể dục (Đi bộ / Dưỡng sinh)",
                 motion=round(random.uniform(0.35, 0.65), 2), exercising=True, battery=slow_bat)

    elif mode in STEADY:
        # Các chế độ bệnh lý ổn định lấy thông số nền từ bảng `STEADY` cộng thêm nhiễu/sóng sin nhỏ.
        hb, hw, sb, sd, tb, bs, bd, act, mot = STEADY[mode]
        s.update(hr=int(hb + w * hw + ri(-2, 2)), spo2=int(sb + random.choice(sd)),
                 temp=round(tb + w * 0.08, 1), bp_sys=int(bs + w * 3), bp_dia=int(bd + w * 2),
                 activity=act, motion=mot, battery=max(0, battery - (1 if step % 10 == 0 else 0)))

    elif mode == "motion_noise":
        # Vung tay/gãi: PPG nhiễu, HR và SpO2 nhảy loạn, gia tốc kế cao. Dùng để thử bộ lọc nhiễu.
        s.update(hr=ri(60, 145), spo2=ri(86, 99), temp=36.6, bp_sys=None, bp_dia=None,
                 activity="Vung tay / cử động mạnh", motion=round(random.uniform(0.6, 1.3), 2),
                 battery=slow_bat)

    elif mode == "fall":
        # Cú ngã: một mẫu có cờ fall_detected, gia tốc đỉnh cao.
        s.update(hr=int(115 + ri(-2, 4)), spo2=95, temp=36.5, bp_sys=145, bp_dia=90, fall=True,
                 activity="TÉ NGÃ (fall_detected)", motion=3.2,
                 battery=max(0, battery - (1 if step % 10 == 0 else 0)))

    elif mode == "lying":
        # Sau ngã: nằm yên, gần như không chuyển động.
        s.update(hr=int(105 + w * 2), spo2=95, temp=36.5, bp_sys=140, bp_dia=88,
                 activity="Nằm yên sau ngã", motion=0.01, battery=slow_bat)

    elif mode == "off_wrist":
        # Tháo vòng khỏi tay: cảm biến PPG không đo được nên HR=0, SpO2=0, is_worn=False.
        s.update(hr=0, spo2=0, temp=26.0, bp_sys=None, bp_dia=None, activity="Tháo vòng tay / Cắm sạc",
                 is_worn=False, motion=0.0, battery=100)

    elif mode == "drain":
        # Xả pin nhanh: giảm 3% mỗi bước để test cảnh báo LOW_BATTERY và DEVICE_BATTERY_DEAD.
        s.update(hr=int(74 + w * 2), spo2=98, temp=36.5, bp_sys=120, bp_dia=80,
                 activity="Sinh hoạt bình thường", motion=0.06, battery=max(0, battery - 3))
    else:
        raise ValueError(f"Chế độ không hợp lệ: {mode}")
    return s


def apply_profile(s: dict, profile: str, exercise_flag: str) -> dict:
    """
    Cắt bớt các cảm biến mà hồ sơ phần cứng thực tế không có.
    Thiếu dữ liệu được gán `None` (tuyệt đối không gán giá trị giả như 0 hay 36.5).

    Tham số:
        s: Dict mẫu đầy đủ từ `generate()`.
        profile: `'my_watch'` (chỉ HR + SpO2 + gia tốc) hoặc `'full'` (đủ mọi chỉ số).
        exercise_flag: `'unknown'` (ẩn cờ `is_exercising` -> `None`) hoặc `'known'` (giữ True/False).
    """
    s = dict(s)
    # Hồ sơ `my_watch` phản ánh đồng hồ thật không có cảm biến nhiệt độ da và đo huyết áp.
    if profile == "my_watch":
        s["temp"] = None
        s["bp_sys"] = None
        s["bp_dia"] = None
    if exercise_flag == "unknown":
        s["exercising"] = None   # đồng hồ thật thường không biết -> hệ thống KHÔNG được miễn trừ
    return s


def build_payload(device: str, s: dict, sim_dt, send_ts: bool, nulls: bool) -> dict:
    """
    Chuyển đổi dict mẫu nội bộ `s` thành JSON payload đúng schema endpoint `POST /api/v1/vitals`.

    Tham số:
        device: Mã serial / device_id của vòng tay.
        s: Dict mẫu sau khi qua `apply_profile()`.
        sim_dt: Thời điểm đo mô phỏng (`datetime` UTC).
        send_ts: Nếu True sẽ đính kèm trường `"time"` dạng ISO-8601 (cần cho kiểm thử đồng bộ trễ hoặc tua tốc độ).
        nulls: Nếu False sẽ loại bỏ các key có giá trị `None`; nếu True sẽ giữ tường minh `null` trong JSON.
    """
    p = {
        "device_id": device,
        "heart_rate": s["hr"],
        "spo2": s["spo2"],
        "skin_temp_max": s["temp"],
        "bp_systolic": s["bp_sys"],
        "bp_diastolic": s["bp_dia"],
        "fall_detected": s["fall"],
        "bracelet_battery": s["battery"],
        "battery_level": s["battery"],
        "activity_state": s["activity"],
        "is_worn": s["is_worn"],
        "is_exercising": s["exercising"],
        "motion_magnitude": s["motion"],
    }
    if send_ts:
        p["time"] = sim_dt.isoformat()
    if not nulls:  # mặc định bỏ khóa thiếu để không làm hỏng schema; --nulls gửi null tường minh
        p = {k: v for k, v in p.items() if v is not None}
    return p


# ----------------------------------------------------------------------------
# 2. GỬI / ĐỌC API
# ----------------------------------------------------------------------------

def post_json(url: str, payload: dict, token: str = "", timeout: float = 10):
    """
    Gửi một HTTP POST JSON tới `url` chỉ bằng thư viện chuẩn `urllib.request` (không cần `requests`).

    Trả về tuple `(ok, status_code, error_detail)`:
        - `ok`: True nếu HTTP status là 200 hoặc 201.
        - `status_code`: Mã lỗi HTTP (hoặc 0 nếu lỗi kết nối/mạng).
        - `error_detail`: Tối đa 200 ký tự thông báo lỗi để in log gọn gàng.
    """
    headers = {"Content-Type": "application/json"}
    # Gắn header Bearer token xác thực vào yêu cầu HTTP gửi mẫu sinh hiệu khi người dùng cung cấp token.
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers)
    # Gửi HTTP POST mẫu sinh hiệu, bắt HTTPError đọc tối đa 200 ký tự chi tiết lỗi hoặc bắt lỗi kết nối.
    try:
        with request.urlopen(req, timeout=timeout) as resp:
            return resp.status in (200, 201), resp.status, ""
    except error.HTTPError as e:
        # Bắt lỗi khi giải mã nội dung HTTPError nhằm lấy tối đa 200 ký tự mô tả lỗi hoặc trả về chuỗi rỗng.
        try:
            detail = e.read().decode("utf-8", errors="ignore")[:200]
        except Exception:
            detail = ""
        return False, e.code, detail
    except Exception as e:
        return False, 0, str(e)[:200]


def parse_dt(v):
    """
    Phân tích chuỗi thời gian chuẩn ISO-8601 (kể cả hậu tố `'Z'`) thành đối tượng `datetime` có múi giờ UTC.
    Trả về `None` nếu giá trị rỗng hoặc sai định dạng.
    """
    if not v:
        return None
    # Chuyển chuỗi thời gian ISO sang datetime UTC, trả None nếu chuỗi sai định dạng tránh văng lỗi ValueError.
    try:
        dt = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def fetch_incidents(url: str, token: str, since: datetime):
    """
    Gọi GET tới API incidents để lấy danh sách cảnh báo phát sinh kể từ mốc thời gian `since`.
    Hỗ trợ linh hoạt cả payload dạng list trần lẫn dạng object bọc trong key `items`/`data`/`incidents`/`results`.
    """
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    with request.urlopen(request.Request(url, headers=headers), timeout=10) as r:
        body = json.loads(r.read().decode("utf-8"))
    # Chuẩn hóa cấu trúc phản hồi (list hoặc dict có trường danh sách).
    if isinstance(body, list):
        items = body
    else:
        items = next((body[k] for k in ("items", "data", "incidents", "results")
                      if isinstance(body.get(k), list)), [])
    # Chỉ giữ lại các incident được tạo từ thời điểm bắt đầu chạy kịch bản (`since`) trở về sau.
    out = []
    for it in items:
        ts = parse_dt(it.get("created_at"))
        if ts is None or ts >= since:
            out.append(it)
    return out


# ----------------------------------------------------------------------------
# 3. KỊCH BẢN KIỂM THỬ (timeline: (số giây, chế độ); "silence" = mất kết nối BLE)
# ----------------------------------------------------------------------------

# Các mã cảnh báo thuộc nhóm nghi ngờ rối loạn nhịp tim / tái diễn.
SUSPECT = ["ARRHYTHMIA_SUSPECT", "ARRHYTHMIA_RECURRENT"]
# Tập tất cả mã cảnh báo liên quan đến nhịp tim dùng để kiểm tra không báo giả khi vận động hoặc cách ly thiết bị.
HR_RULES = ["HIGH_HEART_RATE", "SUDDEN_HR_SPIKE", "LOW_HEART_RATE", "SUDDEN_HR_DROP"] + SUSPECT

# Bảng định nghĩa các kịch bản kiểm thử tự động (`--scenario`).
# Mỗi kịch bản gồm mô tả (`desc`), chuỗi đoạn thời gian (`timeline`) và tiêu chí chấm PASS/FAIL
# (`expect_any`, `forbid_any`, `max_total`, `max_of`, `expect_escalated`, `multi`...).
SCENARIOS = {
    "recurrent_episode": dict(
        desc="Cơn tim nhanh 40s, lặp lại sau ~10 và ~15 phút khi ngồi yên (bài toán gốc). Dài khoảng 42 phút.",
        timeline=[(300, "normal"), (40, "tachy"), (600, "normal"), (40, "tachy"),
                  (900, "normal"), (40, "tachy"), (600, "normal")],
        expect_any=SUSPECT),
    "single_sample_noise": dict(
        desc="Một mẫu nhảy vọt lẻ loi giữa chuỗi bình thường -> không được cảnh báo.",
        timeline=[(120, "normal"), (1, "tachy_critical"), (180, "normal")],
        max_total=0),
    "motion_noise_20s": dict(
        desc="Vung tay 20 giây (HR/SpO2 nhảy loạn, gia tốc cao, không SQI) -> không được cảnh báo.",
        timeline=[(120, "normal"), (20, "motion_noise"), (180, "normal")],
        max_total=0),
    "ble_gap_mid_episode": dict(
        desc="Mất Bluetooth 2 phút giữa cơn -> vẫn là MỘT cơn, không được thành 'tái diễn'.",
        timeline=[(120, "normal"), (40, "tachy"), (120, "silence"), (40, "tachy"), (240, "normal")],
        forbid_any=SUSPECT),
    "exercise_ok": dict(
        desc="Đi bộ/tập 4 phút, cờ vận động BIẾT được (suy từ IMU) -> không được báo giả nhịp tim.",
        timeline=[(120, "normal"), (240, "exercise"), (120, "normal")],
        exercise_flag="known",
        forbid_any=HR_RULES),
    "off_wrist_ok": dict(
        desc="Tháo đồng hồ 2 phút (HR=0, is_worn=False) -> không được báo ngưng tim giả.",
        timeline=[(60, "normal"), (120, "off_wrist"), (60, "normal")],
        max_total=0),
    "fall_oneshot": dict(
        desc="Ngã: 1 mẫu fall_detected rồi nằm yên 90s -> phải có FALL_DETECTED (và chỉ một lần).",
        timeline=[(60, "normal"), (1, "fall"), (90, "lying")],
        expect_any=["FALL_DETECTED"], max_of=("FALL_DETECTED", 1)),
    "low_battery": dict(
        desc="Pin 21% tụt về 0% -> phải có cảnh báo pin yếu và/hoặc cạn pin.",
        timeline=[(25, "drain"), (10, "drain")],
        battery=21, expect_any=["LOW_BATTERY", "DEVICE_BATTERY_DEAD"]),
    "stale_batch": dict(
        desc="Đồng bộ trễ: đồng hồ đẩy hàng loạt 2 phút nhịp nhanh ĐO TỪ 30 PHÚT TRƯỚC -> chỉ ghi lịch sử, "
             "không được báo động thời gian thực. Tự bật --send-ts.",
        needs_ts=True,
        timeline=[(60, "normal"), (120, "tachy", {"age_min": 30, "burst": True}), (90, "normal")],
        max_total=0),
    "two_devices_isolated": dict(
        desc="Hai đồng hồ chạy song song: A có cơn nhịp nhanh, B bình thường -> cảnh báo chỉ thuộc A, "
             "A và B phải là hai thiết bị riêng (--device, --device-b).",
        multi=True,
        timeline=[(60, "normal"), (90, "tachy"), (60, "normal")],
        timeline_b=[(210, "normal")],
        expect_any_a=HR_RULES),
    # --- Kịch bản Leo thang Khẩn cấp (Escalation MVP / v2) ---
    "danger_unacked": dict(
        desc="Brady-hypoxia (HR~44, SpO2~87) kéo dài 90s, không ai xác nhận. "
             "Phải leo thang (v1: ESCALATED_AUTO_CALL, v2: ESCALATED/CALLING/ESCALATED_L2/L3).",
        timeline=[(30, "normal"), (90, "brady_hypoxia"), (30, "normal")],
        settle_override=65,
        expect_escalated=True),
    "recovered_unacked": dict(
        desc="Brady-hypoxia 20s rồi hồi phục bình thường 120s, không ai xác nhận. "
             "Không được leo thang (cụ đã tự hồi phục ổn định > 15s trước khi hết 45s).",
        timeline=[(30, "normal"), (20, "brady_hypoxia"), (120, "normal")],
        settle_override=65,
        expect_escalated=False),
    "fall_vitals_recover_unacked": dict(
        desc="Ngã 1 lần rồi nằm yên sau ngã 120s, không ai xác nhận. "
             "Vẫn PHẢI leo thang (ngã không được hủy bằng sinh hiệu).",
        timeline=[(30, "normal"), (1, "fall"), (120, "lying")],
        settle_override=65,
        expect_escalated=True),
    "signal_loss_unacked": dict(
        desc="Cơn nguy cấp 20s rồi mất tín hiệu hoàn toàn (silence) 60s, không ai xác nhận. "
             "Phải leo thang (mất tín hiệu sau cơn nguy cấp = chưa an toàn).",
        timeline=[(30, "normal"), (20, "brady_hypoxia"), (60, "silence")],
        settle_override=65,
        expect_escalated=True),
    "relapse_after_stood_down": dict(
        desc="Cơn nguy cấp 20s -> hồi phục 60s (vào STOOD_DOWN) -> tái phát nguy cấp trong 5 phút. "
             "Phải leo thang ngay lập tức (không chờ đếm lại 45s).",
        timeline=[(30, "normal"), (20, "brady_hypoxia"), (60, "normal"), (20, "brady_hypoxia")],
        settle_override=15,
        expect_escalated=True),
}


def evaluate(spec: dict, incidents: list) -> list:
    """
    Đối chiếu danh sách `incidents` thực tế trả về từ Backend với các điều kiện kỳ vọng trong `spec`.

    Trả về:
        List các cặp `(passed: bool, explanation: str)` cho từng điều kiện kiểm tra.
    """
    types = [str(i.get("alert_type", "")) for i in incidents]
    res = []
    # Điều kiện 1: Phải xuất hiện ít nhất 1 loại cảnh báo nằm trong `expect_any`.
    if "expect_any" in spec:
        ok = any(t in types for t in spec["expect_any"])
        res.append((ok, f"phải có một trong {spec['expect_any']}"))
    # Điều kiện 2: Không được xuất hiện bất kỳ cảnh báo nào nằm trong danh sách cấm `forbid_any`.
    if "forbid_any" in spec:
        bad = [t for t in types if t in spec["forbid_any"]]
        res.append((not bad, f"không được có {spec['forbid_any']}" + (f" (thấy: {sorted(set(bad))})" if bad else "")))
    # Điều kiện 3: Tổng số cảnh báo tạo ra không vượt quá `max_total` (ví dụ `0` cho ca nhiễu).
    if "max_total" in spec:
        res.append((len(types) <= spec["max_total"],
                    f"tổng cảnh báo <= {spec['max_total']} (thấy {len(types)}: {sorted(set(types))})"))
    # Điều kiện 4: Giới hạn số lần tối đa của một loại cảnh báo cụ thể (ví dụ `FALL_DETECTED <= 1`).
    if "max_of" in spec:
        t, n = spec["max_of"]
        c = types.count(t)
        res.append((c <= n, f"{t} <= {n} lần (thấy {c})"))
    # Điều kiện 5: Kiểm tra trạng thái leo thang khẩn cấp (Escalation) trong `notes` hoặc `escalation_status`.
    if "expect_escalated" in spec:
        req = spec["expect_escalated"]
        ESCALATED_STATUSES = {
            "ESCALATED", "ESCALATED_L2", "ESCALATED_L3", "FAILED_UNREACHABLE", "CALLING", "ESCALATED_AUTO_CALL"
        }
        has_escalated = any(
            any(s in str(i.get("notes") or "") for s in ESCALATED_STATUSES) or
            str(i.get("escalation_status")) in ESCALATED_STATUSES
            for i in incidents
        )
        has_field = any(i.get("notes") is not None or i.get("escalation_status") is not None for i in incidents) if incidents else False
        if not has_field and incidents:
            res.append((False, f"xác minh leo thang {'CÓ' if req else 'KHÔNG'} (FAIL vì API không trả trường 'notes'/'escalation_status')"))
        else:
            res.append((has_escalated == req, f"leo thang khẩn cấp == {req} (thấy {has_escalated})"))
    return res


# ----------------------------------------------------------------------------
# 4. BỘ PHÁT MẪU + ĐỌC PHÍM ĐA NỀN TẢNG
# ----------------------------------------------------------------------------

class KeyReader:
    """Đọc 1 phím không chặn, chạy trên Windows và Linux/macOS. Không có TTY -> không có phím."""

    def __enter__(self):
        """Khởi tạo cơ chế đọc phím không chặn theo hệ điều hành (`msvcrt` trên Windows, `cbreak` trên POSIX)."""
        self.mode = None
        if os.name == "nt":
            import msvcrt
            self.ms = msvcrt
            self.mode = "nt"
        elif sys.stdin.isatty():
            import select
            import termios
            import tty
            self.select, self.termios = select, termios
            self.fd = sys.stdin.fileno()
            # Lưu lại cấu hình terminal gốc để khôi phục trong `__exit__`, sau đó bật chế độ `cbreak` (đọc từng phím không cần Enter).
            self.old = termios.tcgetattr(self.fd)
            tty.setcbreak(self.fd)
            self.mode = "posix"
        return self

    def get(self):
        """Trả về 1 ký tự phím vừa bấm nếu có trong bộ đệm, hoặc `None` nếu người dùng chưa bấm gì."""
        if self.mode == "nt":
            if self.ms.kbhit():
                return self.ms.getch().decode("utf-8", errors="ignore")
        elif self.mode == "posix":
            if self.select.select([sys.stdin], [], [], 0)[0]:
                return sys.stdin.read(1)
        return None

    def __exit__(self, *exc):
        """Khôi phục cấu hình terminal ban đầu trên POSIX khi thoát khối `with`."""
        if self.mode == "posix":
            self.termios.tcsetattr(self.fd, self.termios.TCSADRAIN, self.old)


class Watch:
    """
    Đại diện cho một chiếc đồng hồ thông minh ảo: giữ trạng thái pin, đồng hồ mô phỏng `sim_now`,
    đếm số mẫu thành công/lỗi và thực hiện phát từng mẫu hoặc đoạn mất kết nối BLE.
    """

    def __init__(self, args, battery: int, exercise_flag: str, tag: str = ""):
        """Khởi tạo đồng hồ ảo với tham số CLI, mức pin đầu, cờ vận động và nhãn phân biệt (ví dụ `'A'`/`'B'`)."""
        self.a = args
        self.tag = f"[{tag}] " if tag else ""
        self.battery = battery
        self.exercise_flag = exercise_flag
        self.sim_now = datetime.now(timezone.utc)
        self.sent = 0
        self.failed = 0

    def emit(self, mode: str, step: int):
        """
        Sinh 1 mẫu sinh hiệu theo `mode` và `step`, áp dụng profile phần cứng, gửi lên Backend
        (hoặc chỉ in nếu bật `--dry-run`), tăng đồng hồ `sim_now` và in dòng log tóm tắt ra màn hình.
        """
        s = apply_profile(generate(step, mode, self.battery), self.a.profile, self.exercise_flag)
        self.battery = s["battery"]
        payload = build_payload(self.a.device, s, self.sim_now, self.a.send_ts, self.a.nulls)
        if self.a.dry_run:
            ok, status, detail = True, 0, ""
            # Kiểm tra chế độ dry-run kèm cờ verbose để in payload JSON ra màn hình thay vì gửi HTTP đến API vitals.
            if self.a.verbose:
                print("   payload:", json.dumps(payload, ensure_ascii=False))
        else:
            ok, status, detail = post_json(f"{self.a.host.rstrip('/')}/api/v1/vitals", payload, self.a.token)
        self.sent += 1
        self.failed += 0 if ok else 1
        # Tiến đồng hồ mô phỏng lên đúng `interval` giây cho mẫu tiếp theo.
        self.sim_now += timedelta(seconds=self.a.interval)

        # Định dạng gọn các chỉ số tùy chọn (nhiệt độ, huyết áp) thành `--` nếu hồ sơ phần cứng không có.
        f = lambda v, fmt: "--" if v is None else fmt.format(v)
        bat = "HẾT PIN" if s["battery"] <= 0 else (f"PIN YẾU {s['battery']}%" if s["battery"] <= 20 else f"pin {s['battery']}%")
        ex = {True: "ex=Y", False: "ex=N", None: "ex=?"}[s["exercising"]]
        err = "" if ok else f"  LỖI {status} {detail}"
        print(f"[{time.strftime('%H:%M:%S')}] {self.tag}{'OK ' if ok else 'ERR'} "
              f"HR {s['hr']:3d} | SpO2 {s['spo2']:2d}% | "
              f"T {f(s['temp'], '{:.1f}')} | HA {f(s['bp_sys'], '{}')}/{f(s['bp_dia'], '{}')} | "
              f"acc {s['motion']:.2f}g | {ex} | {bat} | {s['activity']}"
              f"{' | NGÃ' if s['fall'] else ''}{'' if s['is_worn'] else ' | THÁO'}{err}")

    def silence(self, seconds: float):
        """Mô phỏng mất kết nối Bluetooth (BLE) trong `seconds` giây: không gửi mẫu, chỉ tua đồng hồ và ngủ theo `--speed`."""
        print(f"[{time.strftime('%H:%M:%S')}] --- MẤT KẾT NỐI BLE {seconds:.0f}s (không gửi mẫu) ---")
        self.sim_now += timedelta(seconds=seconds)
        time.sleep(seconds / self.a.speed)

    def segment(self, seconds: float, mode: str, opts: dict = None):
        """
        Phát một phân đoạn kịch bản kéo dài `seconds` giây ở chế độ `mode`.
        Hỗ trợ tùy chọn `opts`:
            - `age_min`: lùi thời điểm đo về quá khứ `age_min` phút (giả lập đồng bộ lô dữ liệu cũ `stale_batch`).
            - `burst`: đẩy nhanh hàng loạt cách nhau 20ms thay vì chờ theo chu kỳ `interval`.
        """
        opts = opts or {}
        if mode == "silence":
            self.silence(seconds)
            return
        # Tính số lượng mẫu cần phát dựa trên thời lượng đoạn chia cho chu kỳ gửi `interval`.
        n = max(1, round(seconds / self.a.interval))
        saved = self.sim_now
        if opts.get("age_min"):                      # mẫu cũ: giờ đo lùi về quá khứ
            self.sim_now = saved - timedelta(minutes=opts["age_min"])
        for step in range(1, n + 1):
            self.emit(mode, step)
            time.sleep(0.02 if opts.get("burst") else self.a.interval / self.a.speed)
        # Khôi phục mốc thời gian mô phỏng hiện tại sau khi phát xong lô dữ liệu quá khứ.
        if opts.get("age_min"):
            self.sim_now = saved


# ----------------------------------------------------------------------------
# 5. CHẠY KỊCH BẢN / CHẾ ĐỘ TƯƠNG TÁC
# ----------------------------------------------------------------------------

def _timeline_total(tl):
    """Tính tổng thời gian mô phỏng (tính bằng giây) của một timeline, bỏ qua các đoạn `burst` đồng bộ quá khứ."""
    return sum(seg[0] for seg in tl if not (len(seg) > 2 and seg[2].get("burst")))


def _play(watch, timeline):
    """Phát lần lượt từng phân đoạn `(seconds, mode[, opts])` trong `timeline` trên đối tượng `watch`."""
    for seg in timeline:
        sec, mode = seg[0], seg[1]
        opts = seg[2] if len(seg) > 2 else {}
        print(f"--- {watch.tag}đoạn: {mode} {sec}s{' ' + str(opts) if opts else ''} ---")
        watch.segment(sec, mode, opts)


def fetch_devices(url: str, token: str) -> dict:
    """Ánh xạ `serial (device_id) -> UUID (id)` bằng cách truy vấn API danh sách thiết bị của Backend."""
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    with request.urlopen(request.Request(url, headers=headers), timeout=10) as r:
        body = json.loads(r.read().decode("utf-8"))
    if isinstance(body, list):
        items = body
    else:
        items = next((body[k] for k in ("items", "data", "devices", "results")
                      if isinstance(body.get(k), list)), [])
    return {str(d["device_id"]): str(d["id"]) for d in items if d.get("device_id") and d.get("id")}


def evaluate_multi(spec, incidents, dev_a, dev_b, ua, ub):
    """
    Đánh giá kịch bản cô lập 2 thiết bị (`two_devices_isolated`):
    kiểm tra A và B có UUID tách biệt trong hệ thống, A có cảnh báo kỳ vọng còn B hoàn toàn không bị ảnh hưởng.
    """
    res = [
        (ua is not None, f"thiết bị A '{dev_a}' có bản ghi riêng trong hệ thống"),
        (ub is not None, f"thiết bị B '{dev_b}' có bản ghi riêng trong hệ thống"),
        (ua is not None and ub is not None and ua != ub, "A và B là hai thiết bị khác nhau (không bị gộp)"),
    ]
    inc_a = [i for i in incidents if ua and str(i.get("device_id")) == ua]
    inc_b = [i for i in incidents if ub and str(i.get("device_id")) == ub]
    types_a = sorted({str(i.get("alert_type")) for i in inc_a})
    res.append((any(t in types_a for t in spec["expect_any_a"]),
                f"A phải có một trong {spec['expect_any_a']} (thấy {types_a})"))
    res.append((len(inc_b) == 0, f"B không được có cảnh báo (thấy {len(inc_b)})"))
    return res


def run_scenario(args, name: str) -> bool:
    """
    Bọc quanh `_run_scenario`: nếu kịch bản yêu cầu `needs_ts` (ví dụ `stale_batch`) sẽ tạm bật `--send-ts`,
    sau khi chạy xong luôn khôi phục cờ `args.send_ts` ban đầu trong khối `finally`.
    """
    spec = SCENARIOS[name]
    restore_ts = args.send_ts
    if spec.get("needs_ts") and not args.send_ts:
        print("Kịch bản này cần giờ mẫu: tự bật --send-ts (backend phải nhận trường 'time').")
        args.send_ts = True
    # Chạy kịch bản kiểm thử đồng hồ ảo và dùng khối finally khôi phục cờ send_ts về giá trị ban đầu.
    try:
        return _run_scenario(args, name, spec)
    finally:
        args.send_ts = restore_ts


def _run_scenario(args, name: str, spec: dict) -> bool:
    """
    Thực thi chi tiết một kịch bản kiểm thử (đơn hoặc đa thiết bị song song bằng `threading.Thread`),
    chờ Backend xử lý hết hàng đợi (`settle_sec`), truy vấn `/api/v1/incidents` và chấm PASS/FAIL.
    """
    multi = bool(spec.get("multi"))
    total = _timeline_total(spec["timeline"])
    print("=" * 78)
    print(f"KỊCH BẢN: {name}\n  {spec['desc']}\n  Thời lượng mô phỏng ~{total / 60:.1f} phút, tốc độ x{args.speed:g}")
    print("=" * 78)
    flag = spec.get("exercise_flag", args.exercise_flag)
    # Lùi mốc `start` 2 giây để tránh lệch đồng hồ nhỏ giữa máy chạy script và server Backend khi lọc `created_at`.
    start = datetime.now(timezone.utc) - timedelta(seconds=2)

    if multi:
        # Kịch bản đa thiết bị: tạo bản sao args cho đồng hồ B và chạy 2 luồng phát đồng thời.
        args_b = argparse.Namespace(**vars(args))
        args_b.device = args.device_b
        watches = [Watch(args, 85, flag, "A"), Watch(args_b, 85, flag, "B")]
        threads = [threading.Thread(target=_play, args=(watches[0], spec["timeline"])),
                   threading.Thread(target=_play, args=(watches[1], spec["timeline_b"]))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    else:
        watches = [Watch(args, spec.get("battery", 85), flag)]
        _play(watches[0], spec["timeline"])

    sent = sum(w.sent for w in watches)
    failed = sum(w.failed for w in watches)
    # Ưu tiên `settle_override` nếu kịch bản cần chờ bộ đếm leo thang (vd: 65s cho timeout 45s của escalation).
    settle_sec = spec.get("settle_override", args.settle)
    print(f"\nĐã gửi {sent} mẫu ({failed} lỗi). Chờ backend xử lý {settle_sec:g}s...")
    time.sleep(settle_sec if not args.dry_run else 0)
    if args.dry_run:
        print("(dry-run: bỏ qua kiểm tra incident)")
        return True
    host = args.host.rstrip("/")
    inc_url = args.incidents_url or (f"{host}/api/v1/incidents" if multi else f"{host}/api/v1/incidents?device_id={args.device}")
    # Gọi API lấy danh sách sự cố tạo ra sau khi chạy kịch bản, in hướng dẫn kiểm tra URL hoặc token nếu lỗi.
    try:
        incidents = fetch_incidents(inc_url, args.token, start)
    except Exception as e:
        print(f"KHÔNG ĐỌC ĐƯỢC incident ({e}). Kiểm tra --incidents-url / --token.")
        return False

    print(f"Incident tạo ra trong lúc chạy: {len(incidents)}")
    for i in incidents:
        print(f"   - {i.get('alert_type')}  [{i.get('alert_level', '')}]  thiết bị {str(i.get('device_id', ''))[:8]}  "
              f"{str(i.get('message', ''))[:70]}")

    # Phân nhánh đánh giá kết quả kiểm thử riêng cho kịch bản đa thiết bị thay vì luồng đơn thiết bị thông thường.
    if multi:
        # Gọi API lấy bản đồ thông tin hai thiết bị để đối chiếu tách biệt cảnh báo, dùng dict rỗng nếu gọi API lỗi.
        try:
            dmap = fetch_devices(args.devices_url or f"{host}/api/v1/devices", args.token)
        except Exception as e:
            print(f"KHÔNG ĐỌC ĐƯỢC danh sách thiết bị ({e}). Dùng --devices-url / --token.")
            dmap = {}
        results = evaluate_multi(spec, incidents, args.device, args.device_b,
                                 dmap.get(args.device), dmap.get(args.device_b))
    else:
        results = evaluate(spec, incidents)
    for ok, text in results:
        print(f"  {'PASS' if ok else 'FAIL'}  {text}")
    verdict = all(ok for ok, _ in results) and failed == 0
    print(f"=> {'PASS' if verdict else 'FAIL'}: {name}\n")
    return verdict


# Ánh xạ phím tắt bàn phím (chữ thường) sang tên chế độ mô phỏng trong chế độ tương tác.
KEY_MODE_MAP = {
    "1": "normal", "2": "exercise", "3": "off_wrist", "4": "tachy", "5": "tachy_critical",
    "6": "brady", "7": "hypoxia", "8": "exertion_hypoxia", "9": "fever", "0": "critical_triad",
    "b": "brady_hypoxia", "f": "fall", "d": "drain", "n": "motion_noise",
}


def print_menu(args):
    """In bảng hướng dẫn các phím tắt điều khiển chế độ đồng hồ ảo ra terminal."""
    print("-" * 78)
    print(f"Hồ sơ: {args.profile} | cờ vận động: {args.exercise_flag} | gửi ts: {args.send_ts}")
    print("[1] Bình thường  [2] Thể dục  [3] Tháo vòng  [4] Tim cao lúc nghỉ  [5] Tim vọt")
    print("[6] Tim chậm  [7] Tụt SpO2  [8] Quá tải gắng sức  [9] Sốt  [0] Tam chứng")
    print("[F] Té ngã (1 lần)  [D] Xả pin  [N] Nhiễu vung tay  [G] Bật/tắt mất BLE")
    print("[M] Menu  [Q] Thoát")
    print("-" * 78)


def run_interactive(args):
    """
    Chạy vòng lặp phát dữ liệu tương tác vô hạn (hoặc đủ `--count` mẫu):
    mỗi chu kỳ `interval / speed` sẽ phát 1 mẫu (trừ khi bật cờ mất BLE `gap`),
    đồng thời quét phím bấm mỗi 50ms để đổi chế độ hoặc kích hoạt té ngã tức thì.
    """
    battery = args.battery if args.battery is not None else (21 if args.mode == "drain" else 85)
    watch = Watch(args, battery, args.exercise_flag)
    mode, step, gap = args.mode, 0, False
    print("=" * 78)
    print(f"ĐỒNG HỒ ẢO SECA | {args.host} | thiết bị {args.device} | mỗi {args.interval}s | chế độ {mode}")
    print("=" * 78)
    print_menu(args)
    with KeyReader() as keys:
        if keys.mode is None:
            print("(Không có TTY: không dùng được phím tắt, chạy cố định chế độ ban đầu.)")
        # Bắt tín hiệu ngắt bàn phím trong vòng lặp phát mẫu để dừng đồng hồ ảo an toàn mà không văng lỗi.
        try:
            while True:
                step += 1
                if gap:
                    # Đang ở trạng thái giả lập mất Bluetooth: không gọi `watch.emit`, chỉ tua đồng hồ.
                    print(f"[{time.strftime('%H:%M:%S')}] --- đang MẤT KẾT NỐI BLE (bấm G để nối lại) ---")
                    watch.sim_now += timedelta(seconds=args.interval)
                else:
                    watch.emit(mode, step)
                    # Mặc định cú ngã chỉ phát đúng 1 mẫu `fall_detected=True` rồi tự chuyển sang nằm yên sau ngã.
                    if mode == "fall" and not args.fall_repeat:
                        mode, step = "lying", 0          # ngã chỉ là một sự kiện
                if args.count and step >= args.count:
                    break
                # Vòng chờ chia nhỏ 50ms/lần để phản hồi phím bấm ngay lập tức mà không chờ hết chu kỳ `interval`.
                end = time.time() + args.interval / args.speed
                while time.time() < end:
                    ch = keys.get()
                    # Kiểm tra có ký tự phím vừa bấm để xử lý lệnh thoát, bật tắt mất kết nối BLE hoặc đổi chế độ.
                    if ch:
                        k = ch.lower()
                        # Kiểm tra phím Q, Ctrl+C hoặc Esc để kích hoạt KeyboardInterrupt thoát vòng lặp mô phỏng đồng hồ ảo ngay lập tức.
                        if k in ("q", "\x03", "\x1b"):
                            raise KeyboardInterrupt
                        if k == "g":
                            gap = not gap
                            print(f"\n>>> {'MẤT' if gap else 'NỐI LẠI'} kết nối BLE\n")
                        elif k in KEY_MODE_MAP and KEY_MODE_MAP[k] != mode:
                            mode, step = KEY_MODE_MAP[k], 0
                            # Nếu chuyển sang chế độ xả pin thì đặt pin về 21% để thấy ngưỡng cảnh báo ngay; nếu cạn pin thì nạp lại 85%.
                            if mode == "drain":
                                watch.battery = 21
                            elif watch.battery <= 0:
                                watch.battery = 85
                            print(f"\n>>> ĐỔI CHẾ ĐỘ: {mode}\n")
                            break
                        elif k in ("m", "h", "?"):
                            print_menu(args)
                    time.sleep(0.05)
        except KeyboardInterrupt:
            print("\nĐã dừng đồng hồ ảo.")


def main():
    """
    Điểm vào CLI của công cụ Đồng hồ thông minh ảo:
    phân tích tham số dòng lệnh, kiểm tra tính hợp lệ (`--speed` đi kèm `--send-ts` hoặc `--dry-run`),
    và điều phối sang `--list`, `--scenario` hoặc chế độ tương tác `run_interactive()`.
    """
    ap = argparse.ArgumentParser(description="SECA Virtual Smartwatch v2")
    ap.add_argument("--host", default="http://127.0.0.1:8000")
    ap.add_argument("--device", default="BLE_BAND_001")
    ap.add_argument("--device-b", default="BLE_BAND_002", help="Thiết bị thứ hai (kịch bản two_devices_isolated)")
    ap.add_argument("--devices-url", default="", help="Mặc định {host}/api/v1/devices")
    ap.add_argument("--interval", type=float, default=2.5, help="Chu kỳ gửi mẫu (giây)")
    ap.add_argument("--mode", choices=MODES, default="normal")
    ap.add_argument("--battery", type=int, default=None)
    ap.add_argument("--count", type=int, default=0, help="Số mẫu tối đa ở chế độ tương tác (0 = vô hạn)")
    ap.add_argument("--profile", choices=["my_watch", "full"], default="full",
                    help="my_watch = HR+SpO2+gia tốc; full = thêm nhiệt độ và huyết áp")
    ap.add_argument("--exercise-flag", choices=["unknown", "known"], default="unknown",
                    help="unknown: không gửi is_exercising; known: gửi true/false")
    ap.add_argument("--nulls", action="store_true", help="Gửi null tường minh thay vì bỏ khóa")
    ap.add_argument("--fall-repeat", action="store_true", help="Giữ fall_detected=True liên tục (kiểu bản cũ)")
    ap.add_argument("--seed", type=int, default=None, help="Cố định số ngẫu nhiên để tái hiện lỗi")
    ap.add_argument("--send-ts", action="store_true", help="Gửi trường time (giờ mẫu mô phỏng)")
    ap.add_argument("--speed", type=float, default=1.0, help="Tăng tốc mô phỏng (cần --send-ts hoặc --dry-run)")
    ap.add_argument("--dry-run", action="store_true", help="Không gửi HTTP, chỉ in")
    ap.add_argument("--verbose", action="store_true", help="In payload (dry-run)")
    ap.add_argument("--token", default=os.environ.get("SECA_TOKEN", ""), help="JWT nếu API yêu cầu")
    ap.add_argument("--scenario", help="Tên kịch bản, hoặc 'all'")
    ap.add_argument("--list", action="store_true", help="Liệt kê kịch bản")
    ap.add_argument("--incidents-url", default="")
    ap.add_argument("--settle", type=float, default=5.0, help="Chờ trước khi đọc incident (giây)")
    ap.add_argument("--pause", type=float, default=0.0, help="Nghỉ giữa các kịch bản khi chạy 'all'")
    args = ap.parse_args()

    # Cố định seed ngẫu nhiên nếu cần tái lập chính xác cùng một chuỗi dữ liệu kiểm thử.
    if args.seed is not None:
        random.seed(args.seed)
    # Ràng buộc an toàn: tua tốc độ mà không gửi timestamp mẫu sẽ làm lệch cửa sổ thời gian thực trên server.
    if args.speed != 1.0 and not (args.send_ts or args.dry_run):
        ap.error("--speed khác 1 cần --send-ts (backend dùng giờ mẫu) hoặc --dry-run")

    # Nhánh 1: Chỉ liệt kê danh sách các kịch bản có sẵn và thoát.
    if args.list:
        for n, sp in SCENARIOS.items():
            print(f"{n:22s} {sp['desc']}")
        return

    # Nhánh 2: Chạy một kịch bản cụ thể hoặc toàn bộ kịch bản (`all`), trả mã thoát 0 nếu tất cả PASS.
    if args.scenario:
        names = list(SCENARIOS) if args.scenario == "all" else [args.scenario]
        for n in names:
            if n not in SCENARIOS:
                ap.error(f"Kịch bản không tồn tại: {n}. Dùng --list.")
        if len(names) > 1:
            print("Lưu ý: chống trùng cảnh báo (5-15 phút) có thể làm kịch bản sau bị nhiễu bởi kịch bản trước. "
                  "Hãy ACK/xóa incident giữa các kịch bản (dùng --pause).")
        results = {}
        for i, n in enumerate(names):
            results[n] = run_scenario(args, n)
            if args.pause and i < len(names) - 1:
                time.sleep(args.pause)
        print("TỔNG KẾT:")
        for n, ok in results.items():
            print(f"  {'PASS' if ok else 'FAIL'}  {n}")
        sys.exit(0 if all(results.values()) else 1)

    # Nhánh 3 (mặc định): Chạy chế độ tương tác qua bàn phím.
    run_interactive(args)


if __name__ == "__main__":
    main()
