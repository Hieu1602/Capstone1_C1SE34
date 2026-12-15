"""
TỔNG QUAN FILE: utils.py (edge/src/ai/vision)
- Vai trò: Tiện ích xử lý ảnh & hình học tư thế cho AI Vision (`draw_text_vi` vẽ tiếng Việt có dấu qua Pillow, `blur_faces` che mặt bảo vệ riêng tư, NMS và tính góc/tâm khung xương COCO).
- Ai gọi / Nơi sử dụng: `pose_detector.py`, `kinematics.py`, `EdgeApp` và luồng hiển thị/lưu bằng chứng camera.
- Luồng dữ liệu: Nhận frame BGR `np.ndarray` và keypoints COCO 17 điểm -> chú thích nhãn tiếng Việt có dấu hoặc làm mờ vùng đầu trước khi xuất ảnh.
"""

from pathlib import Path
from typing import Any, List, Optional, Tuple
import unicodedata
import numpy as np
import logging

logger = logging.getLogger(__name__)

_FONT_CACHE: dict[int, Any] = {}


def _get_unicode_font(font_size: int = 18) -> Any:
    """Nạp font TrueType hỗ trợ tiếng Việt (cache theo kích thước)."""
    if font_size in _FONT_CACHE:
        return _FONT_CACHE[font_size]
    # Bắt lỗi ImportError khi thiếu thư viện Pillow để đánh dấu cache font rỗng thay vì làm sập luồng vẽ chữ
    try:
        from PIL import ImageFont  # type: ignore
    except ImportError:
        _FONT_CACHE[font_size] = None
        return None

    candidates = (
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/tahoma.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    )
    font = None
    for path in candidates:
        if Path(path).is_file():
            # Thử nạp từng file font hệ thống và bỏ qua đường dẫn lỗi để fallback sang font khả dụng tiếp theo
            try:
                font = ImageFont.truetype(path, font_size)
                break
            except Exception:
                continue
    _FONT_CACHE[font_size] = font
    return font


def _strip_accents(text: str) -> str:
    """Chuyển tiếng Việt có dấu sang ASCII khi thiếu Pillow/font TTF."""
    text = text.replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def draw_text_vi(
    img: np.ndarray,
    text: str,
    org: Tuple[int, int],
    color: Tuple[int, int, int] = (0, 255, 0),
    font_size: int = 18,
) -> None:
    """Vẽ chữ tiếng Việt có dấu lên frame BGR (tọa độ org là góc dưới-trái giống cv2.putText)."""
    import cv2  # type: ignore

    font = _get_unicode_font(font_size)
    if font is None:
        cv2.putText(img, _strip_accents(text), org, cv2.FONT_HERSHEY_SIMPLEX, font_size / 30.0, color, 2)
        return

    from PIL import Image, ImageDraw  # type: ignore

    h_img, w_img = img.shape[:2]
    dummy = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    l, t, r, b = dummy.textbbox((0, 0), text, font=font, stroke_width=2)
    tw, th = max(1, r - l + 4), max(1, b - t + 4)

    x1 = max(0, org[0] - 2)
    y2 = min(h_img, org[1] + 4)
    y1 = max(0, y2 - th - 4)
    x2 = min(w_img, x1 + tw + 4)
    if x2 <= x1 or y2 <= y1:
        return

    roi = Image.fromarray(cv2.cvtColor(img[y1:y2, x1:x2], cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(roi)
    rgb_color = (color[2], color[1], color[0])
    draw.text((2 - l, 2 - t), text, font=font, fill=rgb_color, stroke_width=2, stroke_fill=(0, 0, 0))
    img[y1:y2, x1:x2] = cv2.cvtColor(np.asarray(roi), cv2.COLOR_RGB2BGR)

# COCO 17 Keypoint names for reference
COCO_KEYPOINTS = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
]

# Skeleton connections for visualization
SKELETON_CONNECTIONS: List[Tuple[int, int]] = [
    (0, 1), (0, 2), (1, 3), (2, 4),           # Head
    (5, 6), (5, 7), (7, 9), (6, 8), (8, 10),  # Arms
    (5, 11), (6, 12), (11, 12),                # Torso
    (11, 13), (13, 15), (12, 14), (14, 16),    # Legs
]


def blur_faces(
    frame: np.ndarray,
    keypoints_list: List,
    kernel_size: Tuple[int, int] = (51, 51),
    sigma: float = 30.0,
) -> np.ndarray:
    """
    Làm mờ khuôn mặt người cao tuổi để bảo vệ quyền riêng tư (Privacy Preservation).
    Trích xuất từ vị trí 5 keypoints vùng đầu (nose, eyes, ears) của COCO Pose.
    """
    # Bắt lỗi ImportError nếu môi trường thiếu OpenCV để trả về khung hình gốc và bỏ qua bước vẽ khung xương
    try:
        import cv2  # type: ignore
    except ImportError:
        return frame

    if not keypoints_list:
        return frame

    h_img, w_img = frame.shape[:2]
    blurred = frame.copy()

    for kps in keypoints_list:
        # Lấy 5 keypoints vùng đầu: 0=nose, 1=left_eye, 2=right_eye, 3=left_ear, 4=right_ear
        head_pts = []
        for i in range(min(5, len(kps))):
            kp = kps[i]
            # Keypoint object hoặc tuple (x, y, conf)
            if hasattr(kp, "confidence"):
                conf = float(kp.confidence)
                x = float(kp.x)
                y = float(kp.y)
            else:
                conf = float(kp[2]) if len(kp) > 2 else 0.0
                x = float(kp[0])
                y = float(kp[1])
            if conf > 0.25:
                head_pts.append((x, y))

        if not head_pts:
            continue

        xs = [p[0] for p in head_pts]
        ys = [p[1] for p in head_pts]

        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)

        head_w = max(max_x - min_x, 30.0)
        head_h = max(max_y - min_y, 30.0)

        # Mở rộng vùng mặt thêm margin 40% để che trọn khuôn mặt
        margin_x = head_w * 0.4
        margin_y = head_h * 0.5

        x1 = max(0, int(min_x - margin_x))
        y1 = max(0, int(min_y - margin_y))
        x2 = min(w_img, int(max_x + margin_x))
        y2 = min(h_img, int(max_y + margin_y))

        if x2 > x1 and y2 > y1:
            face_roi = blurred[y1:y2, x1:x2]
            face_roi = cv2.GaussianBlur(face_roi, kernel_size, sigma)
            blurred[y1:y2, x1:x2] = face_roi

    return blurred


def draw_pose(
    frame: np.ndarray,
    keypoints: List,
    bboxes: List[Tuple[float, float, float, float]],
    is_fall: bool = False,
    tracks: Optional[List] = None,
    has_enrolled_elderly: bool = False,
) -> np.ndarray:
    """
    Vẽ skeleton, bounding box và trạng thái tracking lên frame để hiển thị.

    Args:
        frame: BGR numpy array
        keypoints: List of Keypoint lists (one per person)
        bboxes: Bounding boxes (x1,y1,x2,y2)
        is_fall: True nếu phát hiện té ngã (vẽ màu đỏ)
        tracks: Danh sách TrackedPerson (nếu có)
    """
    # Bắt lỗi thiếu OpenCV khi vẽ trực quan hóa tư thế để ghi cảnh báo và trả nguyên khung hình gốc
    try:
        import cv2  # type: ignore
    except ImportError:
        logger.warning("OpenCV not available, skipping visualization.")
        return frame

    output = frame.copy()
    color_normal   = (0, 255, 0)     # Green
    color_fall     = (0, 0, 255)     # Red
    color_immobile = (0, 140, 255)   # Orange (Cảnh báo đột quỵ/bất động)
    color_kp       = (255, 200, 0)   # Cyan/Yellow

    def _box_iou(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
        ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
        ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
        inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
        if inter <= 0.0:
            return 0.0
        area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
        area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
        return inter / (area_a + area_b - inter + 1e-6)

    # Khớp track với bbox theo IoU (1-1 greedy) vì thứ tự tracks và bboxes có thể khác nhau.
    used_tracks: set[int] = set()

    for i, (x1, y1, x2, y2) in enumerate(bboxes):
        current_track = None
        if tracks:
            best_idx = -1
            best_iou = 0.3
            for idx, tr in enumerate(tracks):
                if idx in used_tracks or not getattr(tr, "bbox", None):
                    continue
                iou = _box_iou((x1, y1, x2, y2), tr.bbox)
                if iou > best_iou:
                    best_iou = iou
                    best_idx = idx
            if best_idx >= 0:
                used_tracks.add(best_idx)
                current_track = tracks[best_idx]

        # Xác định màu sắc và nhãn
        color = color_normal
        label = "Person"

        if current_track:
            state = getattr(current_track, "posture_state", "STANDING")
            state_val = getattr(state, "value", str(state))
            track_id = getattr(current_track, "track_id", i + 1)
            is_elderly = getattr(current_track, "is_elderly", False)
            person_name = getattr(current_track, "person_name", f"ID:{track_id}")
            is_guest = has_enrolled_elderly and not is_elderly

            if is_guest:
                # Khách / Người nhà: giữ nguyên tracking bình thường, không tô đỏ/cam và không phát cảnh báo
                color = (255, 220, 50)
                if state_val in ("FALLEN", "FALLING", "IMMOBILE"):
                    label = f"ID:{track_id} [{person_name}] [Bỏ qua - Không phải NCT]"
                else:
                    label = f"ID:{track_id} [{person_name}] [{state_val}]"
            elif state_val == "FALLEN" or getattr(current_track, "is_fall_alerted", False) or (is_fall and not tracks):
                color = color_fall
                label = f"[{person_name}] [FALL DETECTED!]"
            elif state_val == "FALLING":
                # Mới nghi ngờ: chỉ báo động sau khi giữ tư thế thấp đủ min_fallen_duration.
                color = (0, 165, 255)
                label = f"[{person_name}] [FALLING? confirming...]"
            elif state_val == "IMMOBILE":
                color = color_immobile
                label = f"[{person_name}] [IMMOBILE / STROKE RISK]"
            elif is_elderly:
                color = (0, 255, 128)  # Xanh ngọc nổi bật cho Người cao tuổi
                label = f"[{person_name}] [{state_val}]"
            else:
                color = (255, 220, 50)  # Vàng cam cho Khách / Người nhà
                label = f"ID:{track_id} [{person_name}] [{state_val}]"
        elif is_fall and not has_enrolled_elderly:
            color = color_fall
            label = "FALL DETECTED!"

        cv2.rectangle(output, (int(x1), int(y1)), (int(x2), int(y2)), color, 2)
        draw_text_vi(output, label, (int(x1), max(24, int(y1) - 8)), color=color, font_size=18)

        if i < len(keypoints):
            kps = keypoints[i]
            # Draw keypoints
            for kp in kps:
                if hasattr(kp, "confidence"):
                    conf = float(kp.confidence)
                    kx = float(kp.x)
                    ky = float(kp.y)
                else:
                    conf = float(kp[2]) if len(kp) > 2 else 0.0
                    kx = float(kp[0])
                    ky = float(kp[1])
                if conf > 0.3:
                    cv2.circle(output, (int(kx), int(ky)), 3, color_kp, -1)

            # Draw skeleton
            for (a, b) in SKELETON_CONNECTIONS:
                if a < len(kps) and b < len(kps):
                    ka, kb = kps[a], kps[b]
                    ca = float(ka.confidence) if hasattr(ka, "confidence") else (float(ka[2]) if len(ka) > 2 else 0.0)
                    cb = float(kb.confidence) if hasattr(kb, "confidence") else (float(kb[2]) if len(kb) > 2 else 0.0)
                    if ca > 0.3 and cb > 0.3:
                        ax = float(ka.x) if hasattr(ka, "x") else float(ka[0])
                        ay = float(ka.y) if hasattr(ka, "y") else float(ka[1])
                        bx = float(kb.x) if hasattr(kb, "x") else float(kb[0])
                        by = float(kb.y) if hasattr(kb, "y") else float(kb[1])
                        pt_a = (int(ax), int(ay))
                        pt_b = (int(bx), int(by))
                        cv2.line(output, pt_a, pt_b, color, 2)

    return output



def nms(
    boxes: List[Tuple[float, float, float, float]],
    scores: List[float],
    iou_threshold: float = 0.45,
) -> List[int]:
    """
    Non-Maximum Suppression.

    Returns:
        List of indices of boxes to keep.
    """
    if not boxes:
        return []

    x1 = np.array([b[0] for b in boxes])
    y1 = np.array([b[1] for b in boxes])
    x2 = np.array([b[2] for b in boxes])
    y2 = np.array([b[3] for b in boxes])
    sc = np.array(scores)

    areas = (x2 - x1 + 1) * (y2 - y1 + 1)
    order = sc.argsort()[::-1]

    keep: List[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        inter_x1 = np.maximum(x1[i], x1[order[1:]])
        inter_y1 = np.maximum(y1[i], y1[order[1:]])
        inter_x2 = np.minimum(x2[i], x2[order[1:]])
        inter_y2 = np.minimum(y2[i], y2[order[1:]])
        inter_area = np.maximum(0.0, inter_x2 - inter_x1 + 1) * \
                     np.maximum(0.0, inter_y2 - inter_y1 + 1)
        iou = inter_area / (areas[i] + areas[order[1:]] - inter_area)
        inds = np.where(iou <= iou_threshold)[0]
        order = order[inds + 1]

    return keep


def letterbox(
    image: np.ndarray,
    target_size: Tuple[int, int] = (640, 640),
    color: Tuple[int, int, int] = (114, 114, 114),
) -> Tuple[np.ndarray, float, Tuple[int, int]]:
    """
    Resize với letterbox padding để giữ tỷ lệ khung hình.

    Returns:
        (padded_image, scale_ratio, (pad_left, pad_top))
    """
    # Bắt lỗi thiếu OpenCV khi tiền xử lý kích thước ảnh để trả về ảnh gốc cùng tỷ lệ scale mặc định
    try:
        import cv2  # type: ignore
    except ImportError:
        return image, 1.0, (0, 0)

    h, w = image.shape[:2]
    th, tw = target_size
    ratio = min(th / h, tw / w)
    new_h, new_w = int(h * ratio), int(w * ratio)

    resized = cv2.resize(image, (new_w, new_h))

    pad_left = (tw - new_w) // 2
    pad_top  = (th - new_h) // 2

    padded = np.full((th, tw, 3), color, dtype=np.uint8)
    padded[pad_top:pad_top + new_h, pad_left:pad_left + new_w] = resized

    return padded, ratio, (pad_left, pad_top)


def scale_coords(
    coords: Tuple[float, float, float, float],
    original_shape: Tuple[int, int],
    input_shape: Tuple[int, int] = (640, 640),
    ratio: float = 1.0,
    pad: Tuple[int, int] = (0, 0),
) -> Tuple[float, float, float, float]:
    """
    Chuyển đổi tọa độ từ không gian model về không gian ảnh gốc.
    """
    x1, y1, x2, y2 = coords
    x1 = (x1 - pad[0]) / ratio
    y1 = (y1 - pad[1]) / ratio
    x2 = (x2 - pad[0]) / ratio
    y2 = (y2 - pad[1]) / ratio

    # Clamp
    x1 = max(0.0, min(x1, original_shape[1]))
    y1 = max(0.0, min(y1, original_shape[0]))
    x2 = max(0.0, min(x2, original_shape[1]))
    y2 = max(0.0, min(y2, original_shape[0]))

    return x1, y1, x2, y2
