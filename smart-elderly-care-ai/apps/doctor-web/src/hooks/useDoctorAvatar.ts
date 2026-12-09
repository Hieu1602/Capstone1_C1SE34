/**
 * ============================================================================
 * TỔNG QUAN FILE: useDoctorAvatar.ts (apps/doctor-web/src/hooks/)
 * ============================================================================
 * - Vai trò: Custom Hook giúp các màn hình Doctor Web luôn lấy được ảnh đại diện (avatar) mới nhất của Bác sĩ.
 * - Cách hoạt động:
 *   1) Đọc ngay `avatar_url` từ Zustand store để hiện tức thì.
 *   2) Gọi ngầm `authApi.getMe()` khi mở trang để đồng bộ ảnh mới nhất từ server.
 *   3) Lắng nghe sự kiện `doctor-profile-updated` và `storage` để đổi ảnh đồng loạt trên mọi tab.
 * ============================================================================
 */
import { useEffect, useState } from 'react';
import { useDoctorAuthStore, getDoctorAvatarUri } from '../store/useDoctorAuthStore';
import { authApi } from '../services/api';

/**
 * Hook useDoctorAvatar: Lấy và giữ đồng bộ URI ảnh đại diện của bác sĩ hiện tại.
 * - Tham số: không có.
 * - Trả về: chuỗi URL ảnh đại diện hợp lệ hoặc `null` nếu chưa đặt ảnh.
 */
export const useDoctorAvatar = (): string | null => {
  const avatarUrl = useDoctorAuthStore((s) => s.user?.avatar_url);
  const [avatar, setAvatar] = useState(() => getDoctorAvatarUri(avatarUrl));

  // Tự động đồng bộ thông tin hồ sơ và avatar mới nhất từ CSDL Backend
  useEffect(() => {
    authApi
      .getMe()
      .then((me) => {
        if (me) {
          useDoctorAuthStore.getState().updateUser(me);
          setAvatar(getDoctorAvatarUri(me.avatar_url));
        }
      })
      .catch(() => {});
  }, []);

  // Đồng bộ avatar mỗi khi giá trị avatar_url trong store Auth thay đổi
  useEffect(() => {
    setAvatar(getDoctorAvatarUri(avatarUrl));
  }, [avatarUrl]);

  // Lắng nghe sự kiện cập nhật hồ sơ nội bộ hoặc thay đổi localStorage từ tab khác để làm mới avatar
  useEffect(() => {
    const handleProfileUpdate = () => {
      setAvatar(getDoctorAvatarUri(useDoctorAuthStore.getState().user?.avatar_url));
    };
    window.addEventListener('doctor-profile-updated', handleProfileUpdate);
    window.addEventListener('storage', handleProfileUpdate);
    return () => {
      window.removeEventListener('doctor-profile-updated', handleProfileUpdate);
      window.removeEventListener('storage', handleProfileUpdate);
    };
  }, []);

  return avatar;
};
