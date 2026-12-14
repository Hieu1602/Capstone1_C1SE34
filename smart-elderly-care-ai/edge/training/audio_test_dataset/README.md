# Audio Fall Detection Test Dataset (190 mẫu thực tế, 0 trùng lặp)

Thư mục chứa dữ liệu kiểm thử (`.wav`, chuẩn hóa về 16 kHz mono khi chạy `edge/training/evaluate_audio.py`).
File `.wav` trong thư mục này được ignore khỏi git (`.gitignore`); chỉ giữ `metadata.csv` và `README.md`.

## Phân bổ các lớp (Test Set = 195 mẫu; Validation Set tách biệt = 111 mẫu, 0 trùng MD5 / speaker)
- `impact/` (**15 mẫu**): Tiếng ngã va đập (`charanya78/fall_detection_audios/Falls`).
- `scream/` (**39 mẫu**): Tiếng hét người (29 `Varun-310/SCREAM/positive` + 10 `OpenSLR SLR99/screaming`).
- `groaning/` (**25 mẫu**): Tiếng rên rỉ người lớn (`OpenSLR SLR99/moaning`, 25 người nói tách biệt với 20 mẫu trong Validation).
- `crying/` (**25 mẫu**): Tiếng khóc (15 `ESC-50/crying_baby` + 10 `OpenSLR SLR99/crying` người lớn).
- `crash/` (**10 mẫu**): Tiếng đổ vỡ (`ESC-50/glass_breaking`).
- `normal/` (**43 mẫu**): Sinh hoạt bình thường (`Non_Falls` 19 + `ESC-50` 16 + `SLR99` ho/thở dài 8).
- `normal_speech/` (**38 mẫu**): Hội thoại bình thường (18 tiếng Anh `Varun-310/SCREAM` + **20 tiếng Việt thật `doof-ferb/fpt_fosd`**).
- `emergency_keyword/` (**0 mẫu — chưa có dữ liệu tiếng Việt khẩn cấp công khai**): Cần thu âm thực tế (16 kHz mono WAV) các câu:
  - Cầu cứu: *"Cứu tôi với"*, *"Giúp tôi với"*, *"Tôi bị ngã"*, *"Có ai không"*, *"Đỡ tôi dậy"*
  - Đau đớn: *"Đau quá"*, *"Tôi không đứng dậy được"*
  - Hard negative tiếng Việt: *"Đi qua ngã tư đường"*, *"Hôm nay trời đẹp"*, *"Tôi đang xem tivi"*

Sau khi bổ sung file `.wav`, cập nhật `metadata.csv` và chạy:
```powershell
.\.venv\Scripts\python.exe edge\training\evaluate_audio.py
```
