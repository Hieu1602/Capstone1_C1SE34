"""
================================================================================
TỔNG QUAN FILE: excel_builder.py (backend/app/services/reports/)
================================================================================
- Vai trò: Mixin tạo file Excel (`.xlsx`) báo cáo sức khỏe gồm 3 trang tính (Sheet):
  1) Dữ liệu sinh hiệu thô theo thời gian (Nhịp tim, SpO2, Thân nhiệt, Té ngã).
  2) Nhật ký các sự cố/cảnh báo đã phát sinh.
  3) Bảng tổng hợp số ca nguy kịch, té ngã và bất thường nhịp tim.
- Ai gọi: `ReportService` (dùng bởi endpoint `/reports/excel` và `/reports/{device_id}/excel`).
================================================================================
"""

import io
import os
import re
import shutil
import subprocess
import tempfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple, Union
from uuid import UUID

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.pdfmetrics import registerFontFamily
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.device import Device, DeviceType
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.vital_sign import VitalSign
from app.schemas.report import HealthReportSummaryOut



class ReportExcelMixin:
    """Mixin dựng báo cáo Excel."""

    if TYPE_CHECKING:
        @classmethod
        def is_critical_incident(cls, inc: Incident) -> bool: ...

        @staticmethod
        def format_critical_event_label(inc: Incident) -> str: ...

        @staticmethod
        def _labels(language: str) -> Dict[str, str]: ...

    @classmethod
    def generate_excel(
        cls,
        device_id: Union[UUID, str],
        vitals: List[VitalSign],
        incidents: List[Incident],
        elderly: Optional[ElderlyProfile] = None,
        language: str = "vi",
        period_days: int = 30,
    ) -> bytes:
        """
        Kết xuất bảng tính Excel 3 sheet từ danh sách sinh hiệu và sự cố.
        - `device_id`: Mã thiết bị hoặc UUID tương ứng.
        - `vitals`: Danh sách bản ghi sinh hiệu `VitalSign` trong kỳ.
        - `incidents`: Danh sách sự cố `Incident` trong kỳ.
        - `elderly`: Hồ sơ người cao tuổi (tùy chọn).
        - `language`: Ngôn ngữ tiêu đề cột (`'vi'` hoặc `'en'`).
        - `period_days`: Số ngày của kỳ báo cáo (mặc định 30).
        - Trả về: Dữ liệu nhị phân `bytes` của file `.xlsx` sẵn sàng gửi qua `StreamingResponse`.
        """
        # Nạp bộ nhãn đa ngôn ngữ (vi/en) và khởi tạo workbook openpyxl mới
        labels = cls._labels(language)
        wb = Workbook()

        # Lọc danh sách sự cố mức nguy kịch (Red Alert) và gom nhãn duy nhất để tóm tắt
        critical_inc_list = [inc for inc in incidents if cls.is_critical_incident(inc)]
        critical_count = len(critical_inc_list)
        critical_labels: List[str] = []
        for inc in critical_inc_list:
            lbl = cls.format_critical_event_label(inc)
            if lbl not in critical_labels:
                critical_labels.append(lbl)

        # Lấy giá trị lớn hơn giữa dữ liệu sinh hiệu và nhật ký sự cố để tránh đếm thiếu số ca té ngã/bất thường
        fall_vital_count = sum(1 for v in vitals if v.fall_detected)
        fall_inc_count = sum(1 for inc in incidents if "FALL" in (inc.alert_type or "").upper())
        total_falls = max(fall_vital_count, fall_inc_count)

        vital_anomalies = sum(
            1 for v in vitals if (v.heart_rate and (v.heart_rate < 50 or v.heart_rate > 110)) or (v.spo2 and v.spo2 < 92)
        )
        incident_anomalies = sum(1 for inc in incidents if "FALL" not in (inc.alert_type or "").upper())
        total_anomalies = max(vital_anomalies, incident_anomalies)

        # Sheet 1: Vital Signs
        ws_vitals = wb.active
        if ws_vitals is None:
            ws_vitals = wb.create_sheet(title=labels["vital_sheet"])
        else:
            ws_vitals.title = labels["vital_sheet"]

        ws_vitals.append([
            labels["id"], labels["time"], labels["device_id"], labels["heart_rate"],
            labels["spo2"], labels["temperature"], labels["people"], labels["fall"],
        ])
        # Định dạng hàng tiêu đề xanh navy chữ trắng cho 8 cột sinh hiệu
        header_fill = PatternFill(start_color="1F4E79", end_color="1F4E79", fill_type="solid")
        header_font = Font(color="FFFFFF", bold=True)
        for col_idx in range(1, 9):
            v_cell = ws_vitals.cell(row=1, column=col_idx)
            v_cell.fill = header_fill
            v_cell.font = header_font

        # Đổ từng bản ghi chuỗi thời gian sinh hiệu vào Sheet 1
        for v in vitals:
            ws_vitals.append([
                str(v.id),
                v.time.strftime("%Y-%m-%d %H:%M:%S") if v.time else "",
                str(v.device_id),
                v.heart_rate,
                v.spo2,
                v.skin_temp_max,
                v.person_count,
                v.fall_detected,
            ])

        # Sheet 2: Incidents
        ws_inc = wb.create_sheet(title=labels["incident_sheet"])
        ws_inc.append([
            labels["id"], labels["device_id"], labels["alert_type"], labels["level"],
            labels["message"], labels["confidence"], labels["video_url"],
            labels["handled"], labels["time"],
        ])
        # Tô đỏ hàng tiêu đề Sheet 2 để nhấn mạnh danh sách cảnh báo/sự cố
        inc_fill = PatternFill(start_color="C00000", end_color="C00000", fill_type="solid")
        for col_idx in range(1, 10):
            inc_cell = ws_inc.cell(row=1, column=col_idx)
            inc_cell.fill = inc_fill
            inc_cell.font = header_font

        # Đổ chi tiết từng sự cố kèm độ tin cậy, link video và trạng thái xác nhận
        for inc in incidents:
            ws_inc.append([
                str(inc.id),
                str(inc.device_id),
                inc.alert_type,
                inc.alert_level,
                inc.message,
                inc.confidence,
                inc.video_clip_url,
                inc.is_acknowledged,
                inc.created_at.strftime("%Y-%m-%d %H:%M:%S") if inc.created_at else "",
            ])

        # Sheet 3: Alert Summary (Tổng hợp cảnh báo & sự kiện trong kỳ)
        ws_sum = wb.create_sheet(title=labels["summary_sheet"])
        ws_sum.append(["Hạng mục thống kê", "Số lần", "Chi tiết sự kiện"])
        for col_idx in range(1, 4):
            s_cell = ws_sum.cell(row=1, column=col_idx)
            s_cell.fill = header_fill
            s_cell.font = header_font

        # Ghi 4 dòng chỉ số tổng hợp và xuất workbook ra bộ đệm nhị phân BytesIO
        ws_sum.append([
            labels["critical_alerts"],
            critical_count,
            ", ".join(critical_labels) if critical_labels else "-",
        ])
        ws_sum.append([labels["fall_events"], total_falls, "-"])
        ws_sum.append([labels["abnormal_hr"], total_anomalies, "-"])
        ws_sum.append([labels["vital_records"], len(vitals), "-"])

        stream = io.BytesIO()
        wb.save(stream)
        stream.seek(0)
        return stream.getvalue()

