"""Câu chữ cảnh báo phải dễ hiểu nhưng vẫn để app, web bác sĩ và bộ chống lặp đọc lại đúng số đo."""

import re

import pytest

from app.crud.vital.ingestion import _extract_alerted_hr
from app.services.vitals.alert_texts import (
    alert_label,
    alert_title,
    doctor_label,
    finding_only,
    heart_rate_message,
    wearer_label,
)
from app.services.vitals.fall_watch_fusion import DISTRESS_ADVICE, FALL_ADVICE, _readable

# Sao y từ apps/mobile/src/features/alerts/utils/alertConfig.ts
MOBILE_HR_LIMIT = re.compile(r"(?:vượt|dưới|trên|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2,3})\s*(?:bpm|nhịp/phút)", re.I)


@pytest.mark.parametrize("high,critical,limit", [(True, True, 110), (True, False, 90), (False, True, 45), (False, False, 50)])
@pytest.mark.parametrize("prev_hr", [None, 77])
def test_heart_rate_message_keeps_measured_value_and_crossed_limit(high, critical, limit, prev_hr):
    msg = heart_rate_message("Cụ Lan", 118, high=high, critical=critical, limit=limit, prev_hr=prev_hr, seconds=30)
    assert msg.startswith("Cụ Lan: nhịp tim")
    assert _extract_alerted_hr(msg) == 118
    assert int(MOBILE_HR_LIMIT.search(msg).group(1)) == limit


def test_titles_separate_emergency_from_warning_and_hide_internal_codes():
    assert alert_title("HIGH_HEART_RATE", "HIGH") == "⚠️ Nhịp tim cao"
    assert alert_title("HIGH_HEART_RATE", "CRITICAL") == "🚨 Khẩn cấp: Nhịp tim rất cao"
    assert alert_title("LOW_BATTERY", "HIGH") == "🔋 Vòng đeo sắp hết pin"
    assert "NEW_TYPE" not in alert_title("NEW_TYPE", "HIGH")
    assert alert_label(None) == "Có cảnh báo cần kiểm tra"


def test_family_only_alerts_never_reach_doctors():
    from types import SimpleNamespace
    from app.services.vitals.alert_texts import alert_audience, alert_recipients

    family, doctor = SimpleNamespace(role="member"), SimpleNamespace(role="doctor")
    for alert_type in ("ELDERLY_OUT_OF_VIEW", "STRANGER_DETECTED", "HELP_CALL_CHECK", "LOW_BATTERY", "DEVICE_OFFLINE"):
        assert alert_recipients([family, doctor], alert_type) == [family]
    assert alert_recipients([family, doctor], "HIGH_HEART_RATE") == [family, doctor]
    assert alert_audience("FALL_DETECTED", '{"person_role": "elderly"}') == "all"
    assert alert_audience("FALL_DETECTED", '{"person_role": "guest"}') == "family"
    assert "sức khỏe" not in alert_title("ELDERLY_OUT_OF_VIEW", "MEDIUM")


def test_fall_title_names_who_fell_and_never_says_suspected():
    notes = '{"person_role": "%s", "patient_name": "%s"}\nESCALATED_AUTO_CALL|x'
    assert alert_title("FALL_DETECTED", "HIGH", notes % ("elderly", "Cụ An")) == "⚠️ Người cao tuổi té ngã"
    assert alert_title("FALL_DETECTED", "CRITICAL", notes % ("relative", "Người thân: B")) == "🚨 Khẩn cấp: Người thân té ngã"
    assert alert_title("FALL_DETECTED", "CRITICAL", notes % ("guest", "x")) == "🚨 Khẩn cấp: Khách té ngã"
    assert alert_title("FALL_DETECTED", "HIGH") == "⚠️ Phát hiện té ngã"


def test_doctor_label_does_not_repeat_title():
    assert doctor_label("Trần Văn Minh") == "Bác sĩ Trần Văn Minh"
    assert doctor_label("BS. Trần Văn Minh") == "BS. Trần Văn Minh"
    assert doctor_label("Bác sĩ Hùng") == "Bác sĩ Hùng"
    assert doctor_label(None) == "Bác sĩ phụ trách"


def test_camera_sentence_is_readable_and_stable_when_rebuilt():
    raw = '🚨 CẢNH BÁO TÉ NGÃ: Phát hiện Nguyễn Thị Lan té ngã! | Âm thanh xác nhận: Tiếng va đập (Từ khóa: "cứu")'
    once = _readable(raw, "Nằm bất động trên sàn 20 giây", advice=FALL_ADVICE)
    assert once == (
        'Phát hiện Nguyễn Thị Lan té ngã. Âm thanh xác nhận: Tiếng va đập (Từ khóa: "cứu"). '
        "Nằm bất động trên sàn 20 giây. Hãy đến kiểm tra ngay."
    )
    assert _readable(once, advice=FALL_ADVICE) == once
    assert _readable('Cảnh báo âm thanh (Kêu cứu): Tiếng hét — Từ ngữ thu được: "cứu tôi"', advice=DISTRESS_ADVICE) == (
        'Micro nghe thấy: Tiếng hét. Từ ngữ thu được: "cứu tôi". Hãy xem camera hoặc gọi cho cụ ngay.'
    )


def test_wearer_label_and_nested_finding():
    assert wearer_label("Người cao tuổi") == "Người cao tuổi"
    assert wearer_label("Nguyễn Thị Lan", "Band 7") == "Cụ Nguyễn Thị Lan"
    assert wearer_label("Bà Lan") == "Bà Lan"
    assert wearer_label(None, "Band 7") == "Người đeo Band 7"
    assert finding_only("Cụ Lan: thân nhiệt 38.5°C kèm nhịp tim 105 bpm. Hãy cho cụ nghỉ.") == "thân nhiệt 38.5°C kèm nhịp tim 105 bpm"
