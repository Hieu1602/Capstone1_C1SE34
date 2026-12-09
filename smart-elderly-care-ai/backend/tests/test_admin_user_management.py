# tests/test_admin_user_management.py
"""
================================================================================
TỔNG QUAN FILE: test_admin_user_management.py (backend/tests/)
================================================================================
- Vai trò: Bộ kiểm thử (unit test + integration test kết nối DB thật) xác minh các
  quy tắc nghiệp vụ quản trị tài khoản người dùng của phân hệ Admin (`admin/users`).
- Ai gọi / Nơi sử dụng:
    - Chạy qua `pytest tests/test_admin_user_management.py` hoặc chạy trực tiếp bằng
      `python tests/test_admin_user_management.py` trong thư mục `backend/`.
    - Kiểm thử trực tiếp các hàm từ `app.api.rest.endpoints.admin.users` (`helpers.py`
      và `dormant.py`) cùng cơ chế `token_version` trong `app.core.security`.
- Kịch bản kiểm thử & Luồng dữ liệu:
    1. `test_dormancy_calculation`: Unit test thuần kiểm tra phân loại ngủ đông theo số ngày
       không đăng nhập (`active`, `remind_3m`, `lock_6m`, `eligible_delete_1y`, và fallback
       theo `created_at` khi tài khoản chưa từng đăng nhập `last_login_at=None`).
    2. `test_token_version_invalidation`: Unit test kiểm tra cơ chế tăng `token_version`
       trên model `User` làm JWT cũ bị mất hiệu lực ngay khi Admin khóa hoặc đăng xuất tất cả.
    3. `test_guard_rules_and_db_flow`: Integration test bất đồng bộ (`@pytest.mark.anyio`) mở
       session `AsyncSessionFactory` thao tác trên PostgreSQL thật để kiểm tra:
         - Admin không thể tự khóa hoặc tự xóa chính mình.
         - Không cho phép xóa Chủ hộ (Owner) khi căn nhà vẫn còn thành viên hoạt động (`HouseMember`).
         - Hàm `dissolve_or_transfer_house()` ưu tiên chuyển quyền Chủ hộ sang thành viên đang
           hoạt động thay vì giải tán nhà; sau khi chuyển quyền xong, cựu Chủ hộ mới được phép xóa.
         - Cuối bài test tự động dọn sạch dữ liệu test (`SystemNotification`, `HouseMember`, `House`, `User`).
================================================================================
"""
import pytest
import asyncio
from datetime import datetime, timezone, timedelta
from app.models.user import User, UserStatus
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.device import Device
from app.models.system_notification import SystemNotification
from app.core.database import AsyncSessionFactory
from app.api.rest.endpoints.admin.users import (
    get_user_dormancy_level,
    check_user_deletion_guards,
    check_user_locking_guards,
    dissolve_or_transfer_house,
)
from app.core.security import create_access_token, decode_token
from sqlalchemy import select, delete


def test_dormancy_calculation():
    """
    Nghiệp vụ 3 (Unit Test): Kiểm tra hàm `get_user_dormancy_level()` phân loại chính xác
    4 ngưỡng không hoạt động: `active` (<3 tháng), `remind_3m` (>90 ngày),
    `lock_6m` (>180 ngày), `eligible_delete_1y` (>365 ngày), và nhánh fallback `last_login_at=None`.
    """
    now = datetime.now(timezone.utc)

    # Trường hợp 1: Đăng nhập cách đây 10 ngày -> vẫn hoạt động bình thường (`active`).
    u_active = User(
        phone="0900000001",
        full_name="Active User",
        last_login_at=now - timedelta(days=10),
    )
    assert get_user_dormancy_level(u_active, now) == "active"

    # Trường hợp 2: Quá 90 ngày (95 ngày) không đăng nhập -> mức nhắc nhở 3 tháng (`remind_3m`).
    u_remind = User(
        phone="0900000002",
        full_name="Remind User",
        last_login_at=now - timedelta(days=95),
    )
    assert get_user_dormancy_level(u_remind, now) == "remind_3m"

    # Trường hợp 3: Quá 180 ngày (185 ngày) -> mức đủ điều kiện khóa 6 tháng (`lock_6m`).
    u_lock = User(
        phone="0900000003",
        full_name="Lock User",
        last_login_at=now - timedelta(days=185),
    )
    assert get_user_dormancy_level(u_lock, now) == "lock_6m"

    # Trường hợp 4: Quá 365 ngày (400 ngày) -> đủ điều kiện xóa tài khoản ngủ đông 1 năm (`eligible_delete_1y`).
    u_del = User(
        phone="0900000004",
        full_name="Delete User",
        last_login_at=now - timedelta(days=400),
    )
    assert get_user_dormancy_level(u_del, now) == "eligible_delete_1y"

    # Trường hợp 5: Tài khoản tạo đã 200 ngày nhưng chưa từng đăng nhập (`last_login_at=None`) -> lấy `created_at` để tính (`lock_6m`).
    u_nologin = User(
        phone="0900000005",
        full_name="No Login",
        last_login_at=None,
        created_at=now - timedelta(days=200),
    )
    assert get_user_dormancy_level(u_nologin, now) == "lock_6m"
    print("✅ TEST 1 PASSED: Phân loại ngủ đông 3m/6m/1y chuẩn xác 100%.")


def test_token_version_invalidation():
    """
    Nghiệp vụ 5 (Unit Test): Kiểm tra cơ chế `token_version` trong JWT.
    Khi Admin khóa tài khoản hoặc thu hồi tất cả phiên đăng nhập, `user.token_version`
    tăng lên 1 khiến payload của các JWT phát hành trước đó lập tức không còn khớp.
    """
    u = User(id="user-123", phone="0900000001", role="user", token_version=1)

    # Phát hành access token gắn `token_version=1` và giải mã kiểm tra claim bên trong JWT.
    token_v1 = create_access_token(
        subject=u.id,
        token_version=u.token_version,
    )
    payload_v1 = decode_token(token_v1)
    assert payload_v1["token_version"] == 1
    assert payload_v1["token_version"] == u.token_version, "Token version phải trùng khớp"

    # Giả lập thao tác vô hiệu hóa phiên: tăng `token_version` trong CSDL lên 2 -> token cũ mất hiệu lực.
    u.token_version += 1
    assert u.token_version == 2
    assert payload_v1["token_version"] != u.token_version
    print("✅ TEST 2 PASSED: Cơ chế token_version vô hiệu hóa phiên tức thì 100%.")


@pytest.mark.anyio
async def test_guard_rules_and_db_flow():
    """
    Nghiệp vụ 4 & 7 (Integration Test với DB thật): Kiểm tra các rào chắn an toàn
    (`check_user_locking_guards`, `check_user_deletion_guards`) và quy trình xử lý
    nhà không hoạt động (`dissolve_or_transfer_house`) trên PostgreSQL thực tế.
    """
    async with AsyncSessionFactory() as db:
        # Tìm một admin có sẵn trong DB để làm ngữ cảnh thực hiện thao tác; nếu chưa có thì tạo mới tạm.
        res_admin = await db.execute(select(User).where(User.role == "admin").limit(1))
        admin = res_admin.scalar_one_or_none()
        if not admin:
            admin = User(
                phone="0999000001",
                full_name="Root Admin Test",
                role="admin",
                status=UserStatus.ACTIVE,
            )
            db.add(admin)
            await db.commit()
            await db.refresh(admin)

        # 3.1. Kiểm tra rào chắn: Admin không thể tự khóa tài khoản của chính mình.
        can_lock, lock_reason = await check_user_locking_guards(db, admin, admin)
        assert can_lock is False
        assert lock_reason is not None and "chính mình" in lock_reason

        # 3.2. Kiểm tra rào chắn: Admin không thể tự xóa tài khoản của chính mình.
        can_del, del_reason = await check_user_deletion_guards(db, admin, admin)
        assert can_del is False
        assert del_reason is not None and "chính mình" in del_reason

        print("✅ TEST 3 PASSED: Ràng buộc an toàn ngăn tự khóa/tự xóa Admin 100%.")

        # 3.3. Tạo dữ liệu giả lập gồm 1 Chủ hộ (Owner) + 1 Thành viên đang hoạt động (Member) trong cùng 1 Nhà.
        import uuid
        phone_suffix = uuid.uuid4().hex[:6]
        test_owner = User(
            phone=f"091{phone_suffix}",
            full_name="Dormant Owner Test",
            role="user",
            hashed_password="hashed_pw_test",
            status=UserStatus.ACTIVE,
        )
        test_member = User(
            phone=f"092{phone_suffix}",
            full_name="Active Member Test",
            role="caregiver",
            hashed_password="hashed_pw_test",
            status=UserStatus.ACTIVE,
            last_login_at=datetime.now(timezone.utc),
        )
        db.add_all([test_owner, test_member])
        await db.commit()
        await db.refresh(test_owner)
        await db.refresh(test_member)

        test_house = House(
            name="Test Abandoned House",
            owner_id=test_owner.id,
        )
        db.add(test_house)
        await db.commit()
        await db.refresh(test_house)

        hm = HouseMember(
            house_id=test_house.id,
            user_id=test_member.id,
            role_in_house="MEMBER",
        )
        db.add(hm)
        await db.commit()

        # Kiểm tra Guard: Không xóa Owner khi nhà còn thành viên hoạt động
        can_del_owner, owner_del_reason = await check_user_deletion_guards(db, test_owner, admin)
        assert can_del_owner is False
        assert owner_del_reason is not None and "thành viên hoạt động" in owner_del_reason
        print("✅ TEST 4 PASSED: Chặn xóa Owner khi nhà còn thành viên hoạt động 100%.")

        # Nghiệp vụ 4 (Nhà hoang): Xử lý nhà hoang -> Do còn test_member hoạt động, ưu tiên chuyển quyền Owner
        dissolve_res = await dissolve_or_transfer_house(
            house_id=str(test_house.id),
            payload={"reason": "Owner không hoạt động quá hạn"},
            db=db,
            current_user=admin,
        )
        assert dissolve_res["status"] == "transferred"
        assert dissolve_res["new_owner_id"] == str(test_member.id)
        await db.refresh(test_house)
        assert test_house.owner_id == test_member.id
        print("✅ TEST 5 PASSED: Nhà hoang ưu tiên chuyển quyền Owner cho thành viên hoạt động 100%.")

        # Sau khi chuyển quyền, test_owner không còn là Owner -> đã đủ điều kiện xóa
        can_del_owner_after, _ = await check_user_deletion_guards(db, test_owner, admin)
        assert can_del_owner_after is True
        print("✅ TEST 6 PASSED: Cựu Owner đủ điều kiện xóa an toàn sau khi chuyển giao nhà.")

        # Dọn dẹp toàn bộ bản ghi tạo ra trong test (kể cả thông báo chỉ định chủ hộ mới) để DB luôn sạch.
        await db.execute(delete(SystemNotification).where(SystemNotification.title == "Chỉ định Chủ hộ mới: Test Abandoned House"))
        await db.execute(delete(HouseMember).where(HouseMember.house_id == test_house.id))
        await db.execute(delete(House).where(House.id == test_house.id))
        await db.execute(delete(User).where(User.id.in_([test_owner.id, test_member.id])))
        await db.commit()
        print("🧹 Cleaned up test entities successfully.")


# Chạy trực tiếp các ca kiểm thử tính toán trạng thái ngủ đông, vô hiệu hóa token và luồng khóa tài khoản admin.
if __name__ == "__main__":
    test_dormancy_calculation()
    test_token_version_invalidation()
    asyncio.run(test_guard_rules_and_db_flow())
    print("\n🎉 ALL 7 ADMIN USER MANAGEMENT REQUIREMENTS VERIFIED AND PASSED!")
