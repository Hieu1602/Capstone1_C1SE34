# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: llm_client.py (services/chatbot)
- Vai trò: Quản lý kết nối HTTP bất đồng bộ tới các mô hình LLM (Google Gemini và OpenAI ChatGPT) kèm cơ chế fallback tự động khi lỗi/hết quota.
- Ai gọi / Nơi sử dụng: ChatbotRAGService (`rag_service.py`) gọi để sinh câu trả lời AI 1 và thẩm định lâm sàng AI 2 (Critic).
- Luồng dữ liệu: Nhận `system_prompt` và `user_prompt` -> dùng chung `httpx.AsyncClient` giữ TLS Keep-Alive -> thử lần lượt danh sách model -> lọc sạch rò rỉ prompt và câu cụt -> trả về `(text, model_name)` hoặc `None`.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

# Connection pool dùng chung tái sử dụng TLS/TCP Keep-Alive, tiết kiệm 300-500ms mỗi request
_shared_http_client: Optional[httpx.AsyncClient] = None


def get_shared_http_client() -> httpx.AsyncClient:
    """Lấy hoặc khởi tạo singleton `httpx.AsyncClient` dùng chung connection pool cho mọi request LLM."""
    global _shared_http_client
    if _shared_http_client is None or _shared_http_client.is_closed:
        limits = httpx.Limits(max_keepalive_connections=20, max_connections=50, keepalive_expiry=120.0)
        # Đặt read timeout 7s mỗi model để kịp xoay vòng sang model dự phòng khi một model bị nghẽn.
        timeout = httpx.Timeout(connect=4.0, read=7.0, write=5.0, pool=3.0)
        _shared_http_client = httpx.AsyncClient(limits=limits, timeout=timeout)
    return _shared_http_client


class MultiModelLLMClient:
    """
    Client kết nối đa nền tảng Cloud LLM qua giao thức chuẩn OpenAI-Compatible REST API.
    Hỗ trợ đồng thời:
    - Google Gemini (qua endpoint /v1beta/openai)
    - OpenAI ChatGPT (GPT-4o, GPT-4o-mini)
    - DeepSeek / Local LLM (Ollama, vLLM)
    """

    FALLBACK_MODELS = ["gemini-3.1-flash-lite", "gemini-2.5-flash"]

    def __init__(self):
        """Đọc cấu hình API key, endpoint và tên model cho cả provider chính (Gemini) và dự phòng (OpenAI)."""
        self.enabled = getattr(settings, "ENABLE_EXTERNAL_LLM", True)
        
        # 1. Cấu hình mô hình chính / Google Gemini
        self.api_key = (getattr(settings, "LLM_API_KEY", "") or os.getenv("LLM_API_KEY", "")).strip()
        self.base_url = (getattr(settings, "LLM_BASE_URL", "") or os.getenv("LLM_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai")).rstrip("/")
        self.model = (getattr(settings, "LLM_MODEL", "") or os.getenv("LLM_MODEL", "gemini-3.1-flash-lite")).strip()

        # 2. Cấu hình riêng cho OpenAI ChatGPT
        self.openai_api_key = (getattr(settings, "OPENAI_API_KEY", "") or os.getenv("OPENAI_API_KEY", "")).strip()
        self.openai_base_url = (getattr(settings, "OPENAI_BASE_URL", "") or os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1")).rstrip("/")
        self.openai_model = (getattr(settings, "OPENAI_MODEL", "") or os.getenv("OPENAI_MODEL", "gpt-4o-mini")).strip()
        self._openai_quota_exhausted = False

    def is_configured(self) -> bool:
        """Kiểm tra xem API key chính (Gemini hoặc bất kỳ key nào) đã sẵn sàng hay chưa."""
        if not self.enabled:
            return False
        if not self.api_key or self.api_key in ["", "sk-your_api_key_here", "CHANGE_ME"]:
            return self.is_openai_configured()
        return True

    def is_openai_configured(self) -> bool:
        """Kiểm tra xem API key của OpenAI (ChatGPT) đã được cấu hình và còn quota hay không."""
        if not self.enabled or getattr(self, "_openai_quota_exhausted", False):
            return False
        if not self.openai_api_key or self.openai_api_key in ["", "sk-your_api_key_here", "CHANGE_ME"]:
            return False
        return True

    def _sanitize_response(self, text: str) -> Optional[str]:
        """Kiểm tra độ dài, lọc rò rỉ system prompt và loại bỏ câu trả lời bị cắt cụt từ LLM.

        Tham số:
            text: Chuỗi thô trả về từ API LLM.
        Trả về:
            Chuỗi đã làm sạch nếu hợp lệ, hoặc `None` nếu ngắn/lỗi/rò rỉ prompt.
        """
        if not text or not isinstance(text, str) or len(text.strip()) < 20:
            return None

        clean = text.strip()

        # Kiểm tra rò rỉ prompt hệ thống
        leak_markers = [
            "[CLINICAL CONTEXT]",
            "[HỒ SƠ NGƯỜI CAO TUỔI]",
            "[RETRIEVED GERIATRIC GUIDELINES]",
            "NGUYÊN TẮC HOẠT ĐỘNG BẮT BUỘC",
            "MANDATORY CLINICAL PRINCIPLES",
            "SYSTEM INSTRUCTION",
            "[DRAFT RESPONSE FROM AI 1 TO AUDIT]",
            "[BẢN THẢO CÂU TRẢ LỜI TỪ AI 1 CẦN THẨM ĐỊNH]",
        ]
        for marker in leak_markers:
            if marker in clean:
                logger.warning("Phát hiện rò rỉ prompt trong phản hồi LLM: %s", clean[:100])
                if clean.startswith(marker):
                    return None

        # Kiểm tra câu bị cắt dở dang ở cuối
        words = clean.split()
        last_word = re.sub(r"[^\w]", "", words[-1]).lower() if words else ""
        if last_word in ["các", "và", "nhưng", "là", "của", "được", "trong", "thì", "hoặc"]:
            logger.warning("Phát hiện câu trả lời LLM bị ngắt cụt lửng: %s", clean[-50:])
            return None

        return clean

    async def _post_model_once(
        self,
        client: httpx.AsyncClient,
        endpoint: str,
        headers: Dict[str, str],
        model_name: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
    ) -> Tuple[Optional[Tuple[str, str]], str]:
        """Gọi một model cụ thể và trả về `(kết_quả, trạng_thái)` (`ok`, `auth_error`, `quota`, `transient`, `error`)."""
        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        try:
            resp = await client.post(endpoint, headers=headers, json=payload)
            if resp.status_code == 200:
                choices = resp.json().get("choices", [])
                if choices:
                    sanitized = self._sanitize_response(choices[0].get("message", {}).get("content") or "")
                    if sanitized:
                        return (sanitized, model_name), "ok"
                    logger.warning("Phản hồi từ model %s không vượt qua kiểm định làm sạch.", model_name)
                return None, "error"
            if resp.status_code in [401, 403]:
                logger.warning("LLM API xác thực thất bại (status %d): API key không hợp lệ hoặc hết hạn.", resp.status_code)
                return None, "auth_error"
            if resp.status_code == 429:
                logger.warning("Mô hình %s chạm giới hạn tần suất (Rate limit 429)...", model_name)
                if "insufficient_quota" in resp.text or "quota" in resp.text.lower():
                    logger.warning("Tài khoản hết hạn mức Quota (429 Insufficient Quota), chuyển ngay sang Gemini.")
                    return None, "quota"
                return None, "transient"
            logger.warning(
                "Mô hình %s trả về mã lỗi %d: %s. Đang thử model tiếp theo...",
                model_name,
                resp.status_code,
                resp.text[:120],
            )
            return None, "transient" if resp.status_code == 503 else "error"
        except httpx.TimeoutException:
            logger.warning("Hết thời gian chờ (Timeout) khi gọi model %s.", model_name)
            return None, "transient"
        except Exception as e:
            logger.warning("Lỗi ngoại lệ khi gọi LLM model %s: %s", model_name, e)
            return None, "error"

    async def generate_response(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        max_tokens: int = 1200,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        model: Optional[str] = None,
        candidate_models: Optional[List[str]] = None,
    ) -> Optional[Tuple[str, str]]:
        """Gửi prompt tới LLM và tự động xoay vòng model/provider dự phòng nếu gặp lỗi mạng, 429 hoặc phản hồi lỗi.

        Tham số:
            system_prompt: Chỉ dẫn hệ thống quy định vai trò và quy tắc y khoa.
            user_prompt: Prompt chứa câu hỏi, ngữ cảnh sinh hiệu và trích dẫn cẩm nang.
            temperature: Độ sáng tạo của mô hình (mặc định 0.3).
            max_tokens: Giới hạn token đầu ra (mặc định 1200).
            api_key: API key ghi đè tùy chọn.
            base_url: Endpoint OpenAI-compatible ghi đè tùy chọn.
            model: Tên model ưu tiên ghi đè tùy chọn.
            candidate_models: Danh sách model fallback cụ thể (nếu truyền).
        Trả về:
            Tuple `(nội_dung_sạch, tên_model_đã_dùng)` hoặc `None` nếu toàn bộ provider thất bại.
        """
        active_key = (api_key or self.api_key).strip()
        active_base = (base_url or self.base_url).rstrip("/")
        active_model = (model or self.model).strip()

        # Nếu key chính rỗng nhưng có key OpenAI, tự động đổi sang OpenAI
        if (not active_key or active_key in ["", "sk-your_api_key_here", "CHANGE_ME"]) and self.is_openai_configured():
            active_key = self.openai_api_key
            active_base = self.openai_base_url
            active_model = self.openai_model
            candidate_models = [self.openai_model, "gpt-4o-mini", "gpt-4o"]

        if not self.enabled or not active_key or active_key in ["", "sk-your_api_key_here", "CHANGE_ME"]:
            return None

        endpoint = f"{active_base}/chat/completions" if not active_base.endswith("/chat/completions") else active_base
        headers = {
            "Authorization": f"Bearer {active_key}",
            "Content-Type": "application/json",
        }

        if candidate_models is None:
            models_to_try = [active_model]
            if "generativelanguage" in active_base:
                for fb in ["gemini-3.1-flash-lite", "gemini-2.5-flash"]:
                    if fb not in models_to_try:
                        models_to_try.append(fb)
            elif "openai.com" in active_base:
                for fb in ["gpt-4o-mini", "gpt-4o", "gpt-3.5-turbo"]:
                    if fb not in models_to_try:
                        models_to_try.append(fb)
        else:
            models_to_try = list(candidate_models)

        client = get_shared_http_client()
        transient_models: List[str] = []
        for current_model in models_to_try:
            res, status_tag = await self._post_model_once(
                client, endpoint, headers, current_model, system_prompt, user_prompt, temperature, max_tokens
            )
            if res:
                return res
            if status_tag == "auth_error":
                break
            if status_tag == "quota":
                if "openai.com" in active_base:
                    self._openai_quota_exhausted = True
                break
            if status_tag == "transient" and current_model not in transient_models:
                transient_models.append(current_model)

        # Thử lại nhanh 1 lần khi gặp 503/Timeout tạm thời trên model ưu tiên
        if transient_models and not api_key:
            await asyncio.sleep(0.35)
            res, _ = await self._post_model_once(
                client, endpoint, headers, transient_models[0], system_prompt, user_prompt, temperature, max_tokens
            )
            if res:
                return res

        # Nếu mô hình chính (Gemini) thất bại toàn bộ và có cấu hình OpenAI, thử fallback chéo sang OpenAI
        if not api_key and self.is_openai_configured() and "openai.com" not in active_base:
            logger.info("Gemini gặp sự cố, kích hoạt Fallback chéo sang ChatGPT (OpenAI: %s)...", self.openai_model)
            return await self.generate_response(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                api_key=self.openai_api_key,
                base_url=self.openai_base_url,
                model=self.openai_model,
                candidate_models=[self.openai_model, "gpt-4o-mini", "gpt-4o"],
            )

        return None

    async def generate_critic_response(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.1,
        max_tokens: int = 700,
    ) -> Optional[Tuple[str, str]]:
        """
        Gọi mô hình AI 2 (Medical Critic / Thẩm định lâm sàng).
        Ưu tiên sử dụng ChatGPT (OpenAI) nếu còn quota, ngược lại sử dụng Gemini siêu tốc.
        """
        if self.is_openai_configured() and not getattr(self, "_openai_quota_exhausted", False):
            logger.info("AI 2 (Medical Critic) đang thẩm định độc lập bằng ChatGPT (OpenAI: %s)...", self.openai_model)
            res = await self.generate_response(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                api_key=self.openai_api_key,
                base_url=self.openai_base_url,
                model=self.openai_model,
                candidate_models=[self.openai_model, "gpt-4o-mini", "gpt-4o"],
            )
            if res:
                return res
            logger.warning("ChatGPT (OpenAI) phản hồi thất bại hoặc hết quota, fallback sang Gemini cho AI 2.")

        # Dùng trực tiếp Gemini tốc độ cao cho AI 2
        return await self.generate_response(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=temperature,
            max_tokens=max_tokens,
        )
