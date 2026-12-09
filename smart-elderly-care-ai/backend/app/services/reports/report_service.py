"""
TỔNG QUAN FILE: report_service.py (services/reports)
- Vai trò: Dịch vụ tổng hợp xuất báo cáo sức khỏe định kỳ (JSON Summary, PDF và Excel `.xlsx`) từ dữ liệu sinh hiệu và sự cố.
- Ai gọi / Nơi sử dụng: Endpoint xuất báo cáo y tế (`reports.py`) phục vụ màn hình `MedicalReportScreen` trên Mobile.
- Luồng dữ liệu: Kết hợp 3 mixin (`ReportAggregatorMixin`, `ReportPdfMixin`, `ReportExcelMixin`) thành singleton `report_service`.
"""

from app.services.reports.aggregator import ReportAggregatorMixin
from app.services.reports.excel_builder import ReportExcelMixin
from app.services.reports.pdf_builder import ReportPdfMixin, _setup_pdf_fonts


class ReportService(ReportAggregatorMixin, ReportPdfMixin, ReportExcelMixin):
    """Lớp dịch vụ tổng hợp báo cáo y tế kế thừa đồng thời khả năng gom số liệu, xuất PDF và xuất Excel."""


report_service = ReportService()

__all__ = ["ReportService", "report_service", "_setup_pdf_fonts"]
