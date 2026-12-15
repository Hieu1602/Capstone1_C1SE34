"""
TỔNG QUAN FILE: pose_detector.py (edge/src/ai/vision)
- Vai trò: Bộ suy luận tư thế con người YOLOv8-Pose (`PoseDetector`), ưu tiên chạy tăng tốc NPU RKNN trên Orange Pi 5 và fallback ONNX CPU.
- Ai gọi / Nơi sử dụng: `EdgeApp` (`app.py`) và dịch vụ phân tích hình ảnh Tapo trên Edge.
- Luồng dữ liệu: Nhận frame camera -> chạy detect 17 keypoint COCO -> chuyển cho `PersonTracker` theo dõi & phân tích té ngã/bất động -> làm mờ mặt (`blur_faces`) và trả `PoseResult`.
"""

import logging
from pathlib import Path
import time
from dataclasses import dataclass, field
from typing import Any, List, Optional, Tuple

import numpy as np

from .kinematics import PostureState
from .tracker import PersonTracker, TrackedPerson
from .utils import blur_faces

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Data Structures
# ---------------------------------------------------------------------------

@dataclass
class Keypoint:
    x: float
    y: float
    confidence: float


@dataclass
class PoseResult:
    """Kết quả phát hiện dáng người từ một frame."""
    timestamp: float
    person_count: int
    is_fall_detected: bool
    bounding_boxes: List[Tuple[float, float, float, float]] = field(default_factory=list)
    keypoints: List[List[Keypoint]] = field(default_factory=list)
    confidence: float = 0.0
    raw_frame: Optional[np.ndarray] = None
    # Mở rộng từ Repo 1 & 2: Tracking, Cảnh báo đột quỵ/bất động, Làm mờ mặt bảo vệ quyền riêng tư
    is_immobile_detected: bool = False
    tracks: List[TrackedPerson] = field(default_factory=list)
    anonymized_frame: Optional[np.ndarray] = None


# ---------------------------------------------------------------------------
# PoseDetector
# ---------------------------------------------------------------------------

class PoseDetector:
    """
    YOLOv8-Pose based human pose estimator, multi-person tracker and fall detector.

    Usage:
        detector = PoseDetector(config)
        detector.load_model()
        result = detector.detect(frame)
    """

    def __init__(self, config: dict):
        """Khởi tạo bộ phát hiện tư thế với ngưỡng tin cậy, theo dõi ByteTrack, cấu hình té ngã và làm mờ mặt."""
        self.config = config
        self.model: Any = None
        self.backend = None  # 'rknn' | 'onnx'
        self.input_shape = (640, 640)
        self.conf_threshold: float = config.get("confidence_threshold", 0.60)
        # ByteTrack: detection điểm thấp (low..conf) vẫn được giữ để cứu track bị che khuất
        self.track_low_threshold: float = min(config.get("track_low_threshold", 0.10), self.conf_threshold)
        fall_cfg = config.get("fall_detection", {})
        self.horizontal_ratio_threshold: float = fall_cfg.get(
            "horizontal_ratio_threshold", 0.5
        )
        self.consecutive_frames: int = fall_cfg.get(
            "consecutive_frames", 5
        )
        self.enable_face_blur: bool = config.get("face_blurring", True)
        self._fall_frame_counter: int = 0

        adl_cfg = config.get("adl_monitoring", {})
        sedentary_alert_sec = adl_cfg.get("sedentary_alert_sec", 3600.0)

        # Bộ theo dõi đa người, động học té ngã / đột quỵ và sinh hoạt thường nhật (ADL)
        self.tracker = PersonTracker(
            iou_threshold=fall_cfg.get("tracker_iou_threshold", 0.30),
            max_missed_frames=fall_cfg.get("max_missed_frames", 15),
            stitching_distance_threshold=fall_cfg.get("stitching_distance_threshold", 120.0),
            sedentary_threshold_sec=sedentary_alert_sec,
            kinematic_config=fall_cfg,
            high_score_threshold=self.conf_threshold,
        )


    # ------------------------------------------------------------------
    # Model Loading
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_path(path_str: str) -> str:
        """Tìm đường dẫn thực tế của tệp weights (tuyệt đối, tương đối gốc Edge hoặc thư mục `models/`)."""
        if not path_str:
            return path_str
        p = Path(path_str)
        if p.is_file():
            return str(p)
        # Thử tìm tương đối so với thư mục edge root
        edge_root = Path(__file__).resolve().parents[2]
        edge_p = edge_root / path_str
        if edge_p.is_file():
            return str(edge_p)
        # Thử tìm trong thư mục models cùng cấp
        model_p = Path(__file__).resolve().parent / "models" / Path(path_str).name
        if model_p.is_file():
            return str(model_p)
        return path_str

    def load_model(self) -> None:
        """Load RKNN model nếu có NPU, fallback sang ONNX Runtime."""
        rknn_path: str = self._resolve_path(self.config.get("model_path", ""))
        onnx_path: str = self._resolve_path(self.config.get("fallback_model", ""))

        if self._try_load_rknn(rknn_path):
            logger.info("[PoseDetector] RKNN model loaded: %s", rknn_path)
            self.backend = "rknn"
        elif self._try_load_onnx(onnx_path):
            logger.info("[PoseDetector] ONNX model loaded: %s", onnx_path)
            self.backend = "onnx"
        else:
            raise RuntimeError("Không thể load model RKNN hoặc ONNX.")

    # Nạp tệp model RKNN và khởi tạo runtime suy luận trên phần cứng.
    def _try_load_rknn(self, model_path: str) -> bool:
        # Bắt lỗi thiếu thư viện rknnlite hoặc khởi tạo NPU thất bại để fallback sang suy luận bằng ONNX Runtime.
        try:
            from rknnlite.api import RKNNLite  # type: ignore
            rknn = RKNNLite()
            ret = rknn.load_rknn(model_path)
            if ret != 0:
                return False
            ret = rknn.init_runtime()
            if ret != 0:
                return False
            self.model = rknn
            return True
        except (ImportError, Exception) as exc:  # noqa: BLE001
            logger.debug("[PoseDetector] RKNN unavailable: %s", exc)
            return False

    # Cấu hình luồng và khởi tạo phiên suy luận ONNX Runtime cho model tư thế.
    def _try_load_onnx(self, model_path: str) -> bool:
        # Bắt lỗi cấu hình luồng, nạp file ONNX hoặc provider phần cứng để trả False báo không thể khởi tạo model.
        try:
            import os
            import onnxruntime as ort  # type: ignore
            sess_options = ort.SessionOptions()
            sess_options.intra_op_num_threads = max(1, int(os.getenv("AI_NUM_THREADS", "2")))
            sess_options.inter_op_num_threads = 1
            sess_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            sess_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            avail = ort.get_available_providers()
            providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in avail] or ["CPUExecutionProvider"]
            self.model = ort.InferenceSession(
                model_path, sess_options=sess_options, providers=providers
            )
            return True
        except Exception as exc:  # noqa: BLE001
            logger.error("[PoseDetector] ONNX load failed: %s", exc)
            return False

    # ------------------------------------------------------------------
    # Inference
    # ------------------------------------------------------------------

    def detect(self, frame: np.ndarray, now: Optional[float] = None) -> PoseResult:
        """
        Chạy inference trên một frame BGR numpy array.
        now: timestamp của frame (giây); mặc định time.time(). Truyền vào khi đọc video file.
        Trả về PoseResult.
        """
        # Chặn gọi suy luận khung hình khi model tư thế chưa được nạp, buộc caller phải gọi load_model trước.
        if self.model is None:
            raise RuntimeError("Model chưa được load. Gọi load_model() trước.")

        preprocessed = self._preprocess(frame)

        if self.backend == "rknn":
            raw_output = self._infer_rknn(preprocessed)
        else:
            raw_output = self._infer_onnx(preprocessed)

        all_bboxes, all_keypoints, scores = self._postprocess(raw_output, frame.shape)
        if now is None:
            now = time.time()

        # ByteTrack: tracker nhận cả detection điểm thấp, phần còn lại chỉ dùng detection điểm cao
        kps_tuples = [
            [(kp.x, kp.y, kp.confidence) for kp in kps]
            for kps in all_keypoints
        ]
        active_tracks = self.tracker.update(
            all_bboxes, kps_tuples, now=now, raw_frame=frame, scores=scores
        )
        high = [i for i, s in enumerate(scores) if s >= self.conf_threshold]
        bboxes = [all_bboxes[i] for i in high]
        keypoints_list = [all_keypoints[i] for i in high]

        # Đánh giá sự kiện ngã & bất động kéo dài từ các track (lọc khách nếu đã có hồ sơ người cao tuổi)
        has_enrolled_elderly = bool(
            getattr(self.tracker, "face_manager", None) and self.tracker.face_manager.enrolled_elderly
        )
        is_fall_detected = False
        is_immobile_detected = False
        track_confidences = []

        for track in active_tracks:
            track_confidences.append(track.confidence)
            can_alert_track = track.is_elderly or not has_enrolled_elderly
            # Chỉ báo khi kinematics đã xác nhận FALLEN (giữ tư thế thấp đủ min_fallen_duration);
            # FALLING chỉ là nghi ngờ, cúi người nhanh cũng vào trạng thái này.
            if track.is_fall_alerted:
                track.is_fall_alerted = False  # Reset cờ kích hoạt sau khi đọc
                if can_alert_track:
                    is_fall_detected = True

            if track.is_stroke_alerted or track.posture_state == PostureState.IMMOBILE:
                track.is_stroke_alerted = False
                if can_alert_track:
                    is_immobile_detected = True

        # Fallback kiểm tra tĩnh chỉ chạy khi chưa đăng ký hồ sơ người cao tuổi
        if not active_tracks and bboxes and not has_enrolled_elderly:
            is_fall_detected = self._analyze_fall(bboxes, keypoints_list)

        # Làm mờ khuôn mặt thời gian thực (bảo vệ quyền riêng tư người cao tuổi)
        anonymized = None
        if self.enable_face_blur:
            anonymized = blur_faces(frame, all_keypoints)

        max_conf = max(
            track_confidences
            if track_confidences
            else [kp.confidence for kps in keypoints_list for kp in kps],
            default=0.0,
        )

        return PoseResult(
            timestamp=now,
            person_count=len(active_tracks) if active_tracks else len(bboxes),
            is_fall_detected=is_fall_detected,
            bounding_boxes=bboxes,
            keypoints=keypoints_list,
            confidence=float(max_conf),
            raw_frame=frame,
            is_immobile_detected=is_immobile_detected,
            tracks=active_tracks,
            anonymized_frame=anonymized,
        )


    def _preprocess(self, frame: np.ndarray) -> np.ndarray:
        """Resize + normalize frame về input model."""
        import cv2  # type: ignore
        resized = cv2.resize(frame, self.input_shape)
        rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
        normalized = rgb.astype(np.float32) / 255.0
        return np.expand_dims(normalized, axis=0)  # (1, H, W, 3)

    # Chạy suy luận mô hình RKNN với dữ liệu đầu vào và trả về kết quả.
    def _infer_rknn(self, inputs: np.ndarray) -> List:
        # Kiểm tra model RKNN đã được khởi tạo trước khi đẩy tensor vào NPU để tránh lỗi gọi trên None.
        if self.model is None:
            raise RuntimeError("Model RKNN chưa được load.")
        outputs = self.model.inference(inputs=[inputs])
        return outputs

    # Chuyển trục dữ liệu sang NCHW và chạy suy luận trên phiên ONNX Runtime.
    def _infer_onnx(self, inputs: np.ndarray) -> List:
        # Chặn chạy suy luận ONNX khi model chưa được nạp và báo lỗi RuntimeError ngay trước khi lấy tensor đầu vào
        if self.model is None:
            raise RuntimeError("Model ONNX chưa được load.")
        input_name = self.model.get_inputs()[0].name
        # ONNX expects (1, 3, H, W)
        inputs_t = np.transpose(inputs, (0, 3, 1, 2))
        outputs = self.model.run(None, {input_name: inputs_t})
        return outputs

    def _postprocess(
        self,
        raw_output: List,
        original_shape: Tuple,
    ) -> Tuple[List, List, List[float]]:
        """
        Parse YOLOv8-Pose output thành (bboxes, keypoints, scores), giữ mọi detection
        có score >= track_low_threshold, sắp xếp theo score giảm dần.
        """
        import cv2  # type: ignore

        bboxes: List[Tuple[float, float, float, float]] = []
        keypoints_list: List[List[Keypoint]] = []
        det_scores: List[float] = []

        if raw_output is None or len(raw_output) == 0:
            return bboxes, keypoints_list, det_scores

        output = raw_output[0]  # shape: (1, 56, 8400)
        if output is None or len(output) == 0:
            return bboxes, keypoints_list, det_scores

        h_orig, w_orig = original_shape[:2]
        h_in, w_in = self.input_shape

        # Transpose từ (56, 8400) sang (8400, 56)
        preds = np.transpose(output[0])
        scores = preds[:, 4]
        mask = scores >= self.track_low_threshold
        filtered_preds = preds[mask]

        if len(filtered_preds) == 0:
            return bboxes, keypoints_list, det_scores

        raw_boxes = []
        confidences = []
        for row in filtered_preds:
            cx, cy, w, h = row[:4]
            raw_boxes.append([int(cx - w / 2), int(cy - h / 2), int(w), int(h)])
            confidences.append(float(row[4]))

        nms_indices = cv2.dnn.NMSBoxes(raw_boxes, confidences, self.track_low_threshold, 0.45)
        if len(nms_indices) == 0:
            return bboxes, keypoints_list, det_scores

        for i in nms_indices:
            row = filtered_preds[i]
            cx, cy, w, h = row[:4]

            # Scale box về kích thước ảnh gốc
            x1 = max(0.0, float(cx - w / 2) * w_orig / w_in)
            y1 = max(0.0, float(cy - h / 2) * h_orig / h_in)
            x2 = min(float(w_orig), float(cx + w / 2) * w_orig / w_in)
            y2 = min(float(h_orig), float(cy + h / 2) * h_orig / h_in)
            bboxes.append((x1, y1, x2, y2))
            det_scores.append(float(row[4]))

            # 17 keypoints (x, y, conf)
            kps: List[Keypoint] = []
            kp_data = row[5:]
            for k in range(0, 17 * 3, 3):
                kp_x = float(kp_data[k]) * w_orig / w_in
                kp_y = float(kp_data[k + 1]) * h_orig / h_in
                kp_conf = float(kp_data[k + 2])
                kps.append(Keypoint(x=kp_x, y=kp_y, confidence=kp_conf))
            keypoints_list.append(kps)

        return bboxes, keypoints_list, det_scores

    # ------------------------------------------------------------------
    # Fall Detection Logic
    # ------------------------------------------------------------------

    def _analyze_fall(
        self,
        bboxes: List[Tuple[float, float, float, float]],
        keypoints_list: List[List[Keypoint]],
    ) -> bool:
        """
        Phân tích tư thế để phát hiện té ngã.
        Tiêu chí: bounding box nằm ngang (width > height) kết hợp
        với keypoints vai & hông gần ngang bằng nhau.
        """
        fall_detected_this_frame = False

        for i, (x1, y1, x2, y2) in enumerate(bboxes):
            w = x2 - x1
            h = y2 - y1
            if h == 0:
                continue

            # Kiểm tra tỷ lệ bounding box
            if (w / h) > (1.0 / self.horizontal_ratio_threshold):
                fall_detected_this_frame = True
                break

            # Kiểm tra keypoints nếu có
            if i < len(keypoints_list) and len(keypoints_list[i]) >= 12:
                kps = keypoints_list[i]
                # Keypoint indices (COCO): 5=left_shoulder, 6=right_shoulder,
                # 11=left_hip, 12=right_hip
                shoulder_y = (kps[5].y + kps[6].y) / 2
                hip_y = (kps[11].y + kps[12].y) / 2
                # Nếu vai và hông gần ngang bằng -> ngã
                if abs(shoulder_y - hip_y) < (h * 0.2):
                    fall_detected_this_frame = True
                    break

        if fall_detected_this_frame:
            self._fall_frame_counter += 1
        else:
            self._fall_frame_counter = max(0, self._fall_frame_counter - 1)

        return self._fall_frame_counter >= self.consecutive_frames

    # ------------------------------------------------------------------
    # Cleanup
    # ------------------------------------------------------------------

    def release(self) -> None:
        """Giải phóng tài nguyên model."""
        if self.model and self.backend == "rknn":
            self.model.release()
        self.model = None
        logger.info("[PoseDetector] Resources released.")
