"""
TỔNG QUAN FILE:
Tiện ích quét và gán nhãn thư mục video dataset (GMDCSA-24 và video tự quay) dùng chung cho `train_fall_detector.py` và `evaluate_fall_videos.py`.
Tự động tách nhóm hard-negative (`sleeping`, `bending`, `sitting`, `exercising`) dựa trên CSV mô tả hành động.

fall_dataset.py
Liệt kê video té ngã / không té ngã từ cấu trúc thư mục, dùng chung cho train và evaluate.

Nhãn suy ra từ tên thư mục cha của video (không phân biệt hoa thường):
- "fall"                    -> nhãn 1, loại "fall"
- thư mục khác (ADL, normal, sleeping, bending, sitting, ...) -> nhãn 0, loại = tên thư mục

Hỗ trợ cả GMDCSA-24 (Subject */Fall|ADL/*.mp4) và dữ liệu tự quay
(custom/fall/*.mp4, custom/hard_negative/<loại>/*.mp4, custom/normal/*.mp4).
"""

import csv
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Tuple

VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv"}

# Hard negative trong GMDCSA-24 ADL, suy từ cột Description của Subject */ADL.csv (thứ tự = ưu tiên)
GMDCSA_HARD_NEGATIVE_KEYWORDS = (
    ("sleeping", ("sleep",)),
    ("bending", ("pick", "bend")),
    ("sitting", ("sitting on the ground", "sitting on the floor", "sitting down", "sit")),
    ("exercising", ("exercis", "yoga", "push-up")),
)


@lru_cache(maxsize=None)
def _gmdcsa_descriptions(csv_path: Path) -> Dict[str, str]:
    """{tên file video: mô tả} từ CSV nhãn GMDCSA-24 (cột 1 = File Name, cột 5 = Description)."""
    if not csv_path.is_file():
        return {}
    with open(csv_path, encoding="utf-8-sig", errors="replace", newline="") as f:
        return {row[0].strip(): row[4].lower() for row in csv.reader(f) if len(row) > 4}


# Xác định nhãn danh mục cho video, tách thêm hard-negative từ mô tả trong ADL.csv.
def _category(video: Path) -> str:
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
            items.append((p, int(category == "fall"), category))
    return items


if __name__ == "__main__":
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        for rel in ("Subject 1/Fall/01.mp4", "Subject 1/ADL/01.mp4", "Subject 2/ADL/01.mp4", "Subject 2/ADL/02.mp4",
                    "custom/hard_negative/sleeping/a.MP4", "custom/fall/b.avi", "custom/notes.txt"):
            f = Path(d) / rel
            f.parent.mkdir(parents=True, exist_ok=True)
            f.touch()
        (Path(d) / "Subject 2/ADL.csv").write_text(
            "File Name,Length,Time,Attire,Description, Classes\n"
            "01.mp4,11,Day,Shirt,Picking up a pen from the ground and walking, Walking[0 to 1]\n"
            '02.mp4,11,Day,Shirt,"Walking; and sleeping on the bed", Sleeping[0 to 1]\n', encoding="utf-8")
        got = {(str(p.relative_to(d)).replace("\\", "/"), label, cat) for p, label, cat in list_videos(Path(d))}
        assert got == {("Subject 1/Fall/01.mp4", 1, "fall"), ("Subject 1/ADL/01.mp4", 0, "adl"),
                       ("Subject 2/ADL/01.mp4", 0, "bending"), ("Subject 2/ADL/02.mp4", 0, "sleeping"),
                       ("custom/hard_negative/sleeping/a.MP4", 0, "sleeping"), ("custom/fall/b.avi", 1, "fall")}, got
        print("fall_dataset self-check OK")
