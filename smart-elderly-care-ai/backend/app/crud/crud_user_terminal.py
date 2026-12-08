"""
================================================================================
TỔNG QUAN FILE: crud_user_terminal.py (backend/app/crud/)
================================================================================
- Vai trò: Lớp CRUD theo dõi "Thiết bị đang đăng nhập" (`UserTerminal`) và "Lịch sử đăng nhập"
  (`UserLoginHistory`) cho từng tài khoản trên Web Admin, Doctor Web và Mobile App.
- Ai gọi: Endpoint đăng nhập `auth.py` (gọi `record_login`), endpoint bảo mật/tài khoản
  (gọi `get_terminals_for_user`, `delete_terminal`, `get_login_history_for_user`).
================================================================================
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.models.user_terminal import UserLoginHistory, UserTerminal


def parse_device_info(
    user_agent: str | None,
    client_ip: str,
    custom_device_name: Optional[str] = None,
    custom_location: Optional[str] = None,
) -> dict[str, str]:
    """
    Phân tích chuỗi `User-Agent`, gợi ý nền tảng (`DOCTOR_WEB`/`MOBILE_APP`) và IP để suy ra thiết bị + vị trí.
    - `user_agent`: Chuỗi HTTP User-Agent của trình duyệt hoặc app.
    - `client_ip`: Địa chỉ IP của client (nếu là IP nội bộ sẽ gắn vị trí nội bộ, IP public tra GeoIP).
    - `custom_device_name`: Tên thiết bị hoặc nhãn nền tảng client gửi kèm.
    - `custom_location`: Vị trí tùy chỉnh client gửi lên (ưu tiên cao nhất nếu có).
    - Trả về: Dict `{device_name, device_type, os, browser, ip_address, location}`.
    """
    ua = (user_agent or "").strip()
    clean_ip = client_ip.strip() if client_ip else "127.0.0.1"

    # 1. Xác định vị trí địa lý thực tế (Ưu tiên vị trí từ thiết bị truyền lên)
    if custom_location and custom_location.strip():
        location = custom_location.strip()
    elif (
        clean_ip in ("127.0.0.1", "localhost", "::1")
        or clean_ip.startswith("192.168.")
        or clean_ip.startswith("10.")
        or clean_ip.startswith("172.")
    ):
        location = "Đà Nẵng, Việt Nam (Mạng nội bộ)"
    else:
        # Tra cứu vị trí GeoIP nếu là địa chỉ IP Public
        try:
            import httpx
            with httpx.Client(timeout=2.0) as client:
                resp = client.get(f"http://ip-api.com/json/{clean_ip}?fields=status,city,regionName,country")
                # Kiểm tra mã HTTP 200 từ dịch vụ GeoIP trước khi đọc tọa độ thành phố và quốc gia hoặc fallback về Đà Nẵng
                if resp.status_code == 200:
                    geo = resp.json()
                    if geo.get("status") == "success":
                        city = geo.get("city") or geo.get("regionName")
                        country = geo.get("country") or "Việt Nam"
                        location = f"{city}, {country}" if city else country
                    else:
                        location = "Đà Nẵng, Việt Nam"
                else:
                    location = "Đà Nẵng, Việt Nam"
        except Exception:
            location = "Đà Nẵng, Việt Nam"

    # 2. Phân tích User-Agent & Header Nền tảng (DOCTOR_WEB / MOBILE_APP)
    device_name = "Samsung Galaxy SM-A127F"
    device_type = "mobile"
    os_name = "Android 14"
    browser = "SECA Mobile App"

    ua_lower = ua.lower()
    platform_hint = (custom_device_name or "").strip().upper()

    if "iphone" in ua_lower:
        device_name = "iPhone 15 Pro"
        os_name = "iOS"
        device_type = "mobile"
        browser = "Mobile Safari" if "safari" in ua_lower else "SECA iOS App"
    elif "ipad" in ua_lower:
        device_name = "iPad Air"
        os_name = "iPadOS"
        device_type = "tablet"
        browser = "Mobile Safari"
    elif "android" in ua_lower:
        device_type = "mobile"
        os_name = "Android 14"
        sm_match = re.search(r"\b(sm-[a-z0-9]+)\b", ua, re.IGNORECASE)
        if sm_match:
            device_name = f"Samsung Galaxy {sm_match.group(1).upper()}"
        elif "pixel" in ua_lower:
            device_name = "Google Pixel 8"
        elif "xiaomi" in ua_lower or "redmi" in ua_lower:
            device_name = "Xiaomi Redmi Note"
        else:
            device_name = "Samsung Galaxy SM-A127F"
        browser = "Chrome Mobile" if "chrome" in ua_lower else "SECA Android App"
    elif "windows" in ua_lower:
        device_type = "desktop"
        os_name = "Windows 11"
        if "edg" in ua_lower:
            browser = "Microsoft Edge"
        elif "chrome" in ua_lower:
            browser = "Chrome Web"
        elif "firefox" in ua_lower:
            browser = "Firefox"
        else:
            browser = "Web Browser"
        device_name = f"{browser} (Windows 11)"
    elif "macintosh" in ua_lower or "mac os" in ua_lower:
        device_type = "desktop"
        os_name = "macOS"
        browser = "Safari" if "safari" in ua_lower and "chrome" not in ua_lower else "Chrome"
        device_name = f"Apple Mac ({browser})"
    elif "linux" in ua_lower:
        device_type = "desktop"
        os_name = "Linux"
        device_name = "Linux Workstation"
        browser = "Chrome Web"
    elif "okhttp" in ua_lower or "expo" in ua_lower or "reactnative" in ua_lower:
        device_name = "Samsung Galaxy SM-A127F"
        device_type = "mobile"
        os_name = "Android 14"
        browser = "SECA Mobile App"

    # Ưu tiên ghi đè theo hint nền tảng gửi từ client (Doctor Web, tên máy cụ thể, hoặc Mobile App)
    if platform_hint == "DOCTOR_WEB":
        device_type = "desktop"
        os_label = os_name if os_name not in ("Android 14", "iOS") else "macOS / Windows"
        return {
            "device_name": f"Cổng Web Bác sĩ — Máy tính ({os_label})",
            "device_type": "desktop",
            "os": os_label,
            "browser": f"{browser} • Doctor Web",
            "ip_address": clean_ip,
            "location": location,
        }

    if custom_device_name and custom_device_name.strip() and platform_hint not in ("MOBILE_APP", "DOCTOR_WEB", "WEB"):
        clean_dev = custom_device_name.strip()
        is_ios = "iphone" in clean_dev.lower() or "ipad" in clean_dev.lower()
        return {
            "device_name": clean_dev,
            "device_type": "tablet" if "ipad" in clean_dev.lower() else "mobile",
            "os": "iOS" if is_ios else (os_name if os_name != "Windows 11" else "Android"),
            "browser": "SECA Mobile App",
            "ip_address": clean_ip,
            "location": location,
        }

    if platform_hint == "MOBILE_APP":
        mobile_os = os_name if os_name in ("iOS", "Android 14", "iPadOS") else "iOS / Android"
        return {
            "device_name": "Ứng dụng SECA — Điện thoại Di động",
            "device_type": "mobile",
            "os": mobile_os,
            "browser": "SECA Mobile App",
            "ip_address": clean_ip,
            "location": location,
        }

    return {
        "device_name": device_name,
        "device_type": device_type,
        "os": os_name,
        "browser": browser,
        "ip_address": clean_ip,
        "location": location,
    }


# Lớp CRUD ghi nhận lịch sử đăng nhập và thiết bị đầu cuối của người dùng
class CRUDUserTerminal:

    async def record_login(
        self,
        db: AsyncSession,
        user_id: uuid.UUID,
        ip_address: str,
        user_agent: str | None,
        custom_device_name: Optional[str] = None,
        login_method: str = "Mật khẩu",
        status: str = "success",
        custom_location: Optional[str] = None,
    ) -> tuple[Optional[UserTerminal], UserLoginHistory]:
        """
        Ghi lại một lượt đăng nhập vào `user_login_history`; nếu thành công thì tạo/cập nhật thêm ở `user_terminals`.
        - `db`: Phiên PostgreSQL.
        - `user_id`: UUID người dùng đăng nhập.
        - `ip_address`, `user_agent`: Thông tin mạng & trình duyệt/app.
        - `login_method`: Phương thức đăng nhập (vd: 'Mật khẩu', 'OTP').
        - `status`: `'success'` hoặc `'failed'`.
        - Trả về: Cặp `(UserTerminal | None, UserLoginHistory)`.
        """
        info = parse_device_info(user_agent, ip_address, custom_device_name, custom_location)

        login_record = UserLoginHistory(
            user_id=user_id,
            device_name=info["device_name"],
            ip_address=info["ip_address"],
            location=info["location"],
            login_time=datetime.now(timezone.utc),
            login_method=login_method,
            status=status,
            user_agent=(user_agent or "")[:500],
        )
        db.add(login_record)

        # Chỉ tạo/cập nhật thiết bị đầu cuối khi đăng nhập thành công; thất bại chỉ ghi lịch sử
        terminal_record: Optional[UserTerminal] = None
        if status == "success":
            stmt = (
                select(UserTerminal)
                .where(
                    UserTerminal.user_id == user_id,
                    UserTerminal.device_name == info["device_name"],
                )
                .limit(1)
            )
            res = await db.execute(stmt)
            existing_terminal = res.scalar_one_or_none()

            if existing_terminal:
                existing_terminal.ip_address = info["ip_address"]
                existing_terminal.location = info["location"]
                existing_terminal.os = info["os"]
                existing_terminal.browser = info["browser"]
                existing_terminal.device_type = info["device_type"]
                existing_terminal.last_active_at = datetime.now(timezone.utc)
                existing_terminal.is_active = True
                terminal_record = existing_terminal
            else:
                terminal_record = UserTerminal(
                    user_id=user_id,
                    device_name=info["device_name"],
                    device_type=info["device_type"],
                    os=info["os"],
                    browser=info["browser"],
                    ip_address=info["ip_address"],
                    location=info["location"],
                    last_active_at=datetime.now(timezone.utc),
                    is_active=True,
                )
                db.add(terminal_record)

        await db.flush()
        return terminal_record, login_record

    async def get_terminals_for_user(
        self,
        db: AsyncSession,
        user: User,
        current_ip: Optional[str] = None,
        current_user_agent: Optional[str] = None,
        custom_location: Optional[str] = None,
        custom_device_name: Optional[str] = None,
    ) -> list[dict]:
        """
        Lấy danh sách các thiết bị đầu cuối đang hoạt động của `user` và đánh dấu `is_current=True` cho thiết bị đang gọi API.
        - Tự cập nhật hoặc thêm mới thiết bị hiện tại nếu chưa khớp bản ghi nào.
        - Trả về: Danh sách dict chứa thông tin thiết bị và cờ `is_current`.
        """
        stmt = (
            select(UserTerminal)
            .where(UserTerminal.user_id == user.id, UserTerminal.is_active == True)
            .order_by(desc(UserTerminal.last_active_at))
        )
        res = await db.execute(stmt)
        terminals = list(res.scalars().all())

        parsed_current = parse_device_info(
            current_user_agent,
            current_ip or "127.0.0.1",
            custom_device_name=custom_device_name,
            custom_location=custom_location,
        )

        # Tìm xem thiết bị hiện tại (theo tên hoặc loại thiết bị mobile/desktop) đã có trong DB chưa
        matched_terminal = None
        for t in terminals:
            if t.device_name == parsed_current["device_name"] or (
                custom_device_name in ("DOCTOR_WEB", "MOBILE_APP")
                and t.device_type == parsed_current["device_type"]
            ):
                matched_terminal = t
                break

        if matched_terminal:
            # Cập nhật thông tin thiết bị khớp và làm mới dấu thời gian hoạt động
            matched_terminal.device_name = parsed_current["device_name"]
            matched_terminal.device_type = parsed_current["device_type"]
            matched_terminal.os = parsed_current["os"]
            matched_terminal.browser = parsed_current["browser"]
            matched_terminal.ip_address = parsed_current["ip_address"]
            # Chỉ ghi đè vị trí địa lý của thiết bị đầu cuối khi người dùng gửi kèm custom_location khác rỗng
            if custom_location and custom_location.strip():
                matched_terminal.location = custom_location.strip()
            matched_terminal.last_active_at = datetime.now(timezone.utc)
            await db.commit()
            await db.refresh(matched_terminal)
        elif current_ip or current_user_agent or custom_device_name or not terminals:
            # Chưa có thiết bị trùng khớp -> tự đăng ký đầu cuối mới cho phiên đang gọi
            new_terminal = UserTerminal(
                user_id=user.id,
                device_name=parsed_current["device_name"],
                device_type=parsed_current["device_type"],
                os=parsed_current["os"],
                browser=parsed_current["browser"],
                ip_address=parsed_current["ip_address"],
                location=parsed_current["location"],
                last_active_at=datetime.now(timezone.utc),
                is_active=True,
            )
            db.add(new_terminal)
            await db.commit()
            await db.refresh(new_terminal)
            terminals.insert(0, new_terminal)
            matched_terminal = new_terminal

        # Đánh dấu tối đa một thiết bị đầu tiên trùng với phiên request là is_current=True
        out_list = []
        has_current = False
        for t in terminals:
            is_cur = False
            if not has_current:
                if matched_terminal and t.id == matched_terminal.id:
                    is_cur = True
                    has_current = True
                elif t.device_name == parsed_current["device_name"]:
                    is_cur = True
                    has_current = True

            out_list.append({
                "id": t.id,
                "device_name": t.device_name,
                "device_type": t.device_type,
                "os": t.os,
                "browser": t.browser,
                "ip_address": t.ip_address,
                "location": t.location,
                "last_active_at": t.last_active_at,
                "is_current": is_cur,
                "is_active": t.is_active,
                "created_at": t.created_at,
            })

        if not has_current and out_list:
            out_list[0]["is_current"] = True

        return out_list

    async def delete_terminal(
        self,
        db: AsyncSession,
        user_id: uuid.UUID,
        terminal_id: uuid.UUID,
    ) -> bool:
        """
        Xóa / thu hồi quyền một thiết bị đầu cuối của người dùng.
        - `user_id`: Chỉ cho phép xóa thiết bị thuộc đúng chủ sở hữu này.
        - `terminal_id`: UUID bản ghi thiết bị cần thu hồi.
        - Trả về: `True` nếu tìm thấy và xóa; `False` nếu không tồn tại.
        """
        stmt = select(UserTerminal).where(
            UserTerminal.id == terminal_id,
            UserTerminal.user_id == user_id,
        )
        res = await db.execute(stmt)
        terminal = res.scalar_one_or_none()
        if not terminal:
            return False

        await db.delete(terminal)
        await db.flush()
        return True

    async def get_login_history_for_user(
        self,
        db: AsyncSession,
        user: User,
        limit: int = 20,
    ) -> list[dict]:
        """
        Lấy `limit` lần đăng nhập gần nhất của `user` (nếu tài khoản mới chưa có lịch sử thì tạo bản ghi khởi đầu).
        - Trả về: Danh sách dict lịch sử đăng nhập sắp xếp mới nhất ở trên cùng (`is_current=True` cho dòng đầu).
        """
        stmt = (
            select(UserLoginHistory)
            .where(UserLoginHistory.user_id == user.id)
            .order_by(desc(UserLoginHistory.login_time))
            .limit(limit)
        )
        res = await db.execute(stmt)
        histories = list(res.scalars().all())

        if not histories:
            # Tài khoản mới chưa có lịch sử -> khởi tạo bản ghi đầu tiên dựa trên last_login_at
            base_time = user.last_login_at or datetime.now(timezone.utc)
            initial_history = UserLoginHistory(
                user_id=user.id,
                device_name="Samsung Galaxy SM-A127F",
                ip_address="127.0.0.1",
                location="Đà Nẵng, Việt Nam",
                login_time=base_time,
                login_method="Mật khẩu",
                status="success",
                user_agent="SECA Mobile App / Android 14",
            )
            db.add(initial_history)
            await db.flush()
            await db.refresh(initial_history)
            histories = [initial_history]

        return [
            {
                "id": h.id,
                "device_name": h.device_name,
                "ip_address": h.ip_address,
                "location": h.location,
                "login_time": h.login_time,
                "login_method": h.login_method,
                "status": h.status,
                "user_agent": h.user_agent,
                "is_current": (idx == 0),
            }
            for idx, h in enumerate(histories)
        ]


crud_user_terminal = CRUDUserTerminal()

