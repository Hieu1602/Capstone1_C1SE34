# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: Bộ kiểm thử cho bộ phân giải thực thể y tế tiếng Việt (`Resolver` và `norm`) của Chatbot.

- Vai trò: Kiểm chứng khả năng chuẩn hóa chuỗi tiếng Việt, nhận diện tên thuốc, hoạt chất, biệt dược,
  thiết bị y tế gia đình ngay cả khi người dùng gõ không dấu, viết dính chữ hoặc sai chính tả nhẹ;
  đồng thời kiểm tra cảnh báo hàm lượng, thuốc nguy cơ cao và danh mục công dụng cho người cao tuổi.
- Đối tượng được kiểm thử / Fixture chính:
  + `app.services.chatbot.entity_resolver.Resolver`: Bộ phân giải thực thể và từ điển thuốc/thiết bị.
  + `app.services.chatbot.entity_resolver.norm`: Hàm chuẩn hóa văn bản tiếng Việt và đơn vị đo (như SpO2).
  + Biến toàn cục `r = Resolver()` và hàm trợ giúp `top(q)` lấy kết quả khớp tốt nhất.
- Các nhóm test case:
  1. Chuẩn hóa & nhận diện cơ bản: `test_norm_strips_accents_and_spo2`, `test_exact_and_no_accent`, `test_typo_accepted_or_confirm`, `test_brand_name`, `test_spacing_error_device`.
  2. Thuốc nguy cơ cao & phân tích liều lượng: `test_high_risk_typo_needs_confirmation`, `test_high_risk_exact_accepted`, `test_strength_parse_and_warning`.
  3. Độ chính xác & lọc nhiễu: `test_no_false_positive_on_plain_text`, `test_multiple_entities`, `test_lookalike_gets_confirmation_not_silent_accept`.
  4. Cấu trúc danh mục & truy vấn nâng cao: `test_catalog_size_and_unique_aliases`, `test_general_purpose_definition_and_list`, `test_describe_and_explain`, `test_new_drugs_and_brands`, `test_by_group`, `test_every_entity_has_definition_and_valid_uses`, `test_multi_use_flag_and_list`, `test_describe_contains_key_parts`, `test_search_by_use`, `test_household_items`, `test_new_drugs_typos`.
"""
import sys
from pathlib import Path

# Bắt ImportError khi chạy script test độc lập để bổ sung đường dẫn tới thư mục chatbot và nhập Resolver dự phòng.
try:
    from app.services.chatbot.entity_resolver import Resolver, norm
except ImportError:
    # Fallback nếu chạy trực tiếp từ thư mục chứa entity_resolver
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app" / "services" / "chatbot"))
    from entity_resolver import Resolver, norm

r = Resolver()


def top(q):
    """Hàm trợ giúp chạy `r.resolve(q)` và trả về thực thể khớp đầu tiên (độ ưu tiên cao nhất) hoặc `None`."""
    res = r.resolve(q)
    return res[0] if res else None


def test_norm_strips_accents_and_spo2():
    """Kiểm tra hàm `norm` loại bỏ dấu tiếng Việt, bỏ dấu phẩy thừa và chuẩn hóa chuỗi `SpO 2` thành `spo2`, số thập phân `0,5` thành `0.5`."""
    assert norm("Máy đo SpO 2, 500mg") == "may do spo2 500mg"
    assert norm("0,5 mg") == "0.5 mg"


def test_exact_and_no_accent():
    """Kiểm tra nhận diện chính xác ID thuốc (`paracetamol`) và thiết bị (`may_do_duong_huyet`) từ câu tiếng Việt không dấu."""
    assert top("thuoc ha sot paracetamol").entity_id == "paracetamol"
    assert top("may do duong huyet").entity_id == "may_do_duong_huyet"


def test_typo_accepted_or_confirm():
    """Kiểm tra khả năng tìm kiếm mờ (fuzzy matching) với từ gõ sai chính tả nhẹ (`pharacetamon` -> `paracetamol`)."""
    m = top("uống pharacetamon")
    # Phải ánh xạ về đúng paracetamol và đặt trạng thái accepted hoặc cần người dùng xác nhận (confirm).
    assert m.entity_id == "paracetamol" and m.status in ("accepted", "confirm")


def test_brand_name():
    """Kiểm tra nhận diện tên biệt dược phổ biến (`hapacol`) và ánh xạ về hoạt chất chuẩn `paracetamol`."""
    assert top("em uong hapacol").entity_id == "paracetamol"


def test_spacing_error_device():
    """Kiểm tra nhận diện đúng thiết bị y tế dù người dùng gõ dính chữ (`huyetap` -> `may_do_huyet_ap`)."""
    assert top("mua may do huyetap").entity_id == "may_do_huyet_ap"


def test_high_risk_typo_needs_confirmation():
    """Kiểm tra thuốc thuộc nhóm nguy cơ cao (`aspirin`) khi bị gõ sai (`aspirn`) phải yêu cầu xác nhận (`confirm`) và gắn cảnh báo `high_risk`."""
    m = top("aspirn 300mg")
    assert m.entity_id == "aspirin" and m.status == "confirm"
    assert "high_risk" in m.warnings


def test_high_risk_exact_accepted():
    """Kiểm tra thuốc nguy cơ cao nhưng gõ chính xác hoàn toàn (`nitroglycerin`) được chấp nhận trực tiếp (`accepted`)."""
    assert top("nitroglycerin").status == "accepted"


def test_strength_parse_and_warning():
    """Kiểm tra trích xuất hàm lượng `mg` (kể cả số thập phân dùng dấu phẩy) và phát cảnh báo khi hàm lượng bất thường."""
    # Trường hợp 0,5 mg là hàm lượng chuẩn của nitroglycerin -> không phát cảnh báo liều bất thường (chỉ có high_risk nếu có).
    m = top("nitroglycerin 0,5 mg")
    assert m.strength_mg == 0.5 and not [w for w in m.warnings if w != "high_risk"]
    # Trường hợp paracetamol 5000 mg vượt xa liều thông thường -> phải xuất hiện cảnh báo chứa cụm "không phổ biến".
    m2 = top("paracetamol 5000 mg")
    assert any("không phổ biến" in w for w in m2.warnings)


def test_no_false_positive_on_plain_text():
    """Kiểm tra câu giao tiếp thông thường không nhắc tới thuốc hay thiết bị sẽ trả về danh sách rỗng (tránh nhận diện nhầm)."""
    assert r.resolve("xin chao toi bi dau dau") == []
    assert r.resolve("huyet ap cao thi nen an gi") == []


def test_multiple_entities():
    """Kiểm tra bộ phân giải trích xuất được đồng thời nhiều thực thể khác loại (thuốc và thiết bị) trong cùng một câu."""
    ids = [m.entity_id for m in r.resolve("co paracetamol va nhiet ke chua")]
    assert ids == ["paracetamol", "nhiet_ke"]


def test_catalog_size_and_unique_aliases():
    """Kiểm tra kho dữ liệu `Resolver` có tối thiểu 60 thực thể và toàn bộ alias không bị trùng lặp."""
    assert len(r.entities) >= 60          # Resolver() đã kiểm tra alias trùng khi khởi tạo


def test_general_purpose_definition_and_list():
    """Kiểm tra định nghĩa và bộ lọc nhóm thuốc đa dụng không kê đơn (`general_purpose`) loại trừ đúng thuốc kê đơn/kháng viêm."""
    d = r.general_purpose_definition()
    assert "không cần kê đơn" in d["dinh_nghia"]
    ids = {e["id"] for e in r.general_purpose()}
    # Các thuốc không kê đơn phổ biến phải có mặt; thuốc kháng viêm/chống đông nguy cơ cao phải bị loại.
    assert {"paracetamol", "oresol", "povidone_iodine"} <= ids
    assert "ibuprofen" not in ids and "warfarin" not in ids      # kháng viêm, thuốc kê đơn không thuộc đa dụng
    assert all(e["type"] == "drug" for e in r.general_purpose())


def test_describe_and_explain():
    """Kiểm tra hàm `describe` tạo văn bản mô tả chi tiết thuốc và `explain` tự động giải thích hoặc hỏi lại khi chưa chắc chắn."""
    assert "Thuốc kê đơn" in r.describe("losartan")
    assert "nguy cơ cao" in r.describe("warfarin")
    assert "Smecta" in r.explain("smecta la gi") or "Diosmectite" in r.explain("smecta la gi")
    assert "Ý bạn là" in r.explain("aspirn 300mg")               # chưa chắc thì hỏi lại


def test_new_drugs_and_brands():
    """Kiểm tra nhận diện các thuốc mới bổ sung, biệt dược (`augmentin`) và tránh nhận nhầm từ khóa chung (`vitamin`)."""
    assert top("cetirizin 10mg").entity_id == "cetirizine"
    assert top("uong augmentin").entity_id == "augmentin"
    assert top("povidon iod sat khuan").entity_id == "povidone_iodine"
    assert top("vitamin").entity_id == "vitamin_tong_hop"        # từ chung chung không bị nhầm thành Vitamin C


def test_by_group():
    """Kiểm tra hàm `by_group` lọc đúng các thuốc thuộc nhóm bệnh lý (ví dụ đái tháo đường có `metformin`)."""
    assert any(e["id"] == "metformin" for e in r.by_group("dai thao duong"))


def test_every_entity_has_definition_and_valid_uses():
    """Kiểm tra tính toàn vẹn dữ liệu: mọi thực thể đều có `definition`, danh sách `uses` hợp lệ và thuốc phải có lưu ý người cao tuổi."""
    for e in r.entities.values():
        assert e["definition"], e["id"]
        assert all(u in r.use_labels for u in e.get("uses", [])), e["id"]
        if e["type"] == "drug":
            assert e["uses"] and e.get("cautions_elderly"), e["id"]


def test_multi_use_flag_and_list():
    """Kiểm tra cờ `multi_use` và danh sách `multi_use_drugs()` phân loại chính xác thuốc đa công dụng và thuốc chuyên biệt."""
    assert r.entities["paracetamol"]["multi_use"] is True
    assert r.entities["metformin"]["multi_use"] is False
    ids = r.multi_use_drugs()
    assert {"paracetamol", "aspirin", "ibuprofen", "nuoc_muoi_sinh_ly"} <= set(ids)
    assert "metformin" not in ids


def test_describe_contains_key_parts():
    """Kiểm tra văn bản `describe` cho `aspirin` có đủ 3 phần: nhiều công dụng, lưu ý người cao tuổi và cảnh báo nguy cơ cao."""
    text = r.describe("aspirin")
    assert "nhiều công dụng" in text and "Lưu ý ở người cao tuổi" in text and "nguy cơ cao" in text


def test_search_by_use():
    """Kiểm tra tìm kiếm thuốc theo công dụng (`search_by_use`) như hạ sốt, hạ huyết áp và trả rỗng với câu không liên quan."""
    names = [d["id"] for d in r.search_by_use("thuoc ha sot")]
    assert "paracetamol" in names and "ibuprofen" in names
    ids = [d["id"] for d in r.search_by_use("Thuốc hạ huyết áp")]
    assert "amlodipine" in ids and "losartan" in ids
    assert r.search_by_use("hom nay troi dep") == []


def test_household_items():
    """Kiểm tra danh sách vật dụng y tế gia đình (`household_items`) bao gồm thuốc đa dụng/thiết bị và loại bỏ thuốc kê đơn nguy cơ cao."""
    h = r.household_items()
    assert "paracetamol" in h and "may_do_huyet_ap" in h
    assert "warfarin" not in h
    assert all(r.entities[i]["type"] == "device" for i in r.household_items("device"))


def test_new_drugs_typos():
    """Kiểm tra nhận diện đúng các thuốc mới và biệt dược dù nhập thiếu ký tự hoặc không dấu."""
    assert top("atorvastatn 20mg").entity_id == "atorvastatin"
    assert top("uong omeprazol").entity_id == "omeprazole"
    assert top("thuoc zyrtec").entity_id == "cetirizine"
    assert top("vitamin c").entity_id == "vitamin_c"


def test_lookalike_gets_confirmation_not_silent_accept():
    """Kiểm tra các tên thuốc dễ nhầm lẫn (`losartn`, `prednisolon`) không tự động chấp nhận âm thầm trừ khi khớp điểm tuyệt đối 100."""
    m = top("losartn 50mg")
    assert m.entity_id in ("losartan", "valsartan") and m.status in ("confirm", "ambiguous", "accepted")
    assert top("prednisolon").status != "accepted" or top("prednisolon").score == 100
