"""
user.py – Pydantic Schemas cho User endpoints.
"""

import re
import uuid
from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

VIETNAMESE_NAME_PATTERN = r"^[\w\s\.\-\(\)]+$"

BANNED_WORDS = {
    "dm", "dcm", "vcl", "clgt", "buoi", "cac", "lon", "lồn", "cặc", "buồi",
    "đụ", "địt", "đĩ", "cave", "ngu", "cho", "chó", "fuck", "shit", "bitch",
    "admin", "root", "test", "tester", "fake",
}


# Chuẩn hóa khoảng trắng và kiểm tra họ tên tiếng Việt không chứa số.
def validate_vietnamese_full_name(name: str) -> str:
    cleaned = re.sub(r"\s+", " ", name.strip()) if name else ""
    # Từ chối họ tên rỗng hoặc toàn khoảng trắng ngay đầu hàm kiểm tra để tránh lưu tài khoản vô danh.
    if not cleaned:
        raise ValueError("Họ và tên không được để trống.")
    # Chặn họ tên chứa chữ số nhằm ngăn nhập nhầm số điện thoại hoặc chuỗi giả mạo vào tên.
    if re.search(r"\d", cleaned):
        raise ValueError("Họ và tên không được chứa chữ số.")
    # Loại bỏ họ tên chứa ký tự đặc biệt ngoài chữ cái tiếng Việt và dấu câu cơ bản cho phép.
    if not re.match(VIETNAMESE_NAME_PATTERN, cleaned, re.UNICODE):
        raise ValueError(
            "Họ và tên chỉ được chứa chữ cái tiếng Việt và khoảng trắng, không chứa ký tự đặc biệt."
        )
    # Giới hạn độ dài họ tên từ 3 đến 60 ký tự để tránh tên quá ngắn hoặc tràn giao diện.
    if len(cleaned) < 3 or len(cleaned) > 60:
        raise ValueError("Họ và tên phải có độ dài từ 3 đến 60 ký tự.")
    words = cleaned.split()
    # Yêu cầu họ tên có tối thiểu 2 từ để đảm bảo nhập đầy đủ cả họ lẫn tên thật.
    if len(words) < 2:
        raise ValueError(
            "Vui lòng nhập đầy đủ cả Họ và Tên (tối thiểu 2 từ, ví dụ: Nguyễn Văn A)."
        )
    for w in words:
        clean_w = re.sub(r"[^\w]", "", w.lower())
        # Phát hiện và chặn các từ lặp ký tự liên tiếp như aaa để ngăn người dùng nhập tên rác.
        if re.match(r"^(.)\1{2,}$", clean_w, re.IGNORECASE):
            raise ValueError(
                "Họ và tên chứa từ lặp ký tự không hợp lệ. Vui lòng nhập tên thật."
            )
        # Kiểm tra từng từ trong họ tên với danh sách từ cấm nhằm ngăn từ thô tục hoặc giả mạo.
        if clean_w in BANNED_WORDS:
            # Cho phép ngoại lệ từ admin khi ghép cùng system trong tên tài khoản quản trị hệ thống.
            if clean_w == "admin" and "system" in cleaned.lower():
                continue
            raise ValueError(
                "Họ và tên chứa từ ngữ không phù hợp hoặc không được phép."
            )
    return cleaned


# Schema Pydantic cơ sở chứa thông tin cá nhân và nghề nghiệp người dùng.
class UserBase(BaseModel):
    full_name: str
    phone: str
    role: str = "member"
    avatar_url: Optional[str] = None
    cchn_number: Optional[str] = None
    specialty: Optional[str] = None
    workplace: Optional[str] = None

    # Kiểm tra số điện thoại không rỗng hoặc gán mặc định cho người cao tuổi.
    @model_validator(mode="after")
    def validate_identifier(self):
        normalized_phone = self.phone.strip() if self.phone else ""
        # Kiểm tra số điện thoại rỗng sau chuẩn hóa để ép nhập với tài khoản thường nhưng miễn cho elderly.
        if not normalized_phone:
            # Tự động gán nhãn Chưa có SĐT nếu hồ sơ thuộc vai trò elderly không có số điện thoại.
            if getattr(self, "role", None) == "elderly":
                self.phone = "Chưa có SĐT"
                return self
            raise ValueError("Số điện thoại không được để trống.")
        self.phone = normalized_phone
        return self


# Schema Pydantic tạo tài khoản người dùng mới kèm mật khẩu và kiểm tra họ tên.
class UserCreate(UserBase):
    password: str

    # Validator kiểm tra tính hợp lệ của họ tên khi tạo tài khoản mới.
    @field_validator("full_name")
    @classmethod
    def check_full_name(cls, v: str) -> str:
        return validate_vietnamese_full_name(v)


# Schema Pydantic cập nhật thông tin hồ sơ, số điện thoại và quyền người dùng.
class UserUpdate(BaseModel):
    full_name: Optional[str] = None

    # Validator kiểm tra họ tên tiếng Việt khi cập nhật nếu trường không rỗng.
    @field_validator("full_name")
    @classmethod
    def check_update_full_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        return validate_vietnamese_full_name(v)
    phone: Optional[str] = None
    otp_code: Optional[str] = None
    avatar_url: Optional[str] = None
    cchn_number: Optional[str] = None
    specialty: Optional[str] = None
    workplace: Optional[str] = None
    fcm_token: Optional[str] = None
    preferred_language: Optional[Literal["vi", "en"]] = None
    language: Optional[str] = "vi"
    font_size_mode: Optional[Literal["system", "custom"]] = None
    custom_font_scale: Optional[int] = Field(default=None, ge=0, le=4)
    vibration_enabled: Optional[bool] = None
    notifications_enabled: Optional[bool] = None
    alert_sound_enabled: Optional[bool] = None
    critical_alert_enabled: Optional[bool] = None
    two_factor_enabled: Optional[bool] = None

    # Chuẩn hóa các trường ngôn ngữ, số điện thoại và họ tên trước khi validate.
    @model_validator(mode="before")
    @classmethod
    def normalize_language_fields(cls, data):
        if isinstance(data, dict):
            if "language" in data and "preferred_language" not in data:
                data["preferred_language"] = data["language"]
            if "phone_number" in data and "phone" not in data:
                data["phone"] = data["phone_number"]
            # Cắt khoảng trắng trường full_name trong payload cập nhật người dùng trước khi Pydantic validate chi tiết.
            if "full_name" in data and data["full_name"] is not None:
                cleaned_name = str(data["full_name"]).strip()
                # Ngăn cập nhật full_name thành chuỗi chỉ có khoảng trắng khi gọi API chỉnh sửa thông tin cá nhân.
                if not cleaned_name:
                    raise ValueError("Tên không được để trống.")
                data["full_name"] = cleaned_name
        return data


# Schema Pydantic cập nhật tùy chọn ngôn ngữ giao diện tiếng Việt hoặc tiếng Anh.
class LanguagePreferenceUpdate(BaseModel):
    preferred_language: Literal["vi", "en"]

    # Chuẩn hóa chuỗi ngôn ngữ đầu vào về chữ thường và bỏ khoảng trắng.
    @model_validator(mode="before")
    @classmethod
    def normalize_language_payload(cls, data):
        if isinstance(data, dict):
            language = data.get("preferred_language", data.get("language"))
            if isinstance(language, str):
                data = {**data, "preferred_language": language.strip().lower()}
        return data


# Schema Pydantic cập nhật chế độ và mức tỷ lệ cỡ chữ tùy chỉnh.
class FontSizePreferenceUpdate(BaseModel):
    font_size_mode: Literal["system", "custom"]
    custom_font_scale: int = Field(ge=0, le=4)


# Schema Pydantic cập nhật các tùy chọn nhận thông báo, âm thanh và bảo mật.
class NotificationPreferenceUpdate(BaseModel):
    notifications_enabled: Optional[bool] = None
    alert_sound_enabled: Optional[bool] = None
    critical_alert_enabled: Optional[bool] = None
    two_factor_enabled: Optional[bool] = None


# Schema Pydantic đổi mật khẩu yêu cầu mật khẩu cũ, mới và xác nhận.
class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(
        min_length=8,
        max_length=16,
    )
    confirm_new_password: str = Field(min_length=8, max_length=16)

    # Kiểm tra mật khẩu mới có đủ chữ hoa, chữ thường, số và ký tự đặc biệt.
    @field_validator("new_password")
    @classmethod
    def validate_new_password_strength(cls, value: str) -> str:
        if not (
            any(character.islower() for character in value)
            and any(character.isupper() for character in value)
            and any(character.isdigit() for character in value)
            and any(not character.isalnum() for character in value)
        ):
            raise ValueError(
                "Mật khẩu mới cần có chữ hoa, chữ thường, số và ký tự đặc biệt."
            )
        return value

    # Kiểm tra mật khẩu mới và trường xác nhận mật khẩu phải khớp nhau.
    @model_validator(mode="after")
    def check_passwords_match(self) -> "PasswordChange":
        # Chặn yêu cầu đổi mật khẩu khi mật khẩu mới và trường xác nhận nhập lại không trùng khớp.
        if self.new_password != self.confirm_new_password:
            raise ValueError("Mật khẩu mới và xác nhận mật khẩu mới không khớp.")
        return self


# Schema Pydantic nhận mật khẩu, lý do và xác nhận khi xóa tài khoản.
class DeleteAccountRequest(BaseModel):
    password: Optional[str] = None
    reason: Optional[str] = None
    confirmation: Optional[str] = None


# Schema Pydantic trả về thông tin người dùng cùng trạng thái hoạt động và khóa.
class UserOut(UserBase):
    id: uuid.UUID
    is_active: bool
    status: str = "active"
    lock_reason: Optional[str] = None
    locked_at: Optional[datetime] = None
    locked_by: Optional[uuid.UUID] = None
    lock_until: Optional[datetime] = None
    token_version: int = 1
    dormancy_level: Optional[str] = "active"
    can_delete: bool = True
    cannot_delete_reason: Optional[str] = None
    preferred_language: Optional[str] = "vi"
    language: Optional[str] = "vi"
    font_size_mode: Optional[str] = "system"
    custom_font_scale: int = Field(default=2, ge=0, le=4)
    vibration_enabled: bool = True
    notifications_enabled: bool = True
    alert_sound_enabled: bool = True
    critical_alert_enabled: bool = True
    two_factor_enabled: bool = False
    location_enabled: bool = True
    location_latitude: Optional[float] = None
    location_longitude: Optional[float] = None
    location_address: Optional[str] = None
    cchn_number: Optional[str] = None
    specialty: Optional[str] = None
    workplace: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    last_login_at: Optional[datetime] = None
    assigned_house: Optional[str] = None
    household_id: Optional[uuid.UUID] = None
    role_title: Optional[str] = None
    role_in_house: Optional[str] = None
    is_owner: Optional[bool] = None
    has_house: Optional[bool] = None
    can_view_health: Optional[bool] = None
    can_view_camera: Optional[bool] = None
    can_handle_emergency: Optional[bool] = None
    can_manage_devices: Optional[bool] = None
    can_manage_records: Optional[bool] = None
    device_count: Optional[int] = 0
    has_devices: Optional[bool] = False
    default_camera_id: Optional[str] = None
    default_camera_name: Optional[str] = None

    # Gán bí danh trường ngôn ngữ bằng giá trị ngôn ngữ ưu tiên sau khi validate.
    @model_validator(mode="after")
    def set_language_alias(self) -> "UserOut":
        self.language = self.preferred_language
        return self

    model_config = {"from_attributes": True}


# Schema Pydantic cập nhật trạng thái khóa hoặc mở khóa người dùng kèm lý do.
class UserStatusUpdate(BaseModel):
    status: Literal["active", "locked_admin"]
    reason: str = Field(min_length=3, max_length=500, description="Lý do khóa hoặc mở khóa bắt buộc")


# Schema Pydantic trả về danh sách người dùng có phân trang và tổng số trang.
class UserPaginationOut(BaseModel):
    items: list[UserOut]
    total: int
    page: int
    page_size: int
    total_pages: int


# Schema dữ liệu xem trước danh sách tài khoản không hoạt động theo cấp độ.
class DormantPreviewOut(BaseModel):
    level: str
    threshold_days: int
    count: int
    items: list[UserOut]


# Schema đầu vào thực hiện nhắc nhở, khóa hoặc xóa tài khoản hàng loạt.
class DormantBatchActionIn(BaseModel):
    level: Literal["3m", "6m", "1y"]
    action: Literal["remind", "lock", "delete"]
    reason: str = Field(min_length=3, max_length=500, description="Lý do thực hiện hành động hàng loạt")
    confirmed: bool = True


# Schema phản hồi token đăng nhập kèm thông tin người dùng và xác thực 2FA.
class Token(BaseModel):
    access_token: str = ""
    refresh_token: str = ""
    token_type: str = "bearer"
    user: Optional[UserOut] = None
    requires_2fa: bool = False
    two_factor_token: Optional[str] = None


# Schema thông tin thiết bị đầu cuối và phiên hoạt động của người dùng.
class UserTerminalOut(BaseModel):
    id: uuid.UUID
    device_name: str
    device_type: str = "mobile"
    os: Optional[str] = None
    browser: Optional[str] = None
    ip_address: str
    location: Optional[str] = "Đà Nẵng, Việt Nam"
    last_active_at: Optional[datetime] = None
    is_current: bool = False
    is_active: bool = True
    created_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


# Schema thông tin lịch sử đăng nhập thiết bị, IP và trạng thái xác thực.
class UserLoginHistoryOut(BaseModel):
    id: uuid.UUID
    device_name: str
    ip_address: str
    location: Optional[str] = "Đà Nẵng, Việt Nam"
    login_time: datetime
    login_method: str = "Mật khẩu"
    status: str = "success"
    user_agent: Optional[str] = None
    is_current: bool = False

    model_config = {"from_attributes": True}
