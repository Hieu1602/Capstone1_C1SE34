"""
TỔNG QUAN FILE: crud_vital.py (crud)
- Vai trò: Facade re-export lớp `CRUDVital` và singleton `crud_vital` từ gói `app.crud.vital` để giữ tương thích import.
- Ai gọi / Nơi sử dụng: Endpoints `/vitals`, MQTT subscriber và `ChatbotContextBuilder`.
- Luồng dữ liệu: Không chứa logic riêng; hợp nhất `VitalIngestionMixin` và `VitalQueriesMixin` từ `app.crud.vital`.
"""

from app.crud.vital import CRUDVital, crud_vital

__all__ = ["CRUDVital", "crud_vital"]
