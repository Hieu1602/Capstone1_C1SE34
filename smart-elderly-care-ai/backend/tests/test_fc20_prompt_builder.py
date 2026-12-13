"""
TỔNG QUAN FILE: Bộ kiểm thử hộp trắng (White-box Statement Coverage) cho trình xây dựng prompt chatbot (Module FC20 / TC-FC20-11).

- Vai trò: Xác minh `ChatbotRAGService` và `ChatbotContextBuilder` xây dựng prompt gửi lên Gemini LLM đúng cấu trúc,
  chỉ nạp sinh hiệu và hồ sơ của đúng người cao tuổi được hỏi, đồng thời truy vấn theo đúng `user_id` yêu cầu.
- Đối tượng được kiểm thử / Fixture chính:
  + `ChatbotRAGService`: Dịch vụ hỏi đáp RAG kết hợp ngữ cảnh thời gian thực và Gemini LLM client.
  + `ChatbotContextBuilder`: Bộ tổng hợp dữ liệu sinh hiệu, sự cố, hồ sơ bệnh nhân và định dạng văn bản tóm tắt.
  + Mock sử dụng `unittest.mock.patch`, `AsyncMock`, `MagicMock` và biến môi trường giả lập `DATABASE_URL`/`JWT_SECRET_KEY`.
- Các nhóm test case:
  1. `test_tc_FC20_11_prompt_builder_injects_selected_elderly_vitals_only`: Kiểm tra system instruction và block `[HỒ SƠ NGƯỜI CAO TUỔI]` chỉ chứa đúng người được chọn.
  2. `test_tc_FC20_11_context_builder_scopes_queries_to_user_and_handles_missing_vitals`: Kiểm tra truy vấn scoped theo `user_id` và xử lý trường hợp chưa có dữ liệu sinh hiệu.
"""
from __future__ import annotations

import os
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

# Thiết lập biến môi trường tối thiểu trước khi import module ứng dụng để tránh lỗi thiếu cấu hình lúc khởi tạo.
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-FC20-prompt-builder")

from app.services.chatbot.context_builder import ChatbotContextBuilder  # noqa: E402
from app.services.chatbot.rag_service import ChatbotRAGService  # noqa: E402


@pytest.mark.asyncio
async def test_tc_FC20_11_prompt_builder_injects_selected_elderly_vitals_only() -> None:
    """
    TC-FC20-11 (Prompt Builder): Kiểm tra prompt gửi tới Gemini (đã mock) chứa chỉ dẫn hệ thống,
    chỉ số sinh hiệu mới nhất và hồ sơ của đúng người cao tuổi được nhắc tới trong câu hỏi, không lẫn người khác.
    """
    service = ChatbotRAGService()
    captured: dict[str, str] = {}

    async def fake_generate(system_prompt: str, user_prompt: str):
        """Hàm giả lập lời gọi AI Gemini để ghi lại `system_prompt` và `user_prompt` phục vụ kiểm tra nội dung."""
        captured["system_prompt"] = system_prompt
        captured["user_prompt"] = user_prompt
        return ("Nhịp tim hiện tại của Cụ An là 76 BPM, SpO2 98%.", "gemini-mock")

    # Chuẩn bị 2 hồ sơ người cao tuổi cùng nhà để kiểm tra khả năng chọn lọc đúng người theo tên trong câu hỏi.
    selected_patient = {
        "id": str(uuid4()),
        "full_name": "Cụ Nguyễn Văn An",
        "birth_year": 1945,
        "gender": "Nam",
        "medical_history": "Tăng huyết áp",
        "emergency_contact": "0905123456",
    }
    other_patient = {
        "id": str(uuid4()),
        "full_name": "Cụ Trần Thị Bình",
        "birth_year": 1948,
        "gender": "Nữ",
        "medical_history": "Tiểu đường",
        "emergency_contact": "0905999888",
    }
    # Đóng gói payload ngữ cảnh trả về từ get_realtime_context với sinh hiệu hiện tại và danh sách 2 cụ.
    context_payload = {
        "vitals": {
            "heart_rate": 76,
            "spo2": 98,
            "body_temp": 36.7,
            "fall_detected": False,
            "bracelet_connected": True,
            "bracelet_battery": 88,
            "timestamp": 9_999_999_999_999,
        },
        "incidents": [],
        "patient": other_patient,
        "patients": [other_patient, selected_patient],
        "doctor": None,
        "appointment": None,
    }

    # Mock get_realtime_context và generate_response rồi gọi service.ask() hỏi về "Cụ An".
    fake_db = AsyncMock()
    with patch.object(service.context_builder, "get_realtime_context", AsyncMock(return_value=context_payload)), \
         patch.object(service.llm_client, "generate_response", side_effect=fake_generate):
        result = await service.ask(
            db=fake_db,
            user_id=uuid4(),
            question="Nhịp tim và SpO2 của Cụ An hôm nay thế nào?",
            language="vi",
        )

    # Kiểm tra kết quả phản hồi tổng thể thành công và chứa nhịp tim từ LLM giả lập.
    assert result["status"] == "success"
    assert "76 BPM" in result["answer"]

    sys_prompt = captured["system_prompt"]
    user_prompt = captured["user_prompt"]

    # 1) Xác nhận system_prompt chứa quy tắc SmartCare AI và nguyên tắc an toàn y tế BR-5.
    assert "SmartCare AI" in sys_prompt
    assert "NGUYÊN TẮC AN TOÀN Y TẾ & THUỐC (BR-5)" in sys_prompt

    # 2) Xác nhận user_prompt chứa tên Cụ Nguyễn Văn An và đầy đủ chỉ số sinh hiệu (76 BPM, 98%, 36.7°C).
    assert "Cụ Nguyễn Văn An" in user_prompt
    assert "76 BPM" in user_prompt
    assert "98%" in user_prompt
    assert "36.7°C" in user_prompt

    # 3) Tách riêng block [HỒ SƠ NGƯỜI CAO TUỔI] để xác nhận chỉ có Cụ An được đưa vào, không rò rỉ hồ sơ Cụ Bình.
    profile_block = user_prompt.split("[HỒ SƠ NGƯỜI CAO TUỔI]")[1].split("[THÔNG TIN BÁC SĨ")[0]
    assert "Cụ Nguyễn Văn An" in profile_block
    assert "Cụ Trần Thị Bình" not in profile_block


@pytest.mark.asyncio
async def test_tc_FC20_11_context_builder_scopes_queries_to_user_and_handles_missing_vitals() -> None:
    """
    TC-FC20-11 (Context Builder): Kiểm tra `ChatbotContextBuilder` truy vấn đúng `user_id` được yêu cầu
    (không lấy nhầm của user khác) và mô tả trung thực trạng thái chưa kết nối khi thiếu dữ liệu sinh hiệu.
    """
    builder = ChatbotContextBuilder()
    target_user_id = uuid4()
    other_user_id = uuid4()

    # Giả lập kết quả rỗng cho 4 câu truy vấn SQLAlchemy tuần tự trong get_realtime_context.
    mock_db = AsyncMock()
    scalar_none = MagicMock()
    scalar_none.scalar_one_or_none.return_value = None
    scalars_empty = MagicMock()
    scalars_empty.scalars.return_value.all.return_value = []
    mock_db.execute.side_effect = [scalars_empty, scalars_empty, scalar_none, scalar_none]

    # Patch crud_vital và crud_incident để theo dõi tham số user_id truyền xuống và trả về dữ liệu trống.
    with patch("app.services.chatbot.context_builder.crud_vital.get_current_for_user", AsyncMock(return_value=None)) as vital_mock, \
         patch("app.services.chatbot.context_builder.crud_incident.list", AsyncMock(return_value=[])) as inc_mock:
        ctx = await builder.get_realtime_context(db=mock_db, user_id=target_user_id)

    # Xác nhận các hàm CRUD được gọi với đúng target_user_id (không phải other_user_id) và vitals là None.
    vital_mock.assert_awaited_once_with(mock_db, user_id=target_user_id)
    assert inc_mock.await_args.kwargs["current_user_id"] == target_user_id
    assert inc_mock.await_args.kwargs["current_user_id"] != other_user_id
    assert ctx["vitals"] is None

    # Kiểm tra hàm format_vitals_summary hiển thị thông báo "chưa kết nối" thay vì bịa đặt giá trị BPM.
    vitals_text = builder.format_vitals_summary(ctx["vitals"], language="vi")
    assert "chưa kết nối" in vitals_text.lower()
    assert "BPM" not in vitals_text
