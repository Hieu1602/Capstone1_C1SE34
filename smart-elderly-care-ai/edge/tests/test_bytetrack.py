"""ByteTrack trong PersonTracker: giữ ID qua detection điểm thấp và khi di chuyển."""
import unittest

from src.ai.vision.tracker import PersonTracker

KPS = [(0.0, 0.0, 0.0)] * 17


def box(x, y=100.0, w=80.0, h=200.0):
    return (x, y, x + w, y + h)


class ByteTrackTest(unittest.TestCase):
    def setUp(self):
        self.tracker = PersonTracker(high_score_threshold=0.6)
        self.tracker.face_manager.identify_face = lambda crop: (None, None, 0.0)

    def step(self, boxes, scores, t):
        tracks = self.tracker.update(boxes, [KPS] * len(boxes), now=t, scores=scores)
        return {tr.track_id: tr.bbox for tr in tracks}

    def test_low_score_detection_keeps_track_alive(self):
        first = self.step([box(100)], [0.9], 0.0)
        (tid,) = first
        # Bị che khuất: điểm tụt xuống 0.3 nhưng vẫn khớp vào track cũ (vòng 2)
        self.assertEqual(set(self.step([box(105)], [0.3], 0.04)), {tid})
        # Detection điểm thấp không khớp track nào thì không tạo track mới
        self.assertEqual(set(self.step([box(105), box(500)], [0.9, 0.3], 0.08)), {tid})

    def test_kalman_keeps_ids_for_moving_people(self):
        ids = None
        for i in range(15):
            t = i * 0.04
            a, b = box(50 + 20 * i), box(600 - 20 * i, y=300)
            got = self.step([a, b], [0.9, 0.9], t)
            by_x = sorted(got, key=lambda k: got[k][1])
            if ids is None:
                ids = by_x
            self.assertEqual(by_x, ids)
            self.assertEqual(len(got), 2)

    def test_scores_default_to_high(self):
        self.assertEqual(len(self.step([box(100)], None, 0.0)), 1)


if __name__ == "__main__":
    unittest.main()
