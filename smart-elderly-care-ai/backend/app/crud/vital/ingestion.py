"""
TỔNG QUAN FILE: ingestion.py (crud/vital)
- Vai trò: Mixin phụ trách tiếp nhận dữ liệu sinh hiệu mới (từng mẫu hoặc batch backfill), phân giải `device_id` sang UUID, phát hiện vượt ngưỡng/bất động và phát cảnh báo real-time.
- Ai gọi / Nơi sử dụng: Kế thừa bởi `CRUDVital` (`crud_vital.py`); gọi từ REST `/vitals`, MQTT telemetry subscriber và tác vụ nền kiểm tra mất kết nối.
- Luồng dữ liệu: Payload sinh hiệu -> `resolve_device_uuid` -> lưu `VitalSign` + đánh giá bất thường/cache Redis/WebSocket -> quét định kỳ bằng `check_inactivity_and_alert`.
"""

import json
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, List, Optional, Union
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.device import Device, DeviceType
from app.models.vital_sign import VitalSign
from app.schemas.vital import VitalStats
from app.services.vitals.alert_texts import (
    alert_audience,
    alert_recipients,
    alert_title,
    finding_only,
    heart_rate_message,
    wearer_label,
)
from app.services.vitals.vital_thresholds import critical_hr_limits

logger = logging.getLogger(__name__)

_HR_GROUP_TYPES = frozenset({
    "HIGH_HEART_RATE",
    "LOW_HEART_RATE",
    "SUDDEN_HR_SPIKE",
    "SUDDEN_HR_DROP",
    "ARRHYTHMIA_RECURRENT",
    "ARRHYTHMIA_SUSPECT",
})
_HIGH_HR_TYPES = frozenset({"HIGH_HEART_RATE", "SUDDEN_HR_SPIKE"})
_LOW_HR_TYPES = frozenset({"LOW_HEART_RATE", "SUDDEN_HR_DROP"})


def _extract_alerted_hr(message: Optional[str]) -> Optional[int]:
    """Trích xuất giá trị nhịp tim (bpm) trong thông điệp cảnh báo trước đó."""
    if not message:
        return None
    m = re.search(r"(\d+)\s*bpm", message, flags=re.IGNORECASE)
    return int(m.group(1)) if m else None


def _should_break_hr_cooldown(
    prev_inc: Any,
    alert_type: str,
    alert_level: str,
    hr: Optional[int],
    spo2: Optional[int],
    spo2_low_limit: int,
    fall_detected: bool,
) -> bool:
    """Cho phép vượt qua cooldown 15p (kể cả khi đã xác nhận) nếu tình trạng xấu đi rõ rệt."""
    prev_level = getattr(prev_inc, "alert_level", None)
    if prev_level != "CRITICAL" and alert_level == "CRITICAL":
        return True
    if (spo2 is not None and 0 < spo2 < spo2_low_limit) or bool(fall_detected):
        return True
    if hr is not None and hr > 0:
        prev_hr = _extract_alerted_hr(getattr(prev_inc, "message", None))
        if prev_hr is not None:
            if alert_type in _HIGH_HR_TYPES and (hr - prev_hr) >= 15:
                return True
            if alert_type in _LOW_HR_TYPES and (prev_hr - hr) >= 15:
                return True
    return False


class VitalIngestionMixin:
    """Mixin ghi nhận & kiểm tra cảnh báo sinh hiệu."""

    async def resolve_device_uuid(
        self, db: AsyncSession, device_identifier: Optional[Union[str, UUID]]
    ) -> Optional[UUID]:
        """Phân giải mã định danh thiết bị (UUID, chuỗi UUID hoặc mã phần cứng Serial) sang UUID khóa ngoại trong bảng `devices`.

        Tham số:
            db: Phiên kết nối CSDL `AsyncSession`.
            device_identifier: UUID hoặc mã serial/tên thiết bị (ví dụ `'BLE_BAND_001'`, `'SECA_001'`).
        Trả về:
            UUID của thiết bị trong DB (tự khởi tạo thiết bị mặc định nếu hợp lệ) hoặc `None`.
        """
        if not device_identifier:
            return None

        if isinstance(device_identifier, UUID):
            return device_identifier

        clean_str = device_identifier.strip()
        # Thử ép chuỗi định danh thành UUID trực tiếp trước khi tra cứu theo mã serial hoặc tên thiết bị.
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

        # Bộ thiết bị chưa có chủ vẫn phát tín hiệu: không được tự gắn nó vào nhà người khác.
        from app.services.device_kits import find_kit
        if await find_kit(db, clean_str):
            return None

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


    async def create(self, db: AsyncSession, data: dict) -> VitalSign:
        """
        Tạo bản ghi sinh hiệu mới vào TimescaleDB, cập nhật Redis RAM và bắn WebSocket.
        """
        raw_dev = data.get("device_id")
        uuid_val = None
        if raw_dev:
            uuid_val = await self.resolve_device_uuid(db, raw_dev)
            if uuid_val is None:
                raise HTTPException(409, "Thiết bị chưa được kích hoạt; bỏ qua dữ liệu.")
            data["device_id"] = uuid_val

        # Tách các trường pin và phụ trợ không thuộc bảng vital_signs
        b1 = data.pop("bracelet_battery", None)
        b2 = data.pop("battery_level", None)
        b3 = data.pop("battery", None)
        battery = b1 if b1 is not None else (b2 if b2 is not None else b3)
        if battery is not None:
            # Chuyển đổi mức pin thiết bị sang số nguyên an toàn, gán None nếu dữ liệu gửi lên sai định dạng.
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
            # Bọc toàn bộ luồng cập nhật trạng thái thiết bị, phân tích ngưỡng sinh hiệu, tạo sự cố và gửi FCM cảnh báo.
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
                        # Tự động đóng sự cố ngoài vùng phủ sóng khi vòng tay trực tuyến lại, bỏ qua nếu lỗi cập nhật DB.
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
                        # Phát ngay sự kiện DEVICE_STATUS qua WebSocket khi thiết bị đổi trạng thái kết nối để đồng bộ giao diện gia đình, bác sĩ.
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
                                # Gửi gói tin trạng thái thiết bị tới từng client và xóa socket bị ngắt khỏi alert_clients nếu gửi thất bại.
                                try:
                                    await c_ws.send_text(status_payload)
                                except Exception:
                                    if c_ws in alert_clients:
                                        alert_clients.remove(c_ws)
                        except Exception:
                            pass

                dev_name = dev.name if dev else str(raw_dev)
                wearer_full_name = None
                if dev and dev.elderly_id:
                    from app.models.elderly_profile import ElderlyProfile
                    wearer_full_name = (await db.execute(
                        select(ElderlyProfile.full_name).where(ElderlyProfile.id == dev.elderly_id)
                    )).scalar_one_or_none()
                who = wearer_label(wearer_full_name, dev_name)
                alerts_to_create = []

                # 1. Cảnh báo pin vòng đeo tay
                is_battery_dead = False
                if battery is not None:
                    if battery <= 0:
                        is_battery_dead = True
                        alerts_to_create.append((
                            "DEVICE_BATTERY_DEAD",
                            "HIGH",
                            f"{who}: vòng đeo đã hết pin nên tạm ngừng theo dõi sức khỏe. Hãy sạc pin giúp cụ.",
                            15  # chống spam lặp lại trong 15 phút
                        ))
                    elif battery <= 20:
                        alerts_to_create.append((
                            "LOW_BATTERY",
                            "HIGH",
                            f"{who}: vòng đeo còn {battery}% pin. Hãy sạc sớm để không gián đoạn theo dõi.",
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
                    # Parse mốc thời gian đo dạng chuỗi ISO về datetime để lọc mẫu cũ quá 3 phút tránh báo động giả.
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
                    steps_val = data.get("steps") if data.get("steps") is not None else (raw_payload.get("steps") if isinstance(raw_payload, dict) else None)
                    if steps_val is not None:
                        try:
                            from app.services.redis import redis_service
                            import time as _time_steps

                            cur_steps = int(steps_val)
                            now_st = _time_steps.time()
                            prev_st = await redis_service.get_json_key(f"secai:watch_steps:{uuid_val}")
                            if prev_st and 0 < (now_st - float(prev_st.get("ts", 0))) <= 90:
                                steps_delta = cur_steps - int(prev_st.get("steps", cur_steps))
                                if steps_delta >= 15 and (spo2 is None or spo2 >= 92):
                                    is_exercising = True
                            await redis_service.set_json_key(f"secai:watch_steps:{uuid_val}", {"steps": cur_steps, "ts": now_st}, ttl=180)
                        except Exception:
                            pass

                    # 2. KIỂM TRA TỔ HỢP ĐA YẾU TỐ (MULTI-VITAL SYNDROMES) - ƯU TIÊN CAO NHẤT
                    # A. Tam chứng nguy kịch: Sốt cao + Tim nhanh + SpO2 tụt
                    if temp and temp >= 38.0 and hr and hr >= 110 and spo2 and 0 < spo2 < 90:
                        alerts_to_create.append((
                            "CRITICAL_TRIAD",
                            "CRITICAL",
                            f"{who}: thân nhiệt {temp:.1f}°C, nhịp tim {hr} bpm và oxy máu SpO2 {spo2}%, cả ba đều bất thường. Hãy đến bên cụ ngay; gọi 115 nếu cụ khó thở hoặc lơ mơ.",
                            5
                        ))
                    # B. Suy tim / Suy hô hấp gắng sức: Tim nhanh + Oxy tụt
                    elif hr and hr > 100 and spo2 and 0 < spo2 < 92:
                        alerts_to_create.append((
                            "EXERTION_HYPOXIA",
                            "CRITICAL",
                            f"{who}: oxy máu SpO2 {spo2}% trong khi nhịp tim {hr} bpm. Hãy cho cụ ngồi nghỉ và kiểm tra ngay; gọi 115 nếu cụ khó thở.",
                            5
                        ))
                    # C. Sốt nhiễm khuẩn: Sốt cao + Tim đập nhanh
                    elif temp and temp >= 38.2 and hr and hr >= 100:
                        alerts_to_create.append((
                            "FEVER_TACHYCARDIA",
                            "HIGH",
                            f"{who}: thân nhiệt {temp:.1f}°C kèm nhịp tim {hr} bpm. Hãy cho cụ nghỉ, uống nước và đo lại bằng nhiệt kế.",
                            10
                        ))
                    # D. Trụy tim mạch kiệt sức: Tim chậm + Oxy tụt
                    elif hr and 0 < hr < 50 and spo2 and 0 < spo2 < 90:
                        alerts_to_create.append((
                            "CARDIO_COLLAPSE",
                            "CRITICAL",
                            f"{who}: nhịp tim {hr} bpm và oxy máu SpO2 {spo2}%, đều rất thấp. Hãy đến bên cụ ngay; gọi 115 nếu cụ không tỉnh táo hoặc khó thở.",
                            3
                        ))
                    else:
                        # 3. KIỂM TRA CHỈ SỐ ĐƠN LẺ VỚI BỘ LỌC NGỮ CẢNH (CONTEXT-AWARE GATING)
                        # Đọc ngưỡng cấu hình từ DeviceConfig nếu có (fallback 120/50 bpm, 90% SpO2)
                        hr_high_limit = 120
                        hr_low_limit = 50
                        spo2_low_limit = 90
                        # Đọc ngưỡng cảnh báo nhịp tim và SpO2 riêng từ cấu hình thiết bị, fallback ngưỡng mặc định nếu lỗi quan hệ.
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
                        # Truy vấn 2 mẫu sinh hiệu liền trước để chống nhiễu đơn lẻ và phát hiện biến thiên nhịp tim đột ngột.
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

                        # A. Nhịp tim bất thường (phân tầng theo ngưỡng bác sĩ đặt [hr_low_limit, hr_high_limit]):
                        # - Vùng nguy hiểm trên: > hr_critical_high hoặc >= 140 -> CRITICAL ngay (kể cả lúc tập) + leo thang 15s
                        # - Vùng rủi ro trên: (hr_high_limit .. hr_critical_high] -> nghỉ duy trì >= 45s báo HIGH (không leo thang 15s); đang tập (SpO2 >= 92%) bỏ qua
                        # - Vùng rủi ro dưới: [hr_critical_low .. hr_low_limit) -> HIGH (không leo thang 15s)
                        # - Vùng nguy hiểm dưới: < hr_critical_low -> CRITICAL ngay + leo thang 15s
                        cfg = dev.config if dev else None
                        hr_critical_low, hr_critical_high = critical_hr_limits(
                            hr_low_limit, hr_high_limit,
                            getattr(cfg, "hr_critical_margin_low", None), getattr(cfg, "hr_critical_margin_high", None),
                        )
                        if hr and hr > 0:
                            if hr >= 140 or hr > hr_critical_high:
                                alerts_to_create.append((
                                    "HIGH_HEART_RATE",
                                    "CRITICAL",
                                    heart_rate_message(who, hr, high=True, critical=True, limit=hr_critical_high),
                                    5
                                ))
                            elif hr > hr_high_limit:
                                # Vùng rủi ro trên: khi đang vận động thể lực (SpO2 >= 92%) thì bỏ qua thông báo đẩy
                                if is_exercising and (spo2 is None or spo2 >= 92):
                                    logger.info(f"[CRUDVital] Nhịp tim {hr} bpm trong vùng đệm vận động (<= {hr_critical_high} bpm, SpO2: {spo2}%) -> Bỏ qua báo động giả.")
                                else:
                                    # Lúc nghỉ: yêu cầu duy trì >= 3 mẫu liên tiếp vượt ngưỡng trong ít nhất 45 giây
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
                                            heart_rate_message(who, hr, high=True, critical=False, limit=hr_high_limit),
                                            15
                                        ))
                                    else:
                                        logger.info(f"[CRUDVital] Nhịp tim {hr} bpm vượt {hr_high_limit} nhưng chưa duy trì liên tục >= 45s ({int(sustained_duration)}s) -> Chưa bắn thông báo.")
                            elif hr < hr_critical_low:
                                alerts_to_create.append((
                                    "LOW_HEART_RATE",
                                    "CRITICAL",
                                    heart_rate_message(who, hr, high=False, critical=True, limit=hr_critical_low),
                                    5
                                ))
                            elif hr < hr_low_limit:
                                alerts_to_create.append((
                                    "LOW_HEART_RATE",
                                    "HIGH",
                                    heart_rate_message(who, hr, high=False, critical=False, limit=hr_low_limit),
                                    15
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
                                                f"{who}: nhịp tim tăng nhanh ({prev_hr} ➔ {hr} bpm) trong {int(t_diff)} giây. Hãy cho cụ ngồi nghỉ và theo dõi thêm.",
                                                5
                                            ))
                                        elif delta_hr <= -35 and hr <= hr_high_limit:
                                            alerts_to_create.append((
                                                "SUDDEN_HR_DROP",
                                                "HIGH",
                                                f"{who}: nhịp tim giảm nhanh ({prev_hr} ➔ {hr} bpm) trong {int(t_diff)} giây. Hãy hỏi xem cụ có chóng mặt không và đo lại.",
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
                                    f"{who}: oxy máu SpO2 {spo2}%, dưới ngưỡng {spo2_low_limit}%. Hãy đến kiểm tra ngay, chỉnh lại vòng đeo và đo lại; gọi 115 nếu cụ khó thở hoặc tím môi.",
                                    5
                                ))
                            else:
                                logger.info(f"[CRUDVital] SpO2 {spo2}% tụt 1 mẫu đơn lẻ (trước đó: {prev_spo2_row}%) -> Chờ xác nhận mẫu kế tiếp.")

                        # C. Sốt cao đơn lẻ:
                        if temp and temp >= 38.3:
                            alerts_to_create.append((
                                "HIGH_FEVER",
                                "HIGH",
                                f"{who}: thân nhiệt đo ở cổ tay {temp:.1f}°C. Hãy đo lại bằng nhiệt kế; nếu đúng là sốt, hãy liên hệ bác sĩ.",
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
                                # Lặp lại nhiều lần mà chưa lần nào vượt mức khẩn cấp và oxy máu ổn thì chỉ báo, không tự gọi.
                                is_urgent = st_alert["level"] >= 2 and (
                                    st_alert.get("low_spo2") or st_alert["peak_hr"] > hr_critical_high
                                )
                                alerts_to_create.append((
                                    "ARRHYTHMIA_RECURRENT" if st_alert["level"] >= 2 else "ARRHYTHMIA_SUSPECT",
                                    "CRITICAL" if is_urgent else "HIGH",
                                    f"{who}: {st_alert['reason']}",
                                    15  # Cooldown 15 phút
                                ))
                        except Exception as e_sm:
                            logger.warning(f"[CRUDVital] Lỗi VitalStateMachine: {e_sm}")

                # 4. Cảnh báo té ngã từ vòng đeo tay (bằng chứng bình thường chỉ hạ HIGH + recheck, không bỏ qua)
                if obj.fall_detected and not is_stale:
                    has_vital_abn = any(a[0] not in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD") for a in alerts_to_create)
                    alerts_to_create.append((
                        "FALL_DETECTED",
                        "CRITICAL" if has_vital_abn else "HIGH",
                        f"{who}: vòng đeo ghi nhận té ngã kèm chỉ số sức khỏe bất thường. Hãy đến kiểm tra ngay." if has_vital_abn else f"{who}: vòng đeo ghi nhận có thể vừa té ngã. Hãy hỏi thăm cụ; hệ thống đang đối chiếu thêm chỉ số.",
                        2
                    ))

                # 5. LỌC & HỢP NHẤT CẢNH BÁO: Đảm bảo CHỈ 1 THÔNG BÁO DUY NHẤT cho mỗi lần đo
                if alerts_to_create:
                    types_in_alerts = [a[0] for a in alerts_to_create]
                    # Nếu vừa có nhịp tim cao vừa có nhảy vọt đột ngột -> Gộp lại thành 1 thông báo duy nhất
                    hr_val = hr or 0
                    if "HIGH_HEART_RATE" in types_in_alerts and "SUDDEN_HR_SPIKE" in types_in_alerts:
                        alerts_to_create = [a for a in alerts_to_create if a[0] not in ("HIGH_HEART_RATE", "SUDDEN_HR_SPIKE")]
                        is_crit_high = hr_val >= 140 or hr_val > hr_critical_high
                        merged_msg = heart_rate_message(
                            who, hr_val, high=True, critical=is_crit_high,
                            limit=hr_critical_high if is_crit_high else hr_high_limit,
                            prev_hr=prev_hr, seconds=int(t_diff),
                        )
                        alerts_to_create.insert(0, ("HIGH_HEART_RATE", "CRITICAL" if is_crit_high else "HIGH", merged_msg, 5 if is_crit_high else 15))

                    if "LOW_HEART_RATE" in types_in_alerts and "SUDDEN_HR_DROP" in types_in_alerts:
                        alerts_to_create = [a for a in alerts_to_create if a[0] not in ("LOW_HEART_RATE", "SUDDEN_HR_DROP")]
                        is_crit_low = hr_val < hr_critical_low
                        merged_msg = heart_rate_message(
                            who, hr_val, high=False, critical=is_crit_low,
                            limit=hr_critical_low if is_crit_low else hr_low_limit,
                            prev_hr=prev_hr, seconds=int(t_diff),
                        )
                        alerts_to_create.insert(0, ("LOW_HEART_RATE", "CRITICAL" if is_crit_low else "HIGH", merged_msg, 5 if is_crit_low else 15))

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
                    from app.services.vitals.fall_watch_fusion import is_non_elderly_fall

                    recent_fall_notes = (await db.execute(
                        select(Incident.notes)
                        .join(Device, Incident.device_id == Device.id)
                        .where(
                            Device.house_id == dev.house_id,
                            Incident.alert_type.in_(("FALL_DETECTED", "AI_FALL_DETECTED")),
                            Incident.is_acknowledged.is_(False),
                            Incident.created_at >= datetime.now(timezone.utc) - timedelta(seconds=60),
                        )
                    )).scalars().all()
                    # Khách/người thân ngã thì cảnh báo sinh hiệu của cụ vẫn phải phát riêng.
                    if any(not is_non_elderly_fall(n) for n in recent_fall_notes):
                        alerts_to_create = [
                            a for a in alerts_to_create if a[0] in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")
                        ]

                mic_and_band_fall = False
                # Hợp nhất 2 chiều ngược (Watch đến muộn trong 15s -> nâng SUPPRESSED fall; hoặc Watch -> ACOUSTIC_IMPACT 20s)
                if alerts_to_create and dev and dev.house_id:
                    abnormal_vitals_now = [a for a in alerts_to_create if a[0] not in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")]
                    if abnormal_vitals_now:
                        try:
                            import time as _t_fuse
                            from app.services.redis import redis_service
                            from app.services.mqtt.mqtt_handlers import dispatch_incident_notifications
                            from app.services.vitals.fall_watch_fusion import evaluate_fall_matrix

                            house_key = str(dev.house_id)
                            pending = await redis_service.get_json_key(f"secai:pending_fall:{house_key}")
                            if pending and not pending.get("non_elderly") and (_t_fuse.time() - float(pending.get("server_ts", 0))) <= 15.0:
                                lock_key = f"secai:fusion:lock:{house_key}:{pending['incident_id']}"
                                if await redis_service.acquire_fusion_lock(lock_key, ttl=15):
                                    p_inc = await db.get(Incident, UUID(str(pending["incident_id"])))
                                    if p_inc and p_inc.alert_level == "SUPPRESSED":
                                        promo_payload = {
                                            "alert_level": p_inc.alert_level,
                                            "confidence": getattr(p_inc, "confidence", 0.7),
                                            "message": p_inc.message,
                                            "sources": json.loads(p_inc.sources) if isinstance(p_inc.sources, str) else ["camera"],
                                            "notes": p_inc.notes,
                                        }
                                        watch_eval = {
                                            "heart_rate": hr,
                                            "spo2": obj.spo2,
                                            "abnormal": True,
                                            "fall_detected": bool(obj.fall_detected),
                                            "reasons": [finding_only(abnormal_vitals_now[0][2])],
                                        }
                                        evaluate_fall_matrix(promo_payload, watch_eval, watch_device_id=str(uuid_val))
                                        p_inc.alert_level = promo_payload["alert_level"]
                                        p_inc.message = promo_payload["message"]
                                        p_inc.notes = promo_payload["notes"]
                                        p_inc.sources = json.dumps(promo_payload["sources"], ensure_ascii=False)
                                        p_inc.confidence = promo_payload.get("confidence")
                                        p_inc.is_acknowledged = False
                                        await db.flush()
                                        await redis_service.delete_key(f"secai:pending_fall:{house_key}")
                                        await dispatch_incident_notifications(db, p_inc, {"_house_id": house_key}, trigger_side_effects=True)
                                        alerts_to_create = [a for a in alerts_to_create if a[0] in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")]
                            else:
                                recent_imp = await redis_service.get_json_key(f"secai:recent_impact:{house_key}")
                                if recent_imp and (_t_fuse.time() - float(recent_imp.get("server_ts", 0))) <= 20.0:
                                    lock_key = f"secai:fusion:lock:{house_key}:impact"
                                    if await redis_service.acquire_fusion_lock(lock_key, ttl=15):
                                        await redis_service.delete_key(f"secai:recent_impact:{house_key}")
                                        imp_label = (recent_imp.get("audio") or {}).get("vi_label") or "Tiếng va đập mạnh"
                                        mic_and_band_fall = True
                                        alerts_to_create = [
                                            a for a in alerts_to_create if a[0] in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")
                                        ] + [(
                                            "FALL_DETECTED",
                                            "CRITICAL",
                                            f"{who}: có thể vừa té ngã. Camera nghe thấy {imp_label[:1].lower()}{imp_label[1:]}, vòng đeo ghi nhận {finding_only(abnormal_vitals_now[0][2])}. Hãy đến kiểm tra ngay.",
                                            2,
                                        )]
                        except Exception as rev_err:
                            logger.debug("[CRUDVital] Reverse fusion skipped: %s", rev_err)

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

                        # Giữ cooldown kể cả sau khi người nhà đã bấm Đã xử lý; chỉ phá cooldown nếu nặng hơn rõ rệt
                        if alert_type in _HR_GROUP_TYPES:
                            dup_filter = Incident.alert_type.in_(_HR_GROUP_TYPES)
                        else:
                            dup_filter = (Incident.alert_type == alert_type)

                        dup_res = await db.execute(
                            select(Incident).where(
                                Incident.device_id == uuid_val,
                                dup_filter,
                                Incident.created_at >= recent_limit,
                            )
                            .order_by(Incident.created_at.desc())
                            .limit(1)
                        )
                        prev_inc = dup_res.scalar_one_or_none()
                        if prev_inc is not None:
                            if alert_type in _HR_GROUP_TYPES:
                                if not _should_break_hr_cooldown(
                                    prev_inc,
                                    alert_type=alert_type,
                                    alert_level=alert_level,
                                    hr=hr,
                                    spo2=spo2,
                                    spo2_low_limit=spo2_low_limit,
                                    fall_detected=bool(obj.fall_detected),
                                ):
                                    continue
                            elif not (getattr(prev_inc, "alert_level", None) != "CRITICAL" and alert_level == "CRITICAL"):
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
                        "house_id": str(dev.house_id) if dev and dev.house_id else None,
                        "audience": alert_audience(alert_type),
                        "alert_type": alert_type,
                        "alert_level": alert_level,
                        "message": alert_msg,
                        "created_at": datetime.now(timezone.utc).isoformat(),
                    }

                    # Chỉ kích hoạt đếm ngược Leo thang Khẩn cấp Tự động (15s) cho sự cố té ngã hoặc mức CRITICAL
                    if alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL_TRIAD", "CARDIO_COLLAPSE") or alert_level == "CRITICAL":
                        # Kích hoạt bộ đếm leo thang gọi khẩn cấp tự động cho sự cố nguy kịch, gọi ngay nếu tái phát trong 5 phút.
                        try:
                            from app.services.escalation_service import schedule_auto_escalation, check_recent_stood_down, DEFAULT_ESCALATION_DELAY_SECONDS, FALL_ESCALATION_DELAYS
                            is_relapse = check_recent_stood_down(uuid_val)
                            # Nếu tái phát trong 5 phút sau STOOD_DOWN -> Kích hoạt gọi ngay lập tức (delay = 0)
                            # Té ngã do âm thanh + vòng đeo cùng xác nhận (2 nguồn) thì chờ ngắn hơn.
                            normal_delay = FALL_ESCALATION_DELAYS[2] if mic_and_band_fall else DEFAULT_ESCALATION_DELAY_SECONDS
                            delay_sec = 0 if is_relapse else normal_delay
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
                        # Phát cảnh báo sự cố mới tới từng WebSocket trên alert_clients và loại bỏ kết nối lỗi để giữ danh sách sạch.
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
                            house_users = alert_recipients(u_res.scalars().all(), alert_type)
                            has_tokens = any(u.fcm_token for u in house_users)

                            # Kiểm tra có FCM token hợp lệ mới ánh xạ tiêu đề tiếng Việt theo loại cảnh báo và bắn push khẩn cấp (chỉ báo động ở gia đình, bác sĩ dùng kênh thường).
                            if has_tokens:
                                fcm = FCMService()
                                fcm.initialize()

                                push_title = alert_title(alert_type, alert_level)

                                fcm_res = fcm.send_alert_split_by_role(
                                    users=house_users,
                                    title=push_title,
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
                                    check_critical_pref=False,
                                )
                                logger.info(
                                    "[CRUDVital] Đã gửi FCM push alert '%s' tới thành viên/chủ nhà & bác sĩ: %s",
                                    alert_type, fcm_res,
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

        # Lưu bản ghi sinh hiệu mới nhất vào Redis và xóa cache tổng hợp cũ, ghi log nếu Redis gặp lỗi.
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
            # Xóa các khóa cache sinh hiệu hiện tại trong Redis để ép tải dữ liệu mới, bỏ qua nếu mất Redis.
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
                    # Đẩy sinh hiệu real-time tới từng client trên kênh cảnh báo và dọn socket đã đóng để tránh rò rỉ bộ nhớ.
                    try:
                        await c_ws.send_text(ws_text)
                    except Exception:
                        if c_ws in alert_clients:
                            alert_clients.remove(c_ws)
        except Exception as exc:
            logger.warning("[CRUDVital] Lỗi broadcast WebSocket: %s", exc)

        return obj


    async def create_batch(self, db: AsyncSession, items: List[dict]) -> List[VitalSign]:
        """Ghi nhận hàng loạt mẫu sinh hiệu (dùng khi đồng bộ lại dữ liệu bù sau mất kết nối) và tự khử trùng lặp trong ±2 giây.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            items: Danh sách dict mẫu sinh hiệu cần lưu.
        Trả về:
            Danh sách bản ghi `VitalSign` mới được chèn vào DB.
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
                    # Chuyển chuỗi thời gian của từng mẫu backfill sang datetime để kiểm tra trùng lặp trong biên độ cộng trừ 2 giây.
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
        """Kiểm tra các vòng đeo tay BLE mất tín hiệu quá `timeout_minutes` khi không có điện thoại bên cạnh và tự kích hoạt cảnh báo an toàn."""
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

            wearer = wearer_label(band.wearer_name, band.name)
            msg = f"{wearer}: vòng đeo đã ngoài vùng kết nối hơn {timeout_minutes} phút nên tạm ngừng theo dõi. Hãy gọi hỏi xem cụ có ổn không."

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
                "house_id": str(band.house_id) if band.house_id else None,
                "audience": alert_audience("OUT_OF_RANGE_NO_PHONE"),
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
                    # Gửi cảnh báo ngoài vùng phủ sóng qua WebSocket và tự gỡ các kết nối hỏng khỏi danh sách phát.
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
                        # Lọc bỏ giá trị user_id rỗng của thành viên trong nhà trước khi thêm vào tập người nhận thông báo đẩy.
                        if m_uid:
                            target_user_ids.add(m_uid)
                # Chỉ truy vấn danh sách người dùng có FCM token của chủ nhà và thành viên hợp lệ khi tập người nhận không rỗng.
                if target_user_ids:
                    u_res = await db.execute(
                        select(User).where(
                            User.id.in_(target_user_ids),
                            User.is_active.is_(True),
                            User.fcm_token.isnot(None),
                        )
                    )
                    users_with_tokens = [u for u in alert_recipients(u_res.scalars().all(), "OUT_OF_RANGE_NO_PHONE") if u.fcm_token]
                    # Chỉ khởi tạo dịch vụ Firebase và bắn thông báo đẩy mức cao khi tìm thấy ít nhất một FCM token.
                    if users_with_tokens:
                        fcm = FCMService()
                        fcm.initialize()
                        fcm.send_alert_split_by_role(
                            users=users_with_tokens,
                            title=alert_title("OUT_OF_RANGE_NO_PHONE", "HIGH"),
                            body=msg,
                            data=alert_dict,
                            priority="high",
                            check_critical_pref=False,
                        )
            except Exception as fcm_err:
                logger.warning("[CRUDVital] Lỗi gửi FCM OUT_OF_RANGE_NO_PHONE: %s", fcm_err)

        return created_alerts
