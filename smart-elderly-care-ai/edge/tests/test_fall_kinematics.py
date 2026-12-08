"""
TỔNG QUAN FILE:
Bộ kiểm thử đơn vị cho động cơ luật động học phát hiện té ngã (`KinematicFallEngine`).
Phân biệt cúi gập người (chân thẳng đứng), nằm ngủ bình thường (không có pha rơi nhanh), nằm thấp thoáng qua với ngã thật hoặc ngã bị khuất một bên vai/hông.

Phân biệt cúi gập người (chân thẳng đứng) với nằm ngã trên sàn.
"""
from collections import deque
import unittest

from src.ai.vision.kinematics import FrameKeypointSnapshot, KinematicFallEngine, PostureState


# Hàm phụ tạo khung hình giả lập tọa độ khớp hông, cổ chân và hộp bao kiểm thử
def snapshot(t, hip_y, ankle_dx, ankle_dy, bbox):
    kps = [(0.0, 0.0, 0.0)] * 17
    hip_x = 100.0
    for hip_i, ankle_i in ((11, 15), (12, 16)):
        kps[hip_i] = (hip_x, hip_y, 0.9)
        kps[ankle_i] = (hip_x + ankle_dx, hip_y + ankle_dy, 0.9)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    return FrameKeypointSnapshot(t, kps, bbox, hip_y, spine_angle_deg=80.0, aspect_ratio=w / h)


# Chạy chuỗi khung hình qua bộ phân tích động học để kiểm tra có phát hiện ngã không
def run(frames):
    engine = KinematicFallEngine({"min_fallen_duration": 1.5, "drop_velocity_threshold": 0.55})
    engine.ml_classifier = None  # chỉ kiểm tra luật động học, không phụ thuộc model .pkl
    history, state, entered, fired = deque(maxlen=30), PostureState.STANDING, 0.0, False
    for snap in frames:
        history.append(snap)
        new_state, _, is_fall, _ = engine.analyze_track(history, state, entered)
        if new_state != state:
            state, entered = new_state, snap.timestamp
        fired = fired or is_fall
    return fired


# Lớp kiểm thử đơn vị cho các quy tắc động học phát hiện té ngã của người cao tuổi
class FallKinematicsTests(unittest.TestCase):
    # Kiểm tra cúi người nhanh với chân vẫn thẳng đứng không bị nhận nhầm là té ngã
    def test_quick_bend_with_upright_legs_is_not_a_fall(self):
        # Đứng rồi cúi gập nhanh: hông tụt nhẹ, thân ngang, chân vẫn thẳng đứng, giữ 3s.
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 300.0, 5, 150, (0, 250, 300, 450)) for i in range(30)]
        self.assertFalse(run(frames))

    # Kiểm tra tư thế nằm trên sàn quá thời gian xác nhận sẽ kích hoạt cảnh báo ngã
    def test_lying_on_floor_is_a_fall_after_confirmation(self):
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 360.0, 160, 10, (20, 320, 300, 400)) for i in range(30)]
        self.assertTrue(run(frames))

    # Kiểm tra tư thế thấp thoáng qua chưa đủ thời gian xác nhận sẽ không báo ngã
    def test_brief_low_posture_under_confirmation_time_is_not_a_fall(self):
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 360.0, 160, 10, (20, 320, 300, 400)) for i in range(8)]
        frames += [snapshot(1.3 + i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(10)]
        self.assertFalse(run(frames))

    # Kiểm tra người ngã nhưng vẫn cử động chân chỉ báo cảnh báo sau ngưỡng thời gian chờ
    def test_moving_on_floor_waits_before_alert(self):
        # Ngã xuống nhưng vẫn cử động chân (dịch chuyển 20px/frame): chưa báo trong 3s, báo khi quá 5s
        def lying_moving(n, t0):
            return [snapshot(t0 + i * 0.1, 360.0, 160 + 20 * i, 10, (20, 320, 300, 400)) for i in range(n)]

        standing = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        self.assertFalse(run(standing + lying_moving(30, 0.5)))
        self.assertTrue(run(standing + lying_moving(60, 0.5)))

    # Kiểm thử trạng thái nằm ngủ không có pha rơi nhanh dù mô hình ML báo xác suất cao vẫn không báo ngã giả.
    def test_lying_with_high_ml_prob_does_not_false_alarm(self):
        # Đang nằm ngủ (không có pha rơi nhanh) dù ML dự đoán xác suất ngã cao vẫn không báo ngã
        class AlwaysFallML:
            # Hàm giả lập bộ phân loại ML luôn trả xác suất ngã 95% để kiểm chứng bộ lọc động học chống báo giả.
            def predict_proba(self, _feats):
                return [[0.05, 0.95]]

        engine = KinematicFallEngine({"min_fallen_duration": 1.5, "drop_velocity_threshold": 0.55})
        engine.ml_classifier = AlwaysFallML()
        history, state, entered, fired = deque(maxlen=30), PostureState.LYING, 0.0, False
        for i in range(30):
            snap = snapshot(i * 0.1, 360.0, 160, 10, (20, 320, 300, 400))
            history.append(snap)
            new_state, _, is_fall, _ = engine.analyze_track(history, state, entered)
            if new_state != state:
                state, entered = new_state, snap.timestamp
            fired = fired or is_fall
        self.assertFalse(fired)

    # Kiểm thử trường hợp ngã nằm nghiêng bị khuất một bên vai hông vẫn giữ trạng thái nằm và xác nhận ngã đúng.
    def test_occluded_side_while_lying_flat_still_confirms_fall(self):
        # Khi ngã nằm nghiêng bị khuất 1 bên vai/hông, góc cột sống và aspect_ratio >= 1.8 vẫn giữ trạng thái nằm để xác nhận ngã
        kps = [(0.0, 0.0, 0.0)] * 17
        kps[5] = (50.0, 350.0, 0.9)   # vai trái thấy rõ
        kps[6] = (50.0, 350.0, 0.05)  # vai phải bị khuất
        kps[11] = (150.0, 355.0, 0.9) # hông trái thấy rõ
        kps[12] = (150.0, 355.0, 0.05)# hông phải bị khuất
        self.assertGreater(KinematicFallEngine.calculate_spine_angle(kps), 80.0)

        standing = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        occluded_floor = [
            FrameKeypointSnapshot(0.5 + i * 0.1, kps, (20, 320, 300, 400), 355.0, spine_angle_deg=0.0, aspect_ratio=3.5)
            for i in range(25)
        ]
        self.assertTrue(run(standing + occluded_floor))


if __name__ == "__main__":
    unittest.main()
