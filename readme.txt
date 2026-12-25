================================================================================
SMART ELDERLY CARE AI (SECA) - HUONG DAN CAI DAT, CAU HINH & TRIEN KHAI
Capstone Project 1 | CMU-SE 450 AIS | Nhom C1SE.34 | Dai hoc Duy Tan (2026)
================================================================================

1. THONG TIN DU AN & NHOM THUC HIEN
--------------------------------------------------------------------------------
- Ten de tai   : Smart Elderly Care AI - A Multimodal AI System for Proactive
                 Monitoring, Forecasting, and Care of Elderly Aged 60 and Above
- Ten viet tat : SECA
- Nhom         : C1SE.34 (International School, Duy Tan University)
- Giang vien HD: PhD Dieu, Huynh Ba
- Kho ma nguon : https://github.com/Hieu1602/Capstone1_C1SE34
- Danh sach thanh vien:
  1. Duong Van Hieu        - 29211155327 (Scrum Master / Project Leader)
  2. Nguyen Huu Nghia      - 29219022025 (Team Member)
  3. Tran Van Duy          - 29211155992 (Team Member)
  4. Ngo Le Vinh           - 29211157943 (Team Member)
  5. Phan Nguyen Giang My  - 29201155816 (Team Member)


2. CAU TRUC THU MUC MA NGUON
--------------------------------------------------------------------------------
Capstone1_C1SE34/
  .github/workflows/deploy.yml   Pipeline CI/CD (Web Admin, Doctor Web, EC2)
  docs/                          Tai lieu ky thuat (Architecture, Cloud, DB, Redis)
  smart-elderly-care-ai/
    backend/                     FastAPI Cloud API (Python 3.11)
      app/api/v1/endpoints/      20 REST modules (mobile & web_admin)
      app/api/websockets/        /ws/vitals/{device_id}, /ws/alerts
      app/core/                  config, database, security, audit, i18n, seed_data
      app/crud/                  Repository / Data Access layer
      app/models/                SQLAlchemy ORM models
      app/schemas/               Pydantic schemas
      app/services/              RAG Chatbot, MQTT, Redis, S3, FCM/OTP, Schedulers
      requirements.txt           Danh sach thu vien Python backend
      tests/                     Kiem thu tu dong Pytest
    apps/
      web/                       Web Admin Portal (React 18 + Vite, cong 3000)
      doctor-web/                Doctor Web Portal (React 18 + Vite, cong 3001)
      mobile/                    Mobile App (React Native / Expo, cong 8081)
    edge/                        Edge AI Gateway (YOLOv8-Pose, Camera, Sensor Fusion)
      requirements.txt           Danh sach thu vien Python edge
    docker-compose.yml           Backend, TimescaleDB (PG16), Redis 7.2, EMQX 5.6
    docker-compose.camera.yml    Tapo Camera, go2rtc WebRTC & camera-tunnel
    .env.example                 Mau bien moi truong he thong
    .env.camera.example          Mau bien moi truong camera (tuy chon)
    simulate_fall.py             Cong cu gia lap su co te nga (tuy chon)
    run_virtual_smartwatch.bat   Cong cu gia lap vong deo tay BLE (tuy chon)
  start.bat                      Menu khoi dong tren Windows
  start.ps1                      Script khoi dong PowerShell tren Windows
  start.sh                       Script khoi dong Bash tren macOS / Linux
  README.md                      Tong quan du an (Markdown)
  readme.txt                     Huong dan day du (file nay)


3. YEU CAU MOI TRUONG
--------------------------------------------------------------------------------
- Git
- Python 3.11 tro len
- Node.js 20.x tro len va npm
- Docker Desktop / Docker Engine kem Docker Compose V2
- Ung dung Expo Go tren dien thoai (tuy chon khi chay Mobile tren thiet bi that)


4. CLONE MA NGUON & CAU HINH MOI TRUONG
--------------------------------------------------------------------------------
Buoc 4.1: Clone tu GitHub
  git clone https://github.com/Hieu1602/Capstone1_C1SE34.git
  cd Capstone1_C1SE34/smart-elderly-care-ai

Buoc 4.2: Tao file .env tu file mau
  Windows (PowerShell):
    Copy-Item .env.example .env
  macOS / Linux:
    cp .env.example .env

  Neu su dung camera RTSP / go2rtc, sao chep them:
    cp .env.camera.example .env.camera

Buoc 4.3: Dien cac nhom bien moi truong trong smart-elderly-care-ai/.env
  (KHONG commit file .env hoac khoa bao mat len Git)

  a) Thong tin chung & JWT
     APP_NAME="Smart Elderly Care AI"
     DEBUG=True
     SECRET_KEY=<chuoi_ngau_nhien_256bit>
     ALGORITHM=HS256
     ACCESS_TOKEN_EXPIRE_MINUTES=1440
     REFRESH_TOKEN_EXPIRE_DAYS=30

  b) Co so du lieu PostgreSQL / TimescaleDB
     POSTGRES_PASSWORD=<mat_khau_db_local>
     # Khi chay Backend truc tiep tren may host (cong Docker publish la 5433):
     DATABASE_URL=postgresql+asyncpg://postgres:<mat_khau_db_local>@localhost:5433/elderly_care
     # Khi chay Backend trong Docker Compose (local TimescaleDB):
     DOCKER_DATABASE_URL=postgresql+asyncpg://postgres:<mat_khau_db_local>@timescaledb:5432/elderly_care
     # Neu dung AWS RDS (bat buoc bat SSL):
     # DOCKER_DATABASE_URL=postgresql+asyncpg://postgres:<password>@<rds-endpoint>:5432/postgres?ssl=require

  c) Redis Cache & Pub/Sub
     REDIS_PASSWORD=<mat_khau_redis>
     REDIS_URL=redis://:<mat_khau_redis>@localhost:6379/0

  d) EMQX MQTT Broker
     MQTT_BROKER_HOST=localhost
     MQTT_BROKER_PORT=1883
     MQTT_USERNAME=backend
     MQTT_PASSWORD=<mat_khau_mqtt>
     MQTT_CLIENT_ID=backend-fastapi-001

  e) AWS S3 Object Storage (luu video HLS & clip bang chung su co)
     AWS_S3_ENDPOINT=
     AWS_ACCESS_KEY_ID=<aws_access_key>
     AWS_SECRET_ACCESS_KEY=<aws_secret_key>
     AWS_S3_BUCKET_INCIDENTS=elderly-care-incidents-c1se34
     AWS_S3_SECURE=True
     AWS_REGION=ap-southeast-2

  f) Firebase Cloud Messaging (FCM) & OTP
     FCM_SERVICE_ACCOUNT_PATH=config/firebase-service-account.json
     TWILIO_ACCOUNT_SID=
     TWILIO_AUTH_TOKEN=
     TWILIO_VERIFY_SERVICE_SID=

     # Dung che do mock khi chay thu nghiem khong can tai khoan SMS:
     OTP_MODE=mock
     OTP_DEV_CODE=123456
     # Neu gui SMS that qua eSMS, doi OTP_MODE=esms va dien:
     ESMS_API_KEY=<esms_api_key>
     ESMS_SECRET_KEY=<esms_secret_key>
     ESMS_BRANDNAME=<brandname_da_duyet>
     ESMS_SMS_TYPE=2
     ESMS_SANDBOX=0
     ESMS_OTP_REGISTER_TEMPLATE_ID=<template_id_dang_ky>
     ESMS_OTP_RESET_TEMPLATE_ID=<template_id_dat_lai_mat_khau>

  g) Mobile App (Expo)
     EXPO_PUBLIC_API_URL=http://localhost:8000/api/v1
     EXPO_PUBLIC_WS_URL=ws://localhost:8000/ws
     (Neu test tren dien thoai that, thay localhost bang IP LAN cua may chay backend)

  h) AI Medical Assistant (RAG + LLM)
     LLM_API_KEY=<gemini_hoac_openai_api_key>
     LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
     LLM_MODEL=gemini-2.0-flash

  i) Bien moi truong cho 2 ung dung Web (tao file .env trong tung thu muc neu can)
     - apps/web/.env:
       VITE_API_URL=http://localhost:8000/api/v1
     - apps/doctor-web/.env:
       VITE_API_URL=http://localhost:8000/api/v1
       VITE_WS_URL=ws://localhost:8000/ws/alerts


5. HUONG DAN CAI DAT & KHOI CHAY CHUONG TRINH
--------------------------------------------------------------------------------
Cach A: Khoi dong nhanh bang script tu dong (khuyen nghi)
  Windows (menu tuong tac):
    start.bat

  Windows (PowerShell):
    .\start.ps1 -Target all       (Docker + Backend + Web + Doctor + Mobile)
    .\start.ps1 -Target docker    (chi TimescaleDB, Redis, EMQX)
    .\start.ps1 -Target backend   (chi FastAPI Backend)
    .\start.ps1 -Target web       (chi Web Admin Portal)
    .\start.ps1 -Target doctor    (chi Doctor Web Portal)
    .\start.ps1 -Target mobile    (chi Mobile Expo)
    .\start.ps1 -Target edge      (chi Edge AI Gateway)
    .\start.ps1 -Target test      (chay kiem thu)
    .\start.ps1 -Target stop      (dung toan bo dich vu)

  macOS / Linux:
    chmod +x start.sh
    ./start.sh

Cach B: Cai dat va khoi chay thu cong tung thanh phan
  1) Ha tang Docker (TimescaleDB, Redis, EMQX) & Backend FastAPI
     cd smart-elderly-care-ai
     docker compose up -d timescaledb redis emqx backend

     Hoac chay Backend truc tiep tren may host:
       docker compose up -d timescaledb redis emqx
       cd backend
       python -m venv .venv
       Windows: .venv\Scripts\activate
       macOS/Linux: source .venv/bin/activate
       pip install -r requirements.txt
       uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload

  2) Web Admin Portal (cong 3000)
     cd smart-elderly-care-ai/apps/web
     npm install
     npm run dev

  3) Doctor Web Portal (cong 3001)
     cd smart-elderly-care-ai/apps/doctor-web
     npm install
     npm run dev

  4) Mobile App (React Native / Expo, cong 8081)
     cd smart-elderly-care-ai/apps/mobile
     npm install
     npx expo start

  5) Edge AI Gateway (tuy chon khi co camera / phan cung bien)
     cd smart-elderly-care-ai/edge
     python -m venv .venv
     Windows: .venv\Scripts\activate
     macOS/Linux: source .venv/bin/activate
     pip install -r requirements.txt
     python src/main.py

     Tuy chon camera RTSP / WebRTC:
       cd smart-elderly-care-ai
       docker compose -f docker-compose.camera.yml up -d

     Tuy chon gia lap su kien khong can phan cung that:
       python simulate_fall.py
       run_virtual_smartwatch.bat


6. KIEM TRA SAU KHI KHOI CHAY & CHAY KIEM THU
--------------------------------------------------------------------------------
- Backend Swagger UI : http://localhost:8000/docs
- Web Admin Portal   : http://localhost:3000
- Doctor Web Portal  : http://localhost:3001
- Mobile Expo Server : http://localhost:8081
- EMQX Dashboard     : http://localhost:18083

Chay bo kiem thu Backend (sau khi kich hoat .venv):
  cd smart-elderly-care-ai/backend
  pytest


7. HUONG DAN TRIEN KHAI PRODUCTION & CI/CD
--------------------------------------------------------------------------------
He thong su dung Firebase Hosting cho 2 cong Web va AWS EC2/RDS/S3 cho Backend:
- Web Admin Portal  : https://smart-elderly-care-ai-cap1.web.app
- Doctor Web Portal : https://smart-elderly-care-doctor.web.app
- Backend API       : http://16.178.128.42:8000/api/v1 (WebSocket: /ws/alerts)

Trien khai tu dong bang GitHub Actions (.github/workflows/deploy.yml):
Khi push len nhanh main (hoac chay thu cong qua workflow_dispatch), 3 job se
chay song song:
  1. deploy-firebase-web:
     Node.js 20 -> npm ci -> npm run build (VITE_API_URL) -> Firebase Hosting
     (entryPoint: smart-elderly-care-ai/apps/web, projectId: smart-elderly-care-ai-cap1)
  2. deploy-firebase-doctor-web:
     Node.js 20 -> npm ci -> npm run build (VITE_API_URL, VITE_WS_URL) ->
     Firebase Hosting (entryPoint: smart-elderly-care-ai/apps/doctor-web)
  3. deploy-aws-backend:
     SSH vao EC2 (16.178.128.42) -> dong bo nhanh main -> chay sync_ec2_env.py
     -> docker compose up -d --build backend

Co so du lieu production dung AWS RDS PostgreSQL 18 (SSL require), cache dung
Redis 7.2, broker dung EMQX 5.6.0, video su co luu tren AWS S3 private bucket
(elderly-care-incidents-c1se34) va phat lai qua Presigned URL.


8. LUU Y & XU LY SU CO THUONG GAP
--------------------------------------------------------------------------------
- Xung dot cong (8000, 3000, 3001, 5433, 6379, 1883, 8081):
  Dung tien trinh cu hoac chay ".\start.ps1 -Target stop" truoc khi khoi dong lai.
- Xem log dich vu Docker khi backend khong phan hoi:
  docker compose logs -f backend
  docker compose ps
- Khong co tai khoan SMS khi kiem thu dang ky / quen mat khau:
  Dat OTP_MODE=mock va OTP_DEV_CODE=123456 trong smart-elderly-care-ai/.env.
- Loi ket noi Firebase Admin (FCM):
  Dat dung file firebase-service-account.json theo bien FCM_SERVICE_ACCOUNT_PATH.
- Dong goi ma nguon nop bai (.rar):
  Nen truc tiep tu ban clone sach tren GitHub; KHONG kem node_modules, .venv,
  __pycache__, file .env chua khoa bi mat hoac cong cu ben ngoai khong can thiet.
  (Xem them tai lieu chi tiet trong thu muc docs/.)
================================================================================
