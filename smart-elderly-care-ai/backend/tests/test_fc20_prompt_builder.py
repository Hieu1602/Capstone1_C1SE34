"""[WB-Stmt] TC-FC20-11: Verify chatbot prompt builder injects system instructions and selected person vitals."""
from __future__ import annotations

import os
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-FC20-prompt-builder")

from app.services.chatbot.context_builder import ChatbotContextBuilder  # noqa: E402
from app.services.chatbot.rag_service import ChatbotRAGService  # noqa: E402


@pytest.mark.asyncio
async def test_tc_FC20_11_prompt_builder_injects_selected_elderly_vitals_only() -> None:
    """Prompt sent to mocked Gemini contains system instructions, selected profile, and vitals JSON only."""
    service = ChatbotRAGService()
    captured: dict[str, str] = {}

    # Giả lập gọi AI Gemini để lưu lại system prompt và user prompt phục vụ kiểm thử nội dung ngữ cảnh.
    async def fake_generate(system_prompt: str, user_prompt: str):
        captured["system_prompt"] = system_prompt
        captured["user_prompt"] = user_prompt
        return ("Nhịp tim hiện tại của Cụ An là 76 BPM, SpO2 98%.", "gemini-mock")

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

    fake_db = AsyncMock()
    with patch.object(service.context_builder, "get_realtime_context", AsyncMock(return_value=context_payload)), \
         patch.object(service.llm_client, "generate_response", side_effect=fake_generate):
        result = await service.ask(
            db=fake_db,
            user_id=uuid4(),
            question="Nhịp tim và SpO2 của Cụ An hôm nay thế nào?",
            language="vi",
        )

    assert result["status"] == "success"
    assert "76 BPM" in result["answer"]

    sys_prompt = captured["system_prompt"]
    user_prompt = captured["user_prompt"]

    # 1) System instructions injected
    assert "SmartCare AI" in sys_prompt
    assert "NGUYÊN TẮC AN TOÀN Y TẾ & THUỐC (BR-5)" in sys_prompt

    # 2) Selected person's vitals & profile injected cleanly
    assert "Cụ Nguyễn Văn An" in user_prompt
    assert "76 BPM" in user_prompt
    assert "98%" in user_prompt
    assert "36.7°C" in user_prompt

    # 3) Unselected person's profile is NOT injected into the active [HỒ SƠ NGƯỜI CAO TUỔI] block
    profile_block = user_prompt.split("[HỒ SƠ NGƯỜI CAO TUỔI]")[1].split("[THÔNG TIN BÁC SĨ")[0]
    assert "Cụ Nguyễn Văn An" in profile_block
    assert "Cụ Trần Thị Bình" not in profile_block


@pytest.mark.asyncio
async def test_tc_FC20_11_context_builder_scopes_queries_to_user_and_handles_missing_vitals() -> None:
    """Context builder queries only the requested user_id and marks missing vitals honestly."""
    builder = ChatbotContextBuilder()
    target_user_id = uuid4()
    other_user_id = uuid4()

    mock_db = AsyncMock()
    scalar_none = MagicMock()
    scalar_none.scalar_one_or_none.return_value = None
    scalars_empty = MagicMock()
    scalars_empty.scalars.return_value.all.return_value = []
    mock_db.execute.side_effect = [scalars_empty, scalars_empty, scalar_none, scalar_none]

    with patch("app.services.chatbot.context_builder.crud_vital.get_current_for_user", AsyncMock(return_value=None)) as vital_mock, \
         patch("app.services.chatbot.context_builder.crud_incident.list", AsyncMock(return_value=[])) as inc_mock:
        ctx = await builder.get_realtime_context(db=mock_db, user_id=target_user_id)

    vital_mock.assert_awaited_once_with(mock_db, user_id=target_user_id)
    assert inc_mock.await_args.kwargs["current_user_id"] == target_user_id
    assert inc_mock.await_args.kwargs["current_user_id"] != other_user_id
    assert ctx["vitals"] is None

    vitals_text = builder.format_vitals_summary(ctx["vitals"], language="vi")
    assert "chưa kết nối" in vitals_text.lower()
    assert "BPM" not in vitals_text
