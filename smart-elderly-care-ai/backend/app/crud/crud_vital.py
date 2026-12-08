"""
crud_vital.py – CRUD / Repository cho VitalSign (TimescaleDB).
Hỗ trợ:
- Tự động phân giải device_id linh hoạt (chấp nhận cả UUID và chuỗi Serial như 'BLE_BAND_001').
- Lấy sinh hiệu mới nhất, lịch sử đo theo chuỗi thời gian, và thống kê tổng hợp (Min/Max/Avg/FallCount).
- Ghi nhận sinh hiệu mới, tự động đồng bộ sang Redis Cache và đẩy WebSocket tức thời.
- Lấy sinh hiệu tổng quan hiện tại của người dùng (phục vụ màn hình Dashboard).
Vị trí: backend/app/crud/crud_vital.py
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


# Lớp CRUD quản lý dữ liệu chỉ số sinh hiệu và phân giải mã thiết bị
class CRUDVital:

    async def resolve_device_uuid(
        self, db: AsyncSession, device_identifier: Optional[Union[str, UUID]]
    ) -> Optional[UUID]:
        """
        Phân giải linh hoạt mã định danh thiết bị:
        - Nếu đã là UUID -> Trả về trực tiếp.
        - Nếu là chuỗi UUID chuẩn (VD: 'd0000002-...') -> Parse thành UUID.
        - Nếu là mã phần cứng Serial (VD: 'BLE_BAND_001', 'SECA_001') -> Tìm trong bảng devices để lấy UUID.
        """
        if not device_identifier:
            return None

        if isinstance(device_identifier, UUID):
            return device_identifier

        clean_str = device_identifier.strip()
        try:
            return UUID(clean_str)
        except ValueError:
            pass

        # Tra cứu chính xác theo device_id (mã serial) hoặc tên thiết bị
        result = await db.execute(
            select(Device.id).where(
                or_(
                    Device.device_id == clean_str,
                    Device.name == clean_str,
                )
            ).limit(1)
        )
        found_id = result.scalar_one_or_none()
        if found_id:
            return found_id

        # Tự động tạo bản ghi Device riêng biệt để đáp ứng ràng buộc khóa ngoại (Foreign Key)
        try:
            from app.models.house import House
            from app.models.user import User
            from app.models.elderly_profile import ElderlyProfile

            house_res = await db.execute(select(House.id, House.owner_id).limit(1))
            house_row = house_res.first()
            owner_id = house_row[1] if house_row and house_row[1] else None
            house_id = house_row[0] if house_row else None

            if not owner_id:
                user_res = await db.execute(select(User.id).limit(1))
                owner_id = user_res.scalar_one_or_none()

            eld_id = None
            if house_id:
                eld_res = await db.execute(select(ElderlyProfile.id).where(ElderlyProfile.house_id == house_id).limit(1))
                eld_id = eld_res.scalar_one_or_none()
            if not eld_id:
                eld_res_any = await db.execute(select(ElderlyProfile.id).limit(1))
                eld_id = eld_res_any.scalar_one_or_none()

            if owner_id:
                is_band = any(k in clean_str.lower() for k in ["band", "watch", "ble", "miband", "mi_band", "hw706", "coospo"])
                new_dev = Device(
                    device_id=clean_str,
                    name=f"Vòng đeo tay {clean_str}" if is_band else f"Thiết bị {clean_str}",
                    device_type=DeviceType.SMARTBAND if is_band else DeviceType.CAMERA,
                    sub_title="Kết nối qua App Bridge / Đồng hồ ảo",
                    status_text="Trực tuyến",
                    is_online=True,
                    house_id=house_id,
                    owner_id=owner_id,
                    elderly_id=eld_id,
                )
                db.add(new_dev)
                await db.flush()
                await db.refresh(new_dev)
                logger.info("[CRUDVital] Tự động khởi tạo Device riêng '%s' (UUID: %s)", clean_str, new_dev.id)
                return new_dev.id
        except Exception as err:
            logger.warning("[CRUDVital] Không thể tự động tạo Device '%s': %s", clean_str, err)
        return None

    async def get_latest(
        self, db: AsyncSession, device_id: Union[str, UUID]
    ) -> Optional[VitalSign]:
        """Lấy bản ghi sinh hiệu mới nhất theo thiết bị."""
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
        """Lấy lịch sử chuỗi thời gian sinh hiệu của thiết bị (phân trang, lọc ngày hoặc khoảng thời gian)."""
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

    async def create(self, db: AsyncSession, data: dict) -> VitalSign:
        """
        Tạo bản ghi sinh hiệu mới vào TimescaleDB, cập nhật Redis RAM và bắn WebSocket.
        """
        raw_dev = data.get("device_id")
        uuid_val = None
        if raw_dev:
            uuid_val = await self.resolve_device_uuid(db, raw_dev)
            data["device_id"] = uuid_val

        # Tách các trường pin và phụ trợ không thuộc bảng vital_signs
        b1 = data.pop("bracelet_battery", None)
        b2 = data.pop("battery_level", None)
        b3 = data.pop("battery", None)
        battery = b1 if b1 is not None else (b2 if b2 is not None else b3)
        if battery is not None:
            try:
                battery = int(battery)
            except (ValueError, TypeError):
                battery = None

        raw_payload = data.pop("raw_payload", None)
        source = data.pop("source", None)
        bracelet_connected_flag = data.pop("bracelet_connected", None)
        data.pop("edge_hub_connected", None)

        # Lọc chỉ truyền các cột thực tế của bảng vital_signs vào model
        valid_cols = {
            "id", "time", "device_id", "heart_rate", "spo2",
            "bp_systolic", "bp_diastolic", "skin_temp_max",
            "person_count", "fall_detected",
        }
        vital_data = {k: v for k, v in data.items() if k in valid_cols}

        obj = VitalSign(**vital_data)
        db.add(obj)
        await db.flush()
        await db.refresh(obj)

        # Cập nhật mức pin, trạng thái kết nối và phát hiện sự cố sinh hiệu
        if uuid_val:
            try:
                from app.models.device import Device
                from app.models.incident import Incident
                from app.crud.crud_incident import crud_incident
                from app.api.websockets.vitals_ws import alert_clients
                from datetime import timedelta

                dev = await db.get(Device, uuid_val)
                if dev:
                    prev_online = dev.is_online
                    if bracelet_connected_flag is False:
                        dev.is_online = False
                        dev.status_text = "Ngoại tuyến • Ngoài vùng phủ sóng (Không mang điện thoại)"
                    elif source == "MOBILE_GATEWAY":
                        dev.is_online = True
                        dev.status_text = "Trực tuyến • Di động (4G)"
                    elif source == "EDGE_HUB":
                        dev.is_online = True
                        dev.status_text = "Trực tuyến • Tại nhà"
                    else:
                        dev.is_online = True
                        if not dev.status_text or "Ngoại tuyến" in dev.status_text:
                            dev.status_text = "Trực tuyến • Đang đeo"
                    if battery is not None:
                        dev.battery_level = battery
                        if battery <= 0:
                            dev.is_online = False
                    dev.last_heartbeat = func.now()
                    await db.flush()

                    # Chỉ resolve sự cố ngoài vùng sóng khi thiết bị chuyển trạng thái từ offline sang online
                    if prev_online is False and dev.is_online:
                        try:
                            await db.execute(
                                update(Incident)
                                .where(
                                    Incident.device_id == uuid_val,
                                    Incident.alert_type == "OUT_OF_RANGE_NO_PHONE",
                                    Incident.is_acknowledged == False,
                                )
                                .values(
                                    is_acknowledged=True,
                                    acknowledged_at=datetime.now(timezone.utc),
                                    notes="Tự động giải quyết: Cụ đã trở về vùng phủ sóng của trạm Hub",
                                )
                            )
                        except Exception:
                            pass

                    # Nếu trạng thái thiết bị thay đổi (đặc biệt khi ngắt kết nối BLE) -> phát ngay WS DEVICE_STATUS cho cả Gia đình & Bác sĩ
                    if prev_online != dev.is_online:
                        try:
                            import json as _json
                            status_payload = _json.dumps({
                                "type": "DEVICE_STATUS",
                                "device_id": str(dev.id),
                                "is_online": dev.is_online,
                                "bracelet_connected": dev.is_online,
                                "elderly_id": str(dev.elderly_id) if dev.elderly_id else None,
                            }, ensure_ascii=False)
                            for c_ws in list(alert_clients):
                                try:
                                    await c_ws.send_text(status_payload)
                                except Exception:
                                    if c_ws in alert_clients:
                                        alert_clients.remove(c_ws)
                        except Exception:
                            pass

                dev_name = dev.name if dev else str(raw_dev)
                alerts_to_create = []

                # 1. Cảnh báo pin vòng đeo tay
                is_battery_dead = False
                if battery is not None:
                    if battery <= 0:
                        is_battery_dead = True
                        alerts_to_create.append((
                            "DEVICE_BATTERY_DEAD",
                            "HIGH",
                            f"Vòng đeo tay ({dev_name}) đã cạn pin (0%) và ngắt kết nối! Hãy cắm sạc cho cụ.",
                            15  # chống spam lặp lại trong 15 phút
                        ))
                    elif battery <= 20:
                        alerts_to_create.append((
                            "LOW_BATTERY",
                            "HIGH",
                            f"Pin đồng hồ thông minh ({dev_name}) sắp hết (còn {battery}%). Hãy sạc pin cho cụ sớm!",
                            15
                        ))
                    elif battery >= 25:
                        # Khi vòng tay đã được sạc phục hồi (>= 25%), tự động giải quyết các sự cố pin cũ
                        try:
                            await db.execute(
                                update(Incident)
                                .where(
                                    Incident.device_id == uuid_val,
                                    Incident.alert_type.in_(["LOW_BATTERY", "DEVICE_BATTERY_DEAD"]),
                                    Incident.is_acknowledged == False,
                                )
                                .values(
                                    is_acknowledged=True,
                                    acknowledged_at=datetime.now(timezone.utc),
                                    notes="Tự động giải quyết: Vòng tay đã được cắm sạc phục hồi",
                                )
                            )
                        except Exception as e_bat_res:
                            logger.warning(f"[CRUDVital] Lỗi tự động giải quyết sự cố pin cũ: {e_bat_res}")

                # LỌC TẦNG 0: BỎ QUA CẢNH BÁO CHO MẪU ĐỒNG BỘ TRỄ TỪ QUÁ KHỨ (STALE / BATCH SYNC)
                sample_time = obj.time
                if isinstance(sample_time, str):
                    try:
                        sample_time = datetime.fromisoformat(sample_time.replace("Z", "+00:00"))
                    except Exception:
                        sample_time = None
                if sample_time and not sample_time.tzinfo:
                    sample_time = sample_time.replace(tzinfo=timezone.utc)

                is_stale = False
                age_seconds = 0.0
                hr = obj.heart_rate
                hr_high_limit = 120
                hr_low_limit = 50
                if sample_time:
                    age_seconds = (datetime.now(timezone.utc) - sample_time).total_seconds()
                    # Mẫu cũ hơn 3 phút (180s) -> Xem như dữ liệu đồng bộ lịch sử, không kích hoạt cảnh báo thời gian thực
                    if age_seconds > 180:
                        is_stale = True

                # LỌC TẦNG 2: NẾU DỮ LIỆU ĐỒNG BỘ TRỄ, THIẾT BỊ ĐÃ THÁO RA KHỎI TAY HOẶC CẠN PIN -> BỎ QUA CẢNH BÁO
                is_worn = data.get("is_worn", True)
                if is_stale:
                    logger.info(f"[CRUDVital] Mẫu sinh hiệu từ {dev_name} là dữ liệu lịch sử đo cách đây {int(age_seconds)}s -> Bỏ qua cảnh báo thời gian thực.")
                    alerts_to_create = []
                elif is_battery_dead or is_worn is False:
                    logger.info(f"[CRUDVital] Vòng tay {dev_name} đang tháo ra hoặc hết pin -> Bỏ qua toàn bộ cảnh báo sinh tồn giả.")
                else:
                    spo2 = obj.spo2
                    temp = obj.skin_temp_max
                    activity = str(data.get("activity_state") or data.get("activity") or "").lower()
                    is_exercising = bool(data.get("is_exercising")) or any(k in activity for k in ["vận động", "đi lại", "chạy", "tập", "exercise", "walk"])

                    # 2. KIỂM TRA TỔ HỢP ĐA YẾU TỐ (MULTI-VITAL SYNDROMES) - ƯU TIÊN CAO NHẤT
                    # A. Tam chứng nguy kịch: Sốt cao + Tim nhanh + SpO2 tụt
                    if temp and temp >= 38.0 and hr and hr >= 110 and spo2 and 0 < spo2 < 90:
                        alerts_to_create.append((
                            "CRITICAL_TRIAD",
                            "CRITICAL",
                            f"BÁO ĐỘNG ĐỎ: Phát hiện tam chứng nguy kịch ở {dev_name}! Sốt cao ({temp}°C) + Nhịp tim nhanh ({hr} bpm) + Oxy tụt sâu ({spo2}%). Nguy cơ suy hô hấp / nhiễm trùng huyết!",
                            5
                        ))
                    # B. Suy tim / Suy hô hấp gắng sức: Tim nhanh + Oxy tụt
                    elif hr and hr > 100 and spo2 and 0 < spo2 < 92:
                        alerts_to_create.append((
                            "EXERTION_HYPOXIA",
                            "CRITICAL",
                            f"Cảnh báo nguy cấp: Nhịp tim tăng cao ({hr} bpm) nhưng oxy máu SpO₂ tụt sâu ({spo2}%) từ {dev_name}! Nguy cơ quá tải tim phổi / suy hô hấp gắng sức.",
                            5
                        ))
                    # C. Sốt nhiễm khuẩn: Sốt cao + Tim đập nhanh
                    elif temp and temp >= 38.2 and hr and hr >= 100:
                        alerts_to_create.append((
                            "FEVER_TACHYCARDIA",
                            "HIGH",
                            f"Cảnh báo: Thân nhiệt cao ({temp}°C) kèm nhịp tim nhanh ({hr} bpm) từ {dev_name}. Dấu hiệu nhiễm trùng tiến triển.",
                            10
                        ))
                    # D. Trụy tim mạch kiệt sức: Tim chậm + Oxy tụt
                    elif hr and 0 < hr < 50 and spo2 and 0 < spo2 < 90:
                        alerts_to_create.append((
                            "CARDIO_COLLAPSE",
                            "CRITICAL",
                            f"BÁO ĐỘNG SINH TỬ: Nhịp tim tụt nguy kịch ({hr} bpm) kèm thiếu oxy nặng ({spo2}%) từ {dev_name}! Nguy cơ ngưng tim ngưng thở.",
                            3
                        ))
                    else:
                        # 3. KIỂM TRA CHỈ SỐ ĐƠN LẺ VỚI BỘ LỌC NGỮ CẢNH (CONTEXT-AWARE GATING)
                        # Đọc ngưỡng cấu hình từ DeviceConfig nếu có (fallback 120/50 bpm, 90% SpO2)
                        hr_high_limit = 120
                        hr_low_limit = 50
                        spo2_low_limit = 90
                        try:
                            if dev and dev.config:
                                if dev.config.hr_threshold_high and dev.config.hr_threshold_high > 60:
                                    hr_high_limit = dev.config.hr_threshold_high
                                if dev.config.hr_threshold_low and dev.config.hr_threshold_low > 30:
                                    hr_low_limit = dev.config.hr_threshold_low
                                if dev.config.spo2_threshold_low and 70 <= dev.config.spo2_threshold_low <= 99:
                                    spo2_low_limit = dev.config.spo2_threshold_low
                        except Exception:
                            pass

                        # Lấy 2 mẫu liền trước để lọc nhiễu đơn lẻ (HR & SpO2) và kiểm tra biến thiên đột ngột
                        prev_rows = []
                        try:
                            prev_res = await db.execute(
                                select(VitalSign.heart_rate, VitalSign.time, VitalSign.spo2)
                                .where(VitalSign.device_id == uuid_val, VitalSign.id != obj.id)
                                .order_by(VitalSign.time.desc())
                                .limit(2)
                            )
                            prev_rows = prev_res.fetchall()
                        except Exception as e_prev:
                            logger.warning(f"[CRUDVital] Lỗi truy vấn mẫu sinh hiệu trước: {e_prev}")

                        # A. Nhịp tim bất thường:
                        if hr and hr > 0:
                            if hr >= 140:
                                alerts_to_create.append((
                                    "HIGH_HEART_RATE",
                                    "CRITICAL",
                                    f"Khẩn cấp: Nhịp tim đo được từ {dev_name} tăng vọt nguy hiểm ({hr} bpm)! Nguy cơ nhịp nhanh kịch phát.",
                                    5
                                ))
                            elif hr > hr_high_limit:
                                # LỌC TẦNG 3: Vận động thể lực sinh lý (Tập thể dục, đi bộ, dưỡng sinh)
                                if is_exercising and (spo2 is None or spo2 >= 92) and hr <= 130:
                                    logger.info(f"[CRUDVital] Nhịp tim {hr} bpm trong lúc vận động thể dục sinh lý (SpO2: {spo2}%) -> Bỏ qua báo động giả.")
                                elif hr >= 125:
                                    alerts_to_create.append((
                                        "HIGH_HEART_RATE",
                                        "CRITICAL",
                                        f"Cảnh báo khẩn cấp: Nhịp tim đo được từ {dev_name} tăng rất cao ({hr} bpm)! Vượt ngưỡng an toàn ({hr_high_limit} bpm).",
                                        5
                                    ))
                                else:
                                    # Mức HIGH nhẹ (< 125 bpm): yêu cầu duy trì >= 3 mẫu liên tiếp vượt ngưỡng trong ít nhất 45 giây (chống nhiễu ăn đồ nóng, thay đổi tư thế)
                                    t_now = obj.time if (obj.time and obj.time.tzinfo) else (obj.time.replace(tzinfo=timezone.utc) if obj.time else datetime.now(timezone.utc))
                                    window_start = t_now - timedelta(seconds=75)
                                    win_res = await db.execute(
                                        select(VitalSign.heart_rate, VitalSign.time)
                                        .where(
                                            VitalSign.device_id == uuid_val,
                                            VitalSign.id != obj.id,
                                            VitalSign.time >= window_start,
                                            VitalSign.time < t_now,
                                            VitalSign.heart_rate.isnot(None),
                                            VitalSign.heart_rate > 0,
                                        )
                                        .order_by(VitalSign.time.asc())
                                    )
                                    win_rows = win_res.fetchall()
                                    high_streak = []
                                    for hr_prev, t_prev in reversed(win_rows):
                                        if hr_prev > hr_high_limit:
                                            high_streak.append(t_prev if t_prev.tzinfo else t_prev.replace(tzinfo=timezone.utc))
                                        else:
                                            break
                                    sustained_duration = (
                                        (t_now - high_streak[-1]).total_seconds()
                                        if len(high_streak) >= 2
                                        else 0.0
                                    )
                                    if sustained_duration >= 45:
                                        alerts_to_create.append((
                                            "HIGH_HEART_RATE",
                                            "HIGH",
                                            f"Cảnh báo: Nhịp tim đo được từ {dev_name} tăng cao liên tục ({hr} bpm)! Vượt ngưỡng an toàn ({hr_high_limit} bpm).",
                                            15
                                        ))
                                    else:
                                        logger.info(f"[CRUDVital] Nhịp tim {hr} bpm vượt {hr_high_limit} nhưng chưa duy trì liên tục >= 45s ({int(sustained_duration)}s) -> Chưa bắn thông báo.")
                            elif hr < hr_low_limit:
                                alerts_to_create.append((
                                    "LOW_HEART_RATE",
                                    "CRITICAL" if hr < 45 else "HIGH",
                                    f"Cảnh báo: Nhịp tim đo được từ {dev_name} quá thấp ({hr} bpm)! Dưới ngưỡng an toàn ({hr_low_limit} bpm).",
                                    5
                                ))

                            # D. Kiểm tra biến thiên đột ngột (Sudden HR Delta / Loạn nhịp kịch phát)
                            try:
                                prev_hr_row = next((r for r in prev_rows if r[0] is not None and r[0] > 0), None)
                                if prev_hr_row:
                                    prev_hr = prev_hr_row[0]
                                    prev_time = prev_hr_row[1]
                                    t1 = obj.time if (obj.time and obj.time.tzinfo) else (obj.time.replace(tzinfo=timezone.utc) if obj.time else datetime.now(timezone.utc))
                                    t0 = prev_time if (prev_time and prev_time.tzinfo) else (prev_time.replace(tzinfo=timezone.utc) if prev_time else t1)
                                    t_diff = abs((t1 - t0).total_seconds())

                                    if 0 < t_diff <= 90 and not is_exercising:
                                        delta_hr = hr - prev_hr
                                        if delta_hr >= 35:
                                            alerts_to_create.append((
                                                "SUDDEN_HR_SPIKE",
                                                "HIGH",
                                                f"Cảnh báo loạn nhịp: Nhịp tim từ {dev_name} tăng vọt bất thường ({prev_hr} ➔ {hr} bpm) trong {int(t_diff)}s! Nghi ngờ cơn nhịp nhanh kịch phát.",
                                                5
                                            ))
                                        elif delta_hr <= -35 and hr <= hr_high_limit:
                                            alerts_to_create.append((
                                                "SUDDEN_HR_DROP",
                                                "HIGH",
                                                f"Cảnh báo loạn nhịp: Nhịp tim từ {dev_name} tụt đột ngột ({prev_hr} ➔ {hr} bpm) trong {int(t_diff)}s! Nguy cơ tụt huyết áp tư thế hoặc suy nút xoang.",
                                                5
                                            ))
                            except Exception as e_delta:
                                logger.warning(f"[CRUDVital] Lỗi kiểm tra biến thiên nhịp tim: {e_delta}")

                        # B. SpO2 đơn lẻ tụt sâu (yêu cầu >= 2 mẫu liên tiếp < spo2_low_limit hoặc tụt sâu < 85% để tránh nhiễu cử động cổ tay):
                        if spo2 and 0 < spo2 < spo2_low_limit:
                            prev_spo2_row = next((r[2] for r in prev_rows if r[2] is not None and r[2] > 0), None)
                            if spo2 < 85 or (prev_spo2_row is not None and prev_spo2_row < spo2_low_limit):
                                alerts_to_create.append((
                                    "LOW_SPO2",
                                    "CRITICAL",
                                    f"Nguy cấp: Nồng độ oxy trong máu (SpO₂) đo được từ {dev_name} tụt xuống {spo2}% (Dưới ngưỡng {spo2_low_limit}%)! Cần kiểm tra ngay.",
                                    5
                                ))
                            else:
                                logger.info(f"[CRUDVital] SpO2 {spo2}% tụt 1 mẫu đơn lẻ (trước đó: {prev_spo2_row}%) -> Chờ xác nhận mẫu kế tiếp.")

                        # C. Sốt cao đơn lẻ:
                        if temp and temp >= 38.3:
                            alerts_to_create.append((
                                "HIGH_FEVER",
                                "HIGH",
                                f"Cảnh báo: Thân nhiệt của cụ đo được từ {dev_name} tăng cao ({temp}°C)! Dấu hiệu sốt cao ở người lớn tuổi.",
                                15
                            ))

                        # D. Máy trạng thái 4 tầng phân tích loạn nhịp & Cửa sổ trượt 60 phút
                        try:
                            from app.services.vitals.vital_state_machine import vital_state_machine, VitalSample
                            ts_now = (obj.time if (obj.time and obj.time.tzinfo) else datetime.now(timezone.utc)).timestamp()
                            v_sample = VitalSample(
                                ts=ts_now,
                                hr=obj.heart_rate,
                                spo2=obj.spo2,
                                bp_sys=obj.bp_systolic,
                                skin_temp=obj.skin_temp_max,
                                is_worn=is_worn,
                                sqi=float(data["sqi"]) if data.get("sqi") is not None else 1.0,
                                is_exercising=is_exercising,
                                activity_state=activity,
                            )
                            st_alert = await vital_state_machine.process_sample(
                                str(uuid_val),
                                v_sample,
                                hr_high_limit=hr_high_limit,
                                hr_low_limit=hr_low_limit,
                            )
                            if st_alert:
                                alerts_to_create.append((
                                    "ARRHYTHMIA_RECURRENT" if st_alert["level"] >= 2 else "ARRHYTHMIA_SUSPECT",
                                    "CRITICAL" if st_alert["level"] >= 2 else "HIGH",
                                    st_alert["reason"],
                                    15  # Cooldown 15 phút
                                ))
                        except Exception as e_sm:
                            logger.warning(f"[CRUDVital] Lỗi VitalStateMachine: {e_sm}")

                # 4. Cảnh báo té ngã từ vòng đeo tay
                if obj.fall_detected and not is_stale:
                    alerts_to_create.append((
                        "FALL_DETECTED",
                        "CRITICAL",
                        f"Khẩn cấp: Phát hiện sự cố té ngã từ thiết bị {dev_name}!",
                        2
                    ))

                # 5. LỌC & HỢP NHẤT CẢNH BÁO: Đảm bảo CHỈ 1 THÔNG BÁO DUY NHẤT cho mỗi lần đo
                if alerts_to_create:
                    types_in_alerts = [a[0] for a in alerts_to_create]
                    # Nếu vừa có nhịp tim cao vừa có nhảy vọt đột ngột -> Gộp lại thành 1 thông báo duy nhất
                    hr_val = hr or 0
                    if "HIGH_HEART_RATE" in types_in_alerts and "SUDDEN_HR_SPIKE" in types_in_alerts:
                        spike_alert = next((a for a in alerts_to_create if a[0] == "SUDDEN_HR_SPIKE"), None)
                        merged_msg = f"Cảnh báo: Nhịp tim đo được từ {dev_name} tăng cao ({hr_val} bpm)! Vượt ngưỡng an toàn ({hr_high_limit} bpm)."
                        if spike_alert and "➔" in spike_alert[2]:
                            merged_msg = spike_alert[2].replace("Cảnh báo loạn nhịp:", "Cảnh báo khẩn cấp:") + f" Vượt ngưỡng an toàn ({hr_high_limit} bpm)."
                        alerts_to_create = [a for a in alerts_to_create if a[0] not in ("HIGH_HEART_RATE", "SUDDEN_HR_SPIKE")]
                        alerts_to_create.insert(0, ("HIGH_HEART_RATE", "CRITICAL" if hr_val >= 120 else "HIGH", merged_msg, 5))

                    if "LOW_HEART_RATE" in types_in_alerts and "SUDDEN_HR_DROP" in types_in_alerts:
                        drop_alert = next((a for a in alerts_to_create if a[0] == "SUDDEN_HR_DROP"), None)
                        merged_msg = f"Cảnh báo: Nhịp tim đo được từ {dev_name} quá thấp ({hr_val} bpm)! Dưới ngưỡng an toàn ({hr_low_limit} bpm)."
                        if drop_alert and "➔" in drop_alert[2]:
                            merged_msg = drop_alert[2].replace("Cảnh báo loạn nhịp:", "Cảnh báo khẩn cấp:") + f" Dưới ngưỡng an toàn ({hr_low_limit} bpm)."
                        alerts_to_create = [a for a in alerts_to_create if a[0] not in ("LOW_HEART_RATE", "SUDDEN_HR_DROP")]
                        alerts_to_create.insert(0, ("LOW_HEART_RATE", "CRITICAL" if hr_val < 45 else "HIGH", merged_msg, 5))

                    # Ưu tiên sự cố khẩn cấp (té ngã và hội chứng đa chỉ số luôn được ưu tiên cao nhất)
                    ALERT_PRIORITY = {
                        "FALL_DETECTED": 100,
                        "AI_FALL_DETECTED": 100,
                        "CRITICAL_TRIAD": 95,
                        "CARDIO_COLLAPSE": 95,
                        "EXERTION_HYPOXIA": 90,
                        "HIGH_HEART_RATE": 85,
                        "ARRHYTHMIA_RECURRENT": 80,
                        "ARRHYTHMIA_SUSPECT": 75,
                        "LOW_SPO2": 70,
                        "LOW_HEART_RATE": 70,
                        "SUDDEN_HR_SPIKE": 65,
                        "SUDDEN_HR_DROP": 65,
                        "HIGH_FEVER": 60,
                        "DEVICE_BATTERY_DEAD": 50,
                        "LOW_BATTERY": 40,
                    }
                    if len(alerts_to_create) > 1:
                        alerts_to_create.sort(key=lambda x: ALERT_PRIORITY.get(x[0], 0), reverse=True)
                        alerts_to_create = [alerts_to_create[0]]

                # Tránh tạo cảnh báo sinh hiệu trùng lặp khi camera cùng nhà vừa báo té ngã trong 60s gần nhất
                if alerts_to_create and dev and dev.house_id:
                    recent_fall = (await db.execute(
                        select(Incident.id)
                        .join(Device, Incident.device_id == Device.id)
                        .where(
                            Device.house_id == dev.house_id,
                            Incident.alert_type.in_(("FALL_DETECTED", "AI_FALL_DETECTED")),
                            Incident.is_acknowledged.is_(False),
                            Incident.created_at >= datetime.now(timezone.utc) - timedelta(seconds=60),
                        )
                        .limit(1)
                    )).scalar_one_or_none()
                    if recent_fall:
                        alerts_to_create = [
                            a for a in alerts_to_create if a[0] in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")
                        ]

                for alert_type, alert_level, alert_msg, dedup_mins in alerts_to_create:
                    # 1. Chống lặp thông báo PIN (LOW_BATTERY / DEVICE_BATTERY_DEAD):
                    # Nếu sự cố pin tương ứng trên thiết bị đang chưa xử lý, TUYỆT ĐỐI không tạo mới lặp lại
                    if alert_type == "DEVICE_BATTERY_DEAD":
                        dead_res = await db.execute(
                            select(Incident.id).where(
                                Incident.device_id == uuid_val,
                                Incident.alert_type == "DEVICE_BATTERY_DEAD",
                                Incident.is_acknowledged == False,
                            ).limit(1)
                        )
                        if dead_res.scalar_one_or_none():
                            continue

                        # Tự động đóng các cảnh báo pin yếu cũ khi thiết bị đã cạn 0% pin
                        try:
                            await db.execute(
                                update(Incident)
                                .where(
                                    Incident.device_id == uuid_val,
                                    Incident.alert_type == "LOW_BATTERY",
                                    Incident.is_acknowledged == False,
                                )
                                .values(
                                    is_acknowledged=True,
                                    acknowledged_at=datetime.now(timezone.utc),
                                    notes="Tự động đóng: Vòng tay đã chuyển sang trạng thái cạn pin (0%)",
                                )
                            )
                        except Exception:
                            pass
                    elif alert_type == "LOW_BATTERY":
                        low_res = await db.execute(
                            select(Incident.id).where(
                                Incident.device_id == uuid_val,
                                Incident.alert_type.in_(["LOW_BATTERY", "DEVICE_BATTERY_DEAD"]),
                                Incident.is_acknowledged == False,
                            ).limit(1)
                        )
                        if low_res.scalar_one_or_none():
                            continue
                    else:
                        recent_limit = datetime.now(timezone.utc) - timedelta(minutes=dedup_mins)

                        # Lọc chống spam thông báo nhịp tim cùng loại trong khoảng thời gian dedup_mins
                        hr_group = {"HIGH_HEART_RATE", "LOW_HEART_RATE", "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "ARRHYTHMIA_RECURRENT", "ARRHYTHMIA_SUSPECT"}
                        if alert_type in hr_group:
                            dup_filter = Incident.alert_type.in_(hr_group)
                        else:
                            dup_filter = (Incident.alert_type == alert_type)

                        dup_res = await db.execute(
                            select(Incident.id).where(
                                Incident.device_id == uuid_val,
                                dup_filter,
                                Incident.is_acknowledged == False,
                                Incident.created_at >= recent_limit,
                            ).limit(1)
                        )
                        if dup_res.scalar_one_or_none():
                            continue

                    inc = await crud_incident.create(db, data={
                        "device_id": uuid_val,
                        "alert_type": alert_type,
                        "alert_level": alert_level,
                        "message": alert_msg,
                        "is_acknowledged": False,
                    })
                    await db.flush()

                    alert_payload_dict = {
                        "id": str(inc.id),
                        "device_id": str(uuid_val),
                        "device_name": dev_name,
                        "location": dev.location if dev and dev.location else "Trong nhà",
                        "alert_type": alert_type,
                        "alert_level": alert_level,
                        "message": alert_msg,
                        "created_at": datetime.now(timezone.utc).isoformat(),
                    }

                    # Kích hoạt bộ đếm ngược Leo thang Khẩn cấp Tự động (15s) cho sự cố té ngã / nguy kịch
                    if alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL_TRIAD", "CARDIO_COLLAPSE", "HIGH_HEART_RATE", "LOW_HEART_RATE") or alert_level == "CRITICAL":
                        try:
                            from app.services.escalation_service import schedule_auto_escalation, check_recent_stood_down, DEFAULT_ESCALATION_DELAY_SECONDS
                            is_relapse = check_recent_stood_down(uuid_val)
                            # Nếu tái phát trong 5 phút sau STOOD_DOWN -> Kích hoạt gọi ngay lập tức (delay = 0)
                            delay_sec = 0 if is_relapse else DEFAULT_ESCALATION_DELAY_SECONDS
                            schedule_auto_escalation(inc.id, delay_seconds=delay_sec)
                            alert_payload_dict["escalation_seconds"] = delay_sec
                        except Exception as e_esc:
                            logger.exception(f"[CRUDVital] Lỗi kích hoạt auto escalation: {e_esc}")

                    # Lưu vào hàng đợi RAM Redis cho Doctor Web & Mobile tải tức thời
                    try:
                        from app.services.redis import redis_service
                        await redis_service.push_recent_alert(alert_payload_dict)
                        await redis_service.invalidate_incidents_cache()
                    except Exception:
                        pass

                    alert_payload = json.dumps({
                        "type": "ALERT_NEW",
                        "alert_type": alert_type,
                        "data": alert_payload_dict,
                    }, ensure_ascii=False)
                    for client_ws in list(alert_clients):
                        try:
                            await client_ws.send_text(alert_payload)
                        except Exception:
                            if client_ws in alert_clients:
                                alert_clients.remove(client_ws)

                    # Broadcast tới WebSocket quản lý theo thiết bị
                    try:
                        from app.api.websockets.vitals_ws import manager
                        await manager.broadcast_to_device(str(uuid_val), alert_payload_dict)
                        if dev and dev.device_id and dev.device_id != str(uuid_val):
                            await manager.broadcast_to_device(dev.device_id, alert_payload_dict)
                    except Exception:
                        pass

                    # Gửi Push Notification (FCM) trực tiếp đến Chủ nhà, Người sở hữu & Thành viên gia đình
                    try:
                        from app.models.house import House, HouseMember
                        from app.models.user import User
                        from app.services.notification.fcm_service import FCMService

                        target_user_ids = set()
                        if dev and dev.owner_id:
                            target_user_ids.add(dev.owner_id)

                        h_id = dev.house_id if dev else None
                        if h_id:
                            house_obj = await db.get(House, h_id)
                            if house_obj and house_obj.owner_id:
                                target_user_ids.add(house_obj.owner_id)
                            mem_res = await db.execute(
                                select(HouseMember.user_id).where(HouseMember.house_id == h_id)
                            )
                            for m_uid in mem_res.scalars():
                                if m_uid:
                                    target_user_ids.add(m_uid)
                        elif dev and dev.owner_id:
                            house_res = await db.execute(
                                select(House).where(House.owner_id == dev.owner_id).limit(1)
                            )
                            h_row = house_res.scalar_one_or_none()
                            if h_row:
                                target_user_ids.add(h_row.owner_id)
                                mem_res = await db.execute(
                                    select(HouseMember.user_id).where(HouseMember.house_id == h_row.id)
                                )
                                for m_uid in mem_res.scalars():
                                    if m_uid:
                                        target_user_ids.add(m_uid)

                        if target_user_ids:
                            u_res = await db.execute(
                                select(User).where(User.id.in_(target_user_ids), User.is_active.is_(True))
                            )
                            house_users = u_res.scalars().all()
                            fcm_tokens = [u.fcm_token for u in house_users if u.fcm_token]

                            if fcm_tokens:
                                fcm = FCMService()
                                fcm.initialize()

                                alert_titles = {
                                    "HIGH_HEART_RATE": "💓 CẢNH BÁO NHỊP TIM CAO BẤT THƯỜNG",
                                    "LOW_HEART_RATE": "💓 CẢNH BÁO NHỊP TIM QUÁ THẤP",
                                    "SUDDEN_HR_SPIKE": "💓 CẢNH BÁO LOẠN NHỊP: TIM TĂNG VỌT",
                                    "SUDDEN_HR_DROP": "💓 CẢNH BÁO LOẠN NHỊP: TIM TỤT ĐỘT NGỘT",
                                    "CRITICAL_TRIAD": "🚨 BÁO ĐỘNG ĐỎ: TAM CHỨNG NGUY KỊCH",
                                    "EXERTION_HYPOXIA": "🚨 CẢNH BÁO NGUY CẤP: QUÁ TẢI TIM PHỔI",
                                    "FEVER_TACHYCARDIA": "⚠️ CẢNH BÁO: SỐT CAO KÈM TIM NHANH",
                                    "CARDIO_COLLAPSE": "🚨 BÁO ĐỘNG ĐỎ: NGUY CƠ TRỤY TIM MẠCH",
                                    "LOW_SPO2": "⚠️ CẢNH BÁO NGUY CẤP: OXY MÁU (SPO2) TỤT SÂU",
                                    "HIGH_FEVER": "⚠️ CẢNH BÁO: THÂN NHIỆT SỐT CAO",
                                    "FALL_DETECTED": "🚨 CẢNH BÁO TÉ NGÃ KHẨN CẤP",
                                    "DEVICE_BATTERY_DEAD": "🪫 VÒNG TAY ĐÃ CẠN PIN (0%)",
                                    "LOW_BATTERY": "🔋 CẢNH BÁO PIN ĐỒNG HỒ YẾU",
                                }
                                alert_title = alert_titles.get(alert_type, f"⚠️ CẢNH BÁO SỨC KHỎE ({alert_type})")

                                fcm_res = fcm.send_alert(
                                    fcm_tokens=fcm_tokens,
                                    title=alert_title,
                                    body=alert_msg,
                                    data={
                                        "type": "VITAL_ALERT",
                                        "incident_id": str(inc.id),
                                        "device_id": str(uuid_val),
                                        "device_name": dev_name,
                                        "alert_type": alert_type,
                                        "alert_level": alert_level,
                                        "heart_rate": str(obj.heart_rate or ""),
                                        "spo2": str(obj.spo2 or ""),
                                        "skin_temp_max": str(obj.skin_temp_max or ""),
                                    },
                                    priority="high",
                                )
                                logger.info(
                                    "[CRUDVital] Đã gửi FCM push alert '%s' tới %d thiết bị của chủ nhà/gia đình: %s",
                                    alert_type, len(fcm_tokens), fcm_res,
                                )
                    except Exception as fcm_err:
                        logger.warning("[CRUDVital] Lỗi gửi thông báo FCM cho chủ nhà: %s", fcm_err)
            except Exception as e:
                logger.warning("[CRUDVital] Lỗi kiểm tra sự cố & pin thiết bị: %s", e)

        # 1. Cập nhật Redis Cache tức thời (bất đồng bộ, không chặn luồng chính)
        extra_telemetry = {}
        if isinstance(raw_payload, dict):
            for k in (
                "steps", "distance_m", "calories_kcal",
                "accel_x", "accel_y", "accel_z", "accel_g",
                "battery_state", "last_charge_level", "last_charge_time",
                "serial_number", "fw_version", "hw_version", "sw_version",
                "is_worn", "contact_state",
            ):
                if raw_payload.get(k) is not None:
                    extra_telemetry[k] = raw_payload[k]
        for k in ("steps", "distance_m", "calories_kcal", "accel_x", "accel_y", "accel_z", "accel_g", "battery_state", "is_worn"):
            if data.get(k) is not None:
                extra_telemetry[k] = data[k]

        try:
            from app.services.redis import redis_service
            dev_str = str(data.get("device_id", obj.device_id))
            act_state = data.get("activity_state") or data.get("activity") or (raw_payload.get("activity_state") if isinstance(raw_payload, dict) else None) or "Sinh hoạt"
            payload = {
                "heart_rate": obj.heart_rate,
                "spo2": obj.spo2,
                "skin_temp_max": obj.skin_temp_max,
                "fall_detected": obj.fall_detected or False,
                "bracelet_battery": battery,
                "bracelet_connected": (battery > 0) if battery is not None else True,
                "activity_state": act_state,
                "time": obj.time.isoformat() if obj.time else datetime.now(timezone.utc).isoformat(),
                **extra_telemetry,
                "raw_payload": raw_payload,
            }
            await redis_service.set_latest_vitals(dev_str, payload)
            try:
                r = await redis_service._client()
                stale_keys = await r.keys("cache:vitals:current:*")
                if stale_keys:
                    await r.delete(*stale_keys)
            except Exception:
                pass
        except Exception as exc:
            logger.warning("[CRUDVital] Không thể cập nhật Redis cache: %s", exc)

        # 2. Bắn thông điệp Real-time qua WebSocket cho các client đang mở màn hình
        try:
            from app.api.websockets.vitals_ws import alert_clients, manager
            dev_str = str(data.get("device_id", obj.device_id))
            serial_str = str(raw_dev) if raw_dev else dev_str
            elderly_id_val = getattr(locals().get("dev"), "elderly_id", None)
            elderly_id_str = str(elderly_id_val) if elderly_id_val else None
            act_state = data.get("activity_state") or data.get("activity") or (raw_payload.get("activity_state") if isinstance(raw_payload, dict) else None) or "Sinh hoạt"
            ws_data = {
                "type": "vital_update",
                "device_id": serial_str,
                "device_uuid": str(obj.device_id),
                "patient_id": elderly_id_str,
                "elderly_id": elderly_id_str,
                "heart_rate": obj.heart_rate,
                "spo2": obj.spo2,
                "skin_temp_max": obj.skin_temp_max,
                "fall_detected": obj.fall_detected or False,
                "bracelet_battery": battery,
                "bracelet_connected": (battery > 0) if battery is not None else True,
                "activity_state": act_state,
                "timestamp": int(obj.time.timestamp() * 1000) if obj.time else int(datetime.now().timestamp() * 1000),
                **extra_telemetry,
                "raw_payload": raw_payload,
            }
            await manager.broadcast_to_device(dev_str, ws_data)
            if serial_str != dev_str:
                await manager.broadcast_to_device(serial_str, ws_data)
            await manager.broadcast_all(ws_data)

            # Đẩy thêm sang /ws/alerts để Mobile & Doctor Web nhận sinh hiệu real-time
            if alert_clients:
                ws_text = json.dumps(ws_data, ensure_ascii=False)
                for c_ws in list(alert_clients):
                    try:
                        await c_ws.send_text(ws_text)
                    except Exception:
                        if c_ws in alert_clients:
                            alert_clients.remove(c_ws)
        except Exception as exc:
            logger.warning("[CRUDVital] Lỗi broadcast WebSocket: %s", exc)

        return obj

    async def get_stats(
        self,
        db: AsyncSession,
        device_id: Union[str, UUID],
        hours: int = 24,
    ) -> VitalStats:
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
        try:
            r = await redis_service._client()
            await r.set(cache_key, json.dumps(result_payload, ensure_ascii=False), ex=10)
        except Exception:
            pass
        return result_payload

    async def create_batch(self, db: AsyncSession, items: List[dict]) -> List[VitalSign]:
        """
        Ghi nhận danh sách sinh hiệu hàng loạt (phục vụ Data Backfill khi vòng tay kết nối lại hoặc đồng bộ lịch sử).
        Tự động khử trùng lặp (Deduplication) với các bản ghi đã tồn tại trong phạm vi ±2 giây.
        """
        if not items:
            return []

        created_objs = []
        for item in items:
            raw_dev = item.get("device_id")
            uuid_val = await self.resolve_device_uuid(db, raw_dev) if raw_dev else None
            rec_time = item.get("time")

            # Khử trùng lặp: nếu đã có bản ghi của thiết bị này trong khoảng ±2 giây, bỏ qua
            if uuid_val and rec_time:
                dt_time = rec_time
                if isinstance(dt_time, str):
                    try:
                        dt_time = datetime.fromisoformat(dt_time.replace("Z", "+00:00"))
                    except Exception:
                        dt_time = None
                if dt_time:
                    t_min = dt_time - timedelta(seconds=2)
                    t_max = dt_time + timedelta(seconds=2)
                    dup = await db.execute(
                        select(VitalSign.id)
                        .where(
                            VitalSign.device_id == uuid_val,
                            VitalSign.time >= t_min,
                            VitalSign.time <= t_max,
                        )
                        .limit(1)
                    )
                    if dup.scalar_one_or_none():
                        continue

            obj = await self.create(db, item)
            created_objs.append(obj)

        return created_objs

    async def check_inactivity_and_alert(self, db: AsyncSession, timeout_minutes: int = 30) -> List[dict]:
        """
        Kiểm tra các thiết bị Smartband ngoài vùng phủ sóng BLE quá timeout_minutes mà không có điện thoại.
        Tự động kích hoạt cảnh báo an toàn OUT_OF_RANGE_NO_PHONE và thông báo cho người thân.
        """
        from app.models.device import Device, DeviceType
        from app.models.incident import Incident
        from app.crud.crud_incident import crud_incident
        from app.api.websockets.vitals_ws import alert_clients
        from app.services.notification.fcm_service import FCMService

        from sqlalchemy.orm import selectinload
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=timeout_minutes)
        # Tìm các vòng tay đang offline và heartbeat cuối cùng cách đây hơn timeout_minutes
        stmt = (
            select(Device)
            .options(selectinload(Device.elderly))
            .where(
                Device.device_type == DeviceType.SMARTBAND,
                Device.is_online == False,
                or_(Device.last_heartbeat <= cutoff, Device.last_heartbeat.is_(None)),
            )
        )
        res = await db.execute(stmt)
        bands = res.scalars().all()
        created_alerts = []

        for band in bands:
            # Kiểm tra xem đã có cảnh báo OUT_OF_RANGE_NO_PHONE chưa xử lý trong vòng 60 phút chưa
            recent_alert = await db.execute(
                select(Incident.id)
                .where(
                    Incident.device_id == band.id,
                    Incident.alert_type == "OUT_OF_RANGE_NO_PHONE",
                    Incident.created_at >= (datetime.now(timezone.utc) - timedelta(minutes=60)),
                )
                .limit(1)
            )
            if recent_alert.scalar_one_or_none():
                continue

            wearer = band.wearer_name or band.name
            msg = f"Cụ {wearer} ({band.name}) đã ở ngoài vùng phủ sóng BLE hơn {timeout_minutes} phút mà không mang theo điện thoại! Vui lòng liên hệ kiểm tra an toàn."

            inc = await crud_incident.create(
                db=db,
                data={
                    "device_id": band.id,
                    "alert_type": "OUT_OF_RANGE_NO_PHONE",
                    "alert_level": "HIGH",
                    "message": msg,
                    "is_acknowledged": False,
                },
            )

            alert_dict = {
                "id": str(inc.id),
                "device_id": str(band.id),
                "device_name": band.name,
                "location": band.location or "Ngoài nhà",
                "alert_type": "OUT_OF_RANGE_NO_PHONE",
                "alert_level": "HIGH",
                "message": msg,
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
            created_alerts.append(alert_dict)

            # Gửi WebSocket
            try:
                import json as _json
                payload_str = _json.dumps({"type": "ALERT_NEW", "alert_type": "OUT_OF_RANGE_NO_PHONE", "data": alert_dict}, ensure_ascii=False)
                for c_ws in list(alert_clients):
                    try:
                        await c_ws.send_text(payload_str)
                    except Exception:
                        if c_ws in alert_clients:
                            alert_clients.remove(c_ws)
            except Exception:
                pass

            # Gửi Push Notification (FCM)
            try:
                from app.models.house import House, HouseMember
                from app.models.user import User

                target_user_ids = set()
                if band.owner_id:
                    target_user_ids.add(band.owner_id)
                if band.house_id:
                    house_obj = await db.get(House, band.house_id)
                    if house_obj and house_obj.owner_id:
                        target_user_ids.add(house_obj.owner_id)
                    mem_res = await db.execute(
                        select(HouseMember.user_id).where(HouseMember.house_id == band.house_id)
                    )
                    for m_uid in mem_res.scalars():
                        if m_uid:
                            target_user_ids.add(m_uid)
                if target_user_ids:
                    u_res = await db.execute(
                        select(User.fcm_token).where(
                            User.id.in_(target_user_ids),
                            User.is_active.is_(True),
                            User.fcm_token.isnot(None),
                        )
                    )
                    fcm_tokens = [t for t in u_res.scalars().all() if t]
                    if fcm_tokens:
                        fcm = FCMService()
                        fcm.initialize()
                        fcm.send_alert(
                            fcm_tokens=fcm_tokens,
                            title=f"⚠️ Cảnh báo an toàn - Cụ {wearer}",
                            body=msg,
                            data=alert_dict,
                            priority="high",
                        )
            except Exception as fcm_err:
                logger.warning("[CRUDVital] Lỗi gửi FCM OUT_OF_RANGE_NO_PHONE: %s", fcm_err)

        return created_alerts


crud_vital = CRUDVital()
