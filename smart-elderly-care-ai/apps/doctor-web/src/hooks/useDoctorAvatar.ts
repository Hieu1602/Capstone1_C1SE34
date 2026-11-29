import { useEffect, useState } from 'react';
import { useDoctorAuthStore, getDoctorAvatarUri } from '../store/useDoctorAuthStore';
import { authApi } from '../services/api';

/** Avatar Bác sĩ lấy từ tài khoản hoặc localStorage, đồng bộ với Backend và Mobile App */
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

  useEffect(() => {
    setAvatar(getDoctorAvatarUri(avatarUrl));
  }, [avatarUrl]);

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
