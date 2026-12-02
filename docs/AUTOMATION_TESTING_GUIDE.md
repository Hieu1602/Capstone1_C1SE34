# Hướng Dẫn Kiểm Thử & Kiểm Tra Chất Lượng — Smart Elderly Care AI (SECA)

> **Lưu ý Git:** Các thư mục kết quả chạy cục bộ (`test-results/`, `playwright-report/`, `e2e/screenshots/`) được ignore trong `.gitignore`; mã nguồn test tự động (`e2e/`, `.maestro/`, `backend/postman/`, `backend/tests/`) được theo dõi trực tiếp trong repo.

Hệ thống kiểm thử gồm **5 lớp** trải dài từ Backend, Client Contract, Unit Test frontend đến UI E2E trên Web và Mobile:

---

## 1. Backend Unit, Integration & E2E Tests (`pytest`)

Thư mục làm việc: `smart-elderly-care-ai/backend` *(tổng 24 tệp test trong `tests/`, bao gồm `tests/e2e/test_tier1..4*.py`)*.

```powershell
cd smart-elderly-care-ai\backend

# Chạy toàn bộ test suite (hoặc lọc theo phân hệ)
.\.venv\Scripts\python.exe -m pytest -q

# Chạy nhóm test lịch khám & phân quyền (bỏ qua bài test lifecycle cần PG sạch nếu đang chạy trên DB chung)
.\.venv\Scripts\python.exe -m pytest tests/test_appointments_audit.py tests/test_appointments.py -k "not test_postgres_full_appointment_lifecycle" -q

# Chạy bộ E2E Backend Tiers 1–4
.\.venv\Scripts\python.exe -m pytest tests/e2e -q
```

---

## 2. Client Contract Tests (`node --test`)

Kiểm tra hợp đồng dữ liệu, helper xử lý lịch khám/thông báo/RBAC cho Doctor Web & Mobile mà không phụ thuộc emulator:

```powershell
cd smart-elderly-care-ai\backend

node --test tests/e2e/client_contracts/doctor_web_contracts.test.cjs tests/e2e/client_contracts/mobile_contracts.test.cjs
```

---

## 3. Mobile Unit Tests & TypeScript / Lint Check

Thư mục làm việc: `smart-elderly-care-ai/apps/mobile` *(gồm 13 tệp `.test.cjs` dưới `src/store/__tests__/` và `src/features/*/__tests__/`)*.

```powershell
cd smart-elderly-care-ai\apps\mobile

# Type-check & ESLint
npm run type-check
npm run lint

# Chạy unit tests bằng Node test runner
node --test src/store/__tests__/usePatientStore.reminders.test.cjs src/features/dashboard/__tests__/deviceQr.test.cjs
node --test src/features/livestream/__tests__/*.test.cjs
```

---

## 4. Type-check & Build Web Admin + Doctor Web

```powershell
# Web Admin Portal (:3000)
cd smart-elderly-care-ai\apps\web
npx tsc --noEmit
npm run build

# Doctor Web Portal (:3001)
cd ..\doctor-web
npx tsc --noEmit
npm run build
```

---

## 5. E2E Giao Diện: Web Admin (Playwright) & Mobile App (Maestro)

### A. Web Admin E2E (Playwright)
Thư mục làm việc: `smart-elderly-care-ai/apps/web`
- Cấu hình: `smart-elderly-care-ai/apps/web/playwright.config.ts` (`baseURL: http://localhost:3000`, tự khởi chạy `npm run dev` khi chưa mở server).
- Kịch bản: `smart-elderly-care-ai/apps/web/e2e/login.spec.ts` (hiển thị giao diện, validation bỏ trống, phản hồi khi sai tài khoản).

```powershell
cd smart-elderly-care-ai\apps\web

npx playwright test
npx playwright test --ui
npx playwright show-report
npx playwright codegen http://localhost:3000
```

### B. Mobile App E2E (Maestro)
Thư mục làm việc: `smart-elderly-care-ai/apps/mobile`
- Yêu cầu: Java JDK 11+, Android SDK (`ANDROID_HOME`, `adb`), đã cài `maestro` trên `PATH` và có máy ảo Android hoặc thiết bị thật bật USB Debugging (`adb devices`).
- Kịch bản trong `apps/mobile/.maestro/`: `01_login_validation.yaml`, `02_login_and_dashboard.yaml`, `03_sos_emergency.yaml`.

```powershell
cd smart-elderly-care-ai\apps\mobile

maestro --version
maestro test .maestro/01_login_validation.yaml
maestro test .maestro/
maestro studio
```

---

## Tổng Kết Lệnh Chạy Nhanh

| Phân hệ | Công cụ | Đường dẫn chạy | Lệnh chuẩn |
| :--- | :--- | :--- | :--- |
| **Backend API & E2E** | `pytest` | `smart-elderly-care-ai/backend` | `.\.venv\Scripts\python.exe -m pytest -q` |
| **Client Contracts** | `node --test` | `smart-elderly-care-ai/backend` | `node --test tests/e2e/client_contracts/*.test.cjs` |
| **Mobile Unit & TS** | `node --test`, `tsc` | `smart-elderly-care-ai/apps/mobile` | `npm run type-check` |
| **Web Admin / Doctor** | `tsc`, `vite` | `apps/web` & `apps/doctor-web` | `npx tsc --noEmit` & `npm run build` |
| **Web Admin UI E2E** | Playwright | `smart-elderly-care-ai/apps/web` | `npx playwright test` |
| **Mobile UI E2E** | Maestro | `smart-elderly-care-ai/apps/mobile` | `maestro test .maestro/` |
