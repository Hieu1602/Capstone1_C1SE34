"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử toàn diện cho thuật toán tính Điểm Rủi ro Té ngã & Bất ổn Sinh hiệu (Piecewise Linear Interpolation, đồng bộ 1:1 với `DashboardPage.tsx`) và Máy trạng thái theo dõi sinh hiệu `VitalStateMachine` (cơ chế trễ chuyển trạng thái hysteresis).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử hàm quy chiếu `evaluate_vital_fall_risk_py` qua 12 kịch bản lâm sàng (13 hàm test) và các phương thức `classify_sample`, `process_sample` của `VitalStateMachine`; sử dụng bộ lớp Redis giả lập trong file (`FakeRedisLock`, `FakePipeline`, `FakeRedis`) và gán `sm._get_redis = fake_get_redis` để chạy hoàn toàn độc lập không cần Redis thật.
- Các nhóm test case:
  1. Test Suite 1 (`test_scenario_1_normal` .. `test_scenario_12_low_battery`): 12 kịch bản mô phỏng lâm sàng (bình thường, vận động, tháo vòng, tim nhanh, nhịp chậm + tụt HA, tụt SpO2, sốt, tam chứng nguy kịch, té ngã, pin yếu).
  2. Test Suite 2 (`test_state_machine_classify_sample`, `test_state_machine_transition_and_episode_close`): Phân loại mẫu đơn lẻ (`INVALID`, `NORMAL`, `ABNORMAL`, `EXEMPT_ACTIVITY`, `BORDERLINE`) và chu kỳ chuyển trạng thái `NORMAL -> SUSPECT -> EPISODE -> RECOVERY -> NORMAL` kèm lưu tập lịch sử episode vào Redis Sorted Set.
"""

import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, Optional

# Đảm bảo import được package app trong backend
backend_dir = Path(__file__).resolve().parent.parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

import pytest

from app.services.vitals.vital_state_machine import (
    VitalSample,
    VitalStateMachine,
    ENTER_MIN_SAMPLES,
    CONFIRM_SEC,
    EXIT_SEC,
    GAP_TOLERANCE_SEC,
    GAP_ABORT_SEC,
    WINDOW_SEC,
    COOLDOWN_SEC,
)


def evaluate_vital_fall_risk_py(v: Dict[str, Any]) -> int:
    """Tính Điểm Rủi ro Té ngã & Bất ổn Sinh hiệu (0..95) phiên bản Python, đồng bộ 1:1 với `evaluateVitalFallRisk` trên `DashboardPage.tsx`."""
    # 1. Nếu thiết bị không được đeo (is_worn=False) hoặc nhịp tim <= 0 thì trả về 0 điểm để tránh báo giả.
    hr = v.get("heart_rate") or 0
    if not v.get("is_worn", True) or hr <= 0:
        return 0

    # 2. Nếu cảm biến đã phát hiện té ngã vật lý -> trả ngay mức báo động đỏ tối đa 95 điểm.
    if v.get("fall_detected"):
        return 95

    # Tách riêng các chỉ số SpO2, huyết áp tâm thu, thân nhiệt (không gán giá trị mặc định để tránh che giấu lỗi cảm biến).
    raw_spo2 = v.get("spo2")
    spo2 = raw_spo2 if isinstance(raw_spo2, (int, float)) and raw_spo2 > 0 else None

    raw_bp = v.get("bp_systolic")
    bp = raw_bp if isinstance(raw_bp, (int, float)) and raw_bp > 0 else None

    raw_temp = v.get("skin_temp_max") or v.get("skin_temp")
    temp = raw_temp if isinstance(raw_temp, (int, float)) and raw_temp > 0 else None

    # Nhận diện trạng thái đang tập thể dục/vận động từ cờ boolean hoặc chuỗi hoạt động.
    act = str(v.get("activity_state") or v.get("activity") or "").lower()
    is_exercising = bool(
        v.get("is_exercising") is True
        or "tập" in act
        or "exercise" in act
        or "vận động thể dục" in act
    )

    # 3. CÁC TỔ HỢP ĐA YẾU TỐ NGUY HIỂM CAO
    # Kịch bản 10: Tam chứng nguy kịch (Sốt >= 38.5 + Tim >= 115 + SpO2 < 90) -> 90 điểm
    if temp is not None and temp >= 38.5 and hr >= 115 and spo2 is not None and spo2 < 90:
        return 90

    # Kịch bản 8: Quá tải tim phổi khi gắng sức (Tim >= 115 + SpO2 < 90) -> 85 điểm
    if hr >= 115 and spo2 is not None and spo2 < 90:
        return 85

    # Kịch bản 6: Nhịp chậm kèm tụt huyết áp (Tim <= 50 + HA < 90) -> 85 điểm
    if bp is not None and bp < 90 and hr <= 50:
        return 85

    # Nhịp tim chậm sâu đơn độc (<= 44 bpm) ngay cả khi không có đo huyết áp -> 80 điểm
    if hr <= 44:
        return 80

    # 4. TÍNH ĐIỂM CỘNG DỒN NỘI SUY TUYẾN TÍNH
    risk = 5.0  # Mức nền bình thường (Kịch bản 1)

    # A. Nhịp tim (HR): cộng điểm theo vùng nhịp nhanh (>=100, >=140) hoặc nhịp chậm (<=58), có giảm nhẹ khi tập thể dục an toàn.
    if hr >= 140:
        risk += 50.0
    elif hr >= 100:
        ratio = (hr - 100.0) / 40.0
        if is_exercising and spo2 is not None and spo2 >= 95:
            risk += 10.0 + ratio * 15.0
        else:
            risk += 20.0 + ratio * 30.0
    elif hr <= 58:
        ratio = max(0.0, min(1.0, (58.0 - hr) / 14.0))
        risk += 25.0 + ratio * 35.0

    # B. Oxy SpO2: tụt dưới 95% cộng tăng dần tối đa 35 điểm.
    if spo2 is not None and spo2 < 95:
        ratio = max(0.0, min(1.0, (95.0 - spo2) / 7.0))
        risk += ratio * 35.0

    # C. Tụt huyết áp tâm thu: dưới 90 mmHg cộng từ 15 đến 30 điểm.
    if bp is not None and bp < 90:
        ratio = max(0.0, min(1.0, (90.0 - bp) / 30.0))
        risk += 15.0 + ratio * 15.0

    # D. Thân nhiệt cao (Sốt): từ 38.0°C trở lên cộng từ 10 đến 25 điểm.
    if temp is not None and temp >= 38.0:
        ratio = max(0.0, min(1.0, (temp - 38.0) / 2.0))
        risk += 10.0 + ratio * 15.0

    # Giới hạn kết quả làm tròn trong khoảng [0, 95].
    return min(95, max(0, round(risk)))


# ==============================================================================
# TEST SUITE 1: KIỂM THỬ 12 KỊCH BẢN MÔ PHỎNG LÂM SÀNG
# ==============================================================================
def test_scenario_1_normal():
    """Kịch bản 1: Sinh hoạt bình thường (HR 74, SpO2 98, HA 120, nhiệt 36.5) -> Điểm nền 5 điểm."""
    # Chuẩn bị mẫu sinh hiệu ở trạng thái nghỉ hoàn toàn bình thường và khẳng định điểm rủi ro đúng bằng 5.
    v = {"heart_rate": 74, "spo2": 98, "bp_systolic": 120, "skin_temp": 36.5, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 5


def test_scenario_2_exercise():
    """Kịch bản 2: Vận động thể dục sinh lý (HR 120, SpO2 96, is_exercising=True) -> Tăng vừa phải (20-25 điểm), không báo động sai."""
    # Chuẩn bị mẫu khi đang vận động thể lực nhưng SpO2 tốt (96%) và khẳng định điểm chỉ ở mức nhẹ 20..25.
    v = {"heart_rate": 120, "spo2": 96, "bp_systolic": 135, "is_exercising": True, "is_worn": True}
    score = evaluate_vital_fall_risk_py(v)
    assert 20 <= score <= 25


def test_scenario_3_off_wrist():
    """Kịch bản 3: Tháo vòng tay / Cắm sạc (`is_worn=False`) -> Trả về 0 điểm (không báo ngưng tim giả)."""
    # Chuẩn bị dữ liệu khi người cao tuổi tháo thiết bị và khẳng định hệ thống trả về 0 điểm.
    v = {"heart_rate": 0, "spo2": 0, "is_worn": False}
    assert evaluate_vital_fall_risk_py(v) == 0


def test_scenario_4_resting_tachycardia():
    """Kịch bản 4: Ngồi yên (`is_exercising=False`) mà nhịp tim nhanh (126 bpm) -> Rủi ro trung bình cao (40-48 điểm)."""
    # Chuẩn bị mẫu tim nhanh lúc nghỉ và khẳng định điểm rơi vào khoảng cảnh báo 40..48.
    v = {"heart_rate": 126, "spo2": 98, "is_exercising": False, "is_worn": True}
    score = evaluate_vital_fall_risk_py(v)
    assert 40 <= score <= 48


def test_scenario_5_critical_tachycardia():
    """Kịch bản 5: Nhịp tim tăng vọt nguy hiểm (>= 140 bpm, cụ thể 146 bpm, SpO2 96) -> 55 điểm."""
    # Chuẩn bị mẫu tim rất nhanh khi nghỉ ngơi và khẳng định đạt 55 điểm (5 nền + 50 tim >=140).
    v = {"heart_rate": 146, "spo2": 96, "is_exercising": False, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 55


def test_scenario_6_bradycardia_with_hypotension():
    """Kịch bản 6A: Nhịp tim chậm sâu (44 bpm) kèm tụt huyết áp (84 mmHg) -> Tổ hợp nguy hiểm đạt 85 điểm."""
    # Chuẩn bị mẫu nhịp chậm kèm huyết áp < 90 mmHg và khẳng định chạm ngưỡng tổ hợp 85 điểm.
    v = {"heart_rate": 44, "bp_systolic": 84, "spo2": 93, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 85


def test_scenario_6_bradycardia_missing_bp():
    """Kịch bản 6B: Nhịp tim chậm sâu (44 bpm) khi thiếu dữ liệu huyết áp -> Độc lập đạt 80 điểm (không bị rớt về 65)."""
    # Chuẩn bị mẫu thiếu chỉ số huyết áp (None) nhưng tim <= 44 bpm và khẳng định vẫn đạt 80 điểm.
    v = {"heart_rate": 44, "bp_systolic": None, "spo2": 93, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 80


def test_scenario_7_hypoxia():
    """Kịch bản 7: Tụt Oxy SpO2 (86%) đơn lẻ lúc nghỉ (HR 92 bpm) -> 40 điểm."""
    # Chuẩn bị mẫu hạ oxy máu SpO2=86% trong khi nhịp tim còn bình thường và khẳng định điểm đạt 40.
    v = {"heart_rate": 92, "spo2": 86, "skin_temp": 36.5, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 40


def test_scenario_8_exertion_hypoxia():
    """Kịch bản 8: Quá tải tim phổi (Tim 124 bpm >= 115 kèm SpO2 87% < 90) -> Tổ hợp đạt 85 điểm."""
    # Chuẩn bị mẫu tim nhanh kèm tụt SpO2 nặng và khẳng định đạt 85 điểm.
    v = {"heart_rate": 124, "spo2": 87, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 85


def test_scenario_9_fever():
    """Kịch bản 9: Sốt cao 38.8°C kèm tim nhanh 110 bpm -> Khoảng 42-48 điểm."""
    # Chuẩn bị mẫu sốt cao qua skin_temp_max=38.8 kết hợp nhịp tim 110 và kiểm tra khoảng điểm 42..48.
    v = {"heart_rate": 110, "spo2": 95, "skin_temp_max": 38.8, "is_worn": True}
    score = evaluate_vital_fall_risk_py(v)
    assert 42 <= score <= 48


def test_scenario_10_critical_triad():
    """Kịch bản 10: Tam chứng nguy kịch (Sốt 39°C + Tim 128 + SpO2 85%) -> Đạt 90 điểm."""
    # Chuẩn bị mẫu hội tụ đủ 3 yếu tố nguy kịch và khẳng định điểm đạt 90.
    v = {"heart_rate": 128, "spo2": 85, "skin_temp_max": 39.0, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 90


def test_scenario_11_fall_detected():
    """Kịch bản 11: Sự cố té ngã vật lý (`fall_detected=True`) -> Báo động đỏ tối đa 95 điểm."""
    # Chuẩn bị mẫu có cờ fall_detected=True và khẳng định trả ngay 95 điểm.
    v = {"fall_detected": True, "heart_rate": 115, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 95


def test_scenario_12_low_battery():
    """Kịch bản 12: Pin yếu (`battery_level=15`) với sinh hiệu bình thường -> Điểm rủi ro giữ nguyên mức nền 5 (tách riêng kênh phần cứng)."""
    # Chuẩn bị mẫu pin yếu 15% nhưng chỉ số sinh hiệu ổn định và khẳng định điểm rủi ro vẫn là 5.
    v = {"heart_rate": 74, "spo2": 98, "battery_level": 15, "is_worn": True}
    assert evaluate_vital_fall_risk_py(v) == 5


# ==============================================================================
# TEST SUITE 2: KIỂM THỬ MÁY TRẠNG THÁI (STATE MACHINE) & HYSTERESIS
# ==============================================================================
def test_state_machine_classify_sample():
    """Kiểm thử phương thức `classify_sample` phân loại chính xác từng mẫu `VitalSample` theo SQI, ngưỡng nghỉ và trạng thái vận động."""
    sm = VitalStateMachine()

    # Mẫu nhiễu hoặc tháo vòng -> INVALID
    s_invalid = VitalSample(ts=100.0, hr=0, is_worn=False)
    assert sm.classify_sample(s_invalid, baseline_rest=70) == "INVALID"

    # Mẫu có chỉ số chất lượng tín hiệu (SQI) quá kém (0.3) -> INVALID
    s_low_sqi = VitalSample(ts=100.0, hr=120, sqi=0.3)
    assert sm.classify_sample(s_low_sqi, baseline_rest=70) == "INVALID"

    # Mẫu bình thường (HR 75 gần baseline 70, SQI 0.9) -> NORMAL
    s_normal = VitalSample(ts=100.0, hr=75, sqi=0.9)
    assert sm.classify_sample(s_normal, baseline_rest=70) == "NORMAL"

    # Mẫu bất thường vượt ngưỡng vào (>= 70 + 30 = 100) khi không tập thể dục -> ABNORMAL
    s_abn = VitalSample(ts=100.0, hr=115, sqi=0.9, is_exercising=False)
    assert sm.classify_sample(s_abn, baseline_rest=70) == "ABNORMAL"

    # Mẫu vận động sinh lý có SpO2 tốt -> EXEMPT_ACTIVITY (được miễn trừ ghi log cơn bất thường)
    s_exempt = VitalSample(ts=100.0, hr=115, spo2=97, sqi=0.9, is_exercising=True)
    assert sm.classify_sample(s_exempt, baseline_rest=70) == "EXEMPT_ACTIVITY"

    # Mẫu vùng đệm (Borderline: nằm giữa 85 và 100 bpm) -> BORDERLINE
    s_border = VitalSample(ts=100.0, hr=90, sqi=0.9)
    assert sm.classify_sample(s_border, baseline_rest=70) == "BORDERLINE"


class FakeRedisLock:
    """Lớp giả lập khóa phân tán bất đồng bộ (`async with redis.lock(...)`) của Redis cho kiểm thử."""

    async def __aenter__(self):
        """Vào ngữ cảnh `async with` và trả về chính đối tượng khóa giả lập."""
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        """Thoát ngữ cảnh `async with` của khóa giả lập mà không thực hiện thao tác dọn dẹp nào."""
        pass


class FakePipeline:
    """Lớp giả lập Redis pipeline giúp xếp hàng và thực thi tuần tự các lệnh Sorted Set (`zadd`, `zremrangebyscore`, `zcard`, `expire`)."""

    def __init__(self, storage):
        """Khởi tạo pipeline giả lập với tham chiếu tới từ điển `zsets` và danh sách lệnh chờ `ops`."""
        self.storage = storage
        self.ops = []

    def zadd(self, key, mapping):
        """Đưa lệnh `zadd` (thêm phần tử kèm score vào Sorted Set) vào hàng đợi của pipeline."""
        self.ops.append(("zadd", key, mapping))
        return self

    def zremrangebyscore(self, key, min_s, max_s):
        """Đưa lệnh `zremrangebyscore` (xóa phần tử theo khoảng score) vào hàng đợi của pipeline."""
        self.ops.append(("zremrangebyscore", key, min_s, max_s))
        return self

    def zcard(self, key):
        """Đưa lệnh `zcard` (đếm số phần tử hiện có trong Sorted Set) vào hàng đợi của pipeline."""
        self.ops.append(("zcard", key))
        return self

    def expire(self, key, ttl):
        """Đưa lệnh `expire` (đặt TTL cho khóa) vào hàng đợi của pipeline."""
        self.ops.append(("expire", key, ttl))
        return self

    async def execute(self):
        """Thực thi lần lượt toàn bộ lệnh đã xếp hàng trên kho `storage` trong bộ nhớ và trả về danh sách kết quả."""
        results = []
        # Duyệt từng thao tác và cập nhật/truy vấn từ điển storage tương ứng với ngữ nghĩa Redis thật.
        for op in self.ops:
            if op[0] == "zadd":
                key, mapping = op[1], op[2]
                if key not in self.storage:
                    self.storage[key] = {}
                self.storage[key].update(mapping)
                results.append(len(mapping))
            elif op[0] == "zremrangebyscore":
                key, min_s, max_s = op[1], op[2], op[3]
                if key in self.storage:
                    to_del = [k for k, score in self.storage[key].items() if min_s <= score <= max_s]
                    for k in to_del:
                        del self.storage[key][k]
                results.append(0)
            elif op[0] == "zcard":
                key = op[1]
                count = len(self.storage.get(key, {}))
                results.append(count)
            elif op[0] == "expire":
                results.append(True)
        return results


class FakeRedis:
    """Lớp giả lập máy khách Redis trong bộ nhớ, hỗ trợ Hash (`hgetall`, `hset`), Sorted Set qua `pipeline`, khóa phân tán và `set(nx=True)`."""

    def __init__(self):
        """Khởi tạo các từ điển lưu trữ riêng biệt cho `hashes`, `zsets` và `keys`."""
        self.hashes = {}
        self.zsets = {}
        self.keys = {}

    def lock(self, name, timeout=None, blocking_timeout=None):
        """Trả về đối tượng khóa phân tán giả lập `FakeRedisLock`."""
        return FakeRedisLock()

    async def hgetall(self, key):
        """Lấy toàn bộ cặp trường-giá trị của Hash theo `key` (trả về `{}` nếu chưa tồn tại)."""
        return self.hashes.get(key, {})

    async def hset(self, key, mapping=None):
        """Cập nhật nhiều trường trong `mapping` vào Hash theo `key` và trả về số trường đã ghi."""
        if key not in self.hashes:
            self.hashes[key] = {}
        if mapping:
            self.hashes[key].update(mapping)
        return len(mapping or {})

    async def expire(self, key, ttl):
        """Giả lập đặt thời gian hết hạn khóa và luôn trả về `True`."""
        return True

    def pipeline(self):
        """Tạo và trả về một thực thể `FakePipeline` thao tác trực tiếp trên `self.zsets`."""
        return FakePipeline(self.zsets)

    async def set(self, key, value, ex=None, nx=False):
        """Lưu khóa-giá trị vào `self.keys`; nếu `nx=True` và khóa đã tồn tại thì trả về `False`."""
        if nx and key in self.keys:
            return False
        self.keys[key] = value
        return True


@pytest.mark.anyio
async def test_state_machine_transition_and_episode_close():
    """Kiểm thử chu kỳ hoàn chỉnh của `VitalStateMachine`: `NORMAL -> SUSPECT -> EPISODE -> RECOVERY -> NORMAL` (đóng cơn và lưu Redis Sorted Set)."""
    sm = VitalStateMachine()
    fake_redis = FakeRedis()

    async def fake_get_redis():
        """Cung cấp đối tượng `FakeRedis` thay cho kết nối Redis thật cho state machine."""
        return fake_redis

    sm._get_redis = fake_get_redis

    elder_id = "ELDER_TEST_001"
    base_ts = 1000.0

    # 1. Mẫu bình thường đầu tiên -> Khởi tạo trạng thái ở NORMAL và chưa phát cảnh báo.
    res = await sm.process_sample(elder_id, VitalSample(ts=base_ts, hr=72, sqi=1.0))
    assert res is None
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "NORMAL"

    # 2. Hai mẫu bất thường (< ENTER_MIN_SAMPLES = 3) -> Chưa đủ số mẫu liên tiếp nên vẫn giữ ở NORMAL.
    await sm.process_sample(elder_id, VitalSample(ts=base_ts + 2.5, hr=115, sqi=1.0, is_exercising=False))
    await sm.process_sample(elder_id, VitalSample(ts=base_ts + 5.0, hr=116, sqi=1.0, is_exercising=False))
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "NORMAL"

    # 3. Mẫu bất thường thứ 3 -> Đạt đủ ENTER_MIN_SAMPLES, chuyển sang trạng thái nghi ngờ SUSPECT.
    await sm.process_sample(elder_id, VitalSample(ts=base_ts + 7.5, hr=118, sqi=1.0, is_exercising=False))
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "SUSPECT"

    # 4. Duy trì bất thường tiếp tục >= 20s (CONFIRM_SEC) -> Xác nhận chuyển sang EPISODE và ghi nhận đỉnh ep_peak="122".
    await sm.process_sample(elder_id, VitalSample(ts=base_ts + 28.0, hr=122, sqi=1.0, is_exercising=False))
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "EPISODE"
    assert state_h["ep_peak"] == "122"

    # 5. Nhịp tim hồi phục về bình thường (72 bpm) -> Chuyển sang pha RECOVERY.
    await sm.process_sample(elder_id, VitalSample(ts=base_ts + 32.0, hr=72, sqi=1.0))
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "RECOVERY"

    # 6. Duy trì hồi phục >= 60s (EXIT_SEC) -> Đóng cơn bất thường, đẩy 1 bản ghi vào Sorted Set và đưa trạng thái về NORMAL.
    alert = await sm.process_sample(elder_id, VitalSample(ts=base_ts + 95.0, hr=70, sqi=1.0))
    state_h = await fake_redis.hgetall(f"secai:state:{elder_id}")
    assert state_h["state"] == "NORMAL"
    assert len(fake_redis.zsets.get(f"secai:episodes:{elder_id}", {})) == 1
