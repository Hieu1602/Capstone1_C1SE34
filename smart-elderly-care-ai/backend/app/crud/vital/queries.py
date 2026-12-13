"""
TỔNG QUAN FILE: queries.py (crud/vital)
- Vai trò: Mixin truy vấn dữ liệu sinh hiệu đã lưu (mẫu mới nhất, lịch sử chuỗi thời gian theo ngày/giờ, thống kê min/max/trung bình và snapshot hiện tại theo user).
- Ai gọi / Nơi sử dụng: Kế thừa bởi `CRUDVital` (`crud_vital.py`); gọi bởi REST `/vitals`, Mobile Dashboard và `ChatbotContextBuilder`.
- Luồng dữ liệu: Nhận `device_id` hoặc `user_id` -> chuẩn hóa múi giờ UTC+7 (Việt Nam) -> truy vấn `VitalSign` trên TimescaleDB/PostgreSQL -> trả về bản ghi hoặc thống kê.
"""

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Union
from uuid import UUID

from sqlalchemy import func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.device import Device, DeviceType
from app.models.vital_sign import VitalSign
from app.schemas.vital import VitalStats

logger = logging.getLogger(__name__)


class VitalQueriesMixin:
    """Mixin truy vấn dữ liệu sinh hiệu."""

    async def get_latest(
        self, db: AsyncSession, device_id: Union[str, UUID]
    ) -> Optional[VitalSign]:
        """Lấy bản ghi sinh hiệu mới nhất theo thời gian (`time DESC`) của một thiết bị."""
        uuid_val = await self.resolve_device_uuid(db, device_id)
        if not uuid_val:
            return None

        result = await db.execute(
            select(VitalSign)
            .where(VitalSign.device_id == uuid_val)
            .order_by(VitalSign.time.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def get_history(
        self,
        db: AsyncSession,
        device_id: Optional[Union[str, UUID]] = None,
        limit: int = 100,
        offset: int = 0,
        target_date: Optional[str] = None,
        start_time: Optional[datetime] = None,
        end_time: Optional[datetime] = None,
    ) -> List[VitalSign]:
        """Lấy lịch sử chuỗi thời gian sinh hiệu theo cửa sổ `start_time`–`end_time`, theo ngày Việt Nam (`YYYY-MM-DD`) hoặc phân trang mặc định.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            device_id: UUID hoặc serial thiết bị (nếu bỏ trống lấy tất cả).
            limit: Số bản ghi tối đa trả về.
            offset: Vị trí bỏ qua khi phân trang.
            target_date: Ngày cần xem theo giờ VN định dạng `'YYYY-MM-DD'`.
            start_time: Mốc bắt đầu khoảng thời gian lọc.
            end_time: Mốc kết thúc khoảng thời gian lọc.
        Trả về:
            Danh sách `VitalSign` sắp xếp phù hợp để vẽ biểu đồ.
        """
        uuid_val = None
        if device_id:
            uuid_val = await self.resolve_device_uuid(db, device_id)
            if not uuid_val:
                return []

        query = select(VitalSign)
        if uuid_val:
            query = query.where(VitalSign.device_id == uuid_val)

        has_window = start_time is not None or end_time is not None
        if has_window:
            if start_time is not None:
                st = start_time.replace(tzinfo=timezone.utc) if start_time.tzinfo is None else start_time
                query = query.where(VitalSign.time >= st)
            if end_time is not None:
                et = end_time.replace(tzinfo=timezone.utc) if end_time.tzinfo is None else end_time
                query = query.where(VitalSign.time <= et)
            query = query.order_by(VitalSign.time.asc())
        elif target_date:
            # Chuyển đổi ngày mục tiêu theo múi giờ Việt Nam UTC+7 thành khoảng UTC để lọc đúng lịch sử đo trong ngày.
            try:
                from datetime import time as dt_time
                dt = datetime.strptime(target_date.strip(), "%Y-%m-%d").date()
                # Chuẩn hóa múi giờ Việt Nam (UTC+7: 00:00 - 23:59 VN tương ứng 17:00 UTC hôm trước - 17:00 UTC hôm nay)
                start_of_day = datetime.combine(dt, dt_time.min, tzinfo=timezone.utc) - timedelta(hours=7)
                end_of_day = start_of_day + timedelta(days=1)
                query = query.where(VitalSign.time >= start_of_day, VitalSign.time < end_of_day)
                # Lấy các mốc mới nhất của ngày đó, sau đó đảo ngược để vẽ biểu đồ theo thứ tự thời gian
                query = query.order_by(VitalSign.time.desc())
            except Exception as e:
                logger.warning(f"Lỗi phân tích target_date '{target_date}': {e}")
                query = query.order_by(VitalSign.time.desc())
        else:
            query = query.order_by(VitalSign.time.desc())

        # Nếu lọc theo ngày, lấy tối đa 1000+ mốc đo để vẽ biểu đồ chi tiết trọn vẹn cả ngày
        fetch_limit = max(limit, 1000) if target_date and not has_window else limit
        query = query.offset(offset).limit(fetch_limit)
        result = await db.execute(query)
        records = list(result.scalars().all())
        if target_date and not has_window:
            records.reverse()
        return records


    async def get_stats(
        self,
        db: AsyncSession,
        device_id: Union[str, UUID],
        hours: int = 24,
    ) -> VitalStats:
        """Tính thống kê tổng hợp (min/max/trung bình nhịp tim, SpO2, nhiệt độ...) cho thiết bị trong `hours` giờ gần nhất."""
        """Thống kê chỉ số sinh hiệu trong N giờ gần nhất."""
        uuid_val = await self.resolve_device_uuid(db, device_id)
        if not uuid_val:
            dummy_uuid = UUID("00000000-0000-0000-0000-000000000000")
            return VitalStats(device_id=dummy_uuid, period_hours=hours, fall_count=0)

        since = datetime.now(timezone.utc) - timedelta(hours=hours)

        result = await db.execute(
            select(
                func.min(VitalSign.heart_rate).filter(VitalSign.heart_rate > 0).label("hr_min"),
                func.max(VitalSign.heart_rate).filter(VitalSign.heart_rate > 0).label("hr_max"),
                func.avg(VitalSign.heart_rate).filter(VitalSign.heart_rate > 0).label("hr_avg"),
                func.min(VitalSign.spo2).filter(VitalSign.spo2 > 0).label("spo2_min"),
                func.max(VitalSign.spo2).filter(VitalSign.spo2 > 0).label("spo2_max"),
                func.avg(VitalSign.spo2).filter(VitalSign.spo2 > 0).label("spo2_avg"),
                func.count().filter(VitalSign.fall_detected.is_(True)).label("fall_count"),
            ).where(
                VitalSign.device_id == uuid_val,
                VitalSign.time >= since,
            )
        )
        row = result.one_or_none()
        if not row:
            return VitalStats(device_id=uuid_val, period_hours=hours, fall_count=0)

        return VitalStats(
            device_id=uuid_val,
            period_hours=hours,
            heart_rate_min=float(row.hr_min) if row.hr_min is not None else None,
            heart_rate_max=float(row.hr_max) if row.hr_max is not None else None,
            heart_rate_avg=float(row.hr_avg) if row.hr_avg is not None else None,
            spo2_min=float(row.spo2_min) if row.spo2_min is not None else None,
            spo2_max=float(row.spo2_max) if row.spo2_max is not None else None,
            spo2_avg=float(row.spo2_avg) if row.spo2_avg is not None else None,
            fall_count=row.fall_count or 0,
        )

    async def get_daily_summary(
        self,
        db: AsyncSession,
        days: int = 30,
        device_id: Optional[Union[str, UUID]] = None,
    ) -> List[dict]:
        """
        Tổng hợp chỉ số sinh hiệu trung bình theo từng ngày (dành cho biểu đồ 7 ngày / 30 ngày).
        Sử dụng trực tiếp aggregation trong database để tối ưu hiệu năng và bao quát trọn vẹn toàn bộ dữ liệu.
        """
        uuid_val = None
        if device_id:
            uuid_val = await self.resolve_device_uuid(db, device_id)
            if not uuid_val:
                return []

        safe_days = max(1, min(days, 90))
        where_clauses = [f"time >= NOW() - INTERVAL '{safe_days} days'"]
        params: dict = {}
        if uuid_val:
            where_clauses.append("device_id = :device_id")
            params["device_id"] = uuid_val

        where_sql = " AND ".join(where_clauses)
        sql = f"""
        SELECT 
            TO_CHAR(time AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') as day_str,
            ROUND(AVG(heart_rate)) as avg_hr,
            ROUND(AVG(spo2)) as avg_spo2,
            ROUND(AVG(bp_systolic)) as avg_bp,
            ROUND(AVG(skin_temp_max)::numeric, 1) as avg_temp,
            MAX(CASE WHEN fall_detected = true THEN 95 ELSE 0 END) as max_fall_risk,
            COUNT(CASE WHEN fall_detected = true THEN 1 END) as alert_count,
            COUNT(*) as record_count
        FROM vital_signs
        WHERE {where_sql}
        GROUP BY day_str
        ORDER BY day_str ASC;
        """
        result = await db.execute(text(sql), params)
        summary = []
        for row in result.fetchall():
            summary.append({
                "date": row.day_str,
                "heartRate": int(row.avg_hr) if row.avg_hr is not None else None,
                "spo2": int(row.avg_spo2) if row.avg_spo2 is not None else None,
                "bloodPressure": int(row.avg_bp) if row.avg_bp is not None else None,
                "temperature": float(row.avg_temp) if row.avg_temp is not None else None,
                "fallRisk": int(row.max_fall_risk) if row.max_fall_risk is not None else 0,
                "fallMax": int(row.max_fall_risk) if row.max_fall_risk is not None else 0,
                "alerts": int(row.alert_count) if row.alert_count is not None else 0,
                "recordCount": int(row.record_count) if row.record_count is not None else 0,
            })
        return summary

    async def get_current_for_user(
        self, db: AsyncSession, user_id: UUID
    ) -> dict:
        """
        Lấy dữ liệu sinh hiệu hiện tại chuẩn hóa cho màn hình Dashboard của Người dùng.
        Tự động tìm kiếm thiết bị Vòng đeo tay BLE trong nhà của người dùng.
        """
        from app.models.house import House, HouseMember
        from app.services.redis import redis_service

        cache_key = f"cache:vitals:current:{user_id}"
        # Ưu tiên đọc nhanh trạng thái sinh hiệu hiện tại từ Redis cache, bỏ qua lỗi Redis để truy vấn DB.
        try:
            r = await redis_service._client()
            cached_raw = await r.get(cache_key)
            if cached_raw:
                return json.loads(cached_raw)
        except Exception:
            pass

        # 1. Tìm các căn nhà liên kết với user trong 1 truy vấn
        member_houses_subq = select(HouseMember.house_id).where(
            HouseMember.user_id == user_id,
            HouseMember.status == "ACTIVE",
        )
        house_res = await db.execute(
            select(House.id).where(
                or_(House.owner_id == user_id, House.id.in_(member_houses_subq))
            )
        )
        house_ids = [r[0] for r in house_res.all()]

        smartband_cond = [Device.device_type == DeviceType.SMARTBAND]
        if house_ids:
            smartband_cond.append(or_(Device.owner_id == user_id, Device.house_id.in_(house_ids)))
        else:
            smartband_cond.append(Device.owner_id == user_id)

        # Lấy danh sách smartband, ưu tiên thiết bị đang online, có gán người đeo
        result = await db.execute(
            select(Device)
            .where(*smartband_cond)
            .order_by(
                Device.is_online.desc(),
                Device.elderly_id.isnot(None).desc(),
                Device.last_heartbeat.desc().nullslast(),
                Device.created_at.desc(),
            )
        )
        smartband_devices = list(result.scalars().all())

        # Truy vấn 1 lần lấy bản ghi VitalSign mới nhất cho toàn bộ smartband của user (tránh N+1)
        smartband_device = None
        latest_vital = None
        if smartband_devices:
            dev_map = {d.id: d for d in smartband_devices}
            v_res = await db.execute(
                select(VitalSign)
                .where(VitalSign.device_id.in_(list(dev_map.keys())))
                .order_by(VitalSign.time.desc())
                .limit(1)
            )
            latest_vital = v_res.scalar_one_or_none()
            smartband_device = dev_map.get(latest_vital.device_id) if latest_vital else smartband_devices[0]

        # Fallback tìm smartband bất kỳ có dữ liệu nếu user chưa có smartband nào
        if not smartband_device:
            res_any_band = await db.execute(
                select(Device)
                .where(Device.device_type == DeviceType.SMARTBAND)
                .order_by(Device.is_online.desc(), Device.created_at.desc())
                .limit(10)
            )
            any_bands = list(res_any_band.scalars().all())
            if any_bands:
                any_map = {d.id: d for d in any_bands}
                v_any_res = await db.execute(
                    select(VitalSign)
                    .where(VitalSign.device_id.in_(list(any_map.keys())))
                    .order_by(VitalSign.time.desc())
                    .limit(1)
                )
                latest_vital = v_any_res.scalar_one_or_none()
                if latest_vital:
                    smartband_device = any_map.get(latest_vital.device_id)

        # Nếu không có smartband, tìm thiết bị bất kỳ
        device = smartband_device
        if not device:
            res_any = await db.execute(
                select(Device).order_by(Device.created_at.desc()).limit(1)
            )
            device = res_any.scalar_one_or_none()

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

        if not latest_vital and device:
            latest_vital = await self.get_latest(db, device.id)
        if not latest_vital:
            # Fallback lấy bản ghi VitalSign mới nhất trong cơ sở dữ liệu
            res_latest_any = await db.execute(
                select(VitalSign).order_by(VitalSign.time.desc()).limit(1)
            )
            latest_vital = res_latest_any.scalar_one_or_none()

        if not device and not latest_vital:
            empty_res = {
                "heart_rate": None,
                "spo2": None,
                "skin_temp_max": None,
                "body_temp": None,
                "person_count": 0,
                "fall_detected": False,
                "timestamp": now_ms,
                "sound": "Chưa kết nối thiết bị",
                "bracelet_battery": None,
                "bracelet_connected": False,
                "edge_hub_connected": False,
                "device_id": None,
                "time": None,
            }
            # Cache trạng thái chưa kết nối thiết bị trong 10 giây lên Redis để giảm tải truy vấn DB lặp lại.
            try:
                r = await redis_service._client()
                await r.set(cache_key, json.dumps(empty_res, ensure_ascii=False), ex=10)
            except Exception:
                pass
            return empty_res

        # Kiểm tra tính tươi mới của dữ liệu: nếu bản ghi cuối cùng đã quá 90 giây
        # hoặc thiết bị không còn online, xem như thiết bị đã ngắt kết nối (offline)
        now_utc = datetime.now(timezone.utc)
        is_fresh = False
        v_time = latest_vital.time if latest_vital else None
        if latest_vital and v_time:
            # Chuẩn hóa timezone nếu cần
            v_time_tz = v_time if v_time.tzinfo else v_time.replace(tzinfo=timezone.utc)
            diff_seconds = abs((now_utc - v_time_tz).total_seconds())
            if diff_seconds <= 180:
                is_fresh = True

        # Nếu quá 45s không có dữ liệu mới, cập nhật thiết bị sang offline và báo WS cho Bác sĩ & Gia đình
        if not is_fresh and smartband_device and smartband_device.is_online:
            smartband_device.is_online = False
            smartband_device.status_text = "Ngoại tuyến • Ngoài vùng phủ sóng (Không mang điện thoại)"
            await db.commit()
            # Phát WebSocket thông báo thiết bị ngoại tuyến tới bác sĩ và gia đình khi dữ liệu sinh hiệu đã quá hạn.
            try:
                import json as _json
                from app.api.websockets.vitals_ws import alert_clients
                status_payload = _json.dumps({
                    "type": "DEVICE_STATUS",
                    "device_id": str(smartband_device.id),
                    "is_online": False,
                    "bracelet_connected": False,
                    "elderly_id": str(smartband_device.elderly_id) if smartband_device.elderly_id else None,
                }, ensure_ascii=False)
                for c_ws in list(alert_clients):
                    # Đẩy trạng thái thiết bị ngoại tuyến qua WebSocket tới từng client và gỡ kết nối chết nếu phát sinh lỗi.
                    try:
                        await c_ws.send_text(status_payload)
                    except Exception:
                        if c_ws in alert_clients:
                            alert_clients.remove(c_ws)
            except Exception:
                pass

        is_band_connected = bool(smartband_device and smartband_device.is_online and is_fresh)
        band_battery = (
            smartband_device.battery_level
            if (smartband_device and is_band_connected and smartband_device.battery_level is not None)
            else None
        )

        hr = latest_vital.heart_rate if (latest_vital and is_fresh) else None
        sp = latest_vital.spo2 if (latest_vital and is_fresh) else None
        temp = latest_vital.skin_temp_max if (latest_vital and is_fresh) else None
        fall = bool(latest_vital.fall_detected) if (latest_vital and is_fresh) else False

        cached_extra: dict = {}
        if is_fresh and (device or latest_vital):
            # Tìm đọc thêm dữ liệu bước chân, vận động từ Redis theo các khóa định danh thiết bị, bỏ qua nếu lỗi cache.
            try:
                from app.services.redis import redis_service
                for key_id in [
                    str(device.id) if device else None,
                    device.device_id if device else None,
                    str(latest_vital.device_id) if latest_vital else None,
                ]:
                    if key_id:
                        cached_extra = await redis_service.get_latest_vitals(key_id) or {}
                        if cached_extra:
                            break
            except Exception:
                cached_extra = {}

        result_payload = {
            "heart_rate": hr,
            "spo2": sp,
            "skin_temp_max": temp,
            "body_temp": temp,
            "person_count": 1 if (device and device.is_online) else 0,
            "fall_detected": fall,
            "timestamp": int(v_time.timestamp() * 1000) if v_time else None,
            "sound": "Bình thường",
            "bracelet_battery": band_battery,
            "bracelet_connected": is_band_connected,
            "edge_hub_connected": True,
            "device_id": device.device_id if device else (str(latest_vital.device_id) if latest_vital else None),
            "time": v_time.isoformat() if v_time else None,
            "steps": cached_extra.get("steps") if is_fresh else None,
            "distance_m": cached_extra.get("distance_m") if is_fresh else None,
            "calories_kcal": cached_extra.get("calories_kcal") if is_fresh else None,
            "activity_state": cached_extra.get("activity_state") if is_fresh else None,
        }
        # Lưu kết quả sinh hiệu hiện tại vào Redis với TTL 10 giây, bỏ qua nếu Redis tạm thời không khả dụng.
        try:
            r = await redis_service._client()
            await r.set(cache_key, json.dumps(result_payload, ensure_ascii=False), ex=10)
        except Exception:
            pass
        return result_payload

