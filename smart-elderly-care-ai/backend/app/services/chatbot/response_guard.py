# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: response_guard.py (services/chatbot)
- Vai trò: Lớp bảo vệ đầu vào và đầu ra cho chatbot (chặn chửi thề, spam ký tự vô nghĩa, câu hỏi ngoài phạm vi y tế, và ẩn thông tin nhạy cảm khi trả lời).
- Ai gọi / Nơi sử dụng: ChatbotRAGService (`rag_service.py`) gọi trước khi xử lý truy vấn và sau khi nhận văn bản trả lời từ LLM.
- Luồng dữ liệu: Câu hỏi vào -> chuẩn hóa teencode/leetspeak & kiểm tra từ vựng hợp lệ -> từ chối lịch sự nếu sai phạm vi/tục tĩu; phản hồi ra -> giải mã HTML, che SĐT cá nhân và xóa vết rò rỉ system prompt.
"""
from __future__ import annotations

import html
import re
import unicodedata
from typing import Tuple


# Thuật ngữ chuyên môn y tế, sức khỏe, chăm sóc người cao tuổi, sinh hiệu và hồ sơ bệnh án (dùng để kiểm tra phạm vi câu hỏi)
MEDICAL_DOMAIN_TERMS = frozenset({
    # Sức khỏe chung, khám chữa bệnh, hệ thống y tế
    "sức khỏe", "y tế", "y khoa", "bệnh", "triệu chứng", "dấu hiệu", "nguyên nhân", "biến chứng",
    "chẩn đoán", "điều trị", "chữa", "phòng ngừa", "phòng bệnh", "sơ cứu", "cấp cứu", "khẩn cấp",
    "bác sĩ", "điều dưỡng", "y tá", "bệnh viện", "phòng khám", "trạm y tế", "khám", "tái khám",
    "lịch khám", "lịch hẹn", "hồ sơ", "bệnh án", "tiền sử", "bệnh nền", "vượt ngưỡng", "cảnh báo",
    "sự cố", "tư vấn sức khỏe", "chăm sóc", "lão khoa", "người cao tuổi", "người già",
    # Thuốc, tiêm chủng, sinh hiệu, thiết bị
    "thuốc", "đơn thuốc", "kê đơn", "liều", "uống thuốc", "tác dụng phụ", "tiêm", "vắc xin", "vacxin",
    "vaccine", "tiêm chủng", "tiêm phòng", "kháng sinh", "giảm đau", "hạ sốt", "an thần", "lợi tiểu",
    "đông máu", "huyết khối", "insulin", "canxi", "vitamin", "kali", "natri",
    "nhịp tim", "huyết áp", "spo2", "oxy", "thân nhiệt", "nhiệt độ", "đường huyết", "mỡ máu",
    "cholesterol", "sinh hiệu", "chỉ số", "xét nghiệm", "siêu âm", "x-quang", "đo lại",
    "vòng đeo tay", "vòng tay", "đồng hồ thông minh", "máy đo", "nhiệt kế",
    # Triệu chứng & bộ phận cơ thể
    "đau", "nhức", "mỏi", "sốt", "ho", "cảm", "cúm", "viêm", "nhiễm", "nhiễm trùng", "sưng",
    "ngứa", "nổi mẩn", "dị ứng", "loét", "tì đè", "chảy máu", "bầm", "vết thương",
    "khó thở", "hụt hơi", "tức ngực", "hồi hộp", "chóng mặt", "hoa mắt", "choáng", "ngất", "xỉu",
    "té", "ngã", "gãy xương", "bong gân", "mất ngủ", "khó ngủ", "buồn nôn", "nôn", "tiêu chảy",
    "táo bón", "đầy hơi", "ợ chua", "khó tiêu", "trào ngược", "sặc", "khó nuốt", "nuốt nghẹn",
    "biếng ăn", "chán ăn", "sụt cân", "suy nhược", "mệt", "mệt mỏi", "tê", "yếu liệt", "liệt",
    "méo miệng", "nói ngọng", "lú lẫn", "sảng", "sa sút trí tuệ", "trí nhớ", "run", "phù",
    "tiểu đêm", "bí tiểu", "tiểu buốt", "tiểu rắt", "ù tai", "nghẹt mũi", "sổ mũi", "khàn tiếng",
    "tím tái", "hạ thân nhiệt", "sốc nhiệt", "say nắng", "khò khè", "đầu", "mắt", "tai", "mũi",
    "họng", "răng", "cổ", "vai gáy", "lưng", "ngực", "tim", "phổi", "dạ dày", "bao tử", "gan",
    "thận", "bụng", "đại tràng", "khớp", "xương", "gối", "cột sống", "não", "mạch máu",
    # Bệnh lý phổ biến & theo mùa/vùng
    "tiểu đường", "đái tháo đường", "tăng huyết áp", "tụt huyết áp", "đột quỵ", "tai biến",
    "nhồi máu", "suy tim", "rung nhĩ", "copd", "hen", "viêm phổi", "gout", "gút", "thoái hóa",
    "loãng xương", "parkinson", "alzheimer", "trầm cảm", "sốt xuất huyết", "dengue", "sốt rét",
    "sốt mò", "whitmore", "zona", "lao", "bụi mịn", "nồm ẩm", "xâm nhập mặn", "vàng da",
    # Dinh dưỡng & sinh hoạt bảo vệ sức khỏe người già
    "dinh dưỡng", "thực phẩm", "ăn kiêng", "kiêng", "kỵ", "bồi bổ", "tập thể dục", "dưỡng sinh",
    "thái cực quyền", "tắm rửa", "vệ sinh", "nên ăn", "không nên ăn", "không nên kết hợp",
    "115", "911", "112", "119",
})

UNACCENTED_MEDICAL_DOMAIN_TERMS = frozenset({
    "suc khoe", "y te", "y khoa", "trieu chung", "dau hieu", "cap cuu", "so cuu", "benh",
    "thuoc", "don thuoc", "uong thuoc", "bac si", "benh vien", "phong kham", "lich kham",
    "tai kham", "ho so", "benh an", "tien su", "vuot nguong", "canh bao", "su co",
    "nhip tim", "huyet ap", "duong huyet", "mo mau", "than nhiet", "nhiet do", "sinh hieu",
    "chi so", "spo2", "te nga", "bi nga", "chong mat", "dau dau", "dau bung", "dau nguc",
    "dau lung", "dau khop", "dau rang", "dau mat", "mo mat", "kho tho", "tuc nguc",
    "dot quy", "tai bien", "tieu duong", "suy tim", "tao bon", "tieu chay", "mat ngu",
    "kho ngu", "buon non", "sot xuat huyet", "viem phoi", "tiem chung", "vac xin",
    "nguoi gia", "nguoi cao tuoi", "cham soc", "dinh duong", "thuc pham", "an kieng",
    "kieng an", "do lai", "vong tay", "dong ho", "sot", "ho",
    # Tiếng Anh
    "health", "medical", "medicine", "medication", "drug", "pill", "dose", "symptom",
    "disease", "pain", "ache", "fever", "cough", "dizzy", "fall", "heart", "blood pressure",
    "sugar", "diabetes", "stroke", "spo2", "oxygen", "temperature", "vitals", "doctor",
    "hospital", "clinic", "appointment", "profile", "elderly", "senior", "caregiver",
    "diet", "nutrition", "sleep", "emergency", "vaccine", "allergy",
})

FOLLOWUP_CARE_CUES = frozenset({
    "ngoài ra", "kèm", "thêm", "uống", "ăn", "kiêng", "bao lâu", "mấy ngày", "mấy lần",
    "làm sao", "làm gì", "có sao không", "nguy hiểm", "đi viện", "đo lại", "xử lý", "chữa",
    "also", "what about", "how long", "should", "can i",
})


def _strip_accents(text: str) -> str:
    clean = text.lower().replace("đ", "d")
    return "".join(c for c in unicodedata.normalize("NFD", clean) if unicodedata.category(c) != "Mn")


# Từ khóa kỹ thuật / công nghệ / chế tạo / robot / giải trí ngoài phạm vi y tế
NON_MEDICAL_KEYWORDS = [
    # Công nghệ, lập trình
    "code", "lập trình", "viết code", "viết script", "chức năng thêm mới", "tính năng mới",
    "html", "css", "javascript", "python", "fastapi", "react", "flutter", "sql", "git",
    "github", "backend", "frontend", "api", "database", "docker", "thuật toán",
    # Robot, máy móc, cơ khí, phần cứng
    "robot", "tạo robot", "chế tạo", "máy móc", "thiết bị tự động", "lắp ráp",
    "mạch điện", "vi điều khiển", "arduino", "raspberry",
    # Nghệ thuật, văn thơ, giải trí
    "làm thơ", "viết văn", "bài toán", "giải phương trình", "chơi game", "thời tiết hôm nay",
    "giá vàng", "tỷ giá", "chứng khoán", "bóng đá", "vẽ tranh", "chỉnh sửa ảnh", "photoshop"
]

# Các cụm từ tuyệt đối ngoài phạm vi y tế (kể cả khi có lẫn từ khác)
ABSOLUTE_OUT_OF_SCOPE_PHRASES = [
    "tạo robot", "chế tạo robot", "làm robot", "thiết kế robot", "tạo cho tôi robot",
    "viết code", "viết script", "lập trình phần mềm", "giải bài toán", "giải phương trình",
    "làm thơ", "viết văn", "dự báo thời tiết", "tạo game"
]

# Từ khóa y tế bắt buộc để phân biệt (nếu có từ này thì không coi là out-of-scope)
MEDICAL_KEYWORDS = [
    "sức khỏe", "bệnh", "thuốc", "đau", "nhức", "mỏi", "sốt", "tim", "huyết áp",
    "spo2", "đường huyết", "cụ", "ông", "bà", "bác sĩ", "khám", "cấp cứu", "ngã",
    "chóng mặt", "mất ngủ", "ăn kém", "tiêu hóa", "viêm", "khớp", "ngực", "khó thở"
]

# Từ vựng thông dụng tiếng Việt và tiếng Anh dùng để xác thực câu hỏi có nghĩa (ngăn chặn ký tự bậy, spam bàn phím)
COMMON_VOCABULARY = {
    # Đại từ & nhân xưng
    "tôi", "tao", "mình", "bạn", "anh", "chị", "em", "ông", "bà", "cụ", "bố", "mẹ", "ba", "má", "con", "cháu", "bác", "chú", "cô", "dì", "người", "ai",
    # Trợ từ, hư từ, liên từ & từ nghi vấn
    "là", "và", "hoặc", "hay", "nhưng", "mà", "nếu", "thì", "vì", "do", "nên", "được", "bị", "phải", "cần", "có", "không", "chưa", "chẳng", "gì", "sao", "nào", "đâu", "mấy", "bao", "nhiêu", "thế", "như", "đã", "đang", "sẽ", "rồi", "vừa", "mới", "lại", "rất", "quá", "lắm", "hơi", "khá",
    # Động từ thông dụng
    "làm", "đi", "về", "ăn", "uống", "ngủ", "nghỉ", "nằm", "ngồi", "đứng", "dậy", "xem", "cho", "hỏi", "giúp", "chăm", "sóc", "biết", "thấy", "nghe", "nhìn", "bảo", "dặn", "gọi", "đo", "kiểm", "tra",
    # Triệu chứng & bệnh lý
    "đau", "nhức", "mỏi", "sốt", "ho", "sổ", "mũi", "nghẹt", "khó", "thở", "mệt", "ngất", "xỉu", "té", "ngã", "chóng", "mặt", "choáng", "nôn", "buồn", "mửa", "tiêu", "chảy", "táo", "bón", "tiểu", "đái", "ỉa", "da", "ngứa", "dị", "ứng", "viêm", "loét", "khớp", "xương", "cơ", "tim", "mạch", "huyết", "áp", "đường", "máu", "spo2", "oxy", "nhiệt", "độ", "thuốc", "khám", "viện", "bệnh", "sĩ", "tá", "dưỡng",
    # Bộ phận cơ thể
    "đầu", "mắt", "tai", "họng", "răng", "miệng", "cổ", "vai", "gáy", "lưng", "ngực", "bụng", "hông", "tay", "chân", "gối", "ngón", "bàn",
    # Đời sống & dinh dưỡng
    "nước", "cháo", "cơm", "sữa", "canxi", "vitamin", "rau", "thịt", "cá", "muối", "chăn", "mền", "giường", "nhà", "lịch", "hẹn", "tốt", "xấu", "ổn", "nguy", "hiểm",
    # Phân tích, sinh hiệu, đo lường & thiết bị
    "phân", "tích", "sinh", "hiệu", "hiện", "tại", "của", "thuộc", "về", "với", "cho", "sức", "khỏe",
    "chỉ", "số", "đánh", "giá", "tổng", "quan", "toàn", "diện", "tình", "hình", "trạng", "báo", "cáo", "theo", "dõi",
    "thiết", "bị", "vòng", "đeo", "tay", "đồng", "hồ", "pin", "sạc", "kết", "nối",
    # Họ tên thông dụng Việt Nam
    "nguyễn", "văn", "thị", "trần", "lê", "phạm", "hoàng", "huỳnh", "phan", "vũ", "võ", "đặng", "bùi", "đỗ", "hồ", "ngô", "dương", "lý", "đào", "đoàn",
    # Thời gian & mốc đo
    "hôm", "nay", "qua", "kia", "tuần", "tháng", "năm", "ngày", "đêm", "giờ", "phút", "giây", "sáng", "trưa", "chiều", "tối", "gần", "nhất", "lúc", "này", "bây",
    # Thuộc tính & trạng thái chỉ số
    "nhịp", "nồng", "đo", "đường", "đoán", "kết", "quả", "định", "bình", "thường", "bất", "cao", "thấp", "tăng", "giảm", "nhanh", "chậm", "vượt", "ngưỡng", "cảnh", "an",
    # Tiếng Anh thông dụng
    "hello", "hi", "help", "please", "doctor", "hospital", "pain", "sick", "fever", "cough", "pressure", "heart", "fall", "emergency", "what", "how", "why", "can", "is", "are", "my", "he", "she", "grandpa", "grandma"
}

# Tập từ vựng bỏ dấu để nhận diện người cao tuổi gõ không dấu (unaccented Vietnamese)
_UNACCENTED_COMMON_VOCAB: set[str] = set()
for _w in COMMON_VOCABULARY:
    _clean = _w.lower().replace("đ", "d")
    _clean = "".join(c for c in unicodedata.normalize("NFD", _clean) if unicodedata.category(c) != "Mn")
    _UNACCENTED_COMMON_VOCAB.add(_clean.strip())

PROMPT_LEAK_PATTERNS = [
    r"[-=]{3,}\s*MỤC\s*\d*[:\s]*NGUYÊN TẮC BR-5[^\n]*[-=]{3,}?",
    r"[-=]{3,}\s*NGUYÊN TẮC\s*BR-5[^\n]*",
    r"\[CLINICAL CONTEXT\]",
    r"\[HỒ SƠ NGƯỜI CAO TUỔI\]",
    r"\[REAL-TIME SENSOR READINGS\]",
    r"\[DỮ LIỆU SINH HIỆU THỜI GIAN THỰC TỪ THIẾT BỊ\]",
    r"\[RETRIEVED GERIATRIC GUIDELINES\]",
    r"\[TRI THỨC TRÍCH XUẤT TỪ CẨM NANG Y KHOA LÃO KHOA\]",
    r"\[DRAFT RESPONSE FROM AI 1 TO AUDIT\]",
    r"\[BẢN THẢO CÂU TRẢ LỜI TỪ AI 1 CẦN THẨM ĐỊNH\]",
    r"MANDATORY CLINICAL PRINCIPLES",
    r"NGUYÊN TẮC HOẠT ĐỘNG BẮT BUỘC",
]

# Danh mục từ ngữ tục tĩu, chửi thề, xúc phạm (Tiếng Việt, Tiếng Anh & Teencode)
PROFANITY_PHRASES = [
    r"\bđù\s+má\b", r"\bdu\s+ma\b", r"\bá\s+đù\b", r"\ba\s+du\b", r"\bá\s+dù\b",
    r"\bđụ\s+má\b", r"\bđụ\s+mẹ\b", r"\bdu\s+me\b", r"\bđịt\s+mẹ\b", r"\bdit\s+me\b",
    r"\bmẹ\s+mày\b", r"\bcon\s+mẹ\s+mày\b", r"\bmả\s+cha\b", r"\bmẹ\s+kiếp\b",
    r"\btiên\s+sư\b", r"\bvãi\s+lồn\b", r"\bvai\s+lon\b", r"\bvãi\s+cả\s+lồn\b",
    r"\bchó\s+đẻ\b", r"\bcho\s+de\b", r"\bóc\s+chó\b", r"\boc\s+cho\b", r"\bóc\s+lợn\b",
    r"\bngu\s+như\s+bò\b", r"\bđồ\s+chó\b", r"\bthằng\s+chó\b", r"\bcon\s+chó\b",
    r"\bđồ\s+khốn\b", r"\bđồ\s+rác\b", r"\bmất\s+dạy\b", r"\bmat\s+day\b",
    r"\bvô\s+học\b", r"\bvo\s+hoc\b", r"\bsúc\s+vật\b", r"\bsuc\s+vat\b",
    r"\bcon\s+đĩ\b", r"\bcon\s+di\b", r"\bcâm\s+mồm\b", r"\bim\s+mồm\b",
    r"\bđồ\s+lưu\s+manh\b", r"\bbố\s+láo\b", r"\bláo\s+toét\b",
    r"\bson\s+of\s+a\s+bitch\b", r"\bpissed\s+off\b", r"\bmother\s*fucker\b",
]

PROFANITY_WORDS = [
    r"\b(địt|dit|d1t|đ!t|đụ|du|đéo|deo|đếch|dech|đệch)\b",
    r"\b(lồn|lon|l0n|cặc|cac|c@c|buồi|buoi)\b",
    r"\b(đm|dmm|đmm|dm|dcm|đcm|dkm|đkm|đcmm|cmm|cmn|ccmm|vcl|vkl|vl|clgt|đb)\b",
    r"\b(khốn\s+nạn|khon\s+nan)\b",
    r"\b(đĩ|điếm|thằng\s+ranh)\b",
    r"\b(fuck|fucking|fucker|fuk|fck|fvck|wtf|stfu)\b",
    r"\b(shit|bullshit|sh1t|crap)\b",
    r"\b(dick|d1ck|pussy|cunt|twat)\b",
    r"\b(asshole|a\$\$hole|arse|bollocks|wanker|tosser)\b",
    r"\b(bitch|b!tch|bastard|whore|slut)\b",
    r"\b(dumbass|jackass|douchebag)\b",
]

COMPILED_PROFANITY_PATTERNS = [
    re.compile(p, re.IGNORECASE) for p in PROFANITY_PHRASES + PROFANITY_WORDS
]


class ResponseGuard:
    """Bộ kiểm duyệt và bảo vệ phản hồi y tế."""

    @staticmethod
    def normalize_profanity_text(text: str) -> str:
        """Chuẩn hóa ký tự teencode, leetspeak, lặp âm để nhận diện từ tục tĩu."""
        t = text.lower()
        t = re.sub(r"[@]", "a", t)
        t = re.sub(r"[!1]", "i", t)
        t = re.sub(r"[0]", "o", t)
        t = re.sub(r"[\$]", "s", t)
        t = re.sub(r"[\*\.\-_/]", "", t)
        # Rút gọn ký tự lặp (ví dụ: địtttt -> địt, fuuuuck -> fuck, vlll -> vl)
        t = re.sub(r"(.)\1{2,}", r"\1", t)
        return t

    @classmethod
    def is_profane(cls, question: str) -> bool:
        """
        Nhận diện từ ngữ tục tĩu, chửi thề, lăng mạ, teencode hoặc biến thể né lọc.
        Bảo đảm không bắt nhầm thuật ngữ y khoa (ví dụ: cocktail, ung thư vú, chăm sóc).
        """
        q = question.strip()
        if not q:
            return False

        norm = cls.normalize_profanity_text(q)
        q_lower = q.lower()

        for p in COMPILED_PROFANITY_PATTERNS:
            if p.search(norm) or p.search(q_lower):
                return True

        # Kiểm tra thêm biến thể không dấu (unaccented Vietnamese)
        unacc = "".join(
            c for c in unicodedata.normalize("NFD", norm.replace("đ", "d"))
            if unicodedata.category(c) != "Mn"
        )
        for p in COMPILED_PROFANITY_PATTERNS:
            if p.search(unacc):
                return True

        return False

    @staticmethod
    def format_profane_response(language: str = "vi") -> str:
        """Phản hồi lịch sự từ chối ngôn từ thiếu chuẩn mực và yêu cầu giao tiếp lịch sự."""
        if language == "en":
            return (
                "SmartCare Healthcare Assistant does not accept profane, offensive, or inappropriate language.\n\n"
                "Please communicate politely and courteously so that I can provide the best medical guidance and elderly care support."
            )
        return (
            "Dạ, hệ thống Trợ lý Y tế SmartCare không chấp nhận ngôn từ tục tĩu, thô thiển hoặc thiếu chuẩn mực.\n\n"
            "Bạn vui lòng sử dụng ngôn từ lịch sự, văn minh để Bác sĩ Trợ lý Y tế SmartCare có thể hỗ trợ và tư vấn sức khỏe cho người thân chu đáo nhất nhé!"
        )

    @staticmethod
    def is_gibberish_or_spam(question: str, has_resolved_entities: bool = False) -> bool:
        """
        Nhận diện chuỗi ký tự vô nghĩa, gõ nhầm, spam bàn phím hoặc chuỗi không có nghĩa.
        Ví dụ: ".ưef", "12314234235324", "asdfghjk", "????", ".......", "abc xyz".
        Nếu câu đã nhận diện được thực thể y tế (tên thuốc, thiết bị) thì không coi là vô nghĩa.
        """
        if has_resolved_entities:
            return False

        q = question.strip()
        if not q or len(q) < 2:
            return True

        # 0. Kiểm tra nhanh: Nếu câu chứa các cụm từ y tế / sinh hiệu / người cao tuổi quen thuộc -> Tuyệt đối không coi là vô nghĩa
        HEALTH_CUES = [
            "sinh hiệu", "sinh hieu", "chỉ số", "chi so", "nhịp tim", "nhip tim",
            "huyết áp", "huyet ap", "thân nhiệt", "than nhiet", "spo2", "oxy",
            "té ngã", "te nga", "uống thuốc", "uong thuoc", "đơn thuốc", "don thuoc",
            "bác sĩ", "bac si", "lịch khám", "lich kham", "phân tích", "phan tich",
            "sức khỏe", "suc khoe", "kiểm tra", "kiem tra", "đánh giá", "danh gia",
            "nguyễn", "văn", "thị", "trần", "lê", "phạm"
        ]
        q_lower = q.lower()
        if any(cue in q_lower for cue in HEALTH_CUES):
            return False

        # 1. Dãy số thuần túy (ví dụ: "12314234235324", "9999999")
        if q.isdigit():
            return True

        # 2. Toàn bộ là ký tự đặc biệt / dấu câu (ví dụ: "???", "....", "!!!")
        if not re.search(r"[\w\d]", q, flags=re.UNICODE):
            return True

        # 3. Ký tự lặp lại liên tiếp 4 lần trở lên (ví dụ: "aaaaaaa", ".....")
        if re.match(r"^(.)\1{3,}$", q):
            return True

        # 4. Tách các từ trong câu
        words = re.findall(r"[a-zA-Z\u00C0-\u024F\u1EA0-\u1EF9]+", q.lower())
        if not words:
            # Nếu không có từ nào, kiểm tra xem có phải chỉ số huyết áp "120/80" không
            if re.match(r"^\s*\d{2,3}\s*/\s*\d{2,3}\s*$", q):
                return False
            return True

        # 5. Kiểm tra tính hợp lệ của từ ngữ (Từ vựng tiếng Việt có dấu, không dấu & y tế)
        VIETNAMESE_TONE_PATTERN = re.compile(
            r"[áàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]", re.IGNORECASE
        )

        def _is_valid_word(w: str) -> bool:
            """Kiểm tra một từ có nằm trong từ vựng tiếng Việt/Anh chuẩn hoặc có dấu thanh hợp lệ hay không."""
            if w in COMMON_VOCABULARY:
                return True
            if VIETNAMESE_TONE_PATTERN.search(w):
                return True
            w_no_acc = "".join(c for c in unicodedata.normalize("NFD", w.replace("đ", "d")) if unicodedata.category(c) != "Mn")
            return w_no_acc in _UNACCENTED_COMMON_VOCAB

        valid_words_count = sum(1 for w in words if _is_valid_word(w))

        # Với câu cực ngắn (1 đến 2 từ), bắt buộc phải có ít nhất 1 từ hợp lệ
        # Ví dụ: ".ưef" -> words=['ưef'], valid=0 -> True (gibberish)
        # "sốt" -> words=['sốt'], valid=1 -> False (hợp lệ)
        # "đau chân" -> words=['đau', 'chân'], valid=2 -> False (hợp lệ)
        if len(words) <= 2:
            return valid_words_count == 0

        # Với câu từ 3 từ trở lên: nếu tỉ lệ từ có nghĩa quá thấp (< 25%) thì coi là spam/keyboard mash
        if (valid_words_count / len(words)) < 0.25:
            return True

        return False

    @staticmethod
    def format_gibberish_response(language: str = "vi") -> str:
        """Phản hồi lịch sự yêu cầu người dùng gửi câu hỏi rõ ràng hơn."""
        if language == "en":
            return (
                "I could not understand the input or characters you provided.\n\n"
                "Please enter a clear question regarding health, symptoms, or elderly care "
                "so that SmartCare AI can assist you effectively."
            )
        return (
            "Dạ, tôi chưa hiểu rõ câu hỏi hoặc dãy ký tự bạn vừa gửi.\n\n"
            "Bạn vui lòng đặt câu hỏi rõ ràng hơn về tình trạng sức khỏe, triệu chứng bệnh lý hoặc "
            "hướng dẫn chăm sóc người cao tuổi để Bác sĩ Trợ lý Y tế SmartCare có thể hỗ trợ bạn chu đáo nhất nhé!"
        )

    @staticmethod
    def is_out_of_scope(question: str) -> bool:
        """
        Xác định xem câu hỏi của người dùng có nằm ngoài phạm vi y tế/chăm sóc lão khoa hay không.
        Ví dụ: "code chức năng thêm mới", "tạo cho tôi robot" -> True.
        """
        q = question.strip().lower()
        if not q:
            return False

        # Kiểm tra cụm từ tuyệt đối ngoài phạm vi
        if any(phrase in q for phrase in ABSOLUTE_OUT_OF_SCOPE_PHRASES):
            return True

        # Kiểm tra xem có từ khóa ngoài phạm vi không
        has_non_medical = any(kw in q for kw in NON_MEDICAL_KEYWORDS)
        if not has_non_medical:
            return False

        # Nếu có từ khóa y tế đi kèm (ví dụ: "chức năng đo nhịp tim"), coi là hợp lệ
        has_medical = any(med in q for med in MEDICAL_KEYWORDS)
        return not has_medical

    @classmethod
    def is_medical_or_care_query(
        cls,
        question: str,
        normalized_q: str = "",
        has_resolved_entities: bool = False,
        matched_patient: bool = False,
        chat_history: list | None = None,
    ) -> bool:
        """Xác định câu hỏi có thực sự liên quan đến chuyên môn y tế, sinh hiệu, chăm sóc hoặc hồ sơ người cao tuổi không."""
        if has_resolved_entities or matched_patient:
            return True

        q = (question or "").strip().lower()
        norm = (normalized_q or "").strip().lower()
        combined = f"{q} {norm}".strip()
        if not combined:
            return False

        # Kiểm tra từ khóa y tế có dấu theo ranh giới từ/cụm từ
        for term in MEDICAL_DOMAIN_TERMS:
            if re.search(rf"(?<!\w){re.escape(term)}(?!\w)", combined):
                return True

        # Kiểm tra biến thể không dấu & tiếng Anh
        combined_unacc = _strip_accents(combined)
        for term in UNACCENTED_MEDICAL_DOMAIN_TERMS:
            if re.search(rf"(?<!\w){re.escape(term)}(?!\w)", combined_unacc):
                return True

        # Câu hỏi tiếp nối hợp lệ ngay sau một lượt hỏi y tế trước đó
        if chat_history:
            has_prior_medical = any(
                m.get("sender") == "user"
                and m.get("text")
                and m.get("text").strip().lower() != q
                and cls.is_medical_or_care_query(m.get("text", ""), chat_history=None)
                for m in chat_history[-4:]
            )
            if has_prior_medical and any(
                re.search(rf"(?<!\w){re.escape(cue)}(?!\w)", combined)
                for cue in FOLLOWUP_CARE_CUES
            ):
                return True

        return False

    @staticmethod
    def format_non_medical_response(language: str = "vi") -> str:
        """Phản hồi khi câu hỏi nằm ngoài chuyên môn y tế hoặc trợ lý chưa hiểu rõ ý định y khoa."""
        if language == "en":
            return (
                "Hello, I am **SmartCare AI Medical Assistant**.\n\n"
                "I did not clearly understand your message, or it falls outside my medical expertise. "
                "Please ask a question related to health, symptoms, medications, elderly care, "
                "or vital signs so I can assist you accurately."
            )
        return (
            "Dạ, tôi là **Trợ lý Y tế AI SmartCare**.\n\n"
            "Tôi chưa rõ câu hỏi của bạn hoặc nội dung này không thuộc chuyên môn y tế. "
            "Bạn vui lòng đặt câu hỏi liên quan đến **y tế, triệu chứng bệnh lý, dùng thuốc, "
            "dinh dưỡng hoặc sinh hiệu/hồ sơ người cao tuổi** để tôi hỗ trợ chính xác nhé!"
        )

    @staticmethod
    def format_out_of_scope_response(language: str = "vi") -> str:
        """Thông báo lịch sự và định hướng người dùng về phạm vi hỗ trợ y tế chuyên sâu của SECA."""
        if language == "en":
            return (
                "Hello! I am **SmartCare AI**, an assistant specialized exclusively in **Geriatric Health & Elderly Care**.\n\n"
                "Your request appears to be outside my medical scope (such as software programming, robotics creation, or general non-health topics).\n\n"
                "I am here to assist you with:\n"
                "• **Home care guidance & symptom analysis**: First aid for falls, pressure ulcer prevention, geriatric nutrition.\n"
                "• **Wearable telemetry monitoring**: Real-time heart rate, SpO₂, body temperature, and fall detection alerts.\n"
                "• **Safe medication guidance & doctor visits**: Medication safety rules and coordinating upcoming clinic appointments.\n\n"
                "Please feel free to ask any question regarding the health and well-being of your elderly loved one!"
            )

        return (
            "Dạ, xin chào bạn! Tôi là **Bác sĩ Trợ lý Y tế SmartCare AI**, chuyên gia hỗ trợ **Y tế và Chăm sóc sức khỏe người cao tuổi** trong gia đình.\n\n"
            "Yêu cầu của bạn hiện chưa thuộc phạm vi chuyên môn y tế của tôi (như lập trình phần mềm, viết mã code, chế tạo robot hoặc các lĩnh vực công nghệ ngoài sức khỏe).\n\n"
            "Tôi luôn sẵn sàng đồng hành cùng bạn để:\n"
            "• **Hướng dẫn chăm sóc & sơ cứu tại nhà**: Chăm sóc khi nhức mỏi, chóng mặt, té ngã, chế độ ăn cho bệnh mãn tính.\n"
            "• **Theo dõi sinh hiệu thông minh**: Kiểm tra nhịp tim, SpO₂, thân nhiệt và cảnh báo bất thường từ vòng đeo tay.\n"
            "• **Dùng thuốc an toàn**: Giải thích công dụng, nhắc nhở an toàn thuốc và kết nối lịch khám với bác sĩ gia đình.\n\n"
            "Bạn vui lòng đặt câu hỏi liên quan đến sức khỏe người thân để tôi hỗ trợ chu đáo nhất nhé!"
        )

    @classmethod
    def sanitize_response(cls, text: str) -> str:
        """Làm sạch câu trả lời trước khi gửi người dùng: giải mã HTML, che số điện thoại cá nhân và xóa dấu vết system prompt.

        Tham số:
            text: Chuỗi phản hồi thô từ LLM hoặc bộ tổng hợp cục bộ.
        Trả về:
            Chuỗi Markdown sạch, an toàn quyền riêng tư.
        """
        if not text:
            return ""

        # 1. Unescape HTML
        content = html.unescape(text)

        # 2. Xóa các ký tự escape Markdown thừa không cần thiết
        content = re.sub(r"\\([*_\-#`])", r"\1", content)

        # 3. Ẩn số điện thoại cá nhân (bảo vệ quyền riêng tư người dùng và bác sĩ)
        # Giữ lại số cấp cứu 115 công cộng; ẩn số điện thoại di động/cố định từ 9-11 chữ số
        content = re.sub(
            r"(?i)(?:sđt|số điện thoại|phone|tel)[\s:]*(\+?84|0)?(?:[\s\.\-]?\d){8,11}",
            "Liên hệ qua nút 'Gọi bác sĩ' trên ứng dụng",
            content
        )
        content = re.sub(
            r"(?:\+?84|0)(?:[\s\.\-]?\d){8,11}",
            "[Đã ẩn vì bảo mật - Kết nối qua ứng dụng]",
            content
        )

        # 4. Loại bỏ các đoạn rò rỉ prompt hệ thống
        for pattern in PROMPT_LEAK_PATTERNS:
            content = re.sub(pattern, "", content, flags=re.IGNORECASE)

        # 5. Chuẩn hóa khoảng trắng
        content = re.sub(r"[ \t]+", " ", content)
        content = re.sub(r"\n{3,}", "\n\n", content)

        return content.strip()

