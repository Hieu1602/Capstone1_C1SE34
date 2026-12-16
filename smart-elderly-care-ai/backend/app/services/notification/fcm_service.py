"""
TỔNG QUAN FILE: fcm_service.py (services/notification)
- Vai trò: Dịch vụ gửi thông báo đẩy (Push Notification) qua Firebase Cloud Messaging tới điện thoại người thân và bác sĩ khi có sự cố hoặc nhắc lịch.
- Ai gọi / Nơi sử dụng: `mqtt_handlers.py`, `appointment_notify.py`, `crud/vital/ingestion.py` và các endpoint cảnh báo.
- Luồng dữ liệu: Nạp Firebase Service Account JSON qua `initialize()` -> dịch tiêu đề/nội dung theo `language` -> gửi đa token (`send_alert`) với độ ưu tiên cao cho Android/APNs.
"""

import logging
from typing import List, Optional

from app.core.i18n import normalize_language, translate_text

logger = logging.getLogger(__name__)

HEART_RATE_TYPES = frozenset({
    "HIGH_HEART_RATE", "LOW_HEART_RATE", "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "ARRHYTHMIA_SUSPECT", "ARRHYTHMIA_RECURRENT",
})


class FCMService:
    """
    Gửi push notification qua Firebase Cloud Messaging.

    Usage:
        fcm = FCMService()
        fcm.initialize()
        await fcm.send_alert(tokens, title, body, data)
    """

    def __init__(self):
        """Khởi tạo trạng thái ban đầu chưa nạp SDK cho đối tượng `FCMService`."""
        self._initialized = False
        self._app = None

    def initialize(self, service_account_path: Optional[str] = None) -> None:
        """Tìm tệp chứng thực Firebase service account JSON theo đường dẫn cấu hình và khởi tạo `firebase_admin` SDK."""
        if self._initialized:
            return
        if not service_account_path:
            from app.core.config import settings
            service_account_path = settings.FCM_SERVICE_ACCOUNT_PATH

        from pathlib import Path
        p = Path(service_account_path)
        if not p.is_file():
            candidates = [
                Path("/app") / service_account_path,
                Path(__file__).resolve().parents[3] / service_account_path,
                Path.cwd() / service_account_path,
            ]
            for c in candidates:
                if c.is_file():
                    p = c
                    break

        if not p.is_file():
            logger.warning("[FCM] Credentials file không tồn tại: %s. FCM push disabled.", service_account_path)
            return

        # Khởi tạo Firebase Admin SDK hoặc lấy app sẵn có và chặn crash nếu thiếu thư viện
        try:
            import firebase_admin  # type: ignore
            from firebase_admin import credentials

            if not firebase_admin._apps:
                cred = credentials.Certificate(str(p))
                self._app = firebase_admin.initialize_app(cred)
            else:
                self._app = firebase_admin.get_app()

            self._initialized = True
            logger.info("[FCM] Firebase Admin SDK initialized từ: %s", p)
        except ImportError:
            logger.warning("[FCM] firebase-admin chưa cài. FCM disabled.")
        except Exception as exc:  # noqa: BLE001
            logger.error("[FCM] Initialization failed: %s", exc)

    def send_alert(
        self,
        fcm_tokens: List[str],
        title: str,
        body: str,
        data: Optional[dict] = None,
        priority: str = "high",
        language: str = "vi",
        image_url: Optional[str] = None,
        force_normal_channel: bool = False,
    ) -> dict:
        """Gửi thông báo đẩy đa thiết bị qua Firebase Cloud Messaging kèm dịch ngôn ngữ và ảnh minh họa (nếu có).

        Tham số:
            fcm_tokens: Danh sách token thiết bị nhận thông báo.
            title: Tiêu đề thông báo (tự động dịch theo `language`).
            body: Nội dung chi tiết thông báo.
            data: Payload dữ liệu đính kèm cho app xử lý deep-link.
            priority: Mức ưu tiên (`"high"` để đánh thức/chuông báo khẩn).
            language: Mã ngôn ngữ người nhận (`"vi"` hoặc `"en"`).
            image_url: URL ảnh thumbnail đính kèm vào notification (tùy chọn).
        Trả về:
            Dict chứa `success_count` và `failure_count`.
        """
        language = normalize_language(language)
        title = translate_text(title, language)
        body = translate_text(body, language)

        if not self._initialized:
            self.initialize()

        # Bỏ qua gửi push và trả về toàn bộ thất bại nếu FCM chưa khởi tạo được
        if not self._initialized:
            logger.warning("[FCM] Chưa initialized. Bỏ qua push notification.")
            return {"success_count": 0, "failure_count": len(fcm_tokens)}

        # Dựng thông báo FCM phân kênh khẩn cấp hoặc thường và gửi hàng loạt tới các thiết bị
        try:
            from firebase_admin import messaging  # type: ignore

            valid_image = image_url if (image_url and image_url.startswith(("http://", "https://"))) else None
            notification = messaging.Notification(title=title, body=body, image=valid_image)

            # Phân loại kênh thông báo: Báo động nguy hiểm (emergency_alerts_v6) vs Thông báo thường ting ting (smartcare_normal_v6)
            alert_type = str((data or {}).get("alert_type") or (data or {}).get("type") or "").upper()
            # Nhịp tim vượt ngưỡng nhưng chưa tới mức khẩn cấp thì dùng kênh thường (khớp `isMildHeartRateAlert` trên app)
            alert_level = str((data or {}).get("alert_level") or "").upper()
            is_mild_heart_rate = alert_type in HEART_RATE_TYPES and alert_level not in ("", "CRITICAL")
            is_emergency = (
                not force_normal_channel
                and not is_mild_heart_rate
                and (
                    alert_type in (
                        "FALL_DETECTED",
                        "AI_FALL_DETECTED",
                        "CRITICAL_TRIAD",
                        "CARDIO_COLLAPSE",
                        "HIGH_HEART_RATE",
                        "LOW_HEART_RATE",
                        "SUDDEN_HR_SPIKE",
                        "SUDDEN_HR_DROP",
                        "ARRHYTHMIA_RECURRENT",
                        "ARRHYTHMIA_SUSPECT",
                        "LOW_SPO2",
                        "EXERTION_HYPOXIA",
                        "HIGH_FEVER",
                        "FEVER_TACHYCARDIA",
                        "ACOUSTIC_DISTRESS",
                        "SOS_EMERGENCY",
                        "EMERGENCY_SOS",
                        "OUT_OF_RANGE_NO_PHONE",
                        "EMERGENCY",
                    )
                    or any(k in title for k in ("🚨", "💓", "KHẨN CẤP", "BÁO ĐỘNG", "NGUY CẤP", "TÉ NGÃ"))
                )
                and alert_type not in ("LOW_BATTERY", "DEVICE_BATTERY_DEAD")
            )

            chosen_channel_id = "emergency_alerts_v6" if is_emergency else "smartcare_normal_v6"

            # Android config: Báo động nguy hiểm dùng priority max; Thông báo thường chỉ ting ting trên thanh thông báo
            android_config = messaging.AndroidConfig(
                priority="high",
                notification=messaging.AndroidNotification(
                    title=title,
                    body=body,
                    image=valid_image,
                    sound="default",
                    channel_id=chosen_channel_id,
                    priority="max" if is_emergency else "high",
                    visibility="PUBLIC",
                    default_sound=True,
                    default_vibrate_timings=True,
                    sticky=False,
                ),
            )

            # APNS config cho iOS
            apns_sound = (
                messaging.CriticalSound(name="alert_siren.wav", critical=1, volume=1.0)
                if is_emergency
                else "default"
            )
            apns_config = messaging.APNSConfig(
                headers={"apns-priority": "10"},
                payload=messaging.APNSPayload(
                    aps=messaging.Aps(
                        alert=messaging.ApsAlert(title=title, body=body),
                        sound=apns_sound,
                        badge=1,
                    )
                ),
            )

            # Webpush config cho Trình duyệt Web Desktop & Mobile (Chrome, Edge, Firefox, Safari)
            webpush_link = (data or {}).get("target_url") or (data or {}).get("url") or "/notifications"
            webpush_config = messaging.WebpushConfig(
                headers={"Urgency": "high" if priority == "high" else "normal"},
                notification=messaging.WebpushNotification(
                    title=title,
                    body=body,
                    icon="/icon-192.png",
                    badge="/favicon.ico",
                    vibrate=[200, 100, 200] if priority == "high" else [100],
                    require_interaction=True if priority == "high" else False,
                    # Kèm mức để lần nâng HIGH -> CRITICAL của cùng sự cố hiện thành thông báo mới (khớp DoctorLayout.tsx).
                    tag=":".join(filter(None, [
                        str((data or {}).get("incident_id") or (data or {}).get("id") or "seca-notification"),
                        (data or {}).get("alert_level"),
                    ])),
                ),
                fcm_options=messaging.WebpushFCMOptions(
                    link=str(webpush_link),
                ),
            )

            messages = [
                messaging.Message(
                    notification=notification,
                    android=android_config,
                    apns=apns_config,
                    webpush=webpush_config,
                    data={k: str(v) for k, v in (data or {}).items()},
                    token=token,
                )
                for token in fcm_tokens
                if token
            ]

            if not messages:
                return {"success_count": 0, "failure_count": 0}

            response = messaging.send_each(messages)
            logger.info(
                "[FCM] Sent %d notifications. Success=%d, Failed=%d",
                len(messages),
                response.success_count,
                response.failure_count,
            )
            return {
                "success_count": response.success_count,
                "failure_count": response.failure_count,
            }

        except Exception as exc:  # noqa: BLE001
            logger.error("[FCM] Lỗi gửi notification: %s", exc)
            return {"success_count": 0, "failure_count": len(fcm_tokens)}

    def send_alert_split_by_role(
        self,
        users: list,
        title: str,
        body: str,
        data: Optional[dict] = None,
        priority: str = "high",
        language: str = "vi",
        image_url: Optional[str] = None,
        check_critical_pref: bool = True,
    ) -> dict:
        """Phân tách token theo vai trò: thành viên/chủ nhà nhận kênh báo động, bác sĩ chỉ nhận kênh thông báo thường."""
        family_tokens: list[str] = []
        doctor_tokens: list[str] = []
        for u in users:
            token = getattr(u, "fcm_token", None)
            if not token:
                continue
            if not getattr(u, "notifications_enabled", True):
                continue
            if check_critical_pref and not getattr(u, "critical_alert_enabled", True):
                continue
            role_val = (getattr(u, "role", None) or "").strip().lower()
            if role_val == "doctor":
                doctor_tokens.append(token)
            else:
                family_tokens.append(token)

        family_unique = list(dict.fromkeys(family_tokens))
        doctor_unique = list(dict.fromkeys(doctor_tokens))
        total_success = 0
        total_failure = 0
        if family_unique:
            res_fam = self.send_alert(
                fcm_tokens=family_unique,
                title=title,
                body=body,
                data=data,
                priority=priority,
                language=language,
                image_url=image_url,
                force_normal_channel=False,
            )
            total_success += res_fam.get("success_count", 0)
            total_failure += res_fam.get("failure_count", 0)
        if doctor_unique:
            res_doc = self.send_alert(
                fcm_tokens=doctor_unique,
                title=title,
                body=body,
                data=data,
                priority=priority,
                language=language,
                image_url=image_url,
                force_normal_channel=True,
            )
            total_success += res_doc.get("success_count", 0)
            total_failure += res_doc.get("failure_count", 0)
        return {"success_count": total_success, "failure_count": total_failure}


async def send_fcm_notification(
    fcm_token: str,
    title: str,
    body: str,
    data: Optional[dict] = None,
) -> dict:
    """Hàm tiện ích gửi nhanh một thông báo đẩy FCM tới duy nhất một token thiết bị."""
    fcm = FCMService()
    return fcm.send_alert(fcm_tokens=[fcm_token], title=title, body=body, data=data)
