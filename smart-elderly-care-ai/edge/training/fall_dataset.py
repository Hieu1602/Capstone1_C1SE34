"""
TỔNG QUAN FILE:
Tiện ích quét và gán nhãn thư mục video dataset (GMDCSA-24, UBFC-ImViA và video tự quay) dùng chung cho `train_fall_detector.py`, `train_fall_sequence.py` và `evaluate_fall_videos.py`.
Tự động tách nhóm hard-negative (`sleeping`, `bending`, `sitting`, `exercising`, `imvia_adl`) dựa trên CSV/TXT mô tả hành động.

fall_dataset.py
Liệt kê video té ngã / không té ngã từ cấu trúc thư mục, dùng chung cho train và evaluate.

Nhãn suy ra từ annotation hoặc tên thư mục cha của video (không phân biệt hoa thường):
- GMDCSA-24: `Subject */Fall/*.mp4` -> nhãn 1, loại "fall"; `Subject */ADL/*.mp4` -> nhãn 0, phân nhóm theo `ADL.csv`.
- UBFC-ImViA: `<Scene>/Videos/*.avi` kèm `<Scene>/Annotation_files/<stem>.txt`:
  + Nếu 2 dòng đầu là `start_frame`, `end_frame` > 0 -> nhãn 1, loại "fall".
  + Ngược lại (`0, 0` hoặc bắt đầu bằng bbox) -> nhãn 0, loại "imvia_adl".
  + Video ImViA chưa có file `.txt` (vd `Lecture_room/`, `Office/`) được bỏ qua để tránh gán sai nhãn.
- Video tự quay (`custom/fall/*.mp4`, `custom/hard_negative/<loại>/*.mp4`, `custom/normal/*.mp4`).
"""

import csv
from functools import lru_cache
from pathlib import Path
import re
from typing import Dict, List, Optional, Tuple

VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv"}

# Hard negative trong GMDCSA-24 ADL, suy từ cột Description của Subject */ADL.csv (thứ tự = ưu tiên)
GMDCSA_HARD_NEGATIVE_KEYWORDS = (
    ("sleeping", ("sleep",)),
    ("bending", ("pick", "bend")),
    ("sitting", ("sitting on the ground", "sitting on the floor", "sitting down", "sit")),
    ("exercising", ("exercis", "yoga", "push-up")),
)

FALL_SPAN_RE = re.compile(r"Fall(?:ing)?[^[]*\[([\d.]+)\s+to\s+([\d.]+)\]", re.IGNORECASE)


@lru_cache(maxsize=None)
def _gmdcsa_descriptions(csv_path: Path) -> Dict[str, str]:
    """{tên file video: mô tả} từ CSV nhãn GMDCSA-24 (cột 1 = File Name, cột 5 = Description)."""
    if not csv_path.is_file():
        return {}
    with open(csv_path, encoding="utf-8-sig", errors="replace", newline="") as f:
        return {row[0].strip(): row[4].lower() for row in csv.reader(f) if len(row) > 4}


@lru_cache(maxsize=None)
def _gmdcsa_fall_spans(csv_path: Path) -> Dict[str, List[Tuple[float, float]]]:
    """{tên file video: [(t_start, t_end), ...]} từ Fall.csv của GMDCSA-24."""
    if not csv_path.is_file():
        return {}
    spans: Dict[str, List[Tuple[float, float]]] = {}
    with open(csv_path, encoding="utf-8-sig", errors="replace", newline="") as f:
        for row in csv.reader(f):
            if len(row) < 6:
                continue
            fname = row[0].strip()
            found = [(float(a), float(b)) for a, b in FALL_SPAN_RE.findall(row[5])]
            if found:
                spans[fname] = found
    return spans


def _imvia_annotation_path(video: Path) -> Optional[Path]:
    """Trả về đường dẫn file annotation `.txt` nếu video thuộc cấu trúc UBFC-ImViA."""
    if video.parent.name.lower() == "videos":
        for ann_name in ("Annotation_files", "Annotations_files"):
            ann_dir = video.parent.parent / ann_name
            if ann_dir.is_dir():
                return ann_dir / f"{video.stem}.txt"
    return None


def _is_unlabeled_imvia(video: Path) -> bool:
    """Nhận diện các video ImViA chưa có file nhãn `.txt` (như Lecture_room, Office) để bỏ qua."""
    parts_lower = [part.lower() for part in video.parts]
    if any("imvia" in part or "ubfc" in part for part in parts_lower):
        ann = _imvia_annotation_path(video)
        return ann is None or not ann.is_file()
    return False


@lru_cache(maxsize=None)
def _parse_imvia_fall_frames(ann_path: Path) -> Optional[Tuple[int, int]]:
    """Trả về `(start_frame, end_frame)` (1-based) nếu có té ngã trong ImViA, ngược lại trả `None`."""
    if not ann_path.is_file():
        return None
    lines = []
    with open(ann_path, encoding="utf-8-sig", errors="replace") as f:
        for raw in f:
            s = raw.strip()
            if s:
                lines.append(s)
            if len(lines) >= 2:
                break
    if len(lines) >= 2 and "," not in lines[0] and "," not in lines[1]:
        try:
            start_f, end_f = int(lines[0]), int(lines[1])
            if start_f > 0 and end_f >= start_f:
                return (start_f, end_f)
        except ValueError:
            return None
    return None


def get_fall_intervals_sec(video: Path, fps: float) -> Tuple[List[Tuple[float, float]], str]:
    """
    Trả về `(intervals_sec, source_format)` cho video té ngã:
    - `source_format` là `'gmdcsa'`, `'imvia'`, hoặc `'generic'`.
    """
    ann_path = _imvia_annotation_path(video)
    if ann_path is not None:
        frames = _parse_imvia_fall_frames(ann_path)
        if frames is None:
            return [], "imvia"
        safe_fps = fps if fps > 0 else 25.0
        s_f, e_f = frames
        return [(max(0.0, (s_f - 1) / safe_fps), e_f / safe_fps)], "imvia"

    fall_csv = video.parent.parent / "Fall.csv"
    if video.parent.name.lower() == "fall" and fall_csv.is_file():
        return _gmdcsa_fall_spans(fall_csv).get(video.name, []), "gmdcsa"

    return [], "generic"


# Xác định nhãn danh mục cho video, tách thêm hard-negative từ mô tả trong ADL.csv hoặc nhãn ImViA.
def _category(video: Path) -> Optional[str]:
    ann_path = _imvia_annotation_path(video)
    if ann_path is not None:
        if not ann_path.is_file():
            return None
        return "fall" if _parse_imvia_fall_frames(ann_path) is not None else "imvia_adl"

    if _is_unlabeled_imvia(video):
        return None

    category = video.parent.name.lower()
    if category == "adl":
        desc = _gmdcsa_descriptions(video.parent.parent / "ADL.csv").get(video.name, "")
        for name, keywords in GMDCSA_HARD_NEGATIVE_KEYWORDS:
            if any(k in desc for k in keywords):
                return name
    return category


def list_videos(root: Path) -> List[Tuple[Path, int, str]]:
    """Trả về [(đường dẫn video, nhãn 0/1, loại hoạt động)] trong root, sắp xếp theo đường dẫn."""
    items = []
    for p in sorted(Path(root).rglob("*")):
        if p.suffix.lower() in VIDEO_EXTS and p.is_file():
            category = _category(p)
            if category is None:
                continue
            items.append((p, int(category == "fall"), category))
    return items


if __name__ == "__main__":
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        for rel in ("Subject 1/Fall/01.mp4", "Subject 1/ADL/01.mp4", "Subject 2/ADL/01.mp4", "Subject 2/ADL/02.mp4",
                    "custom/hard_negative/sleeping/a.MP4", "custom/fall/b.avi", "custom/notes.txt",
                    "UBFC-ImViA-Fall-Detection/Home_01/Videos/video (1).avi",
                    "UBFC-ImViA-Fall-Detection/Home_02/Videos/video (38).avi",
                    "UBFC-ImViA-Fall-Detection/Office/video (1).avi"):
            f = Path(d) / rel
            f.parent.mkdir(parents=True, exist_ok=True)
            f.touch()
        (Path(d) / "Subject 2/ADL.csv").write_text(
            "File Name,Length,Time,Attire,Description, Classes\n"
            "01.mp4,11,Day,Shirt,Picking up a pen from the ground and walking, Walking[0 to 1]\n"
            '02.mp4,11,Day,Shirt,"Walking; and sleeping on the bed", Sleeping[0 to 1]\n', encoding="utf-8")
        (Path(d) / "UBFC-ImViA-Fall-Detection/Home_01/Annotation_files").mkdir(parents=True, exist_ok=True)
        (Path(d) / "UBFC-ImViA-Fall-Detection/Home_01/Annotation_files/video (1).txt").write_text(
            "48\n80\n1,1,0,0,0,0\n", encoding="utf-8")
        (Path(d) / "UBFC-ImViA-Fall-Detection/Home_02/Annotation_files").mkdir(parents=True, exist_ok=True)
        (Path(d) / "UBFC-ImViA-Fall-Detection/Home_02/Annotation_files/video (38).txt").write_text(
            "0\n0\n1,1,35,15,106,140\n", encoding="utf-8")
        got = {(str(p.relative_to(d)).replace("\\", "/"), label, cat) for p, label, cat in list_videos(Path(d))}
        assert got == {("Subject 1/Fall/01.mp4", 1, "fall"), ("Subject 1/ADL/01.mp4", 0, "adl"),
                       ("Subject 2/ADL/01.mp4", 0, "bending"), ("Subject 2/ADL/02.mp4", 0, "sleeping"),
                       ("custom/hard_negative/sleeping/a.MP4", 0, "sleeping"), ("custom/fall/b.avi", 1, "fall"),
                       ("UBFC-ImViA-Fall-Detection/Home_01/Videos/video (1).avi", 1, "fall"),
                       ("UBFC-ImViA-Fall-Detection/Home_02/Videos/video (38).avi", 0, "imvia_adl")}, got
        print("fall_dataset self-check OK")
