"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử đơn vị và bất đồng bộ cho hệ thống nhắc nhở giọng nói tiếng Việt qua loa camera (tạo câu nhắc tự nhiên, phát âm thanh tới camera Tapo, bộ lập lịch nhắc uống thuốc/uống nước/lịch hẹn và API REST điều khiển loa).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử `camera_speaker`, `VoiceReminderSchedulerService` (cùng `_is_quiet_hours`, `_minutes_since`) và `camera.router`; dùng `unittest.TestCase`, `unittest.IsolatedAsyncioTestCase`, `SimpleNamespace`, `AsyncMock`, `patch`/`patch.object` để giả lập tổng hợp TTS, `httpx.AsyncClient`, `AsyncSessionFactory`, Redis trong RAM và `dependency_overrides` trên FastAPI test app.
- Các nhóm test case:
  1. `SmartPhrasingTests`: Chia đoạn TTS, gộp câu nhắc nhiều thuốc, câu nhắc lại, nhắc uống nước/lịch hẹn và kiểm tra giờ yên tĩnh.
  2. `CameraSpeakerPlaybackTests`: Bỏ qua phát loa khi tắt đàm thoại hai chiều hoặc bật chế độ ngủ riêng tư, và gọi API Tapo thành công.
  3. `VoiceReminderSchedulerTests`: Bộ lập lịch bỏ qua giờ yên tĩnh, gom thuốc & nhắc lại sau 15 phút, bỏ qua liều đã uống và đọc nhắc nhở thủ công từ Redis.
  4. `SpeakEndpointTests`: Kiểm tra phân quyền `can_manage_devices` cho endpoint phát giọng nói và đọc/ghi âm lượng loa camera.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.rest.endpoints.camera import camera
from app.services import camera_speaker
from app.services.scheduler.voice_reminder_scheduler import (
    VoiceReminderSchedulerService,
    _is_quiet_hours,
    _minutes_since,
)


class SmartPhrasingTests(unittest.TestCase):
    """Nhóm test kiểm tra logic cắt đoạn TTS, ghép câu nhắc giọng nói tiếng Việt tự nhiên và tính khung giờ yên tĩnh."""

    def test_split_tts_chunks_respects_max_len(self):
        """Kiểm thử hàm `_split_tts_chunks` chia văn bản dài thành nhiều đoạn và không đoạn nào vượt quá `max_len`."""
        # Tạo chuỗi văn bản lặp 10 lần để vượt xa ngưỡng 120 ký tự.
        long_text = "Chào buổi sáng cụ Nguyễn Văn A. " * 10
        chunks = camera_speaker._split_tts_chunks(long_text, max_len=120)
        # Khẳng định tách được từ 2 đoạn trở lên và mọi đoạn đều có độ dài <= 120.
        self.assertTrue(len(chunks) >= 2)
        self.assertTrue(all(len(c) <= 120 for c in chunks))

    def test_build_medication_reminder_groups_meds_naturally(self):
        """Kiểm thử gộp nhiều loại thuốc cùng giờ vào một câu nhắc buổi sáng với xưng hô phù hợp giới tính."""
        # Truyền 2 thuốc uống lúc 08:00 cho cụ ông Nguyễn Văn An (lần đầu, is_repeat=False).
        text = camera_speaker.build_medication_reminder_text(
            medications=[
                {"name": "Amlodipine 5mg", "dose": "1 viên", "instructions": "Sau khi ăn"},
                {"name": "Metformin 500mg", "dose": "1 viên", "instructions": ""},
            ],
            time_hhmm="08:00",
            patient_name="Nguyễn Văn An",
            gender="MALE",
            is_repeat=False,
            hour=8,
        )
        # Khẳng định câu nhắc có lời chào buổi sáng, xưng hô cụ ông, giờ và đầy đủ 2 thuốc kèm liều lượng.
        self.assertIn("Chào buổi sáng cụ ông Nguyễn Văn An", text)
        self.assertIn("8 giờ", text)
        self.assertIn("Amlodipine 5mg, liều 1 viên, sau khi ăn", text)
        self.assertIn("Metformin 500mg, liều 1 viên", text)

    def test_build_medication_repeat_message(self):
        """Kiểm thử tạo câu nhắc lại nhẹ nhàng lần hai (`is_repeat=True`) cho cụ bà."""
        # Tạo câu nhắc lại cho cụ bà Trần Thị Bình vào 12:30.
        text = camera_speaker.build_medication_reminder_text(
            medications=[{"name": "Panadol", "dose": "1 viên", "instructions": ""}],
            time_hhmm="12:30",
            patient_name="Trần Thị Bình",
            gender="FEMALE",
            is_repeat=True,
        )
        # Khẳng định văn bản dùng mẫu "Nhắc lại nhẹ cho cụ bà..." và đọc đúng "12 giờ 30 phút".
        self.assertIn("Nhắc lại nhẹ cho cụ bà Trần Thị Bình", text)
        self.assertIn("12 giờ 30 phút", text)

    def test_build_hydration_and_appointment_messages(self):
        """Kiểm thử tạo câu nhắc uống nước và câu nhắc lịch hẹn khám bệnh trước 2 giờ."""
        # Tạo câu nhắc uống nước 250ml nước ấm lúc 10:30 cho cụ bà Lan.
        hyd = camera_speaker.build_hydration_reminder_text(
            "10:30", amount="250ml", note="nước ấm", patient_name="Lan", gender="FEMALE"
        )
        self.assertIn("10 giờ 30 phút", hyd)
        self.assertIn("cụ bà Lan", hyd)
        self.assertIn("250ml", hyd)

        # Tạo câu nhắc lịch hẹn khám trước 2 giờ (BEFORE_2H) cho cụ ông Minh với Bác sĩ Hùng.
        apt = camera_speaker.build_appointment_reminder_text(
            patient_name="Minh",
            doctor_name="Bác sĩ Hùng",
            scheduled_str="09:00 ngày 26/11/2026",
            location="Phòng khám 1",
            reminder_type="BEFORE_2H",
            gender="MALE",
        )
        self.assertIn("2 giờ nữa", apt)
        self.assertIn("cụ ông Minh", apt)
        self.assertIn("Bác sĩ Hùng", apt)

    def test_quiet_hours_and_minutes_since(self):
        """Kiểm thử nhận diện khung giờ yên tĩnh (22:00 - 05:59) và tính số phút chênh lệch kể từ giờ hẹn."""
        vn_tz = timezone(timedelta(hours=7))
        # Khẳng định 22:30 và 05:59 là giờ yên tĩnh (True), còn đúng 06:00 hết yên tĩnh (False); 08:16 cách 08:00 đúng 16 phút.
        self.assertTrue(_is_quiet_hours(datetime(2026, 11, 25, 22, 30, tzinfo=vn_tz)))
        self.assertTrue(_is_quiet_hours(datetime(2026, 11, 25, 5, 59, tzinfo=vn_tz)))
        self.assertFalse(_is_quiet_hours(datetime(2026, 11, 25, 6, 0, tzinfo=vn_tz)))
        self.assertEqual(_minutes_since(datetime(2026, 11, 25, 8, 16, tzinfo=vn_tz), "08:00"), 16)


class CameraSpeakerPlaybackTests(unittest.IsolatedAsyncioTestCase):
    """Nhóm test bất đồng bộ kiểm tra hàm `camera_speaker.speak_to_camera` khi bị chặn bởi cấu hình camera hoặc phát thành công qua Tapo."""

    async def test_speak_to_camera_skips_when_two_way_audio_disabled(self):
        """Kiểm thử bỏ qua phát âm thanh (`skipped=True`) khi camera không bật đàm thoại hai chiều."""
        # Tạo camera giả lập với has_two_way_audio=False.
        dev = SimpleNamespace(
            id=uuid4(),
            config=SimpleNamespace(has_two_way_audio=False, is_sleep=False, stream_url=None, extra_settings=None),
        )
        res = await camera_speaker.speak_to_camera(dev, "Xin chào")
        # Khẳng định kết quả trả về cờ skipped=True.
        self.assertTrue(res["skipped"])

    async def test_speak_to_camera_skips_when_privacy_sleep(self):
        """Kiểm thử bỏ qua phát âm thanh (`skipped=True`) khi camera đang ở chế độ ngủ riêng tư (`is_sleep=True`) và `force=False`."""
        # Tạo camera giả lập có đàm thoại hai chiều nhưng đang bật chế độ ngủ riêng tư.
        dev = SimpleNamespace(
            id=uuid4(),
            config=SimpleNamespace(has_two_way_audio=True, is_sleep=True, stream_url=None, extra_settings=None),
        )
        res = await camera_speaker.speak_to_camera(dev, "Xin chào", force=False)
        # Khẳng định hệ thống tôn trọng chế độ riêng tư và bỏ qua phát loa.
        self.assertTrue(res["skipped"])

    async def test_speak_to_camera_posts_audio_to_tapo_camera(self):
        """Kiểm thử tổng hợp TTS tiếng Việt và gửi HTTP POST phát âm thanh tới luồng Tapo của camera hợp lệ."""
        # Tạo camera Tapo giả lập có RTSP stream_url và mật khẩu cloud trong extra_settings.
        dev = SimpleNamespace(
            id=uuid4(),
            config=SimpleNamespace(
                has_two_way_audio=True,
                is_sleep=False,
                stream_url="rtsp://admin:secret@192.168.1.4:554/stream1",
                extra_settings={"cloud_password": "cloud-pass"},
            ),
        )
        # Giả lập httpx.AsyncClient cho bước kiểm tra trạng thái stream (GET) và gửi phát âm thanh (POST).
        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.get.return_value = SimpleNamespace(status_code=200, json=lambda: {"result": {"enabled": "off"}})
        mock_client.post.return_value = SimpleNamespace(
            status_code=200,
            raise_for_status=lambda: None,
            json=lambda: {"ok": True, "dst": f"tapo_{dev.id.hex}"},
        )

        # Mock hàm tổng hợp TTS trả về bytes MP3 giả và thay httpx.AsyncClient bằng mock_client.
        with patch.object(camera_speaker, "synthesize_vietnamese_tts", new=AsyncMock(return_value=b"FAKE_MP3")), \
             patch("app.services.camera_speaker.httpx.AsyncClient", return_value=mock_client):
            res = await camera_speaker.speak_to_camera(dev, "Đã đến giờ uống thuốc")

        # Khẳng định phát thành công, đúng đích tapo_{hex}, gọi POST 1 lần và payload có tapo_src bắt đầu bằng tapo://admin:.
        self.assertTrue(res["ok"])
        self.assertEqual(res["dst"], f"tapo_{dev.id.hex}")
        mock_client.post.assert_awaited_once()
        call_kwargs = mock_client.post.call_args.kwargs
        self.assertEqual(call_kwargs["json"]["dst"], f"tapo_{dev.id.hex}")
        self.assertTrue(call_kwargs["json"]["tapo_src"].startswith("tapo://admin:"))


class VoiceReminderSchedulerTests(unittest.IsolatedAsyncioTestCase):
    """Nhóm test kiểm thử dịch vụ lập lịch phát nhắc nhở giọng nói `VoiceReminderSchedulerService`."""

    async def test_scheduler_skips_quiet_hours(self):
        """Kiểm thử bộ lập lịch bỏ qua hoàn toàn việc phát nhắc nhở (trả về 0) khi rơi vào giờ yên tĩnh (23:00)."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        # Gọi process_due_voice_reminders tại thời điểm 23:00 giờ VN và khẳng định số câu phát bằng 0.
        count = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 23, 0, tzinfo=vn_tz))
        self.assertEqual(count, 0)

    async def test_scheduler_speaks_grouped_meds_and_repeats_after_15m(self):
        """Kiểm thử bộ lập lịch gộp 2 thuốc cùng giờ vào 1 câu phát lúc 08:01, chống lặp lúc 08:02 và nhắc lại nhẹ sau 15 phút (08:16)."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        # Tạo 2 đơn thuốc cùng lịch 08:00 của một bệnh nhân và thiết bị camera phòng có loa 2 chiều.
        rx1 = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc A",
            dosage="1 viên",
            instructions="Sau ăn",
            schedule_times=["08:00"],
            enable_speaker_reminder=True,
        )
        rx2 = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc B",
            dosage="2 viên",
            instructions="",
            schedule_times=["08:00"],
            enable_speaker_reminder=True,
        )
        profile = SimpleNamespace(id=patient_id, full_name="Nguyễn Văn A", gender="MALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))

        # Kho Redis giả lập trong bộ nhớ để ghi nhận trạng thái đã phát nhắc lần 1 / lần 2.
        redis_store: dict[str, str] = {}
        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=lambda k, v, ex=None: redis_store.__setitem__(k, v)),
            keys=AsyncMock(return_value=[]),
        )

        # Phiên DB giả lập trả về đơn thuốc, hồ sơ người cao tuổi hoặc danh sách rỗng tùy theo câu SQL.
        def _fake_execute(stmt):
            """Giả lập kết quả truy vấn SQLAlchemy dựa vào tên bảng xuất hiện trong câu lệnh SQL."""
            sql = str(stmt).lower()
            if "from prescriptions" in sql:
                items = [rx1, rx2]
            elif "from elderly_profiles" in sql:
                items = [profile]
            else:
                items = []
            return SimpleNamespace(
                scalars=lambda _items=items: SimpleNamespace(all=lambda _i=_items: _i),
                scalar_one_or_none=lambda: None,
            )

        fake_db = AsyncMock()
        fake_db.execute.side_effect = _fake_execute
        session_cm = AsyncMock()
        session_cm.__aenter__.return_value = fake_db

        spoken_texts: list[str] = []

        async def fake_speak(_dev, text, force=False):
            """Giả lập hàm phát giọng nói để thu thập nội dung câu nhắc được kích hoạt bởi bộ lập lịch."""
            spoken_texts.append(text)
            return {"ok": True}

        # Thay thế session factory, Redis, tìm camera và hàm phát loa bằng bản giả lập.
        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", return_value=session_cm), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", side_effect=fake_speak):
            # 08:01 -> phát lần đầu (gom cả Thuốc A và Thuốc B vào cùng 1 câu thoại).
            c1 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 8, 1, tzinfo=vn_tz))
            self.assertEqual(c1, 1)
            self.assertEqual(len(spoken_texts), 1)
            self.assertIn("Thuốc A", spoken_texts[0])
            self.assertIn("Thuốc B", spoken_texts[0])

            # 08:02 -> không phát lặp lại trong cùng cửa sổ thời gian.
            c2 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 8, 2, tzinfo=vn_tz))
            self.assertEqual(c2, 0)

            # 08:16 -> sau 15 phút bệnh nhân vẫn chưa đánh dấu uống nên nhắc lại nhẹ 1 lần.
            c3 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 8, 16, tzinfo=vn_tz))
            self.assertEqual(c3, 1)
            self.assertIn("Nhắc lại nhẹ", spoken_texts[1])

    async def test_scheduler_speaks_15_minutes_before_dose(self):
        """Kiểm thử bộ lập lịch phát loa nhắc chuẩn bị thuốc trước 15 phút và không lặp lại trong cùng cửa sổ."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        rx = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc A",
            dosage="1 viên",
            instructions="",
            schedule_times=["08:00"],
        )
        profile = SimpleNamespace(id=patient_id, full_name="Ông An", gender="MALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))
        redis_store: dict[str, str] = {}
        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=lambda k, v, ex=None: redis_store.__setitem__(k, v)),
            keys=AsyncMock(return_value=[]),
        )
        def _fake_execute(stmt):
            sql = str(stmt).lower()
            if "from prescriptions" in sql:
                items = [rx]
            elif "from elderly_profiles" in sql:
                items = [profile]
            else:
                items = []
            return SimpleNamespace(
                scalars=lambda _items=items: SimpleNamespace(all=lambda _i=_items: _i),
                scalar_one_or_none=lambda: None,
            )

        fake_db = AsyncMock()
        fake_db.execute.side_effect = _fake_execute
        session_cm = AsyncMock()
        session_cm.__aenter__.return_value = fake_db
        spoken_texts: list[str] = []

        async def fake_speak(_dev, text, force=False):
            spoken_texts.append(text)
            return {"ok": True}

        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", return_value=session_cm), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", side_effect=fake_speak):
            c1 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 7, 45, tzinfo=vn_tz))
            c2 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 7, 46, tzinfo=vn_tz))
            self.assertEqual(c1, 1)
            self.assertEqual(c2, 0)
            self.assertEqual(len(spoken_texts), 1)
            self.assertIn("15 phút", spoken_texts[0])
            self.assertIn("Thuốc A", spoken_texts[0])

    async def test_scheduler_skips_already_taken_dose(self):
        """Kiểm thử bộ lập lịch không phát loa khi liều thuốc tương ứng đã được đánh dấu `taken=True` trong Redis."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        rx = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc A",
            dosage="1 viên",
            instructions="",
            schedule_times=["08:00"],
        )
        profile = SimpleNamespace(id=patient_id, full_name="Bà Lan", gender="FEMALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))

        # Đặt sẵn trạng thái liều thuốc đã uống (taken=True) vào key Redis hôm nay.
        dose_id = f"rx-med-{rx.id}-0800"
        redis_store = {
            f"reminders:{patient_id}:2026-11-25": json.dumps({
                "medications": [{"id": dose_id, "taken": True}],
                "hydrations": [],
            })
        }
        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=lambda k, v, ex=None: redis_store.__setitem__(k, v)),
            keys=AsyncMock(return_value=[]),
        )
        fake_db = AsyncMock()
        fake_db.execute.side_effect = [
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [rx])),
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [profile])),
        ]
        session_cm = AsyncMock()
        session_cm.__aenter__.return_value = fake_db

        # Khẳng định đến 08:00 không có câu nào được phát (count=0) và speak_to_camera không bị gọi.
        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", return_value=session_cm), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk:
            count = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 8, 0, tzinfo=vn_tz))
            self.assertEqual(count, 0)
            spk.assert_not_awaited()

    async def test_scheduler_speaks_redis_only_manual_and_hydration(self):
        """Kiểm thử bộ lập lịch phát các nhắc nhở thủ công và nhắc uống nước lưu thuần trong Redis khi DB không có đơn thuốc."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))
        # Chuẩn bị Redis chứa 1 nhắc nhở thuốc thủ công (rem-1) và 1 nhắc uống nước (hyd-1) lúc 09:00 đều chưa hoàn thành.
        redis_key = f"reminders:{patient_id}:2026-11-25"
        redis_store = {
            redis_key: json.dumps({
                "medications": [{"id": "rem-1", "name": "Vitamin C", "dose": "1 viên", "time": "09:00", "taken": False}],
                "hydrations": [{"id": "hyd-1", "time": "09:00", "amount": "200ml", "note": "nước ấm", "done": False}],
            })
        }
        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=lambda k, v, ex=None: redis_store.__setitem__(k, v)),
            keys=AsyncMock(return_value=[redis_key]),
        )
        fake_db = AsyncMock()
        fake_db.execute.side_effect = [
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [])),
            SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [])),
        ]
        session_cm = AsyncMock()
        session_cm.__aenter__.return_value = fake_db

        # Khẳng định cả 2 nhắc nhở trong Redis đều được phát tại mốc 09:00 (count=2, await_count=2).
        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", return_value=session_cm), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk:
            count = await svc.process_due_voice_reminders(now_vn=datetime(2026, 11, 25, 9, 0, tzinfo=vn_tz))
            self.assertEqual(count, 2)
            self.assertEqual(spk.await_count, 2)

    async def test_concurrent_workers_only_dispatch_pre15_once_with_atomic_redis(self):
        """Kiểm thử nhiều worker chạy đồng thời qua Redis `SET NX` chỉ gửi thông báo sắp uống thuốc đúng 1 lần."""
        svc1 = VoiceReminderSchedulerService()
        svc2 = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        rx = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc sữa",
            dosage="1 gói",
            instructions="",
            schedule_times=["20:00"],
            enable_speaker_reminder=True,
        )
        profile = SimpleNamespace(id=patient_id, full_name="Nguyễn Hữu Nghĩa", gender="MALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))

        redis_store: dict[str, str] = {}

        async def _atomic_set(key: str, val: str, ex=None, nx: bool = False):
            if nx and key in redis_store:
                return None
            redis_store[key] = val
            return True

        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=_atomic_set),
            keys=AsyncMock(return_value=[]),
        )

        def _fake_execute(stmt):
            sql = str(stmt).lower()
            if "from prescriptions" in sql:
                items = [rx]
            elif "from elderly_profiles" in sql:
                items = [profile]
            else:
                items = []
            return SimpleNamespace(
                scalars=lambda _items=items: SimpleNamespace(all=lambda _i=_items: _i),
                scalar_one_or_none=lambda: None,
            )

        def _make_session_cm():
            db = AsyncMock()
            db.execute.side_effect = _fake_execute
            cm = AsyncMock()
            cm.__aenter__.return_value = db
            return cm

        dispatched_notes: list[str] = []

        async def _slow_dispatch(**kwargs):
            await asyncio.sleep(0.02)
            dispatched_notes.append(kwargs.get("extra_note", ""))
            return True

        now_1945 = datetime(2026, 12, 15, 19, 45, tzinfo=vn_tz)
        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", side_effect=lambda: _make_session_cm()), \
             patch.object(svc1, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch.object(svc2, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk, \
             patch.object(svc1, "_dispatch_mobile_reminder", side_effect=_slow_dispatch), \
             patch.object(svc2, "_dispatch_mobile_reminder", side_effect=_slow_dispatch):
            c1, c2 = await asyncio.gather(
                svc1.process_due_voice_reminders(now_vn=now_1945),
                svc2.process_due_voice_reminders(now_vn=now_1945),
            )

        self.assertEqual(c1 + c2, 1)
        self.assertEqual(spk.await_count, 1)
        self.assertEqual(dispatched_notes, ["TIME:20:00|PRE15"])

    async def test_scheduler_deduplicates_in_memory_when_redis_unavailable(self):
        """Kiểm thử khi Redis không khả dụng (`None`), nhắc nhở trước 15 phút vẫn chỉ gửi 1 lần trong cửa sổ 3 phút."""
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))
        patient_id = uuid4()
        rx = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc sữa",
            dosage="1 gói",
            instructions="",
            schedule_times=["20:00", "20:00 "],
            enable_speaker_reminder=True,
        )
        profile = SimpleNamespace(id=patient_id, full_name="Nguyễn Hữu Nghĩa", gender="MALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))

        def _fake_execute(stmt):
            sql = str(stmt).lower()
            if "from prescriptions" in sql:
                items = [rx]
            elif "from elderly_profiles" in sql:
                items = [profile]
            else:
                items = []
            return SimpleNamespace(
                scalars=lambda _items=items: SimpleNamespace(all=lambda _i=_items: _i),
                scalar_one_or_none=lambda: None,
            )

        def _make_session_cm():
            db = AsyncMock()
            db.execute.side_effect = _fake_execute
            cm = AsyncMock()
            cm.__aenter__.return_value = db
            return cm

        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", side_effect=lambda: _make_session_cm()), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=None)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk, \
             patch.object(svc, "_dispatch_mobile_reminder", new=AsyncMock(return_value=True)) as mob:
            c_1945 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 19, 45, tzinfo=vn_tz))
            c_1946 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 19, 46, tzinfo=vn_tz))
            c_1947 = await svc.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 19, 47, tzinfo=vn_tz))

        self.assertEqual((c_1945, c_1946, c_1947), (1, 0, 0))
        self.assertEqual(spk.await_count, 1)
        self.assertEqual(mob.await_count, 1)

    async def test_dispatch_mobile_reminder_skips_when_db_incident_exists(self):
        """Kiểm thử tầng DB chặn tạo trùng Incident, broadcast WS và gửi FCM nếu bản ghi nhắc nhở trong ngày đã tồn tại."""
        svc = VoiceReminderSchedulerService()
        mock_db = AsyncMock(spec=AsyncSession)
        mock_db.get_bind = MagicMock(return_value=SimpleNamespace(dialect=SimpleNamespace(name="sqlite")))
        mock_db.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: uuid4()))
        mock_db.add = MagicMock()

        with patch("app.services.scheduler.voice_reminder_scheduler.broadcast_alert_ws", new=AsyncMock()) as ws_mock, \
             patch("app.services.scheduler.voice_reminder_scheduler.send_appointment_fcm", new=AsyncMock()) as fcm_mock:
            dispatched = await svc._dispatch_mobile_reminder(
                db=mock_db,
                house_id=uuid4(),
                patient_id=str(uuid4()),
                alert_type="MEDICATION_REMINDER",
                title="⏰ Sắp đến giờ uống thuốc buổi tối (20:00)",
                message="Sắp đến giờ uống thuốc buổi tối (20:00) cho Nguyễn Hữu Nghĩa: thuốc sữa.",
                fallback_device_id=uuid4(),
                extra_note="TIME:20:00|PRE15",
            )

        self.assertFalse(dispatched)
        mock_db.add.assert_not_called()
        ws_mock.assert_not_awaited()
        fcm_mock.assert_not_awaited()

    async def test_check_camera_offline_concurrent_workers_create_single_vietnamese_incident(self):
        """Kiểm thử nhiều worker chạy `check_camera_offline_and_cleanup` đồng thời chỉ tạo 1 sự cố DEVICE_OFFLINE tiếng Việt."""
        from app.services.mqtt.mqtt_handlers import check_camera_offline_and_cleanup

        cam_id = uuid4()
        house_id = str(uuid4())
        redis_locks: dict[str, str] = {}

        async def _atomic_set(key: str, val: str, ex=None, nx: bool = False):
            if nx and key in redis_locks:
                return None
            redis_locks[key] = val
            return True

        fake_redis_client = SimpleNamespace(set=AsyncMock(side_effect=_atomic_set))
        fake_redis_service = SimpleNamespace(
            get_monitored_houses=AsyncMock(return_value=[house_id]),
            get_json_key=AsyncMock(
                return_value={
                    "camera_device_id": str(cam_id),
                    "camera_state": "ON",
                    "status": "unknown_offline",
                    "server_ts": 0.0,
                }
            ),
            _client=AsyncMock(return_value=fake_redis_client),
        )

        def _make_session_cm():
            db = AsyncMock()
            db.get_bind = MagicMock(return_value=SimpleNamespace(dialect=SimpleNamespace(name="sqlite")))
            db.get = AsyncMock(return_value=None)
            db.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
            return AsyncMock(__aenter__=AsyncMock(return_value=db))

        created_payloads: list[dict] = []

        async def _fake_create(_db, data):
            await asyncio.sleep(0.02)
            created_payloads.append(data)
            return SimpleNamespace(
                id=uuid4(),
                device_id=data["device_id"],
                alert_type=data["alert_type"],
                alert_level=data["alert_level"],
                message=data["message"],
                notes=data["notes"],
            )

        with patch("app.core.database.AsyncSessionFactory", side_effect=lambda: _make_session_cm()), \
             patch("app.services.redis.redis_service", fake_redis_service), \
             patch("app.crud.crud_incident.crud_incident.create", side_effect=_fake_create), \
             patch("app.services.mqtt.mqtt_handlers.dispatch_incident_notifications", new=AsyncMock()) as disp:
            await asyncio.gather(
                check_camera_offline_and_cleanup(),
                check_camera_offline_and_cleanup(),
            )

        self.assertEqual(len(created_payloads), 1)
        self.assertEqual(created_payloads[0]["alert_type"], "DEVICE_OFFLINE")
        self.assertIn("Camera AI giám sát", created_payloads[0]["message"])
        self.assertNotIn("Camera AI / Micro", created_payloads[0]["message"])
        self.assertEqual(disp.await_count, 1)

    async def test_medication_3stage_ack_workflow_pre15_ontime_repeat(self):
        """Kiểm thử luồng 3 mốc nhắc thuốc: PRE15 ('Đã rõ') vẫn nhắc đúng giờ, xác nhận đúng giờ ('Đã Uống Thuốc') sẽ bỏ nhắc lại sau 15 phút."""
        from app.crud.crud_incident import crud_incident
        from app.services.scheduler.voice_reminder_scheduler import mark_medication_slot_taken_from_incident

        patient_id = uuid4()
        rx = SimpleNamespace(
            id=uuid4(),
            patient_id=patient_id,
            medication_name="Thuốc huyết áp",
            dosage="1 viên",
            instructions="",
            schedule_times=["20:00"],
            enable_speaker_reminder=True,
        )
        profile = SimpleNamespace(id=patient_id, full_name="Cụ Nghĩa", gender="MALE", house_id=uuid4())
        cam = SimpleNamespace(id=uuid4(), config=SimpleNamespace(has_two_way_audio=True, is_sleep=False))

        # 1. crud_incident.acknowledge phải giữ nguyên metadata PATIENT, TIME, PRE15/REPEAT
        inc_pre15 = SimpleNamespace(
            id=uuid4(),
            alert_type="MEDICATION_REMINDER",
            notes=f"PATIENT:{patient_id}|TIME:20:00|PRE15",
            message="Sắp đến giờ uống thuốc buổi tối (20:00) cho Cụ Nghĩa: Thuốc huyết áp.",
            is_acknowledged=False,
            acknowledged_at=None,
            acknowledged_by=None,
        )
        mock_ack_db = AsyncMock()
        with patch.object(crud_incident, "get", new=AsyncMock(return_value=inc_pre15)):
            updated_pre = await crud_incident.acknowledge(mock_ack_db, inc_pre15.id, notes="Đã rõ", acknowledged_by=uuid4())
        self.assertIn(f"PATIENT:{patient_id}", updated_pre.notes)
        self.assertIn("TIME:20:00", updated_pre.notes)
        self.assertIn("PRE15", updated_pre.notes)

        # 2. Xác nhận PRE15 không được đánh dấu đã uống thuốc trong Redis
        redis_store: dict[str, str] = {}
        fake_redis = SimpleNamespace(
            get=AsyncMock(side_effect=lambda k: redis_store.get(k)),
            set=AsyncMock(side_effect=lambda k, v, ex=None, nx=False: redis_store.__setitem__(k, v) or True),
            keys=AsyncMock(return_value=[]),
        )
        mock_rx_db = AsyncMock()
        mock_rx_db.execute.return_value = SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [rx]))
        with patch("app.services.scheduler.voice_reminder_scheduler.get_redis", new=AsyncMock(return_value=fake_redis)):
            changed_pre = await mark_medication_slot_taken_from_incident(mock_rx_db, inc_pre15)
        self.assertFalse(changed_pre)
        self.assertEqual(redis_store, {})

        # 3. Dù PRE15 đã xác nhận "Đã rõ", tới 20:00 vẫn phát nhắc đúng giờ và bỏ nhắc lại sau 15 phút khi đã xác nhận đúng giờ
        svc = VoiceReminderSchedulerService()
        vn_tz = timezone(timedelta(hours=7))

        def _fake_execute(stmt):
            sql = str(stmt).lower()
            if "from prescriptions" in sql:
                items = [rx]
            elif "from elderly_profiles" in sql:
                items = [profile]
            else:
                items = []
            return SimpleNamespace(
                scalars=lambda _items=items: SimpleNamespace(all=lambda _i=_items: _i),
                scalar_one_or_none=lambda: None,
            )

        def _make_cm():
            db = AsyncMock()
            db.execute.side_effect = _fake_execute
            return AsyncMock(__aenter__=AsyncMock(return_value=db))

        with patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", side_effect=lambda: _make_cm()), \
             patch.object(svc, "_get_redis_safe", new=AsyncMock(return_value=fake_redis)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk, \
             patch.object(svc, "_dispatch_mobile_reminder", new=AsyncMock(return_value=True)) as mob:
            c_ontime = await svc.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 20, 0, tzinfo=vn_tz))
            self.assertEqual(c_ontime, 1)
            self.assertEqual(spk.await_count, 1)
            self.assertEqual(mob.await_count, 1)
            self.assertEqual(mob.call_args.kwargs["extra_note"], "TIME:20:00")

            # Người dùng bấm "Đã Uống Thuốc" ở mốc đúng giờ -> đánh dấu taken=True trong Redis
            inc_ontime = SimpleNamespace(
                id=uuid4(),
                alert_type="MEDICATION_REMINDER",
                notes=f"PATIENT:{patient_id}|TIME:20:00",
                message="Đã đến giờ uống thuốc (20:00) cho Cụ Nghĩa: Thuốc huyết áp.",
            )
            with patch("app.services.scheduler.voice_reminder_scheduler.get_redis", new=AsyncMock(return_value=fake_redis)):
                changed_ontime = await mark_medication_slot_taken_from_incident(
                    mock_rx_db, inc_ontime, now_vn=datetime(2026, 12, 15, 20, 2, tzinfo=vn_tz)
                )
            self.assertTrue(changed_ontime)

            # Tới 20:15 (sau 15 phút) -> không phát loa và không gửi thông báo nhắc lại nữa
            c_repeat = await svc.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 20, 15, tzinfo=vn_tz))
            self.assertEqual(c_repeat, 0)
            self.assertEqual(spk.await_count, 1)
            self.assertEqual(mob.await_count, 1)

        # 4. Ngay cả khi kiểm tra bằng bản ghi đã xác nhận trong DB ở mốc 20:15, REPEAT vẫn bị bỏ qua
        svc2 = VoiceReminderSchedulerService()
        with patch.object(svc2, "_is_ontime_med_reminder_acknowledged", new=AsyncMock(return_value=True)), \
             patch("app.services.scheduler.voice_reminder_scheduler.AsyncSessionFactory", side_effect=lambda: _make_cm()), \
             patch.object(svc2, "_get_redis_safe", new=AsyncMock(return_value=None)), \
             patch("app.services.scheduler.voice_reminder_scheduler.find_camera_for_patient", new=AsyncMock(return_value=cam)), \
             patch("app.services.scheduler.voice_reminder_scheduler.speak_to_camera", new=AsyncMock(return_value={"ok": True})) as spk2, \
             patch.object(svc2, "_dispatch_mobile_reminder", new=AsyncMock(return_value=True)) as mob2:
            c_repeat_db = await svc2.process_due_voice_reminders(now_vn=datetime(2026, 12, 15, 20, 15, tzinfo=vn_tz))
            self.assertEqual(c_repeat_db, 0)
            spk2.assert_not_awaited()
            mob2.assert_not_awaited()


class SpeakEndpointTests(unittest.IsolatedAsyncioTestCase):
    """Nhóm test tích hợp FastAPI kiểm tra endpoint API phát giọng nói `/camera/speaker/speak` và đọc/chỉnh âm lượng `/camera/speaker/volume`."""

    async def asyncSetUp(self):
        """Khởi tạo FastAPI test app, ghi đè dependency `camera.viewer` với quyền mặc định và tạo `httpx.AsyncClient` bất đồng bộ."""
        self.app = FastAPI()
        self.app.include_router(camera.router, prefix="/camera")
        self.device = SimpleNamespace(id=uuid4(), device_id="cam-1", name="Phòng khách")
        self.permissions = {"can_view_camera": True, "can_manage_devices": False}
        self.user = SimpleNamespace(id=uuid4(), is_active=True)
        self.app.dependency_overrides[camera.viewer] = lambda: (self.user, (self.device, self.permissions))
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")

    async def asyncTearDown(self):
        """Đóng HTTP client bất đồng bộ sau khi kết thúc mỗi test case."""
        await self.http.aclose()

    async def test_speak_requires_manage_permission(self):
        """Kiểm tra API phát giọng nói trả về 403 khi người dùng thiếu quyền `can_manage_devices`."""
        # Gửi POST khi permissions['can_manage_devices'] đang là False -> khẳng định trả về 403.
        res = await self.http.post("/camera/speaker/speak", json={"text": "Cụ ơi uống thuốc"})
        self.assertEqual(res.status_code, 403)

    async def test_speak_succeeds_with_manage_permission(self):
        """Kiểm tra API phát giọng nói trả về 200 và truyền đúng tham số `volume` khi có đủ quyền quản lý thiết bị."""
        # Bật quyền quản lý thiết bị và mock speak_to_camera.
        self.permissions["can_manage_devices"] = True
        with patch("app.services.camera_speaker.speak_to_camera", new=AsyncMock(return_value={"ok": True, "dst": "tapo_intercom"})) as spk:
            res = await self.http.post("/camera/speaker/speak", json={"text": "Cụ ơi uống thuốc", "volume": 65})
            # Khẳng định trả về 200, ok=True và hàm speak_to_camera nhận volume=65.
            self.assertEqual(res.status_code, 200)
            self.assertTrue(res.json()["ok"])
            self.assertEqual(spk.call_args.kwargs["volume"], 65)

    async def test_speaker_volume_get_and_put(self):
        """Kiểm tra API đọc âm lượng (cho phép người xem) và cập nhật âm lượng loa (chỉ cho phép khi có quyền quản lý thiết bị)."""
        # Gán âm lượng ban đầu = 70 trên cấu hình thiết bị và kiểm tra GET trả về 200 với volume=70.
        self.device.config = SimpleNamespace(extra_settings={"speaker_volume": 70})
        get_res = await self.http.get("/camera/speaker/volume")
        self.assertEqual(get_res.status_code, 200)
        self.assertEqual(get_res.json()["volume"], 70)

        # Thử PUT khi chưa có quyền quản lý thiết bị -> khẳng định bị chặn 403.
        put_denied = await self.http.put("/camera/speaker/volume", json={"volume": 50})
        self.assertEqual(put_denied.status_code, 403)

        # Cấp quyền can_manage_devices=True và PUT lại -> khẳng định trả về 200 và cập nhật extra_settings.
        self.permissions["can_manage_devices"] = True
        put_ok = await self.http.put("/camera/speaker/volume", json={"volume": 50})
        self.assertEqual(put_ok.status_code, 200)
        self.assertEqual(put_ok.json()["volume"], 50)
        self.assertEqual(self.device.config.extra_settings["speaker_volume"], 50)
