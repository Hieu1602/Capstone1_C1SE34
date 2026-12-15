# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: document_loader.py (services/chatbot)
- Vai trò: Đọc, trích xuất văn bản từ nhiều định dạng tài liệu cẩm nang y tế (`.pdf`, `.docx`, `.xlsx`, `.xls`, `.txt`, `.md`) và cắt thành từng đoạn (chunk) cho RAG.
- Ai gọi / Nơi sử dụng: MedicalRetriever (`retriever.py`) gọi khi xây dựng hoặc nạp lại chỉ mục tìm kiếm tài liệu.
- Luồng dữ liệu: Nhận đường dẫn file hoặc thư mục -> chọn bộ đọc theo đuôi file -> làm sạch văn bản -> chia nhỏ thành danh sách chunk có `chunk_overlap` để bảo toàn ngữ cảnh.
"""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)


class DocumentLoader:
    """Bộ nạp và phân đoạn tài liệu đa định dạng phục vụ tìm kiếm tri thức y tế RAG."""

    SUPPORTED_EXTENSIONS = {".pdf", ".docx", ".xlsx", ".xls", ".txt", ".md"}

    def __init__(self, chunk_size: int = 1800, chunk_overlap: int = 200):
        """Khởi tạo bộ tải tài liệu với kích thước đoạn và độ chồng lấp ngữ cảnh.

        Tham số:
            chunk_size: Số ký tự tối đa mỗi đoạn văn bản sau khi chia.
            chunk_overlap: Số ký tự lặp lại giữa hai đoạn liên tiếp để tránh đứt ý.
        """
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap

    def load_file(self, file_path: Path | str) -> List[Dict[str, Any]]:
        """Đọc một file tài liệu hợp lệ và tách thành danh sách chunk cho RAG.

        Tham số:
            file_path: Đường dẫn tới file cần nạp.
        Trả về:
            Danh sách dict chunk chứa `chunk_id`, `source` và `text` (hoặc rỗng nếu lỗi/không hỗ trợ).
        """
        path = Path(file_path)
        if not path.is_file() or path.name.startswith("~") or path.name.startswith("."):
            return []

        ext = path.suffix.lower()
        if ext not in self.SUPPORTED_EXTENSIONS:
            logger.debug("[DocLoader] Định dạng không được hỗ trợ: %s", ext)
            return []

        text = ""
        # Bắt lỗi đọc hoặc giải mã file tài liệu theo từng định dạng và trả về rỗng tránh dừng nạp RAG.
        try:
            if ext in {".txt", ".md"}:
                text = self._read_text_file(path)
            elif ext == ".pdf":
                text = self._read_pdf_file(path)
            elif ext == ".docx":
                text = self._read_docx_file(path)
            elif ext == ".xlsx":
                text = self._read_xlsx_file(path)
            elif ext == ".xls":
                text = self._read_xls_file(path)
        except Exception as exc:
            logger.error("[DocLoader] Lỗi đọc file %s (%s): %s", path.name, ext, exc)
            return []

        if not text or len(text.strip()) < 20:
            logger.warning("[DocLoader] File rỗng hoặc không có nội dung chữ: %s", path.name)
            return []

        return self.split_text_into_chunks(text, source_name=path.name)

    def load_directory(self, dir_path: Path | str, recursive: bool = True) -> List[Dict[str, Any]]:
        """Quét toàn bộ thư mục tài liệu và gom tất cả các chunk trích xuất được.

        Tham số:
            dir_path: Thư mục gốc chứa kho tài liệu cẩm nang y tế.
            recursive: `True` để quét cả thư mục con, `False` chỉ quét cấp hiện tại.
        Trả về:
            Danh sách tổng hợp tất cả chunk từ các file hợp lệ trong thư mục.
        """
        folder = Path(dir_path)
        if not folder.exists() or not folder.is_dir():
            logger.warning("[DocLoader] Thư mục không tồn tại: %s", folder)
            return []

        all_chunks: List[Dict[str, Any]] = []
        pattern = "**/*" if recursive else "*"

        for file_path in folder.glob(pattern):
            if (
                file_path.is_file()
                and not file_path.name.startswith("~")
                and not file_path.name.startswith(".")
                and file_path.suffix.lower() in self.SUPPORTED_EXTENSIONS
            ):
                chunks = self.load_file(file_path)
                all_chunks.extend(chunks)

        logger.info(
            "[DocLoader] Đã nạp thành công %d chunks từ thư mục %s",
            len(all_chunks),
            folder.name,
        )
        return all_chunks

    _LEVEL1_HEADER_RE = re.compile(
        r"^(?:"
        r"={3,}\s*CHUYÊN ĐỀ:\s*.+?={0,}"
        r"|---+\s*MỤC\s+.+?---*"
        r"|#{2,3}\s+\S+"
        r"|\d+\.\s+[^\n:]{2,90}"
        r")$"
    )
    _LEVEL2_HEADER_RE = re.compile(r"^\d+\.\d+\.\s+\S+")

    def _extract_clean_overlap(self, combined: str) -> str:
        """Lấy phần gối đầu ở cuối chunk theo ranh giới dòng hoặc từ, tránh cắt đứt giữa chữ."""
        if self.chunk_overlap <= 0 or len(combined) <= self.chunk_overlap:
            return combined if self.chunk_overlap > 0 else ""
        tail = combined[-self.chunk_overlap:]
        nl_idx = tail.find("\n")
        if nl_idx != -1 and nl_idx < len(tail) - 1:
            return tail[nl_idx + 1:].lstrip()
        sp_idx = tail.find(" ")
        if sp_idx != -1 and sp_idx < len(tail) - 1:
            return tail[sp_idx + 1:].lstrip()
        return tail

    def _split_into_sections(self, text: str) -> List[Dict[str, str]]:
        """Tách văn bản thành từng chuyên đề/mục độc lập theo heading để tránh gộp nhầm hai bệnh/chủ đề khác nhau."""
        lines = [ln.rstrip() for ln in text.split("\n")]
        sections: List[Dict[str, str]] = []
        current_heading = ""
        current_lines: List[str] = []
        doc_title = ""

        def _flush_section() -> None:
            nonlocal current_lines
            body = "\n".join(current_lines).strip()
            if body and not all(ln.strip().startswith("#") or set(ln.strip()) <= {"=", "-", "*"} for ln in body.splitlines() if ln.strip()):
                sections.append({
                    "heading": current_heading or doc_title,
                    "doc_title": doc_title,
                    "body": body,
                })
            current_lines = []

        for raw_ln in lines:
            stripped = raw_ln.strip()
            if not stripped or set(stripped) <= {"=", "-"}:
                if current_lines and current_lines[-1] != "":
                    current_lines.append("")
                continue

            if stripped.startswith("#"):
                clean_title = stripped.lstrip("# ").strip()
                if not doc_title and clean_title and not set(clean_title) <= {"=", "-", "*"}:
                    doc_title = clean_title
                current_lines.append(stripped)
                continue

            if self._LEVEL1_HEADER_RE.match(stripped) and not stripped.endswith("."):
                _flush_section()
                current_heading = stripped.strip("=-# ").strip()
                current_lines = [stripped]
            else:
                current_lines.append(stripped)

        _flush_section()
        return sections

    def _split_oversized_section(
        self, section_text: str, heading: str, source_name: str, start_idx: int, doc_title: str = ""
    ) -> List[Dict[str, Any]]:
        """Chia nhỏ một chuyên đề vượt quá `chunk_size` theo tiểu mục (3.1, 6.7...) hoặc đoạn văn, giữ nguyên heading."""
        lines = [ln.strip() for ln in section_text.split("\n")]
        sub_blocks: List[str] = []
        buf: List[str] = []
        for ln in lines:
            if self._LEVEL2_HEADER_RE.match(ln) and buf:
                block = "\n".join(buf).strip()
                if block:
                    sub_blocks.append(block)
                buf = [ln]
            else:
                buf.append(ln)
        if buf:
            block = "\n".join(buf).strip()
            if block:
                sub_blocks.append(block)

        # Nếu chưa đủ nhỏ (chỉ có 1 block lớn), fallback tách theo đoạn văn / câu
        if len(sub_blocks) == 1 and len(sub_blocks[0]) > self.chunk_size:
            sub_blocks = [p.strip() for p in re.split(r"\n\s*\n", section_text) if p.strip()]
            if len(sub_blocks) <= 1:
                sub_blocks = [ln for ln in lines if ln]

        out: List[Dict[str, Any]] = []
        cur: List[str] = []
        cur_len = 0
        heading_prefix = f"[{heading}]" if heading else ""

        def _flush(parts: List[str]) -> None:
            combined = "\n".join(parts).strip()
            if len(combined) < 30:
                return
            if heading_prefix and heading and heading not in combined[: len(heading) + 25]:
                combined = f"{heading}\n{combined}"
            out.append({
                "chunk_id": f"{source_name}#chunk_{start_idx + len(out) + 1}",
                "source": source_name,
                "heading": heading,
                "doc_title": doc_title,
                "text": combined,
            })

        for blk in sub_blocks:
            blk_len = len(blk)
            is_subtopic = bool(self._LEVEL2_HEADER_RE.match(blk))
            if blk_len > self.chunk_size:
                if cur:
                    _flush(cur)
                    cur, cur_len = [], 0
                sentences = re.split(r"(?<=[.!?。])\s+", blk)
                for sent in sentences:
                    if cur_len + len(sent) > self.chunk_size and cur:
                        _flush(cur)
                        cur = []
                        cur_len = 0
                    cur.append(sent)
                    cur_len += len(sent) + 1
            elif (is_subtopic and cur and cur_len > 140) or (cur_len + blk_len > self.chunk_size and cur):
                _flush(cur)
                cur = [blk]
                cur_len = blk_len
            else:
                cur.append(blk)
                cur_len += blk_len + 1

        if cur:
            _flush(cur)
        return out

    def split_text_into_chunks(self, text: str, source_name: str) -> List[Dict[str, Any]]:
        """Phân đoạn văn bản dài theo ranh giới chuyên đề/mục tự nhiên, không trộn lẫn các bệnh khác nhau.

        Tham số:
            text: Toàn bộ nội dung văn bản đã trích xuất từ file.
            source_name: Tên file nguồn để gắn metadata truy xuất.
        Trả về:
            Danh sách dict mỗi chunk có `chunk_id`, `source`, `heading` và `text`.
        """
        # Chuẩn hoá ký tự xuống dòng và khoảng trắng thừa
        text = re.sub(r"\r\n?", "\n", text)
        text = re.sub(r"[ \t]+", " ", text)

        sections = self._split_into_sections(text)
        # Nếu văn bản không có heading cấu trúc (plain prose / unit test sample), dùng cơ chế đoạn văn + overlap sạch
        if len(sections) <= 1 and not (sections and sections[0].get("heading")):
            raw_paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
            if not raw_paragraphs:
                raw_paragraphs = [text.strip()]

            chunks: List[Dict[str, Any]] = []
            current_content: List[str] = []
            current_length = 0

            for para in raw_paragraphs:
                para_len = len(para)
                if para_len > self.chunk_size:
                    sub_sentences = re.split(r"(?<=[.!?。])\s+", para)
                    for sentence in sub_sentences:
                        s_len = len(sentence)
                        if current_length + s_len > self.chunk_size and current_content:
                            combined = " ".join(current_content).strip()
                            if len(combined) >= 40:
                                chunks.append({
                                    "chunk_id": f"{source_name}#chunk_{len(chunks)+1}",
                                    "source": source_name,
                                    "heading": "",
                                    "text": combined,
                                })
                            overlap_text = self._extract_clean_overlap(combined)
                            current_content = [overlap_text, sentence] if overlap_text else [sentence]
                            current_length = sum(len(c) for c in current_content)
                        else:
                            current_content.append(sentence)
                            current_length += s_len
                else:
                    if current_length + para_len > self.chunk_size and current_content:
                        combined = "\n".join(current_content).strip()
                        if len(combined) >= 40:
                            chunks.append({
                                "chunk_id": f"{source_name}#chunk_{len(chunks)+1}",
                                "source": source_name,
                                "heading": "",
                                "text": combined,
                            })
                        overlap_text = self._extract_clean_overlap(combined)
                        current_content = [overlap_text, para] if overlap_text else [para]
                        current_length = sum(len(c) for c in current_content)
                    else:
                        current_content.append(para)
                        current_length += para_len

            if current_content:
                combined = "\n".join(current_content).strip()
                if len(combined) >= 30:
                    chunks.append({
                        "chunk_id": f"{source_name}#chunk_{len(chunks)+1}",
                        "source": source_name,
                        "heading": "",
                        "text": combined,
                    })
            return chunks

        # Nếu một chuyên đề có kích thước gần ngưỡng (<= chunk_size + chunk_overlap), giữ trọn trong 1 chunk để không làm đứt bước sơ cứu/quy trình.
        max_single_section = self.chunk_size + max(0, self.chunk_overlap)
        chunks = []
        for sec in sections:
            sec_body = sec["body"].strip()
            sec_heading = sec["heading"]
            sec_doc_title = sec.get("doc_title", "")
            if len(sec_body) <= max_single_section:
                if len(sec_body) >= 30:
                    chunks.append({
                        "chunk_id": f"{source_name}#chunk_{len(chunks)+1}",
                        "source": source_name,
                        "heading": sec_heading,
                        "doc_title": sec_doc_title,
                        "text": sec_body,
                    })
            else:
                sub_chunks = self._split_oversized_section(
                    sec_body, sec_heading, source_name, len(chunks), doc_title=sec_doc_title
                )
                chunks.extend(sub_chunks)
        return chunks

    @staticmethod
    def _read_text_file(path: Path) -> str:
        """Đọc nội dung file văn bản `.txt`/`.md`, tự động thử nhiều bảng mã tiếng Việt.

        Tham số:
            path: Đối tượng `Path` tới file cần đọc.
        Trả về:
            Chuỗi nội dung văn bản đã giải mã.
        """
        encodings = ["utf-8", "utf-8-sig", "cp1258", "latin-1"]
        for enc in encodings:
            # Thử lần lượt nhiều bảng mã khi mở file văn bản để tránh lỗi UnicodeDecodeError trên tài liệu tiếng Việt.
            try:
                with open(path, "r", encoding=enc) as f:
                    return f.read()
            except (UnicodeDecodeError, LookupError):
                continue
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            return f.read()

    @staticmethod
    def _read_pdf_file(path: Path, max_pages: int = 100) -> str:
        """Trích xuất văn bản an toàn từng trang từ file PDF bằng `pypdf`.

        Tham số:
            path: Đường dẫn file PDF.
            max_pages: Giới hạn số trang tối đa đọc mỗi file (mặc định 100).
        Trả về:
            Chuỗi văn bản nối từ các trang trích xuất thành công.
        """
        from pypdf import PdfReader

        # Bọc quá trình mở và đọc file PDF bằng PdfReader để xử lý file hỏng không làm sập trình nạp.
        try:
            reader = PdfReader(str(path))
            num_pages = min(len(reader.pages), max_pages)
            extracted: List[str] = []

            for idx in range(num_pages):
                # Bỏ qua từng trang PDF bị lỗi trích xuất văn bản để vẫn giữ được nội dung các trang còn lại.
                try:
                    page = reader.pages[idx]
                    page_text = page.extract_text() or ""
                    if page_text.strip():
                        extracted.append(page_text.strip())
                except Exception as e:
                    logger.warning("[DocLoader] Bỏ qua trang %d lỗi của file %s: %s", idx + 1, path.name, e)

            return "\n\n".join(extracted)
        except Exception as exc:
            logger.error("[DocLoader] Lỗi khi mở file PDF %s: %s", path.name, exc)
            return ""

    @staticmethod
    def _read_docx_file(path: Path) -> str:
        """Trích xuất văn bản từ file Word `.docx` bao gồm cả đoạn văn và bảng biểu.

        Tham số:
            path: Đường dẫn file `.docx`.
        Trả về:
            Nội dung văn bản ghép từ các đoạn và từng dòng bảng.
        """
        import docx

        doc = docx.Document(str(path))
        parts: List[str] = []

        for p in doc.paragraphs:
            if p.text.strip():
                parts.append(p.text.strip())

        for table in doc.tables:
            for row in table.rows:
                row_texts = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if row_texts:
                    parts.append(" | ".join(row_texts))

        return "\n\n".join(parts)

    @staticmethod
    def _read_xlsx_file(path: Path) -> str:
        """Trích xuất dữ liệu từng sheet từ bảng tính Excel `.xlsx` thành dạng văn bản đọc được.

        Tham số:
            path: Đường dẫn file `.xlsx`.
        Trả về:
            Chuỗi mô tả từng dòng theo cặp `Tên cột: Giá trị`.
        """
        import openpyxl

        wb = openpyxl.load_workbook(filename=str(path), read_only=True, data_only=True)
        parts: List[str] = []

        for sheet_name in wb.sheetnames:
            sheet = wb[sheet_name]
            headers: List[str] = []
            sheet_rows: List[str] = []

            for row in sheet.iter_rows(values_only=True):
                if not row or all(v is None or str(v).strip() == "" for v in row):
                    continue

                str_vals = [str(v).strip() if v is not None else "" for v in row]

                if not headers:
                    headers = str_vals
                    sheet_rows.append(f"### Sheet: {sheet_name}")
                    sheet_rows.append("Tiêu đề cột: " + " | ".join(headers))
                else:
                    row_items = []
                    for col_idx, val in enumerate(str_vals):
                        if val:
                            header_name = headers[col_idx] if col_idx < len(headers) and headers[col_idx] else f"Cột {col_idx+1}"
                            row_items.append(f"{header_name}: {val}")
                    if row_items:
                        sheet_rows.append("; ".join(row_items))

            if sheet_rows:
                parts.append("\n".join(sheet_rows))

        wb.close()
        return "\n\n".join(parts)

    @staticmethod
    def _read_xls_file(path: Path) -> str:
        """Trích xuất dữ liệu từng sheet từ bảng tính Excel định dạng cũ `.xls` qua `xlrd`.

        Tham số:
            path: Đường dẫn file `.xls`.
        Trả về:
            Chuỗi mô tả từng dòng theo tên cột tương ứng.
        """
        import xlrd

        wb = xlrd.open_workbook(filename=str(path))
        parts: List[str] = []

        for sheet_idx in range(wb.nsheets):
            sheet = wb.sheet_by_index(sheet_idx)
            if sheet.nrows == 0:
                continue

            headers: List[str] = []
            sheet_rows: List[str] = [f"### Sheet: {sheet.name}"]

            for r in range(sheet.nrows):
                row_vals = sheet.row_values(r)
                str_vals = [str(v).strip() if v is not None else "" for v in row_vals]
                if all(not v for v in str_vals):
                    continue

                if not headers:
                    headers = str_vals
                    sheet_rows.append("Tiêu đề cột: " + " | ".join(headers))
                else:
                    row_items = []
                    for col_idx, val in enumerate(str_vals):
                        if val:
                            header_name = headers[col_idx] if col_idx < len(headers) and headers[col_idx] else f"Cột {col_idx+1}"
                            row_items.append(f"{header_name}: {val}")
                    if row_items:
                        sheet_rows.append("; ".join(row_items))

            if sheet_rows:
                parts.append("\n".join(sheet_rows))

        return "\n\n".join(parts)


# Singleton instance
default_document_loader = DocumentLoader()
