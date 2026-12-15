# Thư mục Dữ liệu Hệ thống (Datasets) – Smart Elderly Care AI

Thư mục này lưu trữ các bộ dữ liệu video, nhãn dán (labels) và dữ liệu thực nghiệm phục vụ cho việc huấn luyện, kiểm thử và đánh giá mô hình AI phát hiện té ngã trên Edge Gateway (Orange Pi 5).

> ⚠️ **Lưu ý Git:** Thư mục `data/` đã được khai báo trong `.gitignore` để tránh commit các file video dung lượng lớn (~1GB) lên GitHub repository.

---

## 1. Cấu trúc thư mục

```text
smart-elderly-care-ai/data/
├── README.md                          # Tài liệu hướng dẫn sử dụng dữ liệu
├── raw/                               # Dữ liệu video gốc (thực tế)
│   ├── GMDCSA-24/                     # Bộ dữ liệu video GMDCSA-24 (Fall Detection)
│   │   ├── Subject 1/                 # Đối tượng 1 (Thư mục Fall, ADL và nhãn CSV)
│   │   ├── Subject 2/                 # Đối tượng 2
│   │   ├── Subject 3/                 # Đối tượng 3
│   │   ├── Subject 4/                 # Đối tượng 4
│   │   ├── README.md                  # Tài liệu tác giả bộ dữ liệu
│   │   └── LICENSE                    # Giấy phép bản quyền (MIT)
│   ├── Nonverbal-Vocalization-Dataset/ # Âm thanh phi ngôn ngữ (16 lớp: screaming, moaning, crying, coughing...)
│   ├── fpt-open-speech-dataset-fosd-vietnamese/ # Giọng nói tiếng Việt FPT Open Speech Dataset (25.921 clip + transcript)
│   ├── UBFC-ImViA-Fall-Detection/     # Bộ video giám sát té ngã ImViA / Le2i (6 bối cảnh, 190 .avi, 130 .txt)
│   └── custom/                        # Video nhóm tự quay (xem mục 4)
│       ├── fall/                      # Té ngã (nhãn 1)
│       ├── normal/                    # Đi lại, đứng, sinh hoạt thường (nhãn 0)
│       └── hard_negative/             # Dễ nhầm với té ngã (nhãn 0)
│           ├── sleeping/              # Nằm xuống giường / sofa ngủ
│           ├── bending/               # Cúi nhặt đồ, buộc dây giày
│           └── sitting/               # Ngồi xuống ghế (kể cả ngồi phịch xuống)
└── processed/                         # Cache đặc trưng, metrics train, báo cáo đánh giá
```

---

## 2. Thông tin bộ dữ liệu GMDCSA-24

- **Tên:** GMDCSA-24 (*A Dataset for Human Fall Detection in Videos*)
- **Tác giả:** Ekram Alam et al.
- **Công bố:** Tạp chí *Data in Brief* (2024), DOI: [10.5281/zenodo.13354453](https://doi.org/10.5281/zenodo.13354453)
- **Nguồn:** [GitHub ekramalam/GMDCSA24](https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos)
- **Tổng số video:** ~160 video clip chia đều giữa:
  - **Fall (Té ngã):** Ngã về phía trước, phía sau, sang bên, trượt chân...
  - **ADL (Activities of Daily Living):** Đi bộ, cúi nhặt đồ, ngồi xuống, nằm nghỉ...
- **Điều kiện ánh sáng:** Đủ sáng ban ngày và ánh sáng yếu ban đêm.

---

## 3. Ứng dụng trong đồ án C1SE.34

1. **Mô phỏng nguồn Camera (RTSP / Video Test):** Sử dụng các file video trong `raw/GMDCSA-24/Subject 1/Fall/*.mp4` để nạp vào camera driver của Edge module (`edge/src/drivers/camera_driver.py`) nhằm kiểm thử quy trình phát hiện té ngã tự động.
2. **Đánh giá độ chính xác (Precision / Recall):** Chạy kiểm thử hàng loạt để đo tỷ lệ phát hiện đúng (True Positive) và tỷ lệ báo động nhầm (False Positive) của thuật toán YOLO-Pose + Fall Heuristic.
3. **Báo cáo đồ án tốt nghiệp:** Trích dẫn làm căn cứ thực nghiệm chuẩn khoa học trong thuyết minh đồ án.

---

## 4. Thu thập video tự quay & Hard Negative Samples

**Hard negative** là các hoạt động bình thường dễ bị nhận nhầm là té ngã. Đưa chúng vào train (nhãn 0) và đo báo nhầm riêng từng loại giúp hệ thống phân biệt ngã / không ngã tốt hơn.

**Nhãn lấy theo tên thư mục chứa video**: thư mục `fall` = té ngã, mọi thư mục khác = không ngã, tên thư mục = loại hoạt động trong báo cáo. Có thể thêm loại mới (ví dụ `hard_negative/lying_floor_exercise/`) mà không cần sửa code. Định dạng: `.mp4`, `.avi`, `.mov`, `.mkv`.

**Hướng dẫn quay:**
- Đặt camera **đúng góc và độ cao như khi lắp thật** (thường 2–2.5m, chếch xuống), cả ban ngày và đèn yếu ban đêm.
- Mỗi clip 5–20 giây, **một hành động chính**, có 2–3 giây đứng/đi trước hành động và **giữ tư thế cuối ≥ 5 giây** (ngã thì nằm lại trên sàn).
- Mỗi loại tối thiểu **10–20 clip**, nhiều người đóng vai, nhiều hướng (ngã trước/sau/ngang, trượt chân, ngã từ ghế).
- Hard negative nên có biến thể "khó": nằm xuống giường nhanh, ngồi phịch xuống ghế, cúi sát sàn lâu, ngồi bệt xuống sàn.
- An toàn khi diễn ngã: dùng nệm/đệm dày, không để người cao tuổi thật diễn.

**Lệnh sử dụng** (chạy từ `smart-elderly-care-ai/`):

```bash
# Đánh giá pipeline thật (YOLOv8-Pose + ByteTrack + luật té ngã) theo từng loại -> data/processed/eval_report.json
python edge/training/evaluate_fall_videos.py                  # mặc định data/raw/custom + data/raw/GMDCSA-24
python edge/training/evaluate_fall_videos.py --rule-only      # chỉ luật động học, tắt model ML

# Train lại model ML (chia train/test theo video, báo nhầm theo loại) -> fall_classifier.pkl + training_metrics.json
python edge/training/train_fall_detector.py
```

---

## 5. Bộ dữ liệu âm thanh cho Audio AI (`Nonverbal-Vocalization-Dataset` & `FOSD Vietnamese`)

Các bộ dữ liệu âm thanh dưới đây nằm trong `data/raw/` (được gitignore tự động) phục vụ đánh giá và mở rộng bộ phân loại âm thanh khẩn cấp (`edge/training/evaluate_audio.py`, YAMNet + Zipformer tiếng Việt):

1. **`data/raw/Nonverbal-Vocalization-Dataset/`** (~77.92 MB, 727 tệp `.wav` thuộc 16 lớp):
   - **Nguồn:** [deeplyinc/Nonverbal-Vocalization-Dataset](https://github.com/deeplyinc/Nonverbal-Vocalization-Dataset) (bản mẫu công khai OpenSLR SLR99; bản đầy đủ 56.7 giờ thuộc giấy phép thương mại). Giấy phép: `CC BY-NC-ND 4.0`.
   - **Cấu trúc:** `dataset/<class_name>/*.wav` kèm `Nonverbal_Vocalization_metadata.json`.
   - **Ứng dụng:**
     - Lớp tín hiệu khẩn cấp (`DISTRESS`): `screaming` (51), `moaning` (45), `crying` (24).
     - Lớp đối chứng âm tính khó (*hard negative* tránh báo giả sinh hoạt): `coughing` (50), `throat-clearing` (54), `sneezing` (52), `sighing` (51), `panting` (44), `yawning` (48), `laughing` (25), v.v.

2. **`data/raw/fpt-open-speech-dataset-fosd-vietnamese/`** (~1,685.7 MB, 25.921 tệp `.mp3` chính + bản sao `.mp3 1..3` và `transcriptAll.txt`):
   - **Nguồn:** [Kaggle thinh127/fpt-open-speech-dataset-fosd-vietnamese](https://www.kaggle.com/datasets/thinh127/fpt-open-speech-dataset-fosd-vietnamese) (~30 giờ giọng nói tiếng Việt kèm nhãn văn bản UTF-8 và mốc thời gian).
   - **Cấu trúc:** `mp3/*.mp3` và `transcriptAll.txt` (`ten_file.mp3|noi_dung|start-end`).
   - **Ứng dụng:** Đánh giá nhận diện tiếng nói tiếng Việt (Zipformer ASR) và làm tập *hard negative* hội thoại tiếng Việt thông thường (`normal_speech`) cho Speech Gate để giảm báo giả khi nói chuyện bình thường.

---

## 6. Bộ dữ liệu video té ngã UBFC / ImViA Fall Detection Dataset

- **Vị trí:** `data/raw/UBFC-ImViA-Fall-Detection/` (~16.24 GB, đã được `.gitignore` loại trừ).
- **Tác giả / Đơn vị:** Julien Dubois, Johel Miteran — Université Bourgogne Europe / phòng thí nghiệm ImViA ([Trang gốc UBFC](https://search-data.ubfc.fr/imvia/FR-13002091000019-2024-04-09_Fall-Detection-Dataset.html)).
- **DOI & Giấy phép:** DOI [10.25666/DATAUBFC-2024-04-09](https://dx.doi.org/doi:10.25666/DATAUBFC-2024-04-09), giấy phép `CC BY-NC-SA 3.0`.
- **Thành phần đã giải nén (tổng 190 tệp `.avi` và 130 tệp nhãn `.txt`):**
  - `Coffee_room_01/`: 48 video `.avi`, 48 nhãn `.txt`
  - `Coffee_room_02/`: 22 video `.avi`, 22 nhãn `.txt`
  - `Home_01/`: 30 video `.avi`, 30 nhãn `.txt`
  - `Home_02/`: 30 video `.avi`, 30 nhãn `.txt`
  - `Lecture_room/`: 27 video `.avi`
  - `Office/`: 33 video `.avi`
- **Lưu ý tích hợp huấn luyện:** Khác với `GMDCSA-24` hay `custom/` (gán nhãn theo tên thư mục cha `Fall/` / `ADL/`), bộ ImViA dùng file `.txt` ghi khoảng frame bắt đầu/kết thúc té ngã theo từng video (riêng `Lecture_room` và `Office` chỉ có video `.avi` chưa kèm file `.txt`), nên không đưa thẳng nguyên gốc vào `fall_dataset.py` nếu chưa tiền xử lý tách clip theo frame.
