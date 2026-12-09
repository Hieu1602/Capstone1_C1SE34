"""
TỔNG QUAN FILE:
Bộ unit test cho bộ theo dõi đa đối tượng ByteTrack (`PersonTracker`).
Kiểm chứng việc giữ ID khi điểm tin cậy tạm tụt (che khuất) và khi nhiều người di chuyển giao nhau bằng bộ lọc Kalman.

ByteTrack trong PersonTracker: giữ ID qua detection điểm thấp và khi di chuyển.
"""
import unittest

from src.ai.vision.tracker import PersonTracker

KPS = [(0.0, 0.0, 0.0)] * 17


# Hàm trợ giúp tạo tọa độ bounding box dạng x1, y1, x2, y2.
def box(x, y=100.0, w=80.0, h=200.0):
    return (x, y, x + w, y + h)


# Bộ unit test kiểm tra thuật toán theo dõi người đa đối tượng ByteTrack.
class ByteTrackTest(unittest.TestCase):
    # Khởi tạo PersonTracker và giả lập hàm nhận diện khuôn mặt cho mỗi test.
    def setUp(self):
        self.tracker = PersonTracker(high_score_threshold=0.6)
        setattr(self.tracker.face_manager, "identify_face", lambda crop: (None, None, 0.0))

    # Chạy một bước cập nhật tracker và trả về từ điển track ID và bbox.
    def step(self, boxes, scores, t):
        tracks = self.tracker.update(boxes, [KPS] * len(boxes), now=t, scores=scores)
        return {tr.track_id: tr.bbox for tr in tracks}

    # Kiểm tra detection điểm tin cậy thấp vẫn duy trì track cũ khi bị che.
    def test_low_score_detection_keeps_track_alive(self):
        first = self.step([box(100)], [0.9], 0.0)
        (tid,) = first
        # Bị che khuất: điểm tụt xuống 0.3 nhưng vẫn khớp vào track cũ (vòng 2)
        self.assertEqual(set(self.step([box(105)], [0.3], 0.04)), {tid})
        # Detection điểm thấp không khớp track nào thì không tạo track mới
        self.assertEqual(set(self.step([box(105), box(500)], [0.9, 0.3], 0.08)), {tid})

    # Kiểm tra bộ lọc Kalman giữ ổn định ID theo tọa độ X khi người di chuyển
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

    # Kiểm tra điểm tin cậy mặc định ở mức cao khi không truyền danh sách điểm số
    def test_scores_default_to_high(self):
        self.assertEqual(len(self.step([box(100)], None, 0.0)), 1)


if __name__ == "__main__":
    unittest.main()
