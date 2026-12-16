"""
TỔNG QUAN FILE: voice_reminder_scheduler.py (services/scheduler)
- Vai trò: Worker chạy nền mỗi phút kiểm tra lịch uống thuốc (từ bảng `Prescription` & Redis) và lịch uống nước để phát nhắc nhở giọng nói tiếng Việt qua loa camera và gửi nhắc về điện thoại.
- Ai gọi / Nơi sử dụng: Khởi chạy (`start()`) và dừng (`stop()`) trong `app/main.py` lifespan.
- Luồng dữ liệu: Đọc đơn thuốc `ACTIVE` + lịch Redis -> kiểm tra giờ nghỉ (22h–6h) và trạng thái đã uống trong ngày -> gom theo khung giờ -> gọi `speak_to_camera` và `_dispatch_mobile_reminder`.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import time
from typing import Any, Optional
import uuid

from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionFactory, get_redis
from app.models.device import Device
from app.models.elderly_profile import ElderlyProfile
from app.models.incident import Incident
from app.models.prescription import Prescription
from app.services.vitals.alert_texts import wearer_label
from app.services.camera_speaker import (
    VN_TZ,
    build_hydration_reminder_text,
    build_medication_reminder_text,
    find_camera_for_patient,
    speak_to_camera,
)
from app.services.notification.appointment_notify import (
    _invalidate_incidents_cache_safe,
    broadcast_alert_ws,
    send_appointment_fcm,
)

logger = logging.getLogger("voice_reminder_scheduler")


def _normalize_hhmm(raw: Any) -> Optional[str]:
    """Chuẩn hóa chuỗi giờ `HH:MM` (ví dụ `'8:0'` -> `'08:00'`) và trả về `None` nếu sai định dạng."""
    if not isinstance(raw, str):
        return None
    text_val = raw.strip()
    if ":" not in text_val:
        return None
    try:
        h_str, m_str = text_val.split(":", 1)
        hour = int(h_str)
        minute = int(m_str)
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            return None
        return f"{hour:02d}:{minute:02d}"
    except Exception:
        return None


def _advisory_lock_id(key: str) -> int:
    """Sinh khóa số nguyên 64-bit có dấu ổn định từ chuỗi để dùng với `pg_advisory_xact_lock`."""
    digest = hashlib.blake2b(key.encode("utf-8"), digest_size=8).digest()
    return int.from_bytes(digest, byteorder="big", signed=True)


def _minutes_since(now_vn: datetime, hhmm: str) -> Optional[int]:
    """Tính số phút trôi qua kể từ mốc HH:MM trong ngày hôm nay (âm nếu chưa tới)."""
    # Bắt lỗi tách chuỗi hoặc chuyển đổi giờ phút HH:MM sai định dạng, trả về None để bỏ qua mốc nhắc không hợp lệ.
    try:
        h_str, m_str = hhmm.strip().split(":", 1)
        target = now_vn.replace(hour=int(h_str), minute=int(m_str), second=0, microsecond=0)
        return int((now_vn - target).total_seconds() // 60)
    except Exception:
        return None


def _is_quiet_hours(now_vn: datetime) -> bool:
    """Giờ nghỉ ngơi ban đêm: 22:00 - 05:59."""
    return now_vn.hour >= 22 or now_vn.hour < 6


class VoiceReminderSchedulerService:
    """Background worker kiểm tra mỗi phút và phát nhắc nhở tiếng Việt qua loa camera."""

    def __init__(self, poll_interval_seconds: int = 60):
        """Khởi tạo worker nhắc nhở giọng nói với chu kỳ kiểm tra mặc định 60 giây."""
        self.poll_interval = poll_interval_seconds
        self._running = False
        self._task: Optional[asyncio.Task] = None
        self._process_lock = asyncio.Lock()
        self._claimed_keys: dict[str, float] = {}

    async def start(self) -> None:
        """Khởi động tác vụ vòng lặp nền `voice_reminder_scheduler_worker` nếu chưa chạy."""
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run_loop(), name="voice_reminder_scheduler_worker")
        logger.info("VoiceReminderSchedulerService started (poll=%ds).", self.poll_interval)

    async def stop(self) -> None:
        """Dừng vòng lặp lập lịch nhắc nhở giọng nói và thu dọn tác vụ nền an toàn."""
        self._running = False
        if self._task:
            self._task.cancel()
            # Chờ tác vụ vòng lặp nhắc nhở kết thúc hẳn khi dừng worker, bỏ qua lỗi CancelledError do hủy task.
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        logger.info("VoiceReminderSchedulerService stopped.")

    async def _run_loop(self) -> None:
        """Vòng lặp định kỳ mỗi `poll_interval` giây gọi `process_due_voice_reminders()` và bỏ qua ngoại lệ từng vòng."""
        while self._running:
            # Thực thi chu kỳ kiểm tra nhắc nhở đến hạn, bắt và ghi log mọi ngoại lệ để vòng lặp không sập.
            try:
                await self.process_due_voice_reminders()
            except Exception as exc:
                logger.error("VoiceReminderSchedulerService loop error: %s", exc, exc_info=True)
            # Tạm nghỉ giữa các chu kỳ kiểm tra và thoát vòng lặp ngay khi nhận tín hiệu hủy CancelledError.
            try:
                await asyncio.sleep(self.poll_interval)
            except asyncio.CancelledError:
                break

    # Lấy kết nối Redis an toàn và trả về None nếu gặp lỗi.
    async def _get_redis_safe(self):
        # Bắt lỗi lấy kết nối Redis cho bộ lập lịch nhắc nhở giọng nói và trả về None để dịch vụ chạy tiếp an toàn.
        try:
            return await get_redis()
        except Exception:
            return None

    # Kiểm tra Redis xem khóa nhắc nhở giọng nói đã được phát chưa.
    async def _already_spoken(self, redis, key: str) -> bool:
        if not redis:
            return False
        # Bắt lỗi đọc khóa chống lặp trên Redis, trả False nếu Redis lỗi để không bỏ sót thông báo nhắc nhở giọng nói.
        try:
            return bool(await redis.get(key))
        except Exception:
            return False

    # Đánh dấu khóa nhắc nhở đã phát trong Redis với thời hạn 48 giờ.
    async def _mark_spoken(self, redis, key: str) -> None:
        if not redis:
            return
        # Ghi cờ đã phát nhắc nhở vào Redis TTL 48 giờ, bỏ qua nếu lỗi kết nối để không chặn lịch nhắc.
        try:
            await redis.set(key, "1", ex=48 * 3600)
        except Exception:
            pass

    def _prune_claimed_keys(self, now_ts: float) -> None:
        """Dọn dẹp các khóa chống lặp trong RAM đã hết hạn để tránh rò rỉ bộ nhớ."""
        if len(self._claimed_keys) > 2000:
            self._claimed_keys = {k: exp for k, exp in self._claimed_keys.items() if exp > now_ts}

    async def _claim_once(self, redis, key: str, ttl_seconds: int = 48 * 3600) -> bool:
        """Chiếm quyền phát nhắc nhở nguyên tử bằng Redis `SET NX` kèm fallback trong RAM khi Redis lỗi/mock."""
        now_ts = time.monotonic()
        self._prune_claimed_keys(now_ts)
        if self._claimed_keys.get(key, 0.0) > now_ts:
            return False

        if redis is not None:
            try:
                acquired = await redis.set(key, "1", ex=ttl_seconds, nx=True)
                if not acquired:
                    self._claimed_keys[key] = now_ts + ttl_seconds
                    return False
            except TypeError:
                # Giả lập Redis đơn giản trong unit test không nhận tham số `nx`: fallback sang kiểm tra + đánh dấu.
                if await self._already_spoken(redis, key):
                    self._claimed_keys[key] = now_ts + ttl_seconds
                    return False
                await self._mark_spoken(redis, key)
            except Exception:
                pass

        self._claimed_keys[key] = now_ts + ttl_seconds
        return True

    async def _release_claim(self, redis, key: str) -> None:
        """Hoàn tác khóa tạm trong RAM và Redis nếu bước phát loa/gửi thông báo thất bại trước khi thực thi."""
        self._claimed_keys.pop(key, None)
        if redis is not None and hasattr(redis, "delete"):
            try:
                await redis.delete(key)
            except Exception:
                pass

    # Tải và phân tích JSON trạng thái nhắc nhở trong ngày từ Redis.
    async def _load_redis_day_state(self, redis, target_id: str, today_str: str) -> dict[str, Any]:
        if not redis:
            return {"medications": [], "hydrations": []}
        # Đọc và phân tích JSON lịch thuốc, uống nước trong ngày từ Redis, trả cấu trúc rỗng nếu lỗi định dạng.
        try:
            raw = await redis.get(f"reminders:{target_id}:{today_str}")
            if not raw:
                return {"medications": [], "hydrations": []}
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
            if isinstance(parsed, list):
                return {"medications": parsed, "hydrations": []}
        except Exception:
            pass
        return {"medications": [], "hydrations": []}

    async def process_due_voice_reminders(self, now_vn: Optional[datetime] = None) -> int:
        """Quét toàn bộ đơn thuốc `ACTIVE` và lịch uống nước đến giờ trong ngày (trừ 22:00–05:59), phát loa camera và nhắc về ứng dụng.

        Tham số:
            now_vn: Thời điểm hiện tại theo múi giờ Việt Nam (dùng truyền giả lập khi test; mặc định lấy giờ thực tế).
        Trả về:
            Tổng số lượt nhắc đã phát thành công trong chu kỳ.
        """
        now_vn = now_vn or datetime.now(VN_TZ)
        if _is_quiet_hours(now_vn):
            return 0

        async with self._process_lock:
            return await self._process_due_voice_reminders_locked(now_vn)

    async def _process_due_voice_reminders_locked(self, now_vn: datetime) -> int:
        """Thực thi một chu kỳ quét và phát nhắc nhở dưới khóa tuần tự nội bộ."""
        today_str = now_vn.strftime("%Y-%m-%d")
        now_utc = now_vn.astimezone(timezone.utc)
        day_start_vn = now_vn.replace(hour=0, minute=0, second=0, microsecond=0)
        day_start_utc = day_start_vn.astimezone(timezone.utc)
        day_end_utc = (day_start_vn + timedelta(days=1)).astimezone(timezone.utc)
        redis = await self._get_redis_safe()
        spoken_count = 0

        async with AsyncSessionFactory() as db:
            # 1. Lấy tất cả đơn thuốc ACTIVE (nhắc điện thoại cho mọi đơn active; loa camera chỉ phát nếu enable_speaker_reminder=True)
            stmt = select(Prescription).where(
                Prescription.status == "ACTIVE",
                Prescription.start_date <= now_utc,
                or_(Prescription.end_date.is_(None), Prescription.end_date >= now_utc),
            )
            res = await db.execute(stmt)
            active_rxs = list(res.scalars().all())

            # Nhóm theo patient_id -> time_hhmm -> list[med_dict]
            patient_ids: set[uuid.UUID] = {rx.patient_id for rx in active_rxs}
            extra_target_ids: set[str] = set()
            if redis and (hasattr(redis, "scan_iter") or hasattr(redis, "keys")):
                # Quét các khóa reminders trong ngày trên Redis để gom thêm bệnh nhân có lịch uống nước hoặc thuốc thủ công.
                try:
                    raw_keys = (
                        [k async for k in redis.scan_iter(match=f"reminders:*:{today_str}")]
                        if hasattr(redis, "scan_iter")
                        else await redis.keys(f"reminders:*:{today_str}")
                    )
                    for raw_k in raw_keys:
                        k_str = raw_k.decode() if isinstance(raw_k, bytes) else str(raw_k)
                        parts = k_str.split(":")
                        if len(parts) == 3:
                            tid = parts[1]
                            # Phân loại khóa mục tiêu từ Redis thành UUID bệnh nhân hoặc ID tùy chỉnh, bỏ qua nếu parse UUID lỗi.
                            try:
                                patient_ids.add(uuid.UUID(tid))
                            except ValueError:
                                extra_target_ids.add(tid)
                except Exception:
                    pass

            meds_by_patient_time: dict[str, dict[str, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
            hydrations_by_patient: dict[str, list[dict[str, Any]]] = defaultdict(list)

            # Tải trạng thái Redis cho từng patient (từ DB và từ Redis reminders:*)
            redis_states: dict[str, dict[str, Any]] = {}
            for pid_str in [*(str(p) for p in patient_ids), *extra_target_ids]:
                state = await self._load_redis_day_state(redis, pid_str, today_str)
                redis_states[pid_str] = state
                hydrations_by_patient[pid_str].extend(state.get("hydrations", []))

            # Map trạng thái taken từ Redis cho rx-med-*
            taken_map: dict[str, bool] = {}
            seen_dose_keys: set[tuple[str, str, str]] = set()
            for pid_str, state in redis_states.items():
                for m in state.get("medications", []):
                    mid = m.get("id")
                    if mid:
                        taken_map[mid] = bool(m.get("taken", False))
                    # Thuốc tạo thủ công (không phải rx-med-)
                    if mid and not str(mid).startswith("rx-med-") and not m.get("taken", False):
                        norm_time = _normalize_hhmm(m.get("time"))
                        if norm_time:  # tắt loa vẫn phải nhắc trên điện thoại; loa được lọc riêng ở `speaker_meds`
                            dedup_k = (pid_str, norm_time, str(mid))
                            if dedup_k not in seen_dose_keys:
                                seen_dose_keys.add(dedup_k)
                                meds_by_patient_time[pid_str][norm_time].append({**m, "time": norm_time})

            for rx in active_rxs:
                pid_str = str(rx.patient_id)
                for raw_t in rx.schedule_times or ["08:00"]:
                    t = _normalize_hhmm(raw_t)
                    if not t:
                        continue
                    dose_id = f"rx-med-{rx.id}-{t.replace(':', '')}"
                    if taken_map.get(dose_id, False):
                        continue
                    dedup_k = (pid_str, t, dose_id)
                    if dedup_k in seen_dose_keys:
                        continue
                    seen_dose_keys.add(dedup_k)
                    meds_by_patient_time[pid_str][t].append({
                        "id": dose_id,
                        "name": rx.medication_name,
                        "dose": rx.dosage,
                        "instructions": rx.instructions or "",
                        "time": t,
                        "enable_speaker_reminder": getattr(rx, "enable_speaker_reminder", True),
                    })

            # Nạp thông tin ElderlyProfile cho từng patient
            profiles: dict[str, ElderlyProfile] = {}
            if patient_ids:
                p_res = await db.execute(select(ElderlyProfile).where(ElderlyProfile.id.in_(patient_ids)))
                for p in p_res.scalars().all():
                    profiles[str(p.id)] = p

            # 2. Xử lý nhắc nhở uống thuốc theo từng (patient, time)
            for pid_str, time_map in meds_by_patient_time.items():
                profile = profiles.get(pid_str)
                patient_name = profile.full_name if profile else None
                gender = profile.gender if profile else None
                house_id = profile.house_id if profile else None

                # Chuyển đổi mã bệnh nhân sang UUID trước khi tìm camera cho lịch thuốc, gán None nếu chuỗi ID không hợp lệ.
                try:
                    pid_uuid: Optional[uuid.UUID] = uuid.UUID(pid_str)
                except ValueError:
                    pid_uuid = None

                camera_dev = await find_camera_for_patient(db, pid_uuid, house_id)

                for time_hhmm, meds in time_map.items():
                    if not meds:
                        continue
                    delta = _minutes_since(now_vn, time_hhmm)
                    if delta is None:
                        continue

                    speaker_meds = [m for m in meds if m.get("enable_speaker_reminder", True)]
                    pre15_key = f"voice_reminded_pre15:{today_str}:{pid_str}:med:{time_hhmm}"
                    primary_key = f"voice_reminded:{today_str}:{pid_str}:med:{time_hhmm}"
                    repeat_key = f"voice_reminded_repeat:{today_str}:{pid_str}:med:{time_hhmm}"
                    mobile_pre15_key = f"mobile_pre15_reminded:{today_str}:{pid_str}:med:{time_hhmm}"
                    mobile_primary_key = f"mobile_reminded:{today_str}:{pid_str}:med:{time_hhmm}"
                    mobile_repeat_key = f"mobile_reminded_repeat:{today_str}:{pid_str}:med:{time_hhmm}"

                    if -15 <= delta <= -13:
                        if camera_dev and speaker_meds and await self._claim_once(redis, pre15_key):
                            text = build_medication_reminder_text(
                                speaker_meds, time_hhmm, patient_name=patient_name, gender=gender, hour=now_vn.hour, is_pre_reminder=True
                            )
                            if await self._safe_speak(camera_dev, text):
                                spoken_count += 1
                            else:
                                await self._release_claim(redis, pre15_key)
                        if await self._claim_once(redis, mobile_pre15_key):
                            med_names = ", ".join(str(m.get("name") or "Thuốc") for m in meds[:3])
                            if len(meds) > 3:
                                med_names += f" và {len(meds) - 3} thuốc khác"
                            who = wearer_label(patient_name) if patient_name else "người cao tuổi"
                            hour_int = int((time_hhmm.split(":")[0] or "8")) if ":" in time_hhmm else 8
                            session_lbl = (
                                "buổi sáng" if hour_int < 11
                                else ("buổi trưa" if hour_int < 14 else ("buổi chiều" if hour_int < 18 else "buổi tối"))
                            )
                            msg = (
                                f"Sắp đến giờ uống thuốc {session_lbl} ({time_hhmm}) cho {who}: {med_names}. "
                                "Hãy chuẩn bị thuốc theo đơn."
                            )
                            await self._dispatch_mobile_reminder(
                                db=db,
                                house_id=house_id,
                                patient_id=pid_str,
                                alert_type="MEDICATION_REMINDER",
                                title=f"⏰ Sắp đến giờ uống thuốc {session_lbl} ({time_hhmm})",
                                message=msg,
                                fallback_device_id=camera_dev.id if camera_dev else None,
                                extra_note=f"TIME:{time_hhmm}|PRE15",
                                day_start_utc=day_start_utc,
                                day_end_utc=day_end_utc,
                            )
                    elif 0 <= delta <= 2:
                        if camera_dev and speaker_meds and await self._claim_once(redis, primary_key):
                            text = build_medication_reminder_text(
                                speaker_meds, time_hhmm, patient_name=patient_name, gender=gender, is_repeat=False, hour=now_vn.hour
                            )
                            if await self._safe_speak(camera_dev, text):
                                spoken_count += 1
                            else:
                                await self._release_claim(redis, primary_key)
                        if await self._claim_once(redis, mobile_primary_key):
                            med_names = ", ".join(str(m.get("name") or "Thuốc") for m in meds[:3])
                            if len(meds) > 3:
                                med_names += f" và {len(meds) - 3} thuốc khác"
                            who = wearer_label(patient_name) if patient_name else "người cao tuổi"
                            msg = f"Đã đến giờ uống thuốc ({time_hhmm}) cho {who}: {med_names}. Sau khi cụ uống xong, hãy bấm xác nhận."
                            await self._dispatch_mobile_reminder(
                                db=db,
                                house_id=house_id,
                                patient_id=pid_str,
                                alert_type="MEDICATION_REMINDER",
                                title=f"💊 Đến giờ uống thuốc ({time_hhmm})",
                                message=msg,
                                fallback_device_id=camera_dev.id if camera_dev else None,
                                extra_note=f"TIME:{time_hhmm}",
                                day_start_utc=day_start_utc,
                                day_end_utc=day_end_utc,
                            )
                    elif 15 <= delta <= 17:
                        if await self._is_ontime_med_reminder_acknowledged(
                            db=db,
                            patient_id=pid_str,
                            time_hhmm=time_hhmm,
                            day_start_utc=day_start_utc,
                            day_end_utc=day_end_utc,
                        ):
                            continue
                        if camera_dev and speaker_meds and await self._claim_once(redis, repeat_key):
                            text = build_medication_reminder_text(
                                speaker_meds, time_hhmm, patient_name=patient_name, gender=gender, is_repeat=True, hour=now_vn.hour
                            )
                            if await self._safe_speak(camera_dev, text):
                                spoken_count += 1
                            else:
                                await self._release_claim(redis, repeat_key)
                        if await self._claim_once(redis, mobile_repeat_key):
                            med_names = ", ".join(str(m.get("name") or "Thuốc") for m in meds[:3])
                            if len(meds) > 3:
                                med_names += f" và {len(meds) - 3} thuốc khác"
                            who = wearer_label(patient_name) if patient_name else "người cao tuổi"
                            msg = f"Nhắc lại: chưa có xác nhận {who} đã uống thuốc lúc {time_hhmm} ({med_names}). Hãy kiểm tra giúp cụ."
                            await self._dispatch_mobile_reminder(
                                db=db,
                                house_id=house_id,
                                patient_id=pid_str,
                                alert_type="MEDICATION_REMINDER",
                                title=f"💊 Nhắc lại giờ uống thuốc ({time_hhmm})",
                                message=msg,
                                fallback_device_id=camera_dev.id if camera_dev else None,
                                extra_note=f"TIME:{time_hhmm}|REPEAT",
                                day_start_utc=day_start_utc,
                                day_end_utc=day_end_utc,
                            )

            # 3. Xử lý nhắc nhở uống nước
            for pid_str, hydrations in hydrations_by_patient.items():
                if not hydrations:
                    continue
                profile = profiles.get(pid_str)
                patient_name = profile.full_name if profile else None
                gender = profile.gender if profile else None
                house_id = profile.house_id if profile else None
                # Chuyển đổi mã bệnh nhân sang UUID trước khi tìm camera cho lịch uống nước, gán None nếu không phải UUID.
                try:
                    pid_uuid = uuid.UUID(pid_str)
                except ValueError:
                    pid_uuid = None

                camera_dev = await find_camera_for_patient(db, pid_uuid, house_id)

                for h in hydrations:
                    if h.get("done", False):
                        continue
                    time_hhmm = _normalize_hhmm(h.get("time", ""))
                    if not time_hhmm:
                        continue
                    delta = _minutes_since(now_vn, time_hhmm)
                    if delta is None or not (0 <= delta <= 2):
                        continue
                    h_key = f"voice_reminded:{today_str}:{pid_str}:hyd:{time_hhmm}"
                    mobile_h_key = f"mobile_reminded:{today_str}:{pid_str}:hyd:{time_hhmm}"
                    if camera_dev and await self._claim_once(redis, h_key):
                        text = build_hydration_reminder_text(
                            time_hhmm,
                            amount=str(h.get("amount") or "200ml"),
                            note=str(h.get("note") or ""),
                            patient_name=patient_name,
                            gender=gender,
                        )
                        if await self._safe_speak(camera_dev, text):
                            spoken_count += 1
                        else:
                            await self._release_claim(redis, h_key)
                    if await self._claim_once(redis, mobile_h_key):
                        who = wearer_label(patient_name) if patient_name else "người cao tuổi"
                        amount = str(h.get("amount") or "200ml")
                        msg = f"Đã đến giờ uống nước ({time_hhmm}) cho {who}: {amount}."
                        await self._dispatch_mobile_reminder(
                            db=db,
                            house_id=house_id,
                            patient_id=pid_str,
                            alert_type="HYDRATION_REMINDER",
                            title=f"💧 Nhắc uống nước ({time_hhmm})",
                            message=msg,
                            fallback_device_id=camera_dev.id if camera_dev else None,
                            extra_note=f"TIME:{time_hhmm}",
                            day_start_utc=day_start_utc,
                            day_end_utc=day_end_utc,
                        )

        return spoken_count

    async def _is_ontime_med_reminder_acknowledged(
        self,
        db: AsyncSession,
        patient_id: str,
        time_hhmm: str,
        day_start_utc: datetime,
        day_end_utc: datetime,
    ) -> bool:
        """Kiểm tra xem thông báo đúng giờ (`TIME:HH:MM`, không phải `PRE15`) của bệnh nhân hôm nay đã được xác nhận chưa."""
        if not isinstance(db, AsyncSession):
            return False
        stmt = (
            select(Incident.id)
            .where(
                Incident.alert_type == "MEDICATION_REMINDER",
                Incident.is_acknowledged.is_(True),
                Incident.notes.contains(f"PATIENT:{patient_id}"),
                Incident.notes.contains(f"TIME:{time_hhmm}"),
                ~Incident.notes.contains("PRE15"),
                Incident.created_at >= day_start_utc,
                Incident.created_at < day_end_utc,
            )
            .limit(1)
        )
        res = await db.execute(stmt)
        return res.scalar_one_or_none() is not None

    async def _claim_mobile_reminder_in_db(
        self,
        db: AsyncSession,
        alert_type: str,
        notes_value: str,
        day_start_utc: datetime,
        day_end_utc: datetime,
    ) -> bool:
        """Kiểm tra và khóa mức CSDL theo ngày VN để chống tạo trùng Incident giữa nhiều worker hoặc nhiều server."""
        if not isinstance(db, AsyncSession):
            return True

        bind = None
        if hasattr(db, "get_bind"):
            try:
                bind = db.get_bind()
            except Exception:
                bind = None
        dialect_name = getattr(getattr(bind, "dialect", None), "name", "")
        if dialect_name == "postgresql":
            lock_key = _advisory_lock_id(
                f"mobile_reminder:{day_start_utc.date().isoformat()}:{alert_type}:{notes_value}"
            )
            await db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": lock_key})

        existing = await db.execute(
            select(Incident.id)
            .where(
                Incident.alert_type == alert_type,
                Incident.notes == notes_value,
                Incident.created_at >= day_start_utc,
                Incident.created_at < day_end_utc,
            )
            .limit(1)
        )
        return existing.scalar_one_or_none() is None

    async def _dispatch_mobile_reminder(
        self,
        db: AsyncSession,
        house_id: Optional[uuid.UUID],
        patient_id: str,
        alert_type: str,
        title: str,
        message: str,
        fallback_device_id: Optional[uuid.UUID] = None,
        extra_note: str = "",
        day_start_utc: Optional[datetime] = None,
        day_end_utc: Optional[datetime] = None,
    ) -> bool:
        """Tạo Incident (chống trùng theo ngày trong DB) + phát WebSocket + gửi FCM."""
        # Tìm thiết bị dự phòng, lưu sự cố nhắc nhở và đẩy thông báo WebSocket, FCM, ghi cảnh báo nếu gửi lỗi.
        try:
            if day_start_utc is None or day_end_utc is None:
                now_vn = datetime.now(VN_TZ)
                day_start_vn = now_vn.replace(hour=0, minute=0, second=0, microsecond=0)
                day_start_utc = day_start_vn.astimezone(timezone.utc)
                day_end_utc = (day_start_vn + timedelta(days=1)).astimezone(timezone.utc)

            device_id = fallback_device_id
            if not device_id and house_id:
                dev_res = await db.execute(select(Device.id).where(Device.house_id == house_id).limit(1))
                device_id = dev_res.scalar_one_or_none()
            if not device_id:
                any_dev = await db.execute(select(Device.id).limit(1))
                device_id = any_dev.scalar_one_or_none()

            note_parts = [f"PATIENT:{patient_id}"]
            if extra_note:
                note_parts.append(extra_note)
            notes_value = "|".join(note_parts)

            inc_id = str(uuid.uuid4())
            created_iso = datetime.now(timezone.utc).isoformat()
            if device_id:
                if not await self._claim_mobile_reminder_in_db(
                    db=db,
                    alert_type=alert_type,
                    notes_value=notes_value,
                    day_start_utc=day_start_utc,
                    day_end_utc=day_end_utc,
                ):
                    logger.info(
                        "[MobileReminder] Bỏ qua nhắc nhở trùng lặp trong DB (%s | %s)",
                        alert_type,
                        notes_value,
                    )
                    return False

                inc = Incident(
                    device_id=device_id,
                    alert_type=alert_type,
                    alert_level="LOW",
                    message=message,
                    is_acknowledged=False,
                    notes=notes_value,
                )
                db.add(inc)
                await db.commit()
                await db.refresh(inc)
                inc_id = str(inc.id)
                if inc.created_at:
                    created_iso = inc.created_at.isoformat()
                await _invalidate_incidents_cache_safe()

            await broadcast_alert_ws(
                {
                    "type": alert_type,
                    "alert_type": alert_type,
                    "patient_id": patient_id,
                    "house_id": str(house_id) if house_id else None,
                    "data": {
                        "id": inc_id,
                        "device_id": str(device_id) if device_id else "system",
                        "patient_id": patient_id,
                        "house_id": str(house_id) if house_id else None,
                        "title": title,
                        "message": message,
                        "notes": notes_value,
                        "created_at": created_iso,
                    },
                }
            )
            await send_appointment_fcm(
                db=db,
                target_house_id=house_id,
                doctor_id=None,
                title=title,
                body=message,
                data={
                    "incident_id": inc_id,
                    "alert_type": alert_type,
                    "patient_id": patient_id,
                },
            )
            return True
        except Exception as exc:
            logger.warning("[MobileReminder] Lỗi gửi thông báo %s: %s", alert_type, exc)
            return False

    # Phát văn bản qua loa camera an toàn và bắt lỗi nếu thất bại.
    async def _safe_speak(self, camera_dev, text: str) -> bool:
        # Phát câu nhắc qua loa camera an toàn, ghi log cảnh báo và trả False nếu kết nối loa thất bại.
        try:
            res = await speak_to_camera(camera_dev, text, force=False)
            return bool(res.get("ok"))
        except Exception as exc:
            logger.warning("[VoiceReminder] Không thể phát qua loa camera: %s", exc)
            return False


voice_reminder_scheduler_service = VoiceReminderSchedulerService(poll_interval_seconds=60)


async def mark_medication_slot_taken_from_incident(
    db: AsyncSession,
    incident: Incident,
    now_vn: Optional[datetime] = None,
) -> bool:
    """Đồng bộ đánh dấu đã uống thuốc vào Redis khi xác nhận thông báo đúng giờ / nhắc lại (bỏ qua PRE15)."""
    if getattr(incident, "alert_type", None) != "MEDICATION_REMINDER":
        return False

    notes = str(getattr(incident, "notes", None) or "")
    message = str(getattr(incident, "message", None) or "")
    # Thông báo trước 15 phút chỉ xác nhận "Đã rõ", không đánh dấu đã uống thuốc.
    if "PRE15" in notes or "Sắp đến giờ uống thuốc" in message:
        return False

    import re
    patient_match = re.search(r"PATIENT:([0-9a-fA-F-]+)", notes)
    if not patient_match:
        return False
    patient_id_str = patient_match.group(1)

    time_match = re.search(r"TIME:(\d{1,2}:\d{2})", notes) or re.search(r"\((\d{1,2}:\d{2})\)", message)
    target_time = _normalize_hhmm(time_match.group(1)) if time_match else None
    if not target_time:
        return False

    try:
        patient_uuid = uuid.UUID(patient_id_str)
    except ValueError:
        return False

    try:
        redis = await get_redis()
    except Exception:
        return False
    if not redis:
        return False

    now_vn = now_vn or datetime.now(VN_TZ)
    today_str = now_vn.strftime("%Y-%m-%d")
    taken_at = now_vn.strftime("%H:%M")
    redis_key = f"reminders:{patient_id_str}:{today_str}"

    try:
        raw = await redis.get(redis_key)
        parsed = json.loads(raw) if raw else {"medications": [], "meals": [], "hydrations": []}
        if not isinstance(parsed, dict):
            parsed = {"medications": parsed if isinstance(parsed, list) else [], "meals": [], "hydrations": []}
        medications = parsed.setdefault("medications", [])

        changed = False
        med_by_id = {m.get("id"): m for m in medications if isinstance(m, dict) and m.get("id")}
        for m in medications:
            if not isinstance(m, dict):
                continue
            if _normalize_hhmm(m.get("time")) == target_time and not m.get("taken", False):
                m["taken"] = True
                m["takenAt"] = taken_at
                changed = True

        today_start = datetime.combine(now_vn.date(), datetime.min.time(), tzinfo=VN_TZ)
        today_end = datetime.combine(now_vn.date(), datetime.max.time(), tzinfo=VN_TZ)
        rx_res = await db.execute(
            select(Prescription).where(
                Prescription.patient_id == patient_uuid,
                Prescription.status == "ACTIVE",
                Prescription.start_date <= today_end,
                or_(Prescription.end_date.is_(None), Prescription.end_date >= today_start),
            )
        )
        for rx in rx_res.scalars().all():
            times = [_normalize_hhmm(t) for t in (rx.schedule_times or ["08:00"])]
            if target_time not in times:
                continue
            dose_id = f"rx-med-{rx.id}-{target_time.replace(':', '')}"
            existing = med_by_id.get(dose_id)
            if existing is not None:
                if not existing.get("taken", False):
                    existing["taken"] = True
                    existing["takenAt"] = taken_at
                    changed = True
            else:
                session = "MORNING" if target_time < "11:00" else ("NOON" if target_time < "14:00" else "EVENING")
                medications.append({
                    "id": dose_id,
                    "name": rx.medication_name,
                    "time": target_time,
                    "session": session,
                    "dose": rx.dosage,
                    "category": "MEDICATION",
                    "taken": True,
                    "takenAt": taken_at,
                    "from_doctor": True,
                    "created_at": today_str,
                })
                changed = True

        if changed:
            await redis.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        return changed
    except Exception as exc:
        logger.warning("[MobileReminder] Lỗi đồng bộ taken khi xác nhận %s: %s", getattr(incident, "id", ""), exc)
        return False
