"""users package – Quản lý tài khoản Caregiver / Bác sĩ và hồ sơ cá nhân."""

from fastapi import APIRouter

from app.api.v1.endpoints.web_admin.users.admin import (
    router as admin_router,
    list_users,
    create_user_by_admin,
    get_user_terminals_by_admin,
    revoke_user_terminal_by_admin,
    logout_all_devices_by_admin,
    update_user_status_by_admin,
    update_user_by_admin,
    delete_user_by_admin,
)
from app.api.v1.endpoints.web_admin.users.dormant import (
    router as dormant_router,
    preview_dormant_users,
    execute_dormant_batch_action,
    dissolve_or_transfer_house,
)
from app.api.v1.endpoints.web_admin.users.helpers import (
    DORMANCY_THRESHOLDS,
    DORMANT_DAYS_MAP,
    ROLE_GROUPS,
    _USERS_CACHE,
    _broadcast_user_profile_update,
    _process_and_save_avatar,
    check_user_deletion_guards,
    check_user_locking_guards,
    get_avatar_dir,
    get_user_dormancy_level,
    invalidate_users_cache,
)
from app.api.v1.endpoints.web_admin.users.profile import (
    router as profile_router,
    TwoFactorPreferenceUpdate,
    get_current_user_profile,
    update_profile,
    upload_my_avatar,
    upload_my_avatar_file,
    delete_my_avatar,
    delete_my_account,
    update_language,
    update_font_preferences,
    update_my_language,
    get_my_notification_preferences,
    update_notification_preferences,
    update_two_factor_preference,
    change_current_user_password,
    update_fcm_token,
    test_push_notification,
    get_my_terminals,
    revoke_my_terminal,
    get_my_login_history,
)

# Giữ đúng thứ tự ưu tiên route: /me* -> /dormant*, /houses/* -> /{user_id}*
# Dùng routes.extend để giữ nguyên path "" và "/" khi mount tại api.py với prefix="/users".
router = APIRouter()
router.routes.extend(profile_router.routes)
router.routes.extend(dormant_router.routes)
router.routes.extend(admin_router.routes)
