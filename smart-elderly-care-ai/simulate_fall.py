#!/usr/bin/env python3
"""
================================================================================
TỔNG QUAN FILE: simulate_fall.py (smart-elderly-care-ai/)
================================================================================
- Vai trò: Công cụ dòng lệnh (CLI) giả lập sự cố té ngã khẩn cấp (`FALL_DETECTED`)
  bằng cách bắn gói tin cảnh báo JSON trực tiếp lên MQTT Broker, mô phỏng hành vi
  của Edge Camera AI / Hub tại nhà khi phát hiện người cao tuổi bị ngã.
- Ai gọi / Nơi sử dụng:
    - Được kỹ thuật viên / QA chạy thủ công từ terminal trong quá trình demo hoặc
      kiểm thử tích hợp luồng xử lý cảnh báo thời gian thực (end-to-end).
    - Ví dụ chạy:
        `python simulate_fall.py --host 127.0.0.1 --device <DEVICE_UUID> --name "Cụ Nguyễn Văn An"`
- Luồng dữ liệu & Tương tác hệ thống:
    1. Script đóng gói payload JSON chuẩn (mức độ `CRITICAL`, độ tin cậy `0.98`,
       nguồn `["camera", "face_reid"]`, đính kèm độ khớp khuôn mặt trong `notes`).
    2. Kết nối tới MQTT Broker (cổng 1883) bằng tài khoản `backend` và publish vào
       topic `care/{device_id}/alert` với QoS = 1 (đảm bảo giao ít nhất một lần).
    3. Backend MQTT Subscriber nhận bản tin -> ghi nhận sự cố mức `CRITICAL` vào CSDL
       -> phát sự kiện real-time qua WebSocket tới Mobile App & Doctor Web -> kích hoạt
       thông báo đẩy FCM (chuông báo động) tới điện thoại người thân.
================================================================================
"""

import argparse
import json
import time
import uuid
import paho.mqtt.client as mqtt


def trigger_fall(
    host: str = "127.0.0.1",
    port: int = 1883,
    device_id: str = "077c83fd-1331-45bd-97b4-c42a37de0db5",
    patient_name: str = "Cụ Nguyễn Văn An",
    similarity: float = 0.94,
    message: str | None = None,
):
    """
    Khởi tạo payload cảnh báo té ngã (`FALL_DETECTED`) và gửi lên MQTT Broker.

    Tham số:
        host: Địa chỉ IP hoặc hostname của MQTT Broker (mặc định localhost `127.0.0.1`).
        port: Cổng kết nối MQTT (mặc định `1883`).
        device_id: UUID của camera hoặc thiết bị Edge phát hiện té ngã trong CSDL.
        patient_name: Tên người cao tuổi nhận diện được qua khuôn mặt (Face Re-ID).
        similarity: Độ tương đồng khuôn mặt từ mô hình ArcFace (trong khoảng `0.0` - `1.0`).
        message: Nội dung thông báo tùy chỉnh; nếu `None` sẽ tự sinh câu cảnh báo mặc định.
    """
    # Sinh mã định danh duy nhất cho sự kiện cảnh báo lần này.
    event_id = str(uuid.uuid4())
    # Tạo thông điệp hiển thị cho người dùng nếu không truyền nội dung tùy chỉnh từ CLI.
    msg = message or f"🚨 CẢNH BÁO TÉ NGÃ: Phát hiện {patient_name} té ngã (Khớp khuôn mặt hồ sơ: {int(similarity * 100)}%)!"
    # Đóng gói metadata nhận diện khuôn mặt để backend lưu kèm vào cột `notes` dạng JSON string.
    notes_dict = {
        "patient_name": patient_name,
        "face_similarity": similarity,
        "is_patient_matched": True,
    }
    # Cấu trúc payload MQTT chuẩn mà dịch vụ MQTT Listener của Backend mong đợi.
    payload = {
        "id": event_id,
        "device_id": device_id,
        "alert_type": "FALL_DETECTED",
        "alert_level": "CRITICAL",
        "confidence": 0.98,
        "timestamp": time.time(),
        "message": msg,
        "patient_name": patient_name,
        "sources": ["camera", "face_reid"],
        "notes": json.dumps(notes_dict, ensure_ascii=False),
    }
    # Topic MQTT theo quy ước phân định theo từng thiết bị: `care/<device_id>/alert`.
    topic = f"care/{device_id}/alert"

    # Tạo MQTT client với ID ngẫu nhiên ngắn để tránh trùng phiên trên broker nếu chạy nhiều lần liên tiếp.
    client = mqtt.Client(client_id=f"fall-sim-{uuid.uuid4().hex[:6]}")
    # Xác thực với Mosquitto/MQTT Broker bằng tài khoản nội bộ hệ thống.
    client.username_pw_set("backend", "mqtt_secure_pass_123")
    print(f"Connecting to MQTT broker at {host}:{port}...")
    # Kết nối tới broker (keepalive 60s), xuất bản gói tin với QoS 1 để đảm bảo không rơi mất cảnh báo, rồi ngắt kết nối.
    client.connect(host, port, 60)
    client.publish(topic, json.dumps(payload), qos=1)
    client.disconnect()
    print("✅ Đã phát thông báo té ngã thành công!")
    print(f"   - Event ID : {event_id}")
    print(f"   - Device ID: {device_id}")
    print(f"   - Topic    : {topic}")
    print(f"   - Message  : {msg}")


# Điểm vào khi chạy script trực tiếp từ dòng lệnh: đọc tham số CLI và gọi `trigger_fall()`.
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Giả lập cảnh báo té ngã")
    parser.add_argument("--host", default="127.0.0.1", help="Địa chỉ MQTT broker (127.0.0.1 hoặc IP EC2)")
    parser.add_argument("--port", type=int, default=1883, help="Cổng MQTT broker (1883)")
    parser.add_argument("--device", default="077c83fd-1331-45bd-97b4-c42a37de0db5", help="UUID camera/thiết bị")
    parser.add_argument("--name", default="Cụ Nguyễn Văn An", help="Tên bệnh nhân nhận diện được")
    parser.add_argument("--sim", type=float, default=0.94, help="Độ tương đồng khuôn mặt (0.0 - 1.0)")
    parser.add_argument("--msg", default=None, help="Nội dung thông báo tùy chọn")
    args = parser.parse_args()
    trigger_fall(args.host, args.port, args.device, args.name, args.sim, args.msg)
