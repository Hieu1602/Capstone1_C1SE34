"""
TỔNG QUAN FILE: kinematics.py (edge/src/ai/vision)
- Vai trò: Bộ phân tích động học tư thế theo chuỗi thời gian (`KinematicFallEngine`) phát hiện té ngã, bất động kéo dài (nguy cơ đột quỵ) và thống kê sinh hoạt hằng ngày (`ADLStatistics`).
- Ai gọi / Nơi sử dụng: `pose_detector.py` và `EdgeApp` trong luồng Vision Edge.
- Luồng dữ liệu: Nhận chuỗi `FrameKeypointSnapshot` từ 17 keypoint COCO -> tính góc nghiêng cột sống, vận tốc hạ hông, tỷ lệ W/H & mức dịch chuyển -> xuất `PostureState` (kèm fallback Random Forest ML nếu có).
"""

import logging
import math
from pathlib import Path
import time
from collections import deque
from dataclasses import dataclass, field
from enum import Enum
from typing import Dict, List, Optional, Tuple

import numpy as np

logger = logging.getLogger(__name__)


class PostureState(str, Enum):
    """Các trạng thái tư thế và mức độ té ngã/bất động của người cao tuổi được theo dõi."""
    STANDING = "STANDING"
    SITTING = "SITTING"
    LYING = "LYING"          # Nằm nghỉ ngơi / Ngủ bình thường (không có gia tốc ngã)
    DRINKING = "DRINKING"    # Uống nước / Cử động tay lên miệng
    FALLING = "FALLING"      # Đang rơi tự do
    FALLEN = "FALLEN"        # Đã ngã trên sàn
    IMMOBILE = "IMMOBILE"    # Bất động kéo dài sau ngã (nguy cơ đột quỵ)
    RECOVERING = "RECOVERING"# Hồi phục / Gượng dậy


@dataclass
class ADLStatistics:
    """
    Thống kê các hoạt động sinh hoạt hàng ngày (Activities of Daily Living - ADL).
    Phục vụ Nhật ký Sức khỏe (Daily Health Diary) trên Mobile App.
    """
    sitting_duration_sec: float = 0.0
    standing_duration_sec: float = 0.0
    lying_duration_sec: float = 0.0
    drinking_count: int = 0
    sedentary_warning: bool = False


@dataclass
class FrameKeypointSnapshot:
    """Ảnh chụp vị trí keypoint tại một mốc thời gian."""
    timestamp: float
    # 17 keypoints: list of (x, y, conf)
    keypoints: List[Tuple[float, float, float]]
    bbox: Tuple[float, float, float, float]  # (x1, y1, x2, y2)
    hip_center_y: float
    spine_angle_deg: float
    aspect_ratio: float


class KinematicFallEngine:
    """
    Phân tích động học chuỗi chuyển động cơ thể theo thời gian để phát hiện té ngã
    và trạng thái bất động kéo dài (nguy cơ đột quỵ/hôn mê).
    """

    def __init__(self, config: Optional[dict] = None):
        """Khởi tạo các ngưỡng vận tốc rơi, góc nghiêng, tỷ lệ khung và thời gian xác nhận ngã/bất động."""
        cfg = config or {}
        # Ngưỡng vận tốc rơi hông (tính theo số lần chiều cao cơ thể / giây)
        self.drop_velocity_threshold: float = cfg.get("drop_velocity_threshold", 1.2)
        # Góc cột sống nghiêng so với phương thẳng đứng để xem là nằm (> 60 độ)
        self.fallen_angle_threshold: float = cfg.get("fallen_angle_threshold", 60.0)
        # Tỷ lệ W/H bounding box khi nằm (> 1.1)
        self.aspect_ratio_threshold: float = cfg.get("aspect_ratio_threshold", 1.1)
        # Thời gian tối thiểu người đó phải nằm bất động ở tư thế thấp để xác nhận FALLEN (giây)
        self.min_fallen_duration: float = cfg.get("min_fallen_duration", 0.5)
        # Nằm thấp nhưng vẫn cử động (giãy giụa) quá lâu thì vẫn báo ngã để không bỏ sót (giây)
        self.max_fallen_wait_sec: float = cfg.get("max_fallen_wait_sec", 5.0)
        # Thời gian bất động kéo dài sau ngã để cảnh báo nguy cơ đột quỵ/bất tỉnh (giây)
        self.immobility_alert_sec: float = cfg.get("immobility_alert_sec", 15.0)
        # Ngưỡng dịch chuyển keypoint trung bình để xác định có cử động (pixel)
        self.motion_energy_threshold: float = cfg.get("motion_energy_threshold", 8.0)

        # Mô hình Machine Learning (Random Forest) nếu có
        self.classifier_model_path: Optional[str] = cfg.get(
            "classifier_model", "src/ai/vision/models/fall_classifier.pkl"
        )
        self.ml_classifier = None
        self._load_ml_model()

    def _load_ml_model(self) -> None:
        """Tìm tệp model phân loại té ngã ML (`fall_classifier.pkl`) và nạp qua `joblib` nếu tồn tại."""
        if not self.classifier_model_path:
            return
        p = Path(self.classifier_model_path)
        if not p.is_file():
            edge_root = Path(__file__).resolve().parents[2]
            edge_p = edge_root / self.classifier_model_path
            if edge_p.is_file():
                p = edge_p
            else:
                alt_p = Path(__file__).resolve().parent / "models" / Path(self.classifier_model_path).name
                if alt_p.is_file():
                    p = alt_p
        if p.is_file():
            # Bắt lỗi thiếu joblib hoặc file model ML hỏng để vẫn chạy phát hiện ngã bằng quy tắc động học.
            try:
                import joblib
                self.ml_classifier = joblib.load(p)
                logger.info("[KinematicFallEngine] Đã tải mô hình ML phân loại té ngã: %s", p)
            except Exception as e:
                logger.warning("[KinematicFallEngine] Không thể nạp mô hình ML: %s", e)

    @staticmethod
    def calculate_spine_angle(kps: List[Tuple[float, float, float]]) -> float:
        """
        Tính góc nghiêng của cột sống (đoạn nối giữa trung điểm 2 vai và trung điểm 2 hông)
        so với phương thẳng đứng.
        Góc: 0° là đứng thẳng, 90° là nằm ngang hoàn toàn trên sàn.
        """
        if len(kps) < 13:
            return 0.0

        # COCO Keypoints: 5=L_Shoulder, 6=R_Shoulder, 11=L_Hip, 12=R_Hip
        l_sh, r_sh = kps[5], kps[6]
        l_hip, r_hip = kps[11], kps[12]

        # Dùng các khớp vai/hông đủ tin cậy (tránh trả về 0° khi người nằm nghiêng làm khuất 1 bên)
        sh_pts = [p for p in (l_sh, r_sh) if p[2] >= 0.2]
        hip_pts = [p for p in (l_hip, r_hip) if p[2] >= 0.2]
        if not sh_pts or not hip_pts:
            return 0.0

        sh_x = sum(p[0] for p in sh_pts) / len(sh_pts)
        sh_y = sum(p[1] for p in sh_pts) / len(sh_pts)
        hip_x = sum(p[0] for p in hip_pts) / len(hip_pts)
        hip_y = sum(p[1] for p in hip_pts) / len(hip_pts)

        dx = abs(sh_x - hip_x)
        dy = abs(sh_y - hip_y)

        # Góc so với phương thẳng đứng
        angle_rad = math.atan2(dx, dy + 1e-6)
        return math.degrees(angle_rad)

    @staticmethod
    def get_hip_center(kps: List[Tuple[float, float, float]]) -> Tuple[float, float]:
        """Lấy tọa độ trung tâm hông."""
        if len(kps) >= 13 and kps[11][2] > 0.2 and kps[12][2] > 0.2:
            return (kps[11][0] + kps[12][0]) / 2.0, (kps[11][1] + kps[12][1]) / 2.0
        return 0.0, 0.0

    @staticmethod
    def legs_upright(kps: List[Tuple[float, float, float]]) -> bool:
        """Cả hai chân (hông -> cổ chân) gần thẳng đứng: đang cúi/ngồi xổm, chưa nằm trên sàn.
        Thiếu keypoint thì trả False để giữ nguyên hành vi cũ."""
        if len(kps) < 17:
            return False
        angles = [
            math.degrees(math.atan2(abs(ankle[0] - hip[0]), ankle[1] - hip[1]))
            for hip, ankle in ((kps[11], kps[15]), (kps[12], kps[16]))
            if hip[2] > 0.4 and ankle[2] > 0.4 and ankle[1] > hip[1]
        ]
        return len(angles) == 2 and max(angles) < 30.0

    @staticmethod
    def estimate_body_height(kps: List[Tuple[float, float, float]], bbox: Tuple[float, float, float, float]) -> float:
        """Ước tính chiều cao cơ thể theo keypoints hoặc bounding box."""
        h_bbox = bbox[3] - bbox[1]
        if len(kps) >= 17:
            # Khoảng cách từ vai đến hông + hông đến cổ chân
            sh_y = (kps[5][1] + kps[6][1]) / 2.0
            hip_y = (kps[11][1] + kps[12][1]) / 2.0
            ank_y = (kps[15][1] + kps[16][1]) / 2.0
            if ank_y > hip_y > sh_y:
                return max(h_bbox * 0.8, (ank_y - sh_y) * 1.2)
        return max(h_bbox, 50.0)

    @staticmethod
    def calculate_knee_angle(kps: List[Tuple[float, float, float]]) -> float:
        """
        Tính góc gập khớp gối (Hip - Knee - Ankle) bằng công thức vector.
        Đứng thẳng: ~160° - 180°
        Ngồi: ~70° - 120°
        """
        angles = []
        # Chân trái: Hip=11, Knee=13, Ankle=15
        if len(kps) > 15 and kps[11][2] > 0.25 and kps[13][2] > 0.25 and kps[15][2] > 0.25:
            v1 = (kps[11][0] - kps[13][0], kps[11][1] - kps[13][1])
            v2 = (kps[15][0] - kps[13][0], kps[15][1] - kps[13][1])
            dot = v1[0] * v2[0] + v1[1] * v2[1]
            mag1 = math.hypot(v1[0], v1[1])
            mag2 = math.hypot(v2[0], v2[1])
            if mag1 > 1e-4 and mag2 > 1e-4:
                cos_val = max(-1.0, min(1.0, dot / (mag1 * mag2)))
                angles.append(math.degrees(math.acos(cos_val)))

        # Chân phải: Hip=12, Knee=14, Ankle=16
        if len(kps) > 16 and kps[12][2] > 0.25 and kps[14][2] > 0.25 and kps[16][2] > 0.25:
            v1 = (kps[12][0] - kps[14][0], kps[12][1] - kps[14][1])
            v2 = (kps[16][0] - kps[14][0], kps[16][1] - kps[14][1])
            dot = v1[0] * v2[0] + v1[1] * v2[1]
            mag1 = math.hypot(v1[0], v1[1])
            mag2 = math.hypot(v2[0], v2[1])
            if mag1 > 1e-4 and mag2 > 1e-4:
                cos_val = max(-1.0, min(1.0, dot / (mag1 * mag2)))
                angles.append(math.degrees(math.acos(cos_val)))

        if angles:
            return sum(angles) / len(angles)
        return 180.0

    @staticmethod
    def is_hand_to_mouth_gesture(kps: List[Tuple[float, float, float]]) -> bool:
        """
        Kiểm tra cử động đưa tay lên gần miệng/mặt (uống nước / ăn / nghe điện thoại).
        Khoảng cách giữa cổ tay (Wrist: 9 hoặc 10) và mũi (Nose: 0) / miệng
        nhỏ hơn 0.65 lần chiều rộng vai (Shoulder width).
        """
        if len(kps) < 11 or kps[0][2] < 0.2:
            return False

        nose = kps[0]
        l_sh, r_sh = kps[5], kps[6]
        shoulder_width = math.hypot(l_sh[0] - r_sh[0], l_sh[1] - r_sh[1])
        if shoulder_width < 10.0:
            return False

        threshold_dist = 0.65 * shoulder_width

        # Cổ tay trái (9)
        l_wrist = kps[9]
        if l_wrist[2] > 0.25:
            dist_l = math.hypot(l_wrist[0] - nose[0], l_wrist[1] - nose[1])
            if dist_l <= threshold_dist and l_wrist[1] <= l_sh[1] + 25.0:
                return True

        # Cổ tay phải (10)
        r_wrist = kps[10]
        if r_wrist[2] > 0.25:
            dist_r = math.hypot(r_wrist[0] - nose[0], r_wrist[1] - nose[1])
            if dist_r <= threshold_dist and r_wrist[1] <= r_sh[1] + 25.0:
                return True

        return False

    def analyze_track(
        self,
        history: deque,  # Deque chứa FrameKeypointSnapshot
        current_state: PostureState,
        state_enter_time: float,
    ) -> Tuple[PostureState, float, bool, bool]:
        """
        Phân tích chuỗi snapshot thời gian của một track ID.
        Nhận diện cả ADL (Đứng, Ngồi, Nằm ngủ, Uống nước) và các tình huống té ngã / đột quỵ.

        Returns:
            (new_state, confidence, is_fall_event, is_prolonged_immobility)
        """
        if len(history) < 2:
            return current_state, 0.0, False, False

        curr_snap: FrameKeypointSnapshot = history[-1]
        now = curr_snap.timestamp
        w = curr_snap.bbox[2] - curr_snap.bbox[0]
        h = max(curr_snap.bbox[3] - curr_snap.bbox[1], 1.0)
        aspect_ratio = w / h

        # 1. Tính vận tốc rơi của hông (Hip drop velocity) trong 0.2s - 0.6s gần nhất
        drop_velocity = 0.0
        body_h = self.estimate_body_height(curr_snap.keypoints, curr_snap.bbox)

        for past_snap in reversed(list(history)[:-1]):
            dt = now - past_snap.timestamp
            if dt > 0.85:
                break
            if dt >= 0.2:
                dy = curr_snap.hip_center_y - past_snap.hip_center_y
                drop_velocity = max(drop_velocity, (dy / body_h) / dt)

        # 2. Đánh giá tư thế thấp / nằm trên mặt phẳng (Low posture)
        # Bắt buộc người phải nằm ngang (aspect_ratio) VÀ trục cột sống nghiêng (spine_angle),
        # hoặc khung bao rất dẹt ngang (aspect_ratio >= 1.8) khi keypoint bị khuất lúc nằm trên sàn.
        is_low_posture = (
            (aspect_ratio >= self.aspect_ratio_threshold and curr_snap.spine_angle_deg >= self.fallen_angle_threshold)
            or (aspect_ratio >= 1.45 and curr_snap.spine_angle_deg >= 30.0)
            or (aspect_ratio >= 1.8)
        ) and not self.legs_upright(curr_snap.keypoints)

        # 3. Tính năng lượng chuyển động (Motion Energy) trên trung bình trượt 3 frame để lọc nhiễu rung keypoint của YOLO
        recent_movement = 0.0
        if len(history) >= 5:
            snaps = list(history)[-5:]
            n_kps = min(len(s.keypoints) for s in snaps)
            pt_diff = []
            for i in range(n_kps):
                w1 = [s.keypoints[i] for s in snaps[:3] if s.keypoints[i][2] > 0.3]
                w2 = [s.keypoints[i] for s in snaps[2:] if s.keypoints[i][2] > 0.3]
                if w1 and w2:
                    x1 = sum(p[0] for p in w1) / len(w1)
                    y1 = sum(p[1] for p in w1) / len(w1)
                    x2 = sum(p[0] for p in w2) / len(w2)
                    y2 = sum(p[1] for p in w2) / len(w2)
                    # Chia 2 vì tâm 2 cửa sổ (snaps[:3] và snaps[2:]) cách nhau 2 bước frame
                    pt_diff.append(math.hypot(x2 - x1, y2 - y1) / 2.0)
            if pt_diff:
                recent_movement = sum(pt_diff) / len(pt_diff)

        is_immobile = recent_movement < self.motion_energy_threshold

        # 3.5. Đánh giá bằng mô hình Machine Learning (Random Forest) nếu có
        ml_fall_prob: Optional[float] = None
        if self.ml_classifier is not None and len(history) >= 2 and len(curr_snap.keypoints) >= 15:
            # Bắt lỗi trích xuất 8 đặc trưng đầu vào cho model ML để không gián đoạn phân tích tư thế.
            try:
                prev_snap = history[-2]
                dt = max(curr_snap.timestamp - prev_snap.timestamp, 1e-3)
                dy_hip = (curr_snap.hip_center_y - prev_snap.hip_center_y) / (h + 1e-5)
                hip_vel = dy_hip / dt

                kps = curr_snap.keypoints
                l_sh, r_sh = kps[5], kps[6]
                l_hip, r_hip = kps[11], kps[12]
                l_knee, r_knee = kps[13], kps[14]

                sh_x = (l_sh[0] + r_sh[0]) / 2.0
                sh_y = (l_sh[1] + r_sh[1]) / 2.0
                hip_x = (l_hip[0] + r_hip[0]) / 2.0
                hip_y = (l_hip[1] + r_hip[1]) / 2.0
                dx = abs(sh_x - hip_x)
                dy = abs(sh_y - hip_y)
                torso_len = math.sqrt(dx**2 + dy**2) / (h + 1e-5)

                norm_hip_y = (curr_snap.hip_center_y - curr_snap.bbox[1]) / (h + 1e-5)
                nose_y = kps[0][1] if len(kps) > 0 else curr_snap.bbox[1]
                head_hip_dist = (curr_snap.hip_center_y - nose_y) / (h + 1e-5)

                knee_y = (l_knee[1] + r_knee[1]) / 2.0
                hip_knee_dist = (knee_y - curr_snap.hip_center_y) / (h + 1e-5)

                sh_w = abs(l_sh[0] - r_sh[0]) + 1e-5
                knee_w = abs(l_knee[0] - r_knee[0])
                leg_spread_ratio = knee_w / sh_w

                feats = np.array([[
                    curr_snap.aspect_ratio,
                    norm_hip_y,
                    curr_snap.spine_angle_deg,
                    torso_len,
                    hip_vel,
                    head_hip_dist,
                    hip_knee_dist,
                    leg_spread_ratio,
                ]], dtype=np.float32)

                probs = self.ml_classifier.predict_proba(feats)[0]
                # Index 1 là nhãn Fall
                ml_fall_prob = float(probs[1]) if len(probs) > 1 else float(probs[0])
            except Exception as e:
                logger.debug("Lỗi trích xuất đặc trưng ML: %s", e)

        # 4. Máy trạng thái phân loại ADL & Fall Detection
        new_state = current_state
        is_fall_event = False
        is_stroke_alert = False

        if current_state == PostureState.LYING:
            # Khi đã ở tư thế nằm, chuẩn hóa vận tốc theo chiều dài cơ thể để tránh bbox dẹt làm nhiễu dv
            eff_drop_v = drop_velocity * (body_h / max(body_h, w, 1.0))
            if eff_drop_v >= self.drop_velocity_threshold and is_low_posture:
                new_state = PostureState.FALLING
            elif not is_low_posture and curr_snap.spine_angle_deg < 45.0:
                knee_angle = self.calculate_knee_angle(curr_snap.keypoints)
                if knee_angle < 135.0 or aspect_ratio > 0.55:
                    new_state = PostureState.SITTING
                else:
                    new_state = PostureState.STANDING

        elif current_state in (PostureState.STANDING, PostureState.SITTING, PostureState.DRINKING):
            # A. Kiểm tra nguy cơ té ngã (kết hợp Động học và Machine Learning)
            # Nhánh ML vẫn phải đi kèm pha rơi xuống (drop_velocity >= 0.35) để tránh báo nhầm khi nằm ngủ.
            is_ml_fall = ml_fall_prob is not None and ml_fall_prob >= 0.65
            if is_low_posture and (
                drop_velocity >= self.drop_velocity_threshold
                or (is_ml_fall and drop_velocity >= 0.35)
            ):
                new_state = PostureState.FALLING
            elif is_low_posture and aspect_ratio > 1.4 and drop_velocity > 0.45:
                # Trượt ngã có gia tốc rơi đáng kể
                new_state = PostureState.FALLING
            elif is_low_posture and drop_velocity < 0.35:
                # Nằm xuống giường/sofa từ từ nghỉ ngơi hoặc ngủ (không phải ngã)
                new_state = PostureState.LYING
            else:
                # B. Phân loại sinh hoạt thường nhật (ADL)
                if self.is_hand_to_mouth_gesture(curr_snap.keypoints):
                    new_state = PostureState.DRINKING
                else:
                    knee_angle = self.calculate_knee_angle(curr_snap.keypoints)
                    if knee_angle < 135.0 or (aspect_ratio > 0.55 and curr_snap.spine_angle_deg > 20.0):
                        new_state = PostureState.SITTING
                    else:
                        new_state = PostureState.STANDING

        elif current_state == PostureState.FALLING:
            # Xác nhận ngã = rơi nhanh (đã qua ở FALLING) + nằm thấp đủ lâu + bất động
            # (hoặc nằm thấp quá max_fallen_wait_sec dù còn cử động)
            fallen_duration = now - state_enter_time
            if is_low_posture:
                if fallen_duration >= self.min_fallen_duration and (
                    is_immobile or fallen_duration >= self.max_fallen_wait_sec
                ):
                    new_state = PostureState.FALLEN
                    is_fall_event = True  # Kích hoạt báo động ngã khẩn cấp
            elif curr_snap.spine_angle_deg < 35.0 and aspect_ratio < 0.9:
                # Chỉ hủy FALLING khi người đó thực sự đứng/ngồi thẳng dậy (tránh nhiễu 1 frame làm mất trạng thái)
                new_state = PostureState.STANDING

        elif current_state == PostureState.FALLEN:
            # Đang nằm ngã trên sàn
            time_since_fallen = now - state_enter_time
            if not is_low_posture and curr_snap.spine_angle_deg < 35.0 and aspect_ratio < 0.8:
                new_state = PostureState.RECOVERING
            elif is_immobile and time_since_fallen >= self.immobility_alert_sec:
                new_state = PostureState.IMMOBILE
                is_stroke_alert = True

        elif current_state == PostureState.IMMOBILE:
            # Bất động nguy hiểm, kiểm tra xem có dấu hiệu gượng dậy không
            if not is_low_posture and curr_snap.spine_angle_deg < 35.0:
                new_state = PostureState.RECOVERING

        elif current_state == PostureState.RECOVERING:
            # Sau khi đứng dậy ổn định 2 giây -> Re-arm về STANDING
            if now - state_enter_time >= 2.0:
                new_state = PostureState.STANDING

        # Độ tin cậy tính toán dựa trên độ rõ ràng của góc và tỷ lệ khung hình
        confidence = min(1.0, max(0.0, (curr_snap.spine_angle_deg / 90.0) * 0.5 + min(aspect_ratio, 2.0) * 0.25))
        if ml_fall_prob is not None:
            confidence = 0.5 * confidence + 0.5 * ml_fall_prob

        return new_state, confidence, is_fall_event, is_stroke_alert
