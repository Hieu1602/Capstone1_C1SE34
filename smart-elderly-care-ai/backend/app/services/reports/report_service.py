"""
report_service.py – Dịch vụ tạo báo cáo y tế (PDF / Excel / JSON Summary) từ dữ liệu sinh hiệu và incidents.
"""

from app.services.reports.aggregator import ReportAggregatorMixin
from app.services.reports.excel_builder import ReportExcelMixin
from app.services.reports.pdf_builder import ReportPdfMixin, _setup_pdf_fonts


class ReportService(ReportAggregatorMixin, ReportPdfMixin, ReportExcelMixin):
    """Lớp ReportService ghép từ các mixin tổng hợp, dựng PDF và dựng Excel."""


report_service = ReportService()

__all__ = ["ReportService", "report_service", "_setup_pdf_fonts"]
