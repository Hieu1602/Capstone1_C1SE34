# -*- coding: utf-8 -*-
"""Kiểm thử hồi quy chặn câu hỏi ngoài chuyên môn y tế, lọc BM25 stopword và tra cứu hồ sơ bệnh nhân."""
from __future__ import annotations

import os
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-chatbot-scope-guard")

from app.services.chatbot.document_loader import DocumentLoader  # noqa: E402
from app.services.chatbot.rag_service import ChatbotRAGService  # noqa: E402
from app.services.chatbot.retriever import get_medical_retriever  # noqa: E402


class ChatbotScopeAndRetrieverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.service = ChatbotRAGService()
        self.patient_nghia = {
            "id": str(uuid4()),
            "full_name": "Nguyễn Hữu Nghĩa",
            "birth_year": 1948,
            "gender": "Nam",
            "medical_history": "Tăng huyết áp",
        }
        self.context_payload = {
            "vitals": {
                "heart_rate": 78,
                "spo2": 98,
                "body_temp": 36.6,
                "fall_detected": False,
                "bracelet_connected": True,
                "bracelet_battery": 90,
                "timestamp": 9_999_999_999_999,
            },
            "incidents": [],
            "patient": self.patient_nghia,
            "patients": [self.patient_nghia],
            "doctor": None,
            "appointment": None,
        }

    def test_retriever_ignores_conversational_chatter_stopwords(self) -> None:
        retriever = get_medical_retriever()
        for chatter in (
            "bạn biết tôi ko",
            "bạn là tôi tôi là bạn bạn là ai",
            "anh độ mixi",
        ):
            self.assertEqual(
                retriever.search(chatter, top_k=3, threshold=5.0),
                [],
                f"Chatter should not match medical docs: {chatter}",
            )

    async def test_off_topic_chatter_returns_assistant_scope_message_without_rag_chunks(self) -> None:
        fake_db = AsyncMock()
        off_topic_inputs = [
            "bạn biết tôi ko",
            "bạn là tôi tôi là bạn bạn là ai",
            "anh độ mixi",
            "hôm nay trời đẹp quá",
        ]
        with patch.object(self.service.context_builder, "get_realtime_context", AsyncMock(return_value=self.context_payload)), \
             patch.object(self.service.llm_client, "generate_response", AsyncMock(return_value=None)):
            for q in off_topic_inputs:
                res = await self.service.ask(db=fake_db, user_id=uuid4(), question=q, language="vi")
                self.assertTrue(res.get("is_rejected_turn"), f"Should reject non-medical query: {q}")
                self.assertIn("Trợ lý Y tế AI", res["answer"])
                self.assertNotIn("Hướng dẫn chăm sóc y tế", res["answer"])
                self.assertEqual(res["sources"], [])

    async def test_patient_profile_typo_returns_patient_summary_not_customs_rag(self) -> None:
        fake_db = AsyncMock()
        with patch.object(self.service.context_builder, "get_realtime_context", AsyncMock(return_value=self.context_payload)), \
             patch.object(self.service.llm_client, "generate_response", AsyncMock(return_value=None)):
            res = await self.service.ask(
                db=fake_db,
                user_id=uuid4(),
                question="hồ sơ nguyễn hửu nghĩa'",
                language="vi",
            )
            self.assertFalse(res.get("is_rejected_turn", False))
            self.assertIn("Nguyễn Hữu Nghĩa", res["answer"])
            self.assertNotIn("Hải quan", res["answer"])
            self.assertNotIn("Insulin", res["answer"])

    async def test_valid_medical_questions_and_followups_still_pass(self) -> None:
        fake_db = AsyncMock()
        valid_questions = [
            "cụ bị đau đầu chóng mặt phải làm sao",
            "sốt xuất huyết ở người già có uống ibuprofen được không",
            "paracetamol",
            "người tiểu đường không nên ăn gì",
            "xem nhịp tim của cụ Nghĩa",
        ]
        with patch.object(self.service.context_builder, "get_realtime_context", AsyncMock(return_value=self.context_payload)), \
             patch.object(self.service.llm_client, "generate_response", AsyncMock(return_value=None)):
            for q in valid_questions:
                res = await self.service.ask(db=fake_db, user_id=uuid4(), question=q, language="vi")
                self.assertFalse(res.get("is_rejected_turn", False), f"Medical query wrongly rejected: {q}")

            followup = await self.service.ask(
                db=fake_db,
                user_id=uuid4(),
                question="có nguy hiểm không",
                language="vi",
                chat_history=[{"sender": "user", "text": "cụ bị sốt 38.5 độ"}],
            )
            self.assertFalse(followup.get("is_rejected_turn", False))

    def test_fall_first_aid_ranks_dedicated_doc_first_and_timeout_is_sufficient(self) -> None:
        self.assertGreaterEqual(self.service.generator_timeout, 10.0)
        retriever = get_medical_retriever()
        hits = retriever.search("Cách sơ cứu khi té ngã", top_k=3, threshold=5.0)
        self.assertTrue(hits)
        self.assertEqual(hits[0]["source"], "fall_prevention_and_first_aid.txt")

    async def test_fall_first_aid_pure_rag_omits_offline_vitals_and_allergy_noise(self) -> None:
        fake_db = AsyncMock()
        ctx_no_vitals = {**self.context_payload, "vitals": None}
        with patch.object(self.service.context_builder, "get_realtime_context", AsyncMock(return_value=ctx_no_vitals)), \
             patch.object(self.service.llm_client, "generate_response", AsyncMock(return_value=None)):
            res = await self.service.ask(
                db=fake_db,
                user_id=uuid4(),
                question="Cách sơ cứu khi té ngã",
                language="vi",
            )
            self.assertNotIn("Thiết bị đo sinh hiệu", res["answer"])
            self.assertNotIn("dị ứng gây buồn ngủ", res["answer"])
            self.assertIn("BƯỚC 1", res["answer"])
            self.assertIn("BƯỚC 2", res["answer"])
            self.assertIn("115", res["answer"])

    def test_document_loader_overlap_starts_on_word_or_line_boundary(self) -> None:
        loader = DocumentLoader(chunk_size=120, chunk_overlap=40)
        sample = "\n\n".join(
            [
                "Đoạn một hướng dẫn chuẩn bị thuốc cho người cao tuổi an toàn mỗi ngày tại nhà.",
                "Đoạn hai dặn dò kiểm tra dị ứng thuốc kháng sinh trước khi cho cụ uống thuốc mới.",
                "Đoạn ba hướng dẫn gọi cấp cứu 115 kịp thời khi có biểu hiện nguy hiểm đột ngột.",
            ]
        )
        chunks = loader.split_text_into_chunks(sample, "sample.txt")
        self.assertGreaterEqual(len(chunks), 2)
        sample_words = set(sample.split())
        for ch in chunks[1:]:
            first_word = ch["text"].split()[0]
            self.assertIn(first_word, sample_words, f"Chunk overlap cut mid-word: {ch['text'][:40]!r}")

    async def test_headache_dizziness_and_paracetamol_stay_on_topic(self) -> None:
        fake_db = AsyncMock()
        with patch.object(self.service.context_builder, "get_realtime_context", AsyncMock(return_value=self.context_payload)), \
             patch.object(self.service.llm_client, "generate_response", AsyncMock(return_value=None)):
            res_hd = await self.service.ask(
                db=fake_db,
                user_id=uuid4(),
                question="Tôi đau đầu chóng mặt",
                language="vi",
            )
            self.assertFalse(res_hd.get("is_rejected_turn", False))
            self.assertNotIn("vảy đen", res_hd["answer"])
            self.assertNotIn("khí than", res_hd["answer"])
            self.assertNotIn("lạc đà", res_hd["answer"])
            self.assertTrue(
                "chóng mặt" in res_hd["answer"].lower() or "đau đầu" in res_hd["answer"].lower(),
                f"Expected dizziness/headache guidance, got: {res_hd['answer'][:200]}",
            )

            res_para = await self.service.ask(
                db=fake_db,
                user_id=uuid4(),
                question="Đau đầu uống paracetamol",
                language="vi",
            )
            self.assertFalse(res_para.get("is_rejected_turn", False))
            self.assertIn("Đau đầu", res_para["answer"])
            self.assertIn("paracetamol", res_para["answer"].lower())
            self.assertNotIn("creatinine", res_para["answer"])
            self.assertNotIn("nam không rõ nguồn gốc", res_para["answer"])


if __name__ == "__main__":
    unittest.main()
