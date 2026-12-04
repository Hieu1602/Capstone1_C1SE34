"""Phân biệt cúi gập người (chân thẳng đứng) với nằm ngã trên sàn."""
from collections import deque
import unittest

from src.ai.vision.kinematics import FrameKeypointSnapshot, KinematicFallEngine, PostureState


def snapshot(t, hip_y, ankle_dx, ankle_dy, bbox):
    kps = [(0.0, 0.0, 0.0)] * 17
    hip_x = 100.0
    for hip_i, ankle_i in ((11, 15), (12, 16)):
        kps[hip_i] = (hip_x, hip_y, 0.9)
        kps[ankle_i] = (hip_x + ankle_dx, hip_y + ankle_dy, 0.9)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    return FrameKeypointSnapshot(t, kps, bbox, hip_y, spine_angle_deg=80.0, aspect_ratio=w / h)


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


class FallKinematicsTests(unittest.TestCase):
    def test_quick_bend_with_upright_legs_is_not_a_fall(self):
        # Đứng rồi cúi gập nhanh: hông tụt nhẹ, thân ngang, chân vẫn thẳng đứng, giữ 3s.
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 300.0, 5, 150, (0, 250, 300, 450)) for i in range(30)]
        self.assertFalse(run(frames))

    def test_lying_on_floor_is_a_fall_after_confirmation(self):
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 360.0, 160, 10, (20, 320, 300, 400)) for i in range(30)]
        self.assertTrue(run(frames))

    def test_brief_low_posture_under_confirmation_time_is_not_a_fall(self):
        frames = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        frames += [snapshot(0.5 + i * 0.1, 360.0, 160, 10, (20, 320, 300, 400)) for i in range(8)]
        frames += [snapshot(1.3 + i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(10)]
        self.assertFalse(run(frames))

    def test_moving_on_floor_waits_before_alert(self):
        # Ngã xuống nhưng vẫn cử động (chân dịch 20px mỗi frame): chưa báo trong 3s, báo khi quá 5s
        def lying_moving(n, t0):
            return [snapshot(t0 + i * 0.1, 360.0, 160 - 20 * (i % 2), 10, (20, 320, 300, 400)) for i in range(n)]

        standing = [snapshot(i * 0.1, 200.0, 0, 160, (50, 40, 150, 360)) for i in range(5)]
        self.assertFalse(run(standing + lying_moving(30, 0.5)))
        self.assertTrue(run(standing + lying_moving(60, 0.5)))


if __name__ == "__main__":
    unittest.main()
