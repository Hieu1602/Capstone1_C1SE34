# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: context_builder.py (services/chatbot)
- Vai trò: Thu thập ngữ cảnh y tế thời gian thực của người cao tuổi từ TimescaleDB/PostgreSQL và định dạng thành đoạn văn bản sạch cho chatbot/LLM.
- Ai gọi / Nơi sử dụng: ChatbotRAGService (`rag_service.py`) gọi trước khi dựng prompt hoặc sinh câu trả lời Pure RAG.
- Luồng dữ liệu: Nhận `db` & `user_id` -> truy vấn sinh hiệu mới nhất, 5 sự cố gần nhất, hồ sơ bệnh nhân, bác sĩ và lịch khám (có cache 60s) -> cung cấp các hàm format văn bản song ngữ Việt/Anh (`Zero Fake Data`).
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.crud_incident import crud_incident
from app.crud.crud_vital import crud_vital
from app.models.appointment import Appointment
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.user import User
from app.services.notification.appointment_notify import format_vn_dt

logger = logging.getLogger(__name__)

# Bộ nhớ đệm thông tin lâm sàng tĩnh theo từng user (TTL 60s)
_STATIC_CARE_CACHE: Dict[str, Dict[str, Any]] = {}


class ChatbotContextBuilder:
    """Lớp truy vấn và đóng gói ngữ cảnh lâm sàng thực tế của người cao tuổi từ cơ sở dữ liệu."""

    async def get_realtime_context(
        self, db: Optional[AsyncSession] = None, user_id: Optional[UUID] = None
    ) -> Dict[str, Any]:
        """Truy vấn sinh hiệu thực tế, 5 sự cố gần nhất, hồ sơ bệnh nhân, bác sĩ và lịch khám sắp tới.

        Tham số:
            db: Phiên kết nối AsyncSession tới PostgreSQL/TimescaleDB.
            user_id: UUID người dùng đang hỏi chatbot (tùy chọn).
        Trả về:
            Dict chứa `vitals`, `incidents`, `patient`/`patients`, `doctor` và `appointment`.
        """
        context: Dict[str, Any] = {
            "vitals": None,
            "incidents": [],
            "patient": {},
            "doctor": None,
            "appointment": None,
        }
        if not db:
            return context

        effective_user_id = user_id
        if not effective_user_id:
            # Bắt lỗi truy vấn lấy user_id mặc định đầu tiên từ DB để chatbot vẫn dựng ngữ cảnh tiếp tục.
            try:
                res = await db.execute(select(User.id).limit(1))
                effective_user_id = res.scalar_one_or_none()
            except Exception as e:
                logger.warning("Không thể lấy user_id mặc định từ DB: %s", e)

        # 1. Sinh hiệu thực tế từ TimescaleDB
        if effective_user_id:
            # Bọc truy vấn sinh hiệu từ TimescaleDB để gán None an toàn khi DB lỗi, không làm sập chatbot.
            try:
                v_data = await crud_vital.get_current_for_user(db, user_id=effective_user_id)
                # Chỉ coi là có dữ liệu khi có giá trị đo thực tế hoặc thiết bị báo có kết nối
                if v_data and (v_data.get("heart_rate") is not None or v_data.get("bracelet_connected") is True):
                    # Kiểm tra độ tươi của dữ liệu sinh hiệu (chống dữ liệu cũ từ nhiều giờ/ngày trước)
                    ts = v_data.get("timestamp") or 0
                    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
                    age_minutes = (now_ms - ts) / (60 * 1000)
                    if age_minutes > 30:
                        v_data["is_stale"] = True
                        v_data["fall_detected"] = False  # Sự cố té ngã cũ không phải là biến cố đang diễn ra
                        v_data["stale_time_str"] = format_vn_dt(datetime.fromtimestamp(ts / 1000, tz=timezone.utc))
                    context["vitals"] = v_data
                else:
                    context["vitals"] = None
            except Exception as e:
                logger.warning("Lỗi truy vấn sinh hiệu thực tế từ DB: %s", e)
                context["vitals"] = None

        # 2. Cảnh báo sự cố gần nhất (lấy 5 sự cố gần nhất để tra cứu lịch sử vượt ngưỡng)
        try:
            recent_incidents = await crud_incident.list(db, limit=5, current_user_id=effective_user_id)
            context["incidents"] = [
                {
                    "alert_type": inc.alert_type,
                    "alert_level": inc.alert_level,
                    "message": inc.message,
                    "is_acknowledged": bool(inc.is_acknowledged),
                    "time": format_vn_dt(inc.created_at, "Gần đây") if inc.created_at else "Gần đây",
                }
                for inc in recent_incidents
            ]
        except Exception as e:
            logger.warning("Lỗi truy vấn cảnh báo sự cố từ DB: %s", e)

        cache_key = str(effective_user_id) if effective_user_id else "default"
        now_ts = time.time()
        user_cache = _STATIC_CARE_CACHE.get(cache_key, {})
        cached_ts = user_cache.get("timestamp", 0.0)
        cached_ttl = user_cache.get("ttl", 60.0)

        if (now_ts - cached_ts) < cached_ttl and "patient" in user_cache:
            # Tái sử dụng ngữ cảnh tĩnh từ bộ nhớ đệm
            context["patient"] = user_cache.get("patient", {})
            context["patients"] = user_cache.get("patients", [])
            context["has_house"] = user_cache.get("has_house", False)
            context["has_elderly"] = user_cache.get("has_elderly", False)
            context["doctor"] = user_cache.get("doctor")
            context["appointment"] = user_cache.get("appointment")
        else:
            # 3. Hồ sơ người cao tuổi trong gia đình (Hỗ trợ đa người cao tuổi)
            try:
                target_house_ids = []
                if effective_user_id:
                    hm_res = await db.execute(
                        select(HouseMember.house_id).where(HouseMember.user_id == effective_user_id)
                    )
                    ho_res = await db.execute(
                        select(House.id).where(House.owner_id == effective_user_id)
                    )
                    target_house_ids = list(set(list(hm_res.scalars().all()) + list(ho_res.scalars().all())))

                if target_house_ids:
                    p_stmt = (
                        select(ElderlyProfile)
                        .where(ElderlyProfile.house_id.in_(target_house_ids))
                        .order_by(ElderlyProfile.created_at.asc())
                    )
                    res = await db.execute(p_stmt)
                    profiles = list(res.scalars().all())
                else:
                    profiles = []

                context["has_house"] = bool(target_house_ids)
                context["has_elderly"] = bool(profiles)
                if profiles:
                    context["patients"] = [
                        {
                            "id": str(p.id),
                            "full_name": p.full_name or "Người cao tuổi",
                            "birth_year": p.birth_year,
                            "gender": p.gender or "Chưa rõ",
                            "medical_history": p.medical_history or "Chưa ghi nhận bệnh nền",
                            "emergency_contact": p.emergency_contact_phone or "Chưa cập nhật",
                        }
                        for p in profiles
                    ]
                    context["patient"] = context["patients"][0]
                else:
                    context["patients"] = []
                    context["patient"] = {}
            except Exception as e:
                logger.warning("Lỗi truy vấn hồ sơ người cao tuổi từ DB: %s", e)

            # 4. Bác sĩ phụ trách y tế (Database Context Binding - Healthcare Chatbot pattern)
            try:
                stmt = (
                    select(User)
                    .join(HouseMember, HouseMember.user_id == User.id)
                    .where(HouseMember.role_in_house == "DOCTOR")
                    .limit(1)
                )
                doc_res = await db.execute(stmt)
                doc = doc_res.scalar_one_or_none()
                if not doc:
                    doc = (await db.execute(select(User).where(User.role == "DOCTOR").limit(1))).scalar_one_or_none()
                if doc:
                    context["doctor"] = {
                        "name": doc.full_name or "Bác sĩ phụ trách",
                        "phone": getattr(doc, "phone", None) or "Chưa cập nhật",
                        "specialty": getattr(doc, "specialty", None) or "Bác sĩ gia đình",
                    }
            except Exception as e:
                logger.warning("Lỗi truy vấn bác sĩ phụ trách từ DB: %s", e)

            # 5. Lịch khám / tái khám y tế sắp tới (Appointment Context Binding)
            try:
                elderly_ids = [p.id for p in profiles]
                scope_filters = []
                if elderly_ids:
                    scope_filters.append(Appointment.patient_id.in_(elderly_ids))
                if target_house_ids:
                    scope_filters.append(Appointment.house_id.in_(target_house_ids))

                if scope_filters:
                    appt_stmt = (
                        select(Appointment)
                        .where(
                            Appointment.status == "UPCOMING",
                            Appointment.scheduled_at >= datetime.now(timezone.utc),
                            or_(*scope_filters),
                        )
                        .order_by(Appointment.scheduled_at.asc())
                        .limit(1)
                    )
                    appt_res = await db.execute(appt_stmt)
                    appt = appt_res.scalar_one_or_none()
                    if appt:
                        context["appointment"] = {
                            "scheduled_at": format_vn_dt(appt.scheduled_at) if appt.scheduled_at else None,
                            "location": appt.location or "Tại nhà",
                            "visit_type": appt.visit_type or "Khám sức khỏe",
                            "clinical_notes": appt.clinical_notes or "",
                        }
            except Exception as e:
                logger.warning("Lỗi truy vấn lịch khám từ DB: %s", e)

            # Lưu vào cache theo user 60s
            _STATIC_CARE_CACHE[cache_key] = {
                "patient": context["patient"],
                "patients": context.get("patients", []),
                "has_house": context.get("has_house", False),
                "has_elderly": context.get("has_elderly", False),
                "doctor": context["doctor"],
                "appointment": context["appointment"],
                "timestamp": now_ts,
                "ttl": 60.0,
            }

        return context

    def format_vitals_summary(
        self, vitals: Optional[Dict[str, Any]], language: str = "vi"
    ) -> str:
        """Định dạng các chỉ số sinh hiệu thực tế (hoặc trạng thái chưa kết nối) thành văn bản tóm tắt.

        Tham số:
            vitals: Dict sinh hiệu từ DB (hoặc `None` nếu chưa kết nối).
            language: Ngôn ngữ hiển thị (`"vi"` hoặc `"en"`).
        Trả về:
            Chuỗi mô tả nhịp tim, SpO2, thân nhiệt, té ngã và pin vòng đeo tay.
        """
        if not vitals or vitals.get("heart_rate") is None:
            if language == "en":
                return (
                    "📊 **Real-time Vital Signs**: The health monitoring wearable is currently "
                    "disconnected or turned off. No live sensor readings are available at this moment."
                )
            return (
                "📊 **Sinh hiệu thời gian thực**: Thiết bị đo sinh hiệu (vòng đeo tay thông minh) "
                "hiện đang tắt hoặc chưa kết nối. Chưa có số liệu đo trực tiếp tại thời điểm này."
            )

        hr = vitals.get("heart_rate")
        spo2 = vitals.get("spo2")
        temp = vitals.get("skin_temp_max") or vitals.get("body_temp")
        fall = vitals.get("fall_detected")
        battery = vitals.get("bracelet_battery")
        is_stale = vitals.get("is_stale", False)
        stale_time = vitals.get("stale_time_str", "trước đó")

        if language == "en":
            hr_status = "Normal (60–100 BPM)" if (hr is not None and 60 <= hr <= 100) else ("Elevated" if (hr is not None and hr > 100) else "Low")
            spo2_status = "Optimal (≥95%)" if spo2 and spo2 >= 95 else "Low (<95%) - Needs observation"
            temp_status = "Normal" if temp and 36.0 <= temp <= 37.5 else "Abnormal"
            fall_str = "🚨 FALL ALERT DETECTED!" if fall and not is_stale else "Normal (No active fall detected)"
            header = "📊 **Current Monitored Vital Signs**:" if not is_stale else f"📊 **Last Recorded Vitals ({stale_time} - Device not live)**:"

            lines = [
                header,
                f"• Heart rate: **{hr} BPM** ({hr_status})",
                f"• Blood Oxygen SpO₂: **{spo2}%** ({spo2_status})",
                f"• Body Temperature: **{temp}°C** ({temp_status})" if temp else "",
                f"• Fall Detection: **{fall_str}**",
                f"• Wearable Battery: **{battery}%**" if battery is not None else "",
            ]
            return "\n".join([line for line in lines if line])

        hr_status = "Bình thường (60-100 BPM)" if (hr is not None and 60 <= hr <= 100) else ("Nhanh" if (hr is not None and hr > 100) else "Chậm")
        spo2_status = "An toàn (≥95%)" if spo2 and spo2 >= 95 else "Thấp (<95%) - Cần chú ý theo dõi"
        temp_status = "Bình thường (36.0 - 37.5°C)" if temp and 36.0 <= temp <= 37.5 else "Cần theo dõi"
        fall_str = "🚨 CẢNH BÁO: CÓ DẤU HIỆU TÉ NGÃ!" if fall and not is_stale else "Bình thường (Không ghi nhận té ngã thời gian thực)"
        header = "📊 **Số liệu sinh hiệu thực tế đo được từ thiết bị**:" if not is_stale else f"📊 **Chỉ số sinh hiệu đo lần gần nhất (Lúc {stale_time} - Thiết bị hiện không kết nối trực tuyến)**:"

        lines = [
            header,
            f"• Nhịp tim: **{hr} BPM** ({hr_status})",
            f"• Nồng độ oxy SpO₂: **{spo2}%** ({spo2_status})",
            f"• Thân nhiệt: **{temp}°C** ({temp_status})" if temp else "",
            f"• Trạng thái té ngã: **{fall_str}**",
            f"• Pin vòng đeo tay: **{battery}%**" if battery is not None else "",
        ]
        return "\n".join([line for line in lines if line])

    def format_patient_summary(
        self, patient: Dict[str, Any], language: str = "vi"
    ) -> str:
        """Định dạng thông tin hồ sơ hành chính và bệnh sử nền của người cao tuổi.

        Tham số:
            patient: Dict thông tin bệnh nhân (`full_name`, `birth_year`, `gender`, `medical_history`...).
            language: Ngôn ngữ hiển thị (`"vi"` hoặc `"en"`).
        Trả về:
            Chuỗi tóm tắt hồ sơ hoặc thông báo chưa có hồ sơ trong hệ thống.
        """
        if not patient or not patient.get("full_name"):
            if language == "en":
                return "No elderly profile registered in the system."
            return "Hệ thống chưa ghi nhận hồ sơ người cao tuổi trong cơ sở dữ liệu."

        full_name = patient.get("full_name", "Cụ")
        birth_year = patient.get("birth_year")
        current_year = datetime.now().year
        age_str = f" ({current_year - birth_year} tuổi)" if birth_year else ""
        gender = str(patient.get("gender", "")).upper()
        gender_str = "Nam" if gender in ["MALE", "NAM"] else ("Nữ" if gender in ["FEMALE", "NU"] else "Chưa rõ")
        history = patient.get("medical_history") or "Chưa ghi nhận bệnh nền"
        contact = patient.get("emergency_contact") or "Chưa cập nhật"
        contact_display = "Đã lưu trên ứng dụng (kết nối qua nút SOS)" if contact != "Chưa cập nhật" else "Chưa cập nhật"
        contact_display_en = "Registered in app (connect via SOS button)" if contact != "Chưa cập nhật" else "Not updated"

        if language == "en":
            return (
                f"📋 **Elderly Profile**: **{full_name}** | Year of birth: **{birth_year}**{age_str} | "
                f"Gender: **{gender_str}** | Medical history: {history} | Emergency contact: **{contact_display_en}**"
            )

        return (
            f"📋 **Hồ sơ người cao tuổi**: **{full_name}** | Năm sinh: **{birth_year}**{age_str} | "
            f"Giới tính: **{gender_str}** | Tiền sử bệnh lý: {history} | Liên hệ khẩn cấp: **{contact_display}**"
        )

    def format_care_context_summary(
        self, context: Dict[str, Any], language: str = "vi"
    ) -> str:
        """Định dạng thông tin bác sĩ phụ trách và lịch khám sắp tới (ẩn số điện thoại cá nhân).

        Tham số:
            context: Dict ngữ cảnh tổng hợp có khóa `doctor` và `appointment`.
            language: Ngôn ngữ hiển thị (`"vi"` hoặc `"en"`).
        Trả về:
            Chuỗi mô tả bác sĩ phụ trách và lịch hẹn khám gần nhất.
        """
        is_en = language == "en"
        doctor = context.get("doctor")
        appointment = context.get("appointment")
        lines = []

        if doctor:
            doc_name = doctor.get("name", "Bác sĩ phụ trách")
            if is_en:
                lines.append(f"👨‍⚕️ **Assigned Doctor**: Dr. {doc_name} (Connect securely via 'Call Doctor' button in app)")
            else:
                lines.append(f"👨‍⚕️ **Bác sĩ phụ trách y tế**: BS. {doc_name} (Liên hệ an toàn qua nút 'Gọi bác sĩ' trên ứng dụng)")
        else:
            if is_en:
                lines.append("👨‍⚕️ **Assigned Doctor**: No designated doctor assigned yet.")
            else:
                lines.append("👨‍⚕️ **Bác sĩ phụ trách y tế**: Chưa phân công bác sĩ riêng cho hộ gia đình.")

        if appointment and appointment.get("scheduled_at"):
            sched = appointment.get("scheduled_at")
            loc = appointment.get("location", "Tại nhà")
            vtype = appointment.get("visit_type", "Khám định kỳ")
            notes = appointment.get("clinical_notes")
            note_str = f" (Ghi chú: {notes})" if notes else ""
            if is_en:
                lines.append(f"📅 **Upcoming Appointment**: {sched} | Type: {vtype} | Location: {loc}{note_str}")
            else:
                lines.append(f"📅 **Lịch khám sắp tới**: {sched} | Hình thức: {vtype} | Địa điểm: {loc}{note_str}")
        else:
            if is_en:
                lines.append("📅 **Upcoming Appointment**: No upcoming appointments scheduled.")
            else:
                lines.append("📅 **Lịch khám sắp tới**: Hiện không có lịch khám bệnh nào sắp tới.")

        return "\n".join(lines)
