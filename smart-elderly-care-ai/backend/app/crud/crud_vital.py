"""
crud_vital.py – Facade tương thích ngược; phần cài đặt đã tách sang app.crud.vital.
"""

from app.crud.vital import CRUDVital, crud_vital

__all__ = ["CRUDVital", "crud_vital"]
