"""
TỔNG QUAN FILE: tracker.py (edge/src/ai/vision)
- Vai trò: Bộ theo dõi đa người (`PersonTracker`, `TrackedPerson`) dùng Kalman Filter + ghép Hungarian 2 vòng kiểu ByteTrack kết hợp khâu nối track khi té ngã.
- Ai gọi / Nơi sử dụng: `PoseDetector` (`pose_detector.py`) trong luồng Vision Edge.
- Luồng dữ liệu: Nhận danh sách bbox & 17 keypoint mỗi frame -> giữ ổn định ID qua từng frame, gọi `KinematicFallEngine` đánh giá ngã/đột quỵ và `FaceReIDManager` nhận diện người cao tuổi.
"""

import logging
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union
import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from .face_reid import FaceReIDManager, extract_face_roi, extract_head_bbox_roi
from .kinematics import (
    ADLStatistics,
    FrameKeypointSnapshot,
    KinematicFallEngine,
    PostureState,
)


logger = logging.getLogger(__name__)

# Điểm giống dưới mức này mới coi là người khác hẳn (ngưỡng nhận ra của SFace là 0.363).
STRANGER_MAX_SIMILARITY = 0.25


@dataclass
class TrackedPerson:
    """Dataclass lưu trạng thái theo dõi một người gồm bbox, keypoint, lịch sử 30 frame, tư thế và thông tin nhận diện khuôn mặt."""
    track_id: int
    bbox: Tuple[float, float, float, float]  # (x1, y1, x2, y2)
    keypoints: List[Tuple[float, float, float]] = field(default_factory=list)  # [(x, y, conf), ...]
    history: deque = field(default_factory=lambda: deque(maxlen=45))

    posture_state: PostureState = PostureState.STANDING
    state_enter_time: float = field(default_factory=time.time)
    last_seen_time: float = field(default_factory=time.time)
    missed_frames: int = 0
    confidence: float = 0.0
    is_fall_alerted: bool = False
    is_stroke_alerted: bool = False
    floor_enter_time: Optional[float] = None
    unrecovered_floor_sec: float = 0.0
    immobile_duration_sec: float = 0.0
    active_fall_event_id: Optional[str] = None
    _partial_view_logged_at: float = 0.0

    # Thống kê hoạt động hàng ngày (ADL - Activities of Daily Living)
    adl_stats: ADLStatistics = field(default_factory=ADLStatistics)
    consecutive_sitting_sec: float = 0.0
    _drinking_counted: bool = False
    _last_update_ts: float = field(default_factory=time.time)

    # Nhận diện người cao tuổi qua khuôn mặt (Face Re-ID)
    person_name: str = "Khách / Người nhà"
    is_elderly: bool = False
    elderly_id: Optional[str] = None
    face_similarity: float = 0.0
    face_checked_at: float = 0.0
    # Người thân nhận ra qua ảnh đại diện: báo té ngã kèm tên, nhưng không thành người cao tuổi
    relative_id: Optional[str] = None
    relative_similarity: float = 0.0
    # Số lần liên tiếp thấy rõ mặt mà khác hẳn mọi khuôn mặt đã đăng ký (dùng cho cảnh báo người lạ)
    stranger_hits: int = 0

    # ByteTrack: Kalman filter (cx, cy, w, h, vx, vy, vw, vh) và bbox dự đoán cho frame hiện tại
    kf: Any = field(default=None, repr=False)
    pred_bbox: Optional[Tuple[float, float, float, float]] = None


class PersonTracker:
    """
    Theo dõi nhiều người qua các khung hình camera và lưu trữ lịch sử chuyển động.
    """

    def __init__(
        self,
        iou_threshold: float = 0.30,
        max_missed_frames: int = 25,  # 25 frames @ 25fps = 1.0 giây
        stitching_distance_threshold: float = 120.0,  # pixels
        sedentary_threshold_sec: float = 3600.0,  # Ngồi liên tục > 60 phút cảnh báo lười vận động
        face_cache_file: Optional[str] = None,
        kinematic_config: Optional[dict] = None,
        high_score_threshold: float = 0.6,
        low_iou_threshold: float = 0.5,
    ):
        """Khởi tạo bộ theo dõi đa người với ngưỡng IoU ByteTrack, khoảng cách khâu nối track và ngưỡng ngồi lâu."""
        self.iou_threshold = iou_threshold
        self.high_score_threshold = high_score_threshold
        self.low_iou_threshold = low_iou_threshold
        self.max_missed_frames = max_missed_frames
        self.stitching_distance_threshold = stitching_distance_threshold
        self.sedentary_threshold_sec = sedentary_threshold_sec
        self.next_track_id: int = 1
        self.tracks: Dict[int, TrackedPerson] = {}
        self.recently_lost_tracks: List[TrackedPerson] = []
        self.kinematic_engine = KinematicFallEngine(config=kinematic_config)
        self.face_manager = FaceReIDManager(cache_file=face_cache_file)

    @staticmethod
    def _compute_iou(boxA: Tuple[float, float, float, float], boxB: Tuple[float, float, float, float]) -> float:
        """Tính chỉ số Intersection over Union (IoU) giữa hai hộp giới hạn hình chữ nhật."""
        xA = max(boxA[0], boxB[0])
        yA = max(boxA[1], boxB[1])
        xB = min(boxA[2], boxB[2])
        yB = min(boxA[3], boxB[3])

        interArea = max(0.0, xB - xA) * max(0.0, yB - yA)
        if interArea == 0.0:
            return 0.0

        boxAArea = max(0.0, (boxA[2] - boxA[0]) * (boxA[3] - boxA[1]))
        boxBArea = max(0.0, (boxB[2] - boxB[0]) * (boxB[3] - boxB[1]))

        iou = interArea / float(boxAArea + boxBArea - interArea + 1e-6)
        return iou

    @staticmethod
    def _get_center(box: Tuple[float, float, float, float]) -> Tuple[float, float]:
        """Tính tọa độ tâm `(cx, cy)` của một hộp giới hạn hình chữ nhật."""
        return ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)

    @staticmethod
    def _init_kf(bbox: Tuple[float, float, float, float]) -> Any:
        """Kalman vận tốc không đổi; nhiễu tỉ lệ theo chiều cao người như ByteTrack."""
        cx, cy = PersonTracker._get_center(bbox)
        w, h = bbox[2] - bbox[0], max(bbox[3] - bbox[1], 1.0)
        kf = cv2.KalmanFilter(8, 4)
        F = np.eye(8, dtype=np.float32)
        F[:4, 4:] = np.eye(4, dtype=np.float32)
        kf.transitionMatrix = F
        kf.measurementMatrix = np.eye(4, 8, dtype=np.float32)
        # shortcut: nhiễu cố định theo chiều cao lúc tạo track, đủ cho camera trong nhà; nâng cấp nếu người đi xa/gần camera nhiều
        pos_var, vel_var = (h / 20.0) ** 2, (h / 160.0) ** 2
        kf.processNoiseCov = np.diag([pos_var] * 4 + [vel_var] * 4).astype(np.float32)
        kf.measurementNoiseCov = np.diag([pos_var] * 4).astype(np.float32)
        kf.errorCovPost = np.diag([pos_var * 4] * 4 + [vel_var * 100] * 4).astype(np.float32)
        kf.statePost = np.array([cx, cy, w, h, 0, 0, 0, 0], dtype=np.float32).reshape(8, 1)
        return kf

    # Dự đoán khung giới hạn tiếp theo bằng bộ lọc Kalman của đối tượng theo dõi.
    @staticmethod
    def _kf_predict(track: TrackedPerson) -> Tuple[float, float, float, float]:
        if track.kf is None:
            return track.bbox
        cx, cy, w, h = track.kf.predict().ravel()[:4]
        w, h = max(float(w), 1.0), max(float(h), 1.0)
        return (float(cx) - w / 2, float(cy) - h / 2, float(cx) + w / 2, float(cy) + h / 2)

    def _associate(
        self,
        track_ids: List[int],
        det_indices: List[int],
        detections: Sequence[Tuple[float, float, float, float]],
        iou_threshold: float,
    ) -> Tuple[List[Tuple[int, int]], List[int], List[int]]:
        """Ghép tối ưu (Hungarian) theo IoU giữa bbox dự đoán của track và detection."""
        if not track_ids or not det_indices:
            return [], list(track_ids), list(det_indices)
        iou = np.array([
            [self._compute_iou(detections[d], self.tracks[t].pred_bbox or self.tracks[t].bbox) for d in det_indices]
            for t in track_ids
        ])
        rows, cols = linear_sum_assignment(-iou)
        matches = [(track_ids[r], det_indices[c]) for r, c in zip(rows, cols) if iou[r, c] > iou_threshold]
        matched_t = {t for t, _ in matches}
        matched_d = {d for _, d in matches}
        return (
            matches,
            [t for t in track_ids if t not in matched_t],
            [d for d in det_indices if d not in matched_d],
        )

    def update(
        self,
        detections: Sequence[Tuple[float, float, float, float]],
        keypoints_list: Sequence[Sequence[Tuple[Union[float, int], ...]]],
        now: Optional[float] = None,
        raw_frame: Optional[np.ndarray] = None,
        scores: Optional[Sequence[float]] = None,
    ) -> List[TrackedPerson]:
        """
        Cập nhật danh sách phát hiện mới vào bộ theo dõi.

        Args:
            detections: Danh sách bounding box (x1, y1, x2, y2)
            keypoints_list: Danh sách 17 keypoint tương ứng
            now: Thời gian timestamp hiện tại
            raw_frame: Khung hình gốc để nhận diện khuôn mặt người cao tuổi
            scores: Điểm tin cậy từng detection (None = coi tất cả là điểm cao)

        Returns:
            Danh sách TrackedPerson hiện đang hoạt động
        """

        if now is None:
            now = time.time()

        num_det = len(detections)
        if scores is None:
            scores = [1.0] * num_det
        matched_tracks = set()
        matched_detections = set()

        for track in self.tracks.values():
            track.pred_bbox = self._kf_predict(track)

        high_dets = [i for i in range(num_det) if scores[i] >= self.high_score_threshold]
        low_dets = [i for i in range(num_det) if scores[i] < self.high_score_threshold]

        # 1. ByteTrack vòng 1: detection điểm cao <-> mọi track đang active
        matches, remaining_tracks, unmatched_dets = self._associate(
            list(self.tracks.keys()), high_dets, detections, self.iou_threshold
        )
        # 1b. ByteTrack vòng 2: detection điểm thấp (bị che khuất/mờ) <-> track còn lại
        low_matches, _, _ = self._associate(remaining_tracks, low_dets, detections, self.low_iou_threshold)

        for track_id, det_idx in matches + low_matches:
            matched_tracks.add(track_id)
            matched_detections.add(det_idx)
            self._update_track(
                self.tracks[track_id], detections[det_idx], keypoints_list[det_idx], now, raw_frame=raw_frame
            )

        # 2. Causal Track Stitching: detection điểm cao chưa khớp, thử ghép với track active chưa khớp hoặc track vừa mất
        candidates_to_stitch = [
            t for t_id, t in self.tracks.items() if t_id not in matched_tracks
        ] + [
            t for t in self.recently_lost_tracks if t.track_id not in self.tracks
        ]

        for det_idx in unmatched_dets:
            det_box = detections[det_idx]
            det_center = self._get_center(det_box)
            det_feet = ((det_box[0] + det_box[2]) / 2.0, det_box[3])

            stitched_track = None
            min_dist = self.stitching_distance_threshold

            for candidate in candidates_to_stitch:
                cand_center = self._get_center(candidate.bbox)
                cand_feet = ((candidate.bbox[0] + candidate.bbox[2]) / 2.0, candidate.bbox[3])
                
                dist_center = np.hypot(det_center[0] - cand_center[0], det_center[1] - cand_center[1])
                dist_feet = np.hypot(det_feet[0] - cand_feet[0], det_feet[1] - cand_feet[1])
                dist = min(dist_center, dist_feet)

                if dist < min_dist and (now - candidate.last_seen_time) < 2.0:
                    min_dist = dist
                    stitched_track = candidate

            if stitched_track is not None:
                if stitched_track in self.recently_lost_tracks:
                    self.recently_lost_tracks.remove(stitched_track)
                self.tracks[stitched_track.track_id] = stitched_track
                matched_tracks.add(stitched_track.track_id)
                matched_detections.add(det_idx)
                candidates_to_stitch.remove(stitched_track)
                stitched_track.kf = None  # bbox nhảy đột ngột (ngã) -> khởi tạo lại Kalman
                self._update_track(
                    stitched_track, det_box, keypoints_list[det_idx], now, raw_frame=raw_frame
                )

        # 3. Tạo track mới cho detection điểm cao còn lại (detection điểm thấp không khớp thì bỏ)
        for det_idx in high_dets:
            if det_idx not in matched_detections:
                new_track = TrackedPerson(
                    track_id=self.next_track_id,
                    bbox=detections[det_idx],
                    last_seen_time=now,
                )
                self.next_track_id += 1
                self._update_track(
                    new_track, detections[det_idx], keypoints_list[det_idx], now, raw_frame=raw_frame
                )
                self.tracks[new_track.track_id] = new_track
                matched_tracks.add(new_track.track_id)

        # 4. Xử lý các track không được cập nhật trong frame này
        active_track_ids = list(self.tracks.keys())
        for track_id in active_track_ids:
            if track_id not in matched_tracks and track_id in self.tracks:
                track = self.tracks[track_id]
                track.missed_frames += 1
                if track.missed_frames > self.max_missed_frames:
                    self.recently_lost_tracks.append(track)
                    del self.tracks[track_id]

        self.recently_lost_tracks = [
            t for t in self.recently_lost_tracks if (now - t.last_seen_time) < 3.0
        ][-5:]

        return [t for t in self.tracks.values() if t.missed_frames == 0]


    def _try_identify_face(
        self,
        track: TrackedPerson,
        bbox: Tuple[float, float, float, float],
        float_kps: List[Tuple[float, float, float]],
        now: float,
        raw_frame: Optional[np.ndarray],
        *,
        force: bool = False,
    ) -> None:
        """Nhận diện khuôn mặt người cao tuổi từ 5 keypoints đầu (hoặc vùng đầu bbox với SFace)."""
        if raw_frame is None or not (self.face_manager.enrolled_elderly or self.face_manager.enrolled_relatives):
            return
        if track.is_elderly and track.face_similarity >= 0.6:
            return
        if not force and (now - track.face_checked_at < 0.5):
            return
        face_crop = extract_face_roi(raw_frame, float_kps)
        clear_face = face_crop is not None and self.face_manager.model == "sface"
        if face_crop is None and self.face_manager.model == "sface":
            face_crop = extract_head_bbox_roi(raw_frame, bbox)
        if face_crop is None:
            return
        track.face_checked_at = now
        e_id, name, score = self.face_manager.identify_face(face_crop)
        if e_id is not None and name is not None and score >= self.face_manager.similarity_threshold:
            if not track.is_elderly or score > track.face_similarity + 0.05:
                track.elderly_id = e_id
                track.person_name = name
                track.is_elderly = True
                track.face_similarity = score
                track.relative_id = None
                track.relative_similarity = 0.0
        # Người cao tuổi luôn được ưu tiên; chỉ khi không khớp mới thử người thân.
        if track.is_elderly or track.relative_similarity >= 0.6:
            track.stranger_hits = 0
            return
        rel_id, rel_name, rel_score = self.face_manager.identify_relative(face_crop)
        if rel_id is not None and (track.relative_id is None or rel_score > track.relative_similarity + 0.05):
            track.relative_id = rel_id
            track.relative_similarity = rel_score
            track.person_name = f"Người thân: {rel_name}"
        if track.relative_id is not None or max(score, rel_score) >= STRANGER_MAX_SIMILARITY:
            track.stranger_hits = 0  # đã nhận ra hoặc còn lưỡng lự: không coi là người lạ
        elif clear_face and score != 0.0:
            track.stranger_hits += 1

    def _update_track(
        self,
        track: TrackedPerson,
        bbox: Tuple[float, float, float, float],
        keypoints: Sequence[Tuple[Union[float, int], ...]],
        now: float,
        raw_frame: Optional[np.ndarray] = None,
    ) -> None:
        """Cập nhật frame và chạy đánh giá động học thời gian cho track."""
        float_kps: List[Tuple[float, float, float]] = [
            (float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 1.0)
            for p in keypoints
        ]
        if track.kf is None:
            track.kf = self._init_kf(bbox)
        else:
            cx, cy = self._get_center(bbox)
            track.kf.correct(np.array([cx, cy, bbox[2] - bbox[0], bbox[3] - bbox[1]], dtype=np.float32).reshape(4, 1))
        track.bbox = bbox
        track.keypoints = float_kps
        track.last_seen_time = now
        track.missed_frames = 0

        # Nếu hồ sơ đã bị xóa khỏi danh sách đăng ký hoặc hết khớp, đặt lại trạng thái track.
        if track.is_elderly and track.elderly_id not in self.face_manager.enrolled_elderly:
            track.is_elderly = False
            track.elderly_id = None
            track.person_name = "Khách / Người nhà"
            track.face_similarity = 0.0
        # Người thân vừa gỡ ảnh hoặc rời nhà: trở lại nhãn khách.
        if track.relative_id is not None and track.relative_id not in self.face_manager.enrolled_relatives:
            track.relative_id = None
            track.relative_similarity = 0.0
            track.person_name = "Khách / Người nhà"

        # SFace tốn ~10-30ms/lần: thử tối đa 2 lần/giây/người, dừng khi đã khớp chắc chắn (>= 0.6).
        self._try_identify_face(track, bbox, float_kps, now, raw_frame)

        # Phân tích góc cột sống và trọng tâm hông
        spine_angle = KinematicFallEngine.calculate_spine_angle(float_kps)
        hip_x, hip_y = KinematicFallEngine.get_hip_center(float_kps)

        w = bbox[2] - bbox[0]
        h = max(bbox[3] - bbox[1], 1.0)

        frame_h = int(raw_frame.shape[0]) if raw_frame is not None else 720
        snapshot = FrameKeypointSnapshot(
            timestamp=now,
            keypoints=float_kps,
            bbox=bbox,
            hip_center_y=hip_y if hip_y > 0 else (bbox[1] + bbox[3]) / 2.0,
            spine_angle_deg=spine_angle,
            aspect_ratio=w / h,
            frame_height=frame_h,
        )
        track.history.append(snapshot)

        # Chạy máy trạng thái động học
        old_state = track.posture_state
        new_state, conf, is_fall, is_immobile = self.kinematic_engine.analyze_track(
            history=track.history,
            current_state=old_state,
            state_enter_time=track.state_enter_time,
        )

        if new_state != old_state:
            track.posture_state = new_state
            track.state_enter_time = now
            if new_state in (PostureState.LYING, PostureState.FALLING, PostureState.FALLEN, PostureState.IMMOBILE):
                logger.info(
                    "[Tư thế] ID:%s (%s) %s -> %s, khung ngang/cao %.2f, nghiêng %.0f độ",
                    track.track_id, track.person_name, old_state.value, new_state.value, w / h, spine_angle,
                )
        elif w / h >= 1.45 and now - track._partial_view_logged_at >= 10.0 and not self.kinematic_engine.body_visible(track.history):
            # Để biết vì sao một cú ngã không được báo: camera quá gần hoặc bị che.
            track._partial_view_logged_at = now
            logger.info("[Tư thế] ID:%s đang nằm ngang nhưng camera không thấy đủ vai, hông và chân nên chưa xét té ngã.", track.track_id)

        # Theo dõi tổng thời gian chưa đứng dậy kể từ lúc ngã (tính cả lúc còn cử động/bò trên sàn).
        if new_state in (PostureState.FALLEN, PostureState.IMMOBILE):
            if track.floor_enter_time is None:
                track.floor_enter_time = track.state_enter_time
            track.unrecovered_floor_sec = max(0.0, now - track.floor_enter_time)
            if new_state == PostureState.IMMOBILE:
                track.immobile_duration_sec = self.kinematic_engine.immobility_alert_sec + max(0.0, now - track.state_enter_time)
            else:
                track.immobile_duration_sec = 0.0
        elif new_state == PostureState.FALLING:
            if track.floor_enter_time is None:
                track.floor_enter_time = now
            track.unrecovered_floor_sec = 0.0
            track.immobile_duration_sec = 0.0
        elif new_state in (PostureState.STANDING, PostureState.SITTING, PostureState.DRINKING):
            track.floor_enter_time = None
            track.unrecovered_floor_sec = 0.0
            track.immobile_duration_sec = 0.0
            track.active_fall_event_id = None

        track.confidence = conf
        if is_fall:
            if not track.is_elderly and raw_frame is not None and self.face_manager.enrolled_elderly:
                # Thử đối chiếu lại ngay tại frame xác nhận ngã (bỏ qua throttle 0.5s) để tránh nhận nhầm NCT mới quay mặt.
                self._try_identify_face(track, bbox, float_kps, now, raw_frame, force=True)
            track.is_fall_alerted = True
        if is_immobile:
            track.is_stroke_alerted = True

        # Cập nhật thời gian tích lũy và thống kê sinh hoạt thường nhật (ADL)
        dt = max(0.0, min(1.0, now - track._last_update_ts))
        track._last_update_ts = now

        if track.posture_state == PostureState.SITTING:
            track.adl_stats.sitting_duration_sec += dt
            track.consecutive_sitting_sec += dt
            if track.consecutive_sitting_sec >= self.sedentary_threshold_sec:
                track.adl_stats.sedentary_warning = True
        elif track.posture_state == PostureState.STANDING:
            track.adl_stats.standing_duration_sec += dt
            track.consecutive_sitting_sec = 0.0
            track.adl_stats.sedentary_warning = False
        elif track.posture_state == PostureState.LYING:
            track.adl_stats.lying_duration_sec += dt
            track.consecutive_sitting_sec = 0.0
            track.adl_stats.sedentary_warning = False
        elif track.posture_state == PostureState.DRINKING:
            track.adl_stats.sitting_duration_sec += dt
            if not track._drinking_counted:
                track.adl_stats.drinking_count += 1
                track._drinking_counted = True

        if track.posture_state != PostureState.DRINKING:
            track._drinking_counted = False
