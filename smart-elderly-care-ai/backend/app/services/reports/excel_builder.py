"""excel_builder.py – Xuất bảng tính Excel gồm sinh hiệu, cảnh báo và bảng tổng hợp."""

import io
import os
import re
import shutil
import subprocess
import tempfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union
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
        """Tạo bảng tính Excel chứa toàn bộ raw data sinh hiệu, incidents và bảng tổng hợp cảnh báo nguy kịch."""
        labels = cls._labels(language)
        wb = Workbook()

        critical_inc_list = [inc for inc in incidents if cls.is_critical_incident(inc)]
        critical_count = len(critical_inc_list)
        critical_labels: List[str] = []
        for inc in critical_inc_list:
            lbl = cls.format_critical_event_label(inc)
            if lbl not in critical_labels:
                critical_labels.append(lbl)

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
        header_fill = PatternFill(start_color="1F4E79", end_color="1F4E79", fill_type="solid")
        header_font = Font(color="FFFFFF", bold=True)
        for col_idx in range(1, 9):
            v_cell = ws_vitals.cell(row=1, column=col_idx)
            v_cell.fill = header_fill
            v_cell.font = header_font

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
        inc_fill = PatternFill(start_color="C00000", end_color="C00000", fill_type="solid")
        for col_idx in range(1, 10):
            inc_cell = ws_inc.cell(row=1, column=col_idx)
            inc_cell.fill = inc_fill
            inc_cell.font = header_font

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

