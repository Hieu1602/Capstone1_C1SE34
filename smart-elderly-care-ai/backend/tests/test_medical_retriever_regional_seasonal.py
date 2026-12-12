# -*- coding: utf-8 -*-
"""Kiểm thử khả năng nạp và truy xuất RAG cho 4 tài liệu y tế vùng miền, theo mùa, tiêm chủng và cờ đỏ lão khoa."""

import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.chatbot.entity_resolver import Resolver  # noqa: E402
from app.services.chatbot.retriever import MedicalRetriever  # noqa: E402

NEW_DOC_SOURCES = {
    "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    "benh_truyen_nhiem_theo_mua_nguoi_cao_tuoi.txt",
    "tiem_chung_phong_benh_nguoi_cao_tuoi.txt",
    "dau_hieu_co_do_cap_cuu_lao_khoa.txt",
    "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    "cham_soc_nguoi_cao_tuoi_khi_di_nuoc_ngoai_va_bay_duong_dai.txt",
    "phan_biet_cac_benh_trung_trieu_chung_lao_khoa.txt",
    "thuc_pham_do_uong_an_toan_va_can_tranh_nguoi_cao_tuoi.txt",
}

RETRIEVAL_CASES = [
    (
        "Bệnh Whitmore vi khuẩn ăn thịt người sau lũ miền Trung ở người tiểu đường",
        "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    ),
    (
        "Sốt mò vết loét đóng vảy đen ở Tây Nguyên và sốt rét vùng núi",
        "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    ),
    (
        "Bụi mịn PM2.5 miền Bắc mùa đông trời nồm ẩm người bị COPD",
        "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    ),
    (
        "Xâm nhập mặn đồng bằng sông Cửu Long ảnh hưởng tăng huyết áp suy tim",
        "benh_dac_thu_theo_vung_mien_va_moi_truong_vn.txt",
    ),
    (
        "Sốt xuất huyết Dengue ở người cao tuổi có được uống ibuprofen hay truyền dịch tại nhà không",
        "benh_truyen_nhiem_theo_mua_nguoi_cao_tuoi.txt",
    ),
    (
        "Triệu chứng không điển hình nhiễm trùng ở người già lú lẫn bỏ ăn không sốt",
        "benh_truyen_nhiem_theo_mua_nguoi_cao_tuoi.txt",
    ),
    (
        "Lịch tiêm vắc-xin cúm mùa phế cầu RSV zona cho người trên 65 tuổi",
        "tiem_chung_phong_benh_nguoi_cao_tuoi.txt",
    ),
    (
        "Dấu hiệu cờ đỏ đột quỵ BE-FAST hạ đường huyết nặng cần gọi 115",
        "dau_hieu_co_do_cap_cuu_lao_khoa.txt",
    ),
    (
        "Hội chứng Heat Shock sốc nhiệt phòng tắm mùa đông ở Nhật Bản cho người cao tuổi",
        "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    ),
    (
        "Bệnh Lyme ve đốt ban đỏ hình bia bắn và virus West Nile ở Mỹ Châu Âu",
        "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    ),
    (
        "Đi Úc mùa đông Nam bán cầu tia UV cao và virus Ross River",
        "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    ),
    (
        "Bệnh độ cao trên 2500m phù phổi HAPE khi người già đi Tây Tạng hoặc Peru",
        "benh_dac_thu_theo_khu_vuc_quoc_te_va_khi_hau_toan_cau.txt",
    ),
    (
        "Phòng huyết khối tĩnh mạch sâu DVT thuyên tắc phổi khi người cao tuổi bay đường dài sang Mỹ",
        "cham_soc_nguoi_cao_tuoi_khi_di_nuoc_ngoai_va_bay_duong_dai.txt",
    ),
    (
        "Người trên 60 tuổi tiêm vắc-xin sốt vàng da Yellow Fever đi Châu Phi Nam Mỹ có an toàn không và số cấp cứu 911 112 119",
        "cham_soc_nguoi_cao_tuoi_khi_di_nuoc_ngoai_va_bay_duong_dai.txt",
    ),
    (
        "Phân biệt sảng cấp delirium sa sút trí tuệ dementia và trầm cảm ở người già",
        "phan_biet_cac_benh_trung_trieu_chung_lao_khoa.txt",
    ),
    (
        "Phân biệt suy tim mất bù cấp và đợt cấp COPD khi người cao tuổi khó thở khò khè BNP",
        "phan_biet_cac_benh_trung_trieu_chung_lao_khoa.txt",
    ),
    (
        "Phân biệt nhồi máu cơ tim ACS và trào ngược dạ dày GERD đau thượng vị không dùng thuốc dạ dày để loại trừ",
        "phan_biet_cac_benh_trung_trieu_chung_lao_khoa.txt",
    ),
    (
        "Phân biệt bệnh Parkinson run khi nghỉ và run vô căn essential tremor khi cầm ly nước",
        "phan_biet_cac_benh_trung_trieu_chung_lao_khoa.txt",
    ),
    (
        "Người suy thận mạn có được ăn quả khế caramboxin hay uống nước ngọt cola phốt pho không",
        "thuc_pham_do_uong_an_toan_va_can_tranh_nguoi_cao_tuoi.txt",
    ),
    (
        "Thực phẩm luôn an toàn cho người cao tuổi khi bị ốm sốt tiêu chảy hay lúc bình thường",
        "thuc_pham_do_uong_an_toan_va_can_tranh_nguoi_cao_tuoi.txt",
    ),
    (
        "Không nên kết hợp trà đặc với sắt, cam thảo đen glycyrrhizin, thực phẩm giàu tyramine MAOI và ăn hải sản với cam có độc không",
        "thuc_pham_do_uong_an_toan_va_can_tranh_nguoi_cao_tuoi.txt",
    ),
    (
        "Người cao tuổi bị bệnh gút gout trào ngược dạ dày GERD và người trên 65 tuổi tránh ăn sống Listeria",
        "thuc_pham_do_uong_an_toan_va_can_tranh_nguoi_cao_tuoi.txt",
    ),
]


def test_new_medical_docs_indexed():
    """Đảm bảo cả 4 tài liệu mới đều được DocumentLoader và MedicalRetriever lập chỉ mục."""
    retriever = MedicalRetriever()
    indexed_sources = {c["source"] for c in retriever.chunks}
    missing = NEW_DOC_SOURCES - indexed_sources
    assert not missing, f"Thiếu tài liệu trong chỉ mục RAG: {missing}"


@pytest.mark.parametrize("query,expected_source", RETRIEVAL_CASES)
def test_regional_and_clinical_retrieval(query: str, expected_source: str):
    """Mỗi truy vấn y tế đặc thù phải đạt ngưỡng liên quan và trả về đúng tài liệu mục tiêu trong top 3."""
    retriever = MedicalRetriever()
    assert retriever.has_relevant_docs(query, threshold=5.0), f"Không đạt ngưỡng relevance cho: {query}"
    results = retriever.search(query=query, top_k=3, threshold=3.0)
    top_sources = [r["source"] for r in results]
    assert expected_source in top_sources, (
        f"Mong đợi {expected_source} trong top 3 cho '{query}', nhưng nhận được: {top_sources}"
    )


def test_entity_resolver_still_clean():
    """Đảm bảo bộ từ điển thực thể thuốc/thiết bị vẫn khởi tạo sạch sẽ không lỗi."""
    resolver = Resolver()
    assert len(resolver.entities) >= 60
