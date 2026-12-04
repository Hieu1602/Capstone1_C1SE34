# 🏗️ Kiến Trúc Hệ Thống & Phân Bổ Hạ Tầng — Smart Elderly Care AI (SECA)

> Tài liệu mô tả mô hình kiến trúc phần mềm, cấu trúc phân tầng dịch vụ (**Service-Layered Modular Monolith — không sử dụng Microservices**) và **Allocation View** đồng bộ theo mã nguồn thực tế của hệ thống **Smart Elderly Care AI**.  
> **Cập nhật lần cuối:** 03/12/2026

---

## Tổng Quan Kiến Trúc (Edge–Cloud + Layered Modular Monolith)

Hệ thống được thiết kế theo mô hình **Edge–Cloud IoT kết hợp Event-Driven** và **1 Backend Monolith phân tầng theo Service** (`API → Services → CRUD → Models`):

- **Không dùng Microservices:** Toàn bộ các phân hệ nghiệp vụ ở Backend chạy trong **1 tiến trình FastAPI duy nhất** (`uvicorn`), gọi trực tiếp giữa các module `app/services/` trong bộ nhớ, dùng chung **1 CSDL PostgreSQL** và **1 Redis** — không tách thành các server độc lập hay gọi RPC/HTTP nội bộ giữa từng service.
- **Xử lý tại biên (Edge AI):** Thiết bị Edge thu thập dữ liệu cảm biến/camera, suy luận AI tại chỗ (YOLOv8n-pose, YuNet/SFace, YAMNet), đệm video xoay vòng và đẩy sự kiện qua MQTT / S3 về Cloud.
- **Đa nền tảng Client:** 2 cổng Web trên **Firebase Hosting** (Web Admin & Doctor Web) và ứng dụng di động **Mobile APK** (React Native / Expo, chưa phát hành chính thức lên Store).

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  1. Client Tier (React / React Native)                                       │
│  • Mobile App (apps/mobile — Expo ^58, RN 0.88, bản build .apk)              │
│  • Web Admin Portal (apps/web — React 18, Vite :3000, Firebase Hosting)      │
│  • Doctor Web Portal (apps/doctor-web — React 18, Vite :3001, Firebase)      │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ REST (/api/v1) & WebSocket (/ws)
┌───────────────────────────────▼──────────────────────────────────────────────┐
│  2. Cloud Backend Monolith (backend/ — FastAPI, 1 tiến trình Uvicorn :8000)  │
│  Layered Architecture: API Endpoints → Services → CRUD Repositories → Models │
│  • PostgreSQL (AWS RDS Cloud) / TimescaleDB PG16 (Docker local :5433)        │
│  • Redis 7.2 (:6379 — Cache, Heartbeat, Alerts Buffer, OTP, Reminders)       │
│  • AWS S3 Private Bucket / MinIO (Video Archive + Presigned URLs) & FCM      │
└───────────────────────────────▲──────────────────────────────────────────────┘
                                │ MQTT (EMQX :1883/:8883) & S3 / REST Ingest
┌───────────────────────────────┴──────────────────────────────────────────────┐
│  3. Edge & Camera Tier (smart-elderly-care-ai/edge — Edge Host / Docker)     │
│  Clean Architecture + Port & Adapter + go2rtc WebRTC Bridge                  │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 1. Backend Trung Tâm (`smart-elderly-care-ai/backend/`) — Layered Modular Monolith

Backend là một ứng dụng **FastAPI đơn nhất** (triển khai trên AWS EC2 `16.178.128.42:8000`), tách rạch ròi 4 tầng trách nhiệm:

```
backend/
├── Dockerfile                   # python:3.11-slim-bookworm + ffmpeg + uvicorn
├── alembic/                     # Quản lý migration schema CSDL
├── postman/                     # Bộ Postman Collection & Env (Local / Cloud EC2) cho NFC01
├── tests/                       # Pytest (unit, integration, E2E tiers) & Node client contracts
└── app/
    ├── main.py                  # Điểm vào FastAPI + lifespan (init_db, MQTT subscriber, Schedulers, CORS, WS)
    ├── api/
    │   ├── deps.py              # Xác thực JWT Bearer & phân quyền RBAC (get_current_user)
    │   ├── websockets/
    │   │   └── vitals_ws.py     # /ws/vitals/{device_id} & /ws/alerts (Redis initial + live fan-out)
    │   └── v1/
    │       ├── api.py           # Router trung tâm (/api/v1) gắn 22 module endpoint
    │       └── endpoints/
    │           ├── mobile/      # 17 modules: auth, camera, camera_archive, camera_hls, chatbot,
    │           │                #   devices, device_groups, doctor, emergency, houses, incidents,
    │           │                #   notification_reads, patients, reminders, reports, support, vitals
    │           └── web_admin/   # 5 modules: infrastructure, monitoring, notifications, security, users
    ├── schemas/                 # 13 Pydantic DTO modules (appointment, device, device_group, doctor,
    │                            #   emergency, house, incident, patient, report, support,
    │                            #   system_notification, user, vital)
    ├── services/                # Tầng Service nội bộ (Business Logic — chạy cùng 1 process):
    │   ├── chatbot/             # RAG pipeline, EntityResolver, LLM Client (Gemini/OpenAI), ResponseGuard
    │   ├── doctor/              # Tra cứu / xác minh Chứng chỉ hành nghề (CCHN)
    │   ├── mqtt/                # MQTTSubscriber lắng nghe telemetry & alert từ EMQX
    │   ├── notification/        # appointment_notify, fcm_service, otp_service, esms_service, twilio_verify
    │   ├── redis/               # RedisService (vitals cache, liveness, alerts buffer, API cache)
    │   ├── reports/             # Xuất báo cáo y tế tổng hợp PDF/Excel
    │   ├── scheduler/           # AppointmentSchedulerService & VoiceReminderSchedulerService
    │   ├── storage/             # video_storage.py (AWS S3 Presigned) & object_storage.py (MinIO/S3)
    │   ├── vision/              # face_embedding.py (vector khuôn mặt)
    │   ├── vitals/              # vital_state_machine.py (đánh giá sinh hiệu đa tầng trên Redis)
    │   ├── appointment_history.py
    │   ├── camera_speaker.py    # Đẩy TTS nhắc uống thuốc/lịch khám tiếng Việt qua loa camera
    │   ├── emergency_policy.py
    │   ├── escalation_service.py# Tự động leo thang cảnh báo khẩn cấp khi chưa xác nhận
    │   ├── fall_watch_fusion.py # Hợp nhất cảnh báo té ngã từ camera với dữ liệu đồng hồ
    │   ├── prescription_policy.py
    │   ├── vital_thresholds.py  # Chuẩn hóa & giới hạn ngưỡng an toàn sinh lý HR/SpO2
    │   └── voip_service.py      # Hỗ trợ gọi khẩn cấp
    ├── crud/                    # 11 Repository modules bất đồng bộ:
    │   │                        #   crud_appointment, crud_device, crud_device_group, crud_doctor,
    │   │                        #   crud_elderly, crud_house, crud_incident, crud_support,
    │   │                        #   crud_user, crud_user_terminal, crud_vital
    ├── models/                  # 16 file SQLAlchemy ORM models (+ bảng quản trị tạo tại init_db)
    ├── core/                    # config.py, database.py (asyncpg pool + Redis), security.py, audit.py, i18n.py, seed_data.py
    └── exceptions/              # AppError, NotFoundError...
```

**Luồng phụ thuộc trong Backend:**  
`API Endpoints / WebSockets → Services Layer → CRUD Repositories → ORM Models & Database/Redis`

---

## 2. Edge Module (`smart-elderly-care-ai/edge/`) — Clean Architecture + Port & Adapter

```
edge/
├── go2rtc.yaml                  # Cấu hình bridge WebRTC/RTSP đàm thoại 2 chiều
├── requirements.txt             # Dependencies Edge AI Gateway
├── requirements.camera.txt      # Dependencies dịch vụ Tapo Camera HTTP
└── src/
    ├── main.py                  # Entry point nạp config YAML/env + khởi chạy EdgeApp
    ├── app.py                   # EdgeApp – Orchestrator trung tâm
    ├── ai/
    │   ├── base.py              # BaseAIModel (abstract – Strategy pattern)
    │   ├── audio/               # sound_classifier.py (YAMNet ONNX + class map)
    │   └── vision/              # pose_detector, face_reid, kinematics, tracker, utils + models/
    ├── drivers/
    │   ├── base.py              # BaseDriver (Port interface – abstract)
    │   ├── camera.py            # CameraDriver (RTSP/USB Adapter)
    │   ├── tapo.py              # Tapo PTZ / Privacy / Motion adapter
    │   ├── ble_band.py          # BLEBandDriver (Bleak Adapter cho vòng tay BLE)
    │   └── thermal_amg8833.py   # Cảm biến nhiệt IR 8x8 qua I2C
    ├── fusion/
    │   ├── decision_matrix.py   # Hợp nhất đa cảm biến giảm báo động giả
    │   └── ring_buffer.py       # Bộ đệm vòng RAM ghi clip trước/sau sự cố
    └── services/
        ├── alert_dispatcher.py  # Fan-out cảnh báo: MQTT + Loa cục bộ
        ├── local_speaker.py     # Phát cảnh báo / nhắc nhở bằng giọng nói
        ├── local_stream.py      # Luồng video cục bộ
        ├── mqtt_client.py       # Kết nối EMQX MQTT Broker
        ├── tapo_camera.py       # HTTP service điều khiển & stream Tapo Camera (:8090)
        └── video_archive.py     # Ghi MPEG-TS 2s, spool đĩa bền vững & upload AWS S3
```

**Luồng phụ thuộc Edge:** `main.py → app.py → {drivers, ai, fusion, services}`

---

## 3. Client Applications (`smart-elderly-care-ai/apps/`)

### 3.1. Mobile App (`apps/mobile/`) — Feature-based + Zustand
- **Tech stack:** Expo `^58.0.0`, React Native `0.88.0`, React `19.3.0`, TypeScript, Zustand `^4.5.2`.
- **Phát hành hiện tại:** Đóng gói file **`.apk`** cài trực tiếp trên Android (chưa phát hành bản chính thức trên Store), phục vụ cả **Gia đình / Người cao tuổi** và **Bác sĩ**.
- **Cấu trúc chính:** `features/` (`alerts`, `auth`, `dashboard`, `doctor`, `history`, `livestream`), `store/`, `navigation/`, `services/` (`api.ts`, `websocket.ts`, `notificationService.ts`, `cameraArchive.ts`, `webrtc.ts`), `components/`, `i18n/`, `theme/`, `utils/`.

### 3.2. Web Admin Portal (`apps/web/`) — Firebase Hosting
- **Tech stack:** React `18.3.1`, TypeScript, Vite `^5.2.13`, TailwindCSS, Recharts, Zustand `^4.5.2`.
- **Triển khai:** `https://smart-elderly-care-ai-cap1.web.app` (chạy local dev tại `:3000`).
- **Kiểm thử E2E:** Playwright (`apps/web/playwright.config.ts`, `apps/web/e2e/login.spec.ts`, `apps/web/e2e/nfc01-performance.spec.ts`).

### 3.3. Doctor Web Portal (`apps/doctor-web/`) — Firebase Hosting
- **Tech stack:** React `18.3.1`, TypeScript, Vite `^5.2.13`, TailwindCSS, Recharts, Zustand `^4.5.2`.
- **Triển khai:** `https://smart-elderly-care-doctor.web.app` (chạy local dev tại `:3001`).
- **Trang lâm sàng:** `LoginPage`, `ForgotPasswordPage`, `DashboardPage`, `AppointmentsPage`, `PatientsPage`, `NotificationsPage`, `SettingsPage`, kết nối WebSocket `/ws/alerts`.

---

## 4. Nguyên Tắc Kiến Trúc Áp Dụng

| Nguyên tắc | Áp dụng thực tế trong dự án |
|---|---|
| **Service-Layered Monolith** | Backend gom chung 1 process (`uvicorn`), chia lớp `API → Services → CRUD → Models`; các module trong `app/services/` là thư viện dịch vụ nội bộ, không phải microservices |
| **Single Responsibility** | Mỗi file trong `app/services/`, `app/crud/` và mỗi Zustand store phụ trách một miền nghiệp vụ riêng |
| **Port & Adapter + DI** | Edge dùng `BaseDriver` & `BaseAIModel` làm interface trừu tượng tách rời phần cứng (`CameraDriver`, `BLEBandDriver`, `Tapo`) |
| **Event-Driven Messaging** | Edge đẩy telemetry/alert qua EMQX MQTT; Backend cập nhật Redis và broadcast thời gian thực tới Web/Mobile qua WebSocket + FCM |

---

## 5. Allocation View (Kiến Trúc Phân Bổ Hạ Tầng)

### 5.1. Sơ đồ Phân bổ Thực thi (Deployment View)

```mermaid
flowchart TB
    subgraph EDGE_ZONE["1. On-Premise / Edge Tier (LAN Gia đình)"]
        direction TB
        CAM["Tapo C200/C210 Camera (RTSP + Pytapo)"]
        BAND["BLE Smartband (HR & SpO2)"]
        THERMAL["AMG8833 Thermal Sensor (I2C)"]
        SIREN["Loa Camera / Loa Edge (TTS & Còi báo)"]

        subgraph EDGE_HOST["Edge Host / Docker Local"]
            EDGE_APP["EdgeApp + VideoArchive (YOLOv8-Pose, YAMNet, RingBuffer)"]
            TAPO_HTTP["tapo-camera HTTP Service (:8090)"]
            GO2RTC["go2rtc WebRTC Bridge (:1984, :8555)"]
            TUNNEL["camera-tunnel (SSH Reverse Tunnel -> EC2)"]
        end

        CAM -->|"RTSP :554"| EDGE_APP
        CAM -->|"RTSP :554"| TAPO_HTTP
        CAM -->|"RTSP / Audio"| GO2RTC
        BAND -->|"BLE GATT"| EDGE_APP
        THERMAL -->|"I2C"| EDGE_APP
        EDGE_APP -->|"Audio"| SIREN
    end

    subgraph AWS_CLOUD["2. AWS Cloud Infrastructure"]
        direction TB
        subgraph EC2_NODE["AWS EC2 Ubuntu (16.178.128.42)"]
            BACKEND["elderly_care_backend (1 FastAPI Monolith Service, Uvicorn :8000)"]
            EMQX["elderly_care_emqx (EMQX MQTT :1883 / :8883 / :18083)"]
            REDIS["elderly_care_redis (Redis 7.2 :6379)"]
        end

        S3_BUCKET["AWS S3 Bucket: elderly-care-incidents-c1se34 (ap-southeast-2)"]

        BACKEND <-->|"Cache / Lock / Alerts / PubSub"| REDIS
        BACKEND <-->|"MQTT Telemetry & Alert"| EMQX
        BACKEND -->|"Boto3 HEAD & Presigned URL"| S3_BUCKET
        BACKEND -.->|"SSH Tunnel :8090 / :1984"| TUNNEL
    end

    subgraph MANAGED_SERVICES["3. Managed Cloud & External APIs"]
        RDS["AWS RDS PostgreSQL (seca...ap-southeast-2.rds.amazonaws.com :5432)"]
        FCM["Firebase Cloud Messaging (FCM Push)"]
        GEMINI["Google Gemini / OpenAI API (RAG Chatbot)"]
        SMS_OTP["eSMS / Twilio Verify (SMS OTP)"]
        FB_HOSTING["Firebase Hosting CDN (Web Admin & Doctor Web)"]
    end

    subgraph CLIENT_TIER["4. Client Tier"]
        MOBILE["Mobile App (.apk - Android)"]
        WEB_ADMIN["Web Admin (smart-elderly-care-ai-cap1.web.app)"]
        DOCTOR_WEB["Doctor Web (smart-elderly-care-doctor.web.app)"]
    end

    EDGE_APP -->|"MQTT :1883"| EMQX
    EDGE_APP -->|"S3 PutObject :443"| S3_BUCKET
    EDGE_APP -->|"REST Metadata POST"| BACKEND

    BACKEND <-->|"asyncpg SSL :5432"| RDS
    BACKEND -->|"HTTPS :443"| FCM
    BACKEND -->|"HTTPS :443"| GEMINI
    BACKEND -->|"HTTPS :443"| SMS_OTP

    FB_HOSTING -->|"HTTPS Static SPA"| WEB_ADMIN
    FB_HOSTING -->|"HTTPS Static SPA"| DOCTOR_WEB
    WEB_ADMIN -->|"REST & WS :8000"| BACKEND
    DOCTOR_WEB -->|"REST & WS :8000"| BACKEND
    MOBILE -->|"REST & WS :8000"| BACKEND
    MOBILE -->|"Presigned HLS/MP4"| S3_BUCKET
    FCM -->|"Push"| MOBILE
    GO2RTC -.->|"WebRTC :8555"| MOBILE
```

### 5.2. Ma Trận Phân Bổ Thành Phần & Lưu Trữ

| Thành phần | Đơn vị triển khai | Hạ tầng / Vị trí | Giao thức & Ghi chú vận hành |
|---|---|---|---|
| **Backend FastAPI Monolith** | Container `elderly_care_backend` (1 process) | AWS EC2 (`16.178.128.42:8000`) | HTTP REST `/api/v1/*`, WebSocket `/ws/*`; chứa toàn bộ tầng `api`, `services`, `crud`, `models` |
| **MQTT Broker** | Container `elderly_care_emqx` | AWS EC2 (`1883`, `8883`, `18083`) | Nhận topic `care/+/telemetry`, `care/+/alert` từ Edge |
| **Cache & Buffer** | Container `elderly_care_redis` | AWS EC2 (`6379`) | Cache `device:{id}:vitals`, `cache:vitals:current:{user_id}`, `alerts:recent`, OTP/rate-limit |
| **CSDL Quan hệ & Sinh hiệu** | AWS RDS PostgreSQL (hoặc `timescaledb:5433` local) | AWS `ap-southeast-2` (`5432`) | Bắt buộc SSL (`ssl=require`) khi kết nối RDS; `docker-compose.yml` cung cấp TimescaleDB PG16 cho dev local |
| **Lưu trữ Video & Bằng chứng** | AWS S3 (`elderly-care-incidents-c1se34`) | AWS `ap-southeast-2` (`443`) | Private bucket (`AES256`), Mobile phát qua Presigned URL `300s` |
| **Web Admin & Doctor Web** | Static SPA Bundle | Firebase Hosting (`*.web.app`) | `smart-elderly-care-ai-cap1.web.app` & `smart-elderly-care-doctor.web.app` |
| **Mobile App** | Android `.apk` (React Native Expo `^58`) | Thiết bị Android người dùng | Kết nối REST/WS tới EC2 `:8000`, WebRTC tới `go2rtc` và nhận FCM push |

### 5.3. Ranh Giới Mạng & Điểm Cần Lưu Ý Khi Vận Hành

1. **HTTPS Web Portal vs HTTP Backend (Mixed Content):** 2 cổng Web trên Firebase Hosting chạy giao thức `HTTPS`. Nếu biến môi trường build trỏ thẳng vào `http://16.178.128.42:8000`, trình duyệt hiện đại sẽ chặn request vì Mixed Content; môi trường production cần đặt reverse proxy `HTTPS`/`WSS` (Nginx + TLS) trước cổng `8000` trên EC2.
2. **Home LAN Isolation:** Camera Tapo và `go2rtc` không mở port trực tiếp trên router gia đình; truy cập từ xa qua `camera-tunnel` (SSH reverse tunnel) và phát video bằng Presigned S3 URL ngắn hạn qua `/api/v1/camera/archive`.
3. **Đồng bộ `app/main.py`:** Backend thực tế là **1 FastAPI Monolith phân tầng theo `app/services/`**, không triển khai theo mô hình Microservices.
