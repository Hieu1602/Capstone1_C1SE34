"""
TỔNG QUAN FILE: base.py (edge/src/ai)
- Vai trò: Lớp cơ sở trừu tượng (`BaseAIModel`) quy định giao diện chung (`load_model`, `predict`, `release`, `is_loaded`) cho mọi mô hình AI trên Edge.
- Ai gọi / Nơi sử dụng: Kế thừa bởi các mô hình Vision / Audio trong `edge/src/ai/*`.
- Luồng dữ liệu: Áp dụng Strategy + Template Method pattern để `EdgeApp` nạp/chạy/giải phóng mô hình đồng nhất.
"""

import logging
from abc import ABC, abstractmethod
from typing import Any


class BaseAIModel(ABC):
    """
    Abstract base class cho tất cả AI/ML models của Edge Gateway.

    Các model kế thừa class này phải implement:
    - load_model(): nạp weights từ file
    - predict(): chạy inference trên một input
    - release(): giải phóng GPU/memory resources

    Design pattern: Strategy + Template Method.

    Usage:
        class MyModel(BaseAIModel):
            def load_model(self) -> None: ...
            def predict(self, input: Any) -> Any: ...
            def release(self) -> None: ...
    """

    def __init__(self, config: dict) -> None:
        """Khởi tạo cấu hình cơ sở, cờ trạng thái nạp model và logger theo tên lớp con."""
        self.config = config
        self._model_loaded: bool = False
        self.logger = logging.getLogger(self.__class__.__name__)

    # ------------------------------------------------------------------
    # Abstract Interface
    # ------------------------------------------------------------------

    @abstractmethod
    def load_model(self) -> None:
        """Nạp model weights vào bộ nhớ / GPU."""

    @abstractmethod
    def predict(self, input: Any) -> Any:
        """Chạy inference. Input/output type phụ thuộc vào từng model."""

    @abstractmethod
    def release(self) -> None:
        """Giải phóng model khỏi bộ nhớ."""

    # ------------------------------------------------------------------
    # Optional lifecycle helpers
    # ------------------------------------------------------------------

    def is_loaded(self) -> bool:
        """Kiểm tra model đã được nạp vào bộ nhớ chưa."""
        return self._model_loaded

    def __repr__(self) -> str:
        """Trả về chuỗi mô tả tên lớp mô hình AI và trạng thái đã nạp (`loaded` hoặc `unloaded`)."""
        state = "loaded" if self._model_loaded else "unloaded"
        return f"<{self.__class__.__name__} state={state}>"
