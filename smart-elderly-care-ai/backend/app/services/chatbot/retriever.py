# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: retriever.py (services/chatbot)
- Vai trò: Bộ lập chỉ mục và tìm kiếm tài liệu cẩm nang y khoa lão khoa theo thuật toán BM25/TF-IDF thuần Python.
- Ai gọi / Nơi sử dụng: ChatbotRAGService (`rag_service.py`) gọi `search(...)` thông qua singleton `get_medical_retriever()`.
- Luồng dữ liệu: Nạp chunk từ `DocumentLoader` -> tách unigram + bigram tiếng Việt (`_tokenize`) -> tính TF-IDF/BM25 -> trả về top-K đoạn văn bản vượt ngưỡng tương quan `threshold`.
"""

from __future__ import annotations

import logging
import math
import os
import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from app.services.chatbot.document_loader import DocumentLoader, default_document_loader

logger = logging.getLogger(__name__)

CHATBOT_DIR = Path(__file__).resolve().parent
DOCS_DIR = CHATBOT_DIR / "data" / "medical_docs"
DATA_DIR = CHATBOT_DIR / "data"


NICHE_REGIONAL_TRAVEL_SOURCES = frozenset({
    "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    "cham_soc_nguoi_cao_tuoi_khi_di_nuoc_ngoai_va_bay_duong_dai.txt",
    "cham_soc_nguoi_cao_tuoi_theo_mua_va_thoi_tiet.txt",
})

NICHE_GEO_ENV_CUES = (
    "du lịch", "nước ngoài", "máy bay", "bay đường dài", "sân bay",
    "miền bắc", "miền trung", "miền nam", "tây nguyên", "vùng núi", "vùng cao",
    "đồng bằng sông cửu long", "đbscl", "hà nội", "sài gòn",
    "nhật bản", "hàn quốc", "trung quốc", "châu âu", "châu á", "châu phi", "nam mỹ",
    "bắc mỹ", "mỹ", "canada", "úc", "tây tạng", "peru", "trung đông",
    "whitmore", "sốt mò", "vảy đen", "eschar", "sốt rét", "lyme", "ve đốt", "west nile",
    "ross river", "mers", "lạc đà", "độ cao", "hape", "hace", "dvt", "heat shock",
    "sốc nhiệt", "sốt vàng da", "yellow fever", "bụi mịn", "pm2.5", "aqi", "trời nồm",
    "nồm ẩm", "nhiễm mặn", "nước lợ", "triều cường", "khí than", "than tổ ong", "ngạt khí",
    "mùa đông", "mùa hè", "mùa lạnh", "mùa mưa", "rét đậm", "rét hại", "thời tiết", "nắng nóng",
    "911", "112", "119",
)

# Từ dừng giao tiếp phổ biến: loại khỏi truy vấn để tránh khớp giả BM25 trên câu nói phiếm ("bạn là tôi ai biết ko").
QUERY_STOPWORDS = frozenset({
    "tôi", "tao", "mình", "bạn", "cậu", "anh", "chị", "em", "họ", "nó", "chúng", "ta",
    "là", "và", "hoặc", "hay", "nhưng", "mà", "nếu", "thì", "vì", "do", "nên", "bởi",
    "của", "cho", "với", "về", "tại", "ở", "trong", "ngoài", "trên", "dưới", "từ", "đến",
    "có", "không", "ko", "k", "khong", "chưa", "chẳng", "đã", "đang", "sẽ", "rồi", "vừa", "mới",
    "cách", "khi", "lúc", "những", "các",
    "ai", "gì", "đâu", "nào", "sao", "thế", "như", "này", "đó", "kia", "đây", "ấy",
    "biết", "nhé", "nha", "ạ", "ơi", "à", "ừ", "vâng", "dạ", "rất", "quá", "lắm",
    "the", "a", "an", "is", "are", "was", "were", "be", "i", "you", "me", "my", "we",
    "who", "what", "where", "when", "why", "how", "do", "does", "did", "not", "no", "yes",
    "in", "on", "of", "to", "for", "with", "and", "or",
})


def _tokenize(text: str) -> List[str]:
    """Tách văn bản thành các từ đơn (unigram) và cặp từ liền kề trong cùng mệnh đề (bigram) để tránh ghép giả qua dấu câu.

    Tham số:
        text: Chuỗi văn bản cần tách từ.
    Trả về:
        Danh sách token chữ thường gồm cả unigram và `tu1_tu2`.
    """
    lowered = text.lower()
    words = re.findall(r"\w+", lowered)
    tokens = list(words)
    for clause in re.split(r"[.,;!?\n()\[\]\"':/]+", lowered):
        c_words = re.findall(r"\w+", clause)
        for i in range(len(c_words) - 1):
            tokens.append(f"{c_words[i]}_{c_words[i+1]}")
    return tokens


def _query_tokens(text: str) -> List[str]:
    """Tách token truy vấn: loại bỏ từ dừng giao tiếp, mở rộng cụm sơ cứu và khử trùng lặp từ."""
    words = [w for w in re.findall(r"\w+", text.lower()) if w not in QUERY_STOPWORDS]
    if not words:
        return []
    tokens = list(words)
    for i in range(len(words) - 1):
        bigram = f"{words[i]}_{words[i+1]}"
        tokens.append(bigram)
        if bigram == "sơ_cứu":
            tokens.extend(["cấp", "sơ_cấp", "cấp_cứu"])
    return list(dict.fromkeys(tokens))


class MedicalRetriever:
    """
    Bộ chỉ mục và truy xuất tài liệu cẩm nang y tế cho người cao tuổi.
    Hỗ trợ nạp đa định dạng tài liệu và tìm kiếm ngữ nghĩa theo thuật toán BM25/TF-IDF.
    """

    def __init__(self, docs_dir: Path = DOCS_DIR, loader: Optional[DocumentLoader] = None):
        """Khởi tạo bộ tìm kiếm tài liệu y tế BM25 và lập chỉ mục ngay khi tạo instance.

        Tham số:
            docs_dir: Thư mục chứa tài liệu cẩm nang y khoa.
            loader: Bộ nạp `DocumentLoader` tùy chọn (mặc định dùng `default_document_loader`).
        """
        self.docs_dir = docs_dir
        self.loader = loader or default_document_loader
        self.chunks: List[Dict[str, Any]] = []
        self.chunk_tokens: List[List[str]] = []
        self.chunk_heading_tokens: List[Set[str]] = []
        self.chunk_tf: List[Dict[str, float]] = []
        self.idf: Dict[str, float] = {}
        self.avg_dl: float = 0.0
        self._is_indexed = False
        self._build_index()

    def reload_index(self) -> int:
        """Nạp lại toàn bộ tài liệu và xây dựng lại chỉ mục tìm kiếm."""
        self.chunks.clear()
        self.chunk_tokens.clear()
        self.chunk_heading_tokens.clear()
        self.chunk_tf.clear()
        self.idf.clear()
        self._is_indexed = False
        self._build_index()
        return len(self.chunks)

    def _build_index(self) -> None:
        """Đọc toàn bộ file tài liệu đa định dạng (PDF, DOCX, TXT, MD) và tạo TF-IDF/BM25 index."""
        # Đảm bảo thư mục medical_docs tồn tại
        self.docs_dir.mkdir(parents=True, exist_ok=True)

        # 1. Nạp toàn bộ tài liệu đa định dạng từ thư mục medical_docs
        all_chunks = self.loader.load_directory(self.docs_dir, recursive=True)

        if not all_chunks:
            logger.warning("[Retriever] Không tìm thấy đoạn văn bản y tế nào để lập chỉ mục trong %s", self.docs_dir)
            self._is_indexed = False
            return

        self.chunks = all_chunks
        num_docs = len(all_chunks)

        # Tính toán TF và Document Frequency (DF)
        doc_freq: Counter[str] = Counter()
        total_tokens = 0

        for chunk in all_chunks:
            chunk_text = chunk["text"]
            tokens = _tokenize(chunk_text)
            # Tăng trọng số tiêu đề riêng của chunk để chuyên đề trùng khớp vượt lên trên đoạn nhắc thoáng qua
            header_lines = [
                ln for ln in chunk_text.splitlines()
                if ln.lstrip().startswith(("#", "===", "---", "CHUYÊN ĐỀ", "MỤC "))
                or re.match(r"^\d+(?:\.\d+)?\.\s+[^\n:]{2,90}$", ln.strip())
            ]
            heading_str = (chunk.get("heading") or "").strip()
            if heading_str:
                header_lines.append(heading_str)
            heading_toks = _tokenize("\n".join(header_lines)) if header_lines else []
            if any(bg in heading_toks for bg in ("sơ_cấp", "cấp_cứu", "xử_trí")):
                heading_toks.extend(["sơ_cứu", "cấp_cứu", "sơ_cấp"])
            self.chunk_heading_tokens.append(set(heading_toks))
            if heading_toks:
                tokens.extend(heading_toks)
            self.chunk_tokens.append(tokens)
            total_tokens += len(tokens)

            term_counts = Counter(tokens)
            t_len = max(len(tokens), 1)
            tf_dict = {term: count / t_len for term, count in term_counts.items()}
            self.chunk_tf.append(tf_dict)

            for term in set(tokens):
                doc_freq[term] += 1

        self.avg_dl = total_tokens / max(num_docs, 1)

        # Tính IDF: math.log((N - n + 0.5) / (n + 0.5) + 1)
        for term, df in doc_freq.items():
            self.idf[term] = math.log((num_docs - df + 0.5) / (df + 0.5) + 1.0)

        self._is_indexed = True
        logger.info(
            "[Retriever] Đã lập chỉ mục thành công %d đoạn tri thức y tế đa định dạng (PDF, DOCX, TXT, MD).",
            len(self.chunks),
        )

    def search(self, query: str, top_k: int = 3, threshold: float = 3.0) -> List[Dict[str, Any]]:
        """Tìm kiếm các đoạn cẩm nang y khoa phù hợp nhất với câu hỏi theo điểm BM25.

        Tham số:
            query: Chuỗi câu hỏi hoặc từ khóa tìm kiếm.
            top_k: Số đoạn kết quả tối đa cần trả về.
            threshold: Ngưỡng điểm tối thiểu để coi đoạn là liên quan.
        Trả về:
            Danh sách dict mỗi mục gồm `chunk_id`, `source`, `text` và `score`.
        """
        # Trả về danh sách rỗng nếu kho tài liệu y tế chưa được lập chỉ mục hoặc không có chunk.
        if not self._is_indexed or not self.chunks:
            return []

        q_tokens = _query_tokens(query)
        # Dừng tìm kiếm và trả về mảng rỗng khi câu truy vấn không tách được từ khóa hợp lệ.
        if not q_tokens:
            return []

        q_lower = query.lower()
        has_niche_geo_env = any(cue in q_lower for cue in NICHE_GEO_ENV_CUES)
        core_bigrams = [t for t in q_tokens if "_" in t]
        core_unigrams = [t for t in q_tokens if "_" not in t]

        scores: List[float] = [0.0] * len(self.chunks)

        # Chấm điểm BM25 cho từng chunk + ưu tiên khớp tiêu đề và bao phủ đa khái niệm truy vấn
        k1 = 1.5
        b = 0.45

        for i in range(len(self.chunks)):
            doc_len = len(self.chunk_tokens[i])
            len_norm = 1.0 - b + b * (doc_len / max(self.avg_dl, 1.0))
            score = 0.0

            tf_dict = self.chunk_tf[i]
            matched_unigrams = 0
            matched_bigrams = 0
            for q_term in q_tokens:
                if q_term in tf_dict:
                    idf_val = self.idf.get(q_term, 0.0)
                    tf_val = tf_dict[q_term] * doc_len
                    term_weight = 1.5 if "_" in q_term else 1.0
                    term_score = term_weight * idf_val * (tf_val * (k1 + 1)) / (tf_val + k1 * len_norm)
                    score += term_score
                    if "_" in q_term:
                        matched_bigrams += 1
                    else:
                        matched_unigrams += 1

            if score > 0:
                h_tokens = self.chunk_heading_tokens[i] if i < len(self.chunk_heading_tokens) else set()
                if h_tokens:
                    h_bigram_hits = sum(1 for bg in core_bigrams if bg in h_tokens)
                    h_unigram_hits = sum(1 for ug in core_unigrams if ug in h_tokens)
                    if h_bigram_hits > 0:
                        score += min(9.0, h_bigram_hits * 4.5)
                    if h_unigram_hits >= 2 or (h_bigram_hits > 0 and h_unigram_hits >= 1):
                        score += min(4.0, h_unigram_hits * 1.25)

                # Cộng điểm nhẹ nếu đoạn khớp được cả cụm từ/khái niệm chính chứ không lặp một từ đơn lẻ
                if len(core_unigrams) >= 2 and (matched_unigrams >= 2 or matched_bigrams >= 1):
                    coverage_ratio = matched_unigrams / max(len(core_unigrams), 1)
                    score += coverage_ratio * 2.5

                # Ưu tiên tài liệu chuyên đề riêng (`fall_prevention_and_first_aid.txt`, `an_toan_dung_thuoc...`)
                # khi câu hỏi khớp trực tiếp vào tiêu đề tài liệu gốc (nhưng tránh cộng nhầm mục "phòng ngừa" cho câu "sơ cứu")
                doc_title_toks = set(_tokenize(self.chunks[i].get("doc_title") or ""))
                if "sơ_cấp" in doc_title_toks or "cấp_cứu" in doc_title_toks:
                    doc_title_toks.add("sơ_cứu")
                heading_lower = (self.chunks[i].get("heading") or "").lower()
                is_prevention_vs_first_aid = ("sơ cứu" in q_lower and "phòng ngừa" in heading_lower and "sơ" not in heading_lower)
                if not is_prevention_vs_first_aid and doc_title_toks and core_bigrams:
                    title_bg_hits = sum(1 for bg in core_bigrams if bg in doc_title_toks)
                    if title_bg_hits > 0:
                        # Chỉ thưởng lớn khi tiêu đề tài liệu khớp toàn bộ cụm chính (VD: chuyên đề riêng về "sơ cứu té ngã"),
                        # còn khớp 1 phần mà đoạn văn lại thiếu cụm kia thì thưởng nhỏ để không đẩy mục lục/lời tựa lên đầu.
                        body_covers_all = all(bg in tf_dict or bg in doc_title_toks for bg in core_bigrams)
                        if title_bg_hits == len(core_bigrams):
                            score += 12.0
                        elif body_covers_all:
                            score += min(6.0, title_bg_hits * 3.0)
                        else:
                            score += 1.5

                # Ưu tiên giữ các từ khóa hiếm / tên thuốc đặc hiệu (paracetamol, ibuprofen...) không bị át bởi từ phổ thông
                rare_hits = [t for t in core_unigrams if t in tf_dict and self.idf.get(t, 0.0) >= 2.8]
                if rare_hits:
                    score += min(6.0, len(rare_hits) * 3.0)

                # Giảm trọng số tài liệu vùng miền / du lịch nước ngoài nếu câu hỏi không đề cập yếu tố địa lý/môi trường
                if not has_niche_geo_env and self.chunks[i].get("source") in NICHE_REGIONAL_TRAVEL_SOURCES:
                    score *= 0.45

            scores[i] = score

        # Lấy danh sách ứng viên vượt ngưỡng, sau đó chọn top_k có độ bao phủ khái niệm đa dạng nếu nhiều cụm chính
        candidate_indices = [idx for idx in sorted(range(len(scores)), key=lambda x: scores[x], reverse=True) if scores[idx] > threshold]
        selected_indices: List[int] = []
        covered_bigrams: Set[str] = set()
        covered_rare: Set[str] = set()
        rare_q_terms = [t for t in core_unigrams if self.idf.get(t, 0.0) >= 2.8]
        remaining = list(candidate_indices[: max(top_k * 5, 15)])

        while remaining and len(selected_indices) < top_k:
            if not selected_indices or (len(core_bigrams) + len(rare_q_terms)) < 2:
                best_idx = remaining.pop(0)
                selected_indices.append(best_idx)
                covered_bigrams.update(bg for bg in core_bigrams if bg in self.chunk_tf[best_idx])
                covered_rare.update(rt for rt in rare_q_terms if rt in self.chunk_tf[best_idx])
                continue
            # Với câu hỏi đa khái niệm ("đau đầu chóng mặt", "đau đầu uống paracetamol"), ưu tiên bổ sung đoạn khớp khái niệm chưa được phủ
            best_pos = 0
            best_effective = -1.0
            for pos, idx in enumerate(remaining):
                new_bgs = sum(1 for bg in core_bigrams if bg in self.chunk_tf[idx] and bg not in covered_bigrams)
                new_rare = sum(1 for rt in rare_q_terms if rt in self.chunk_tf[idx] and rt not in covered_rare)
                eff = scores[idx] + new_bgs * 8.0 + new_rare * 8.0
                if eff > best_effective:
                    best_effective = eff
                    best_pos = pos
            chosen = remaining.pop(best_pos)
            selected_indices.append(chosen)
            covered_bigrams.update(bg for bg in core_bigrams if bg in self.chunk_tf[chosen])
            covered_rare.update(rt for rt in rare_q_terms if rt in self.chunk_tf[chosen])

        results = []
        for idx in selected_indices:
            chunk = self.chunks[idx]
            results.append({
                "chunk_id": chunk.get("chunk_id", ""),
                "source": chunk["source"],
                "text": chunk["text"],
                "score": round(scores[idx], 3),
            })

        return results

    def has_relevant_docs(self, query: str, threshold: float = 5.0) -> bool:
        """
        Kiểm tra xem câu hỏi có đoạn tài liệu tương ứng đạt độ tương quan tin cậy hay không.
        Dùng cho Intent Router để phân biệt câu hỏi trong tài liệu vs ngoài tài liệu.
        """
        results = self.search(query=query, top_k=1, threshold=threshold)
        return len(results) > 0


_retriever_instance: Optional[MedicalRetriever] = None


def get_medical_retriever() -> MedicalRetriever:
    """Lấy hoặc khởi tạo thể hiện singleton của `MedicalRetriever` dùng chung cho toàn bộ service."""
    global _retriever_instance
    if _retriever_instance is None:
        _retriever_instance = MedicalRetriever()
    return _retriever_instance
