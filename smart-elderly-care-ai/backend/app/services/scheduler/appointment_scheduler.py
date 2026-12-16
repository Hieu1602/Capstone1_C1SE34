"""
TỔNG QUAN FILE: appointment_scheduler.py (services/scheduler)
- Vai trò: Worker chạy nền bất đồng bộ định kỳ quét bảng `appointment_reminders` để gửi thông báo nhắc lịch khám trước 24 giờ và trước 2 giờ.
- Ai gọi / Nơi sử dụng: Khởi động (`start()`) và tắt (`stop()`) trong `app/main.py` lifespan.
- Luồng dữ liệu: Vòng lặp định kỳ mỗi `poll_interval` giây -> truy vấn nhắc nhở `PENDING` đã đến hạn -> đẩy FCM, WebSocket và phát TTS ra loa camera nhà bệnh nhân.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
from typing import Optional

from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import AsyncSessionFactory
from app.crud.crud_appointment import crud_appointment
from app.models.appointment import Appointment, AppointmentReminder
from app.models.elderly_profile import ElderlyProfile
from app.models.house import HouseMember
from app.models.user import User
from app.schemas.appointment import ReminderStatusEnum, ReminderTypeEnum
from app.services.vitals.alert_texts import doctor_label, wearer_label
from app.services.notification.appointment_notify import (
    broadcast_alert_ws,
    format_vn_dt,
    send_appointment_fcm,
)
from app.services.camera_speaker import (
    build_appointment_reminder_text,
    find_camera_for_patient,
    speak_to_camera,
)

logger = logging.getLogger("appointment_scheduler")


class AppointmentSchedulerService:
    """Worker bất đồng bộ chạy nền kiểm tra định kỳ các mốc nhắc lịch khám đến hạn."""

    def __init__(self, poll_interval_seconds: int = 60):
        """Khởi tạo chu kỳ quét nhắc lịch (mặc định 60 giây) và trạng thái tác vụ nền."""
        self.poll_interval = poll_interval_seconds
        self._running = False
        self._task: Optional[asyncio.Task] = None

    async def start(self):
        """Khởi chạy vòng lặp nền `appointment_scheduler_worker` nếu chưa chạy."""
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run_loop(), name="appointment_scheduler_worker")
        logger.info(f"AppointmentSchedulerService started. Polling interval: {self.poll_interval}s.")

    async def stop(self):
        """Hủy tác vụ chạy nền một cách an toàn và chờ thu dọn xong khi server tắt."""
        self._running = False
        if self._task:
            self._task.cancel()
            # Chờ tác vụ nền scheduler kết thúc và bắt CancelledError khi tắt dịch vụ nhằm đảm bảo dừng tiến trình êm đẹp.
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        logger.info("AppointmentSchedulerService stopped gracefully.")

    async def _run_loop(self):
        """Vòng lặp vô hạn định kỳ dọn lịch quá hạn xác nhận 24h và gọi `process_due_reminders()`."""
        while self._running:
            # Bắt mọi ngoại lệ trong chu kỳ hiện tại để vòng lặp nền không bị chết.
            try:
                await self.expire_unconfirmed_appointments()
                await self.process_due_reminders()
            except Exception as e:
                logger.error(f"Error in AppointmentSchedulerService worker loop: {e}", exc_info=True)

            # Bắt CancelledError trong lúc chờ giữa các chu kỳ kiểm tra nhắc lịch để thoát vòng lặp nền ngay khi hủy task.
            try:
                await asyncio.sleep(self.poll_interval)
            except asyncio.CancelledError:
                break

    async def expire_unconfirmed_appointments(self) -> int:
        """Tự động hủy các lịch bác sĩ đặt quá 24 giờ chưa được người nhà xác nhận và phát WebSocket."""
        async with AsyncSessionFactory() as db:
            cancelled = await crud_appointment.expire_unconfirmed_doctor_appointments(db)
            if not cancelled:
                return 0
            logger.info("Auto-cancelled %d unconfirmed doctor appointment(s) past 24h.", len(cancelled))
            for apt in cancelled:
                try:
                    await broadcast_alert_ws(
                        {
                            "type": "APPOINTMENT_CANCELLED",
                            "appointment_id": str(apt.id),
                            "patient_id": str(apt.patient_id),
                            "house_id": str(apt.house_id) if apt.house_id else None,
                            "doctor_id": str(apt.doctor_id) if apt.doctor_id else None,
                            "cancellation_reason": apt.cancellation_reason,
                        }
                    )
                except Exception as ws_err:
                    logger.warning("Failed to broadcast APPOINTMENT_CANCELLED for %s: %s", apt.id, ws_err)
            return len(cancelled)

    async def process_due_reminders(self):
        """Truy vấn tối đa 50 bản ghi `AppointmentReminder` trạng thái `PENDING` đã đến hạn và điều phối gửi thông báo."""
        async with AsyncSessionFactory() as db:
            now = datetime.now(timezone.utc)
            stmt = (
                select(AppointmentReminder)
                .where(
                    and_(
                        AppointmentReminder.status == ReminderStatusEnum.PENDING.value,
                        AppointmentReminder.scheduled_time <= now,
                    )
                )
                .options(
                    selectinload(AppointmentReminder.appointment).selectinload(Appointment.doctor),
                )
                .limit(50)
            )
            res = await db.execute(stmt)
            due_reminders = list(res.scalars().all())

            if not due_reminders:
                return

            logger.info(f"Processing {len(due_reminders)} due appointment reminders...")

            for reminder in due_reminders:
                # Cô lập lỗi gửi từng bản ghi nhắc lịch đến hạn để một nhắc nhở hỏng không chặn các nhắc nhở khác trong lô.
                try:
                    await self._dispatch_reminder(db, reminder)
                except Exception as ex:
                    logger.error(f"Failed to dispatch reminder {reminder.id}: {ex}")

    async def _dispatch_reminder(self, db: AsyncSession, reminder: AppointmentReminder):
        """Gửi thông báo nhắc lịch qua FCM, WebSocket và phát âm thanh nhắc nhở tới camera của bệnh nhân nếu lịch vẫn `UPCOMING`."""
        apt = reminder.appointment
        # Hủy bản ghi nhắc lịch và dừng gửi thông báo nếu cuộc hẹn không tồn tại hoặc không còn ở trạng thái UPCOMING.
        if not apt or apt.status != "UPCOMING":
            # Cuộc hẹn đã hủy hoặc đã khám xong -> Hủy nhắc nhở
            reminder.status = ReminderStatusEnum.CANCELLED.value
            await db.commit()
            return

        # Lấy tên bệnh nhân & house_id
        patient_name = "Người cao tuổi"
        target_house_id = apt.house_id
        p_stmt = select(ElderlyProfile.full_name, ElderlyProfile.house_id).where(ElderlyProfile.id == apt.patient_id)
        p_res = await db.execute(p_stmt)
        p_row = p_res.first()
        if p_row:
            if p_row[0]:
                patient_name = p_row[0]
            if not target_house_id:
                target_house_id = p_row[1]

        doctor_name = apt.doctor.full_name if apt.doctor else "Bác sĩ gia đình"
        scheduled_str = format_vn_dt(apt.scheduled_at, "thời gian đã hẹn")

        if reminder.reminder_type == ReminderTypeEnum.BEFORE_24H.value:
            title = "🗓️ Nhắc lịch khám ngày mai"
            body = f"{doctor_label(doctor_name)} hẹn khám cho {wearer_label(patient_name)} lúc {scheduled_str}. Địa điểm: {apt.location}."
        else:
            title = "⏰ Còn khoảng 2 giờ đến lịch khám"
            body = f"{wearer_label(patient_name)} có lịch khám lúc {scheduled_str}. Địa điểm: {apt.location}. Gia đình vui lòng chuẩn bị."

        logger.info(
            f"[NOTIFICATION DISPATCH] Reminder {reminder.id} | Type: {reminder.reminder_type} | "
            f"Title: '{title}' | Body: '{body}'"
        )

        # Bắt lỗi phát thông báo nhắc lịch qua WebSocket và FCM để luồng vẫn tiếp tục phát loa camera và chốt trạng thái.
        try:
            await broadcast_alert_ws(
                {
                    "type": "APPOINTMENT_REMINDER",
                    "alert_type": "APPOINTMENT_REMINDER",
                    "appointment_id": str(apt.id),
                    "patient_id": str(apt.patient_id),
                    "house_id": str(target_house_id) if target_house_id else None,
                    "data": {
                        "id": str(reminder.id),
                        "appointment_id": str(apt.id),
                        "patient_id": str(apt.patient_id),
                        "patient_name": patient_name,
                        "reminder_type": reminder.reminder_type,
                        "title": title,
                        "message": body,
                        "scheduled_at": apt.scheduled_at.isoformat() if apt.scheduled_at else None,
                    },
                }
            )
            await send_appointment_fcm(
                db=db,
                target_house_id=target_house_id,
                doctor_id=apt.doctor_id,
                title=title,
                body=body,
                data={
                    "type": "APPOINTMENT_REMINDER",
                    "appointment_id": str(apt.id),
                    "patient_id": str(apt.patient_id),
                },
            )
        except Exception as dispatch_err:
            logger.warning("[NOTIFICATION DISPATCH] Lỗi gửi WS/FCM reminder %s: %s", reminder.id, dispatch_err)

        # Phát giọng nói tiếng Việt qua loa camera nếu được bật
        if getattr(apt, "enable_speaker_reminder", True):
            # Bắt lỗi tìm camera hoặc phát giọng nói nhắc lịch qua loa để vẫn đánh dấu nhắc nhở đã gửi và lưu DB.
            try:
                camera_dev = await find_camera_for_patient(db, apt.patient_id, target_house_id)
                if camera_dev:
                    voice_text = build_appointment_reminder_text(
                        patient_name=patient_name,
                        doctor_name=doctor_name,
                        scheduled_str=scheduled_str,
                        location=apt.location,
                        reminder_type=reminder.reminder_type,
                    )
                    await speak_to_camera(camera_dev, voice_text, force=False)
            except Exception as spk_err:
                logger.warning("[NOTIFICATION DISPATCH] Lỗi phát loa reminder %s: %s", reminder.id, spk_err)

        # Đánh dấu đã gửi
        reminder.status = ReminderStatusEnum.SENT.value
        reminder.sent_at = datetime.now(timezone.utc)
        await db.commit()


appointment_scheduler_service = AppointmentSchedulerService(poll_interval_seconds=60)
