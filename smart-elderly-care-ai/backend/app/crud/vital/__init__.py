"""vital package – CRUD / Repository cho VitalSign (TimescaleDB)."""

from app.crud.vital.ingestion import VitalIngestionMixin
from app.crud.vital.queries import VitalQueriesMixin


class CRUDVital(VitalIngestionMixin, VitalQueriesMixin):
    """Lớp CRUD sinh hiệu ghép từ mixin ingestion và queries."""


crud_vital = CRUDVital()

__all__ = ["CRUDVital", "crud_vital"]
