/**
 * TỔNG QUAN FILE: SettingsPage.tsx (apps/doctor-web/src/pages)
 * - Vai trò: Trang Cài đặt & Hồ sơ Bác sĩ gia đình (quản lý hồ sơ hành nghề, ảnh đại diện, mật khẩu, danh sách thiết bị đang đăng nhập, chính sách bảo mật và công tắc thông báo).
 * - Ai gọi / Nơi sử dụng: Route `/settings` trong `apps/doctor-web/src/App.tsx`.
 * - Luồng dữ liệu: Đồng bộ dữ liệu từ `useDoctorAuthStore` + `authApi.getMe()` và phân bố xuống 2 cột (`DoctorProfileColumn`, `SettingsPreferencesColumn`) cùng các modal cài đặt.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useDoctorAuthStore, getDoctorAvatarUri } from '../store/useDoctorAuthStore';
import { authApi, doctorApi } from '../services/api';
import { useDoctorDataStore } from '../store/useDoctorDataStore';
import { DoctorProfileInfo } from '../types';
import {
  DoctorEditProfileModal,
  DoctorChangePasswordModal,
  DoctorDevicesModal,
  DoctorComplianceModal,
  DoctorLogoutModal,
  DoctorProfileColumn,
  SettingsPreferencesColumn,
  AvatarPreviewModal,
  type AlertSwitchItem,
  type SettingsMenuAction,
} from '../components/settings';
import { KeyRound, FileCheck2, Monitor, CheckCircle2 } from 'lucide-react';
import { getDoctorInitial } from '../utils/text';

/** Trang cài đặt hồ sơ cá nhân, tùy chọn cảnh báo và bảo mật tài khoản cho bác sĩ. */
export const SettingsPage: React.FC = () => {
  const { user, logout } = useDoctorAuthStore();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [docInfo, setDocInfo] = useState<DoctorProfileInfo>(() => {
    const saved = localStorage.getItem('seca_doctor_profile_custom');
    const parsed = saved ? JSON.parse(saved) : {};
    return {
      name: parsed.name || user?.full_name || 'BS. Trần Văn Minh',
      gender: parsed.gender || (user as any)?.gender || 'Nam',
      degree: parsed.degree || 'Bác sĩ chuyên khoa',
      specialty: parsed.specialty || user?.specialty || 'Y học Gia đình & Lão khoa',
      hospital: parsed.hospital || user?.workplace || 'Hệ thống Smart Elderly Care AI',
      department: parsed.department || 'Khoa Chăm sóc Người cao tuổi',
      phone: parsed.phone || user?.phone || '0905111222',
      cchn_number: parsed.cchn_number || user?.cchn_number || '028491/BYT-CCHN',
      avatarUri: getDoctorAvatarUri(user?.avatar_url),
    };
  });

  // Đồng bộ họ tên, chuyên khoa, nơi công tác, số CCHN và ảnh đại diện từ store người dùng vào state form cài đặt.
  useEffect(() => {
    const nextAvatar = getDoctorAvatarUri(user?.avatar_url);
    setDocInfo((prev) => ({
      ...prev,
      name: user?.full_name || prev.name,
      specialty: user?.specialty || prev.specialty,
      hospital: user?.workplace || prev.hospital,
      cchn_number: user?.cchn_number || prev.cchn_number,
      avatarUri: nextAvatar,
    }));
    setEditForm((prev) => ({ ...prev, avatarUri: nextAvatar }));
  }, [user?.avatar_url, user?.full_name, user?.specialty, user?.workplace, user?.cchn_number]);

  // Gọi API lấy lại hồ sơ bác sĩ mới nhất khi vào trang cài đặt để cập nhật store và bỏ qua lỗi ngầm.
  useEffect(() => {
    authApi
      .getMe()
      .then((me) => {
        if (me) useDoctorAuthStore.getState().updateUser(me);
      })
      .catch(() => {});
  }, []);

  // Lắng nghe sự kiện cập nhật hồ sơ bác sĩ hoặc storage để đồng bộ ngay ảnh đại diện mới trên trang cài đặt.
  useEffect(() => {
    // Đồng bộ ảnh đại diện mới nhất từ store vào state hiển thị và form chỉnh sửa khi hồ sơ bác sĩ thay đổi.
    const handleProfileUpdate = () => {
      const latestUser = useDoctorAuthStore.getState().user;
      const nextAvatar = getDoctorAvatarUri(latestUser?.avatar_url);
      setDocInfo((prev) => ({ ...prev, avatarUri: nextAvatar }));
      setEditForm((prev) => ({ ...prev, avatarUri: nextAvatar }));
    };
    window.addEventListener('doctor-profile-updated', handleProfileUpdate);
    window.addEventListener('storage', handleProfileUpdate);
    return () => {
      window.removeEventListener('doctor-profile-updated', handleProfileUpdate);
      window.removeEventListener('storage', handleProfileUpdate);
    };
  }, []);

  const [patientCount, setPatientCount] = useState(() => useDoctorDataStore.getState().patients.length);
  const [appointmentCount, setAppointmentCount] = useState(() => useDoctorDataStore.getState().appointments.length);
  const [terminals, setTerminals] = useState<any[]>([]);
  const [loadingTerminals, setLoadingTerminals] = useState(false);

  // Modals state
  const [activeModal, setActiveModal] = useState<
    'NONE' | 'EDIT_PROFILE' | 'PASSWORD' | 'COMPLIANCE' | 'DEVICES' | 'LOGOUT'
  >('NONE');
  const [isPreviewAvatarOpen, setIsPreviewAvatarOpen] = useState(false);

  // Đăng ký và gỡ sự kiện bàn phím toàn cục để đóng modal xem ảnh đại diện khi đang mở.
  useEffect(() => {
    if (!isPreviewAvatarOpen) return;
    // Đóng cửa sổ phóng to ảnh đại diện bác sĩ ngay lập tức khi người dùng nhấn phím Escape.
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPreviewAvatarOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPreviewAvatarOpen]);

  const [editForm, setEditForm] = useState<DoctorProfileInfo>(docInfo);
  const [savingProfile, setSavingProfile] = useState(false);
  const [pwdError, setPwdError] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  // Notification switches (persisted in localStorage)
  const [notifyEmergency, setNotifyEmergency] = useState<boolean>(() => {
    const saved = localStorage.getItem('@doctor_notify_emergency');
    return saved === null ? true : saved === 'true';
  });
  const [notifyAppt, setNotifyAppt] = useState<boolean>(() => {
    const saved = localStorage.getItem('@doctor_notify_appt');
    return saved === null ? true : saved === 'true';
  });
  const [notifyFallAlert, setNotifyFallAlert] = useState<boolean>(() => {
    const saved = localStorage.getItem('@doctor_notify_fall_alert');
    return saved === null ? true : saved === 'true';
  });
  const [isDarkMode, setIsDarkMode] = useState<boolean>(
    () => document.documentElement.classList.contains('dark') || localStorage.getItem('@doctor_theme') === 'dark'
  );
  const [toastMsg, setToastMsg] = useState('');

  // Hiển thị thông báo nhanh trên giao diện cài đặt rồi tự động ẩn sau 3 giây.
  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3000);
  };

  // Chuyển đổi giao diện sáng hoặc tối, lưu tùy chọn vào localStorage và thông báo trạng thái cho bác sĩ.
  const toggleDarkMode = () => {
    const next = !isDarkMode;
    setIsDarkMode(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('@doctor_theme', next ? 'dark' : 'light');
    showToast(next ? 'Đã bật Chế độ nền tối (Dark mode).' : 'Đã chuyển về Chế độ sáng.');
  };

  // Tải song song số liệu bệnh nhân, lịch khám và danh sách phiên thiết bị đang đăng nhập
  const fetchStatsAndDevices = useCallback(async () => {
    setLoadingTerminals(true);
    // Gọi song song API bệnh nhân, lịch khám và thiết bị bằng Promise.allSettled để tránh lỗi một nhánh làm hỏng toàn bộ.
    try {
      const [patRes, aptRes, termRes] = await Promise.allSettled([
        doctorApi.getPatients(),
        doctorApi.getAppointments(),
        authApi.getTerminals(),
      ]);
      // Chỉ cập nhật tổng số bệnh nhân khi API trả về thành công và đúng định dạng mảng hợp lệ.
      if (patRes.status === 'fulfilled' && Array.isArray(patRes.value)) setPatientCount(patRes.value.length);
      // Chỉ cập nhật tổng số lịch khám khi API trả về thành công và dữ liệu đúng dạng mảng.
      if (aptRes.status === 'fulfilled' && Array.isArray(aptRes.value)) setAppointmentCount(aptRes.value.length);
      // Chỉ cập nhật danh sách thiết bị đăng nhập khi API terminals thành công và trả về mảng hợp lệ.
      if (termRes.status === 'fulfilled' && Array.isArray(termRes.value)) setTerminals(termRes.value);
    } finally {
      setLoadingTerminals(false);
    }
  }, []);

  // Tự động tải thống kê số lượng và danh sách phiên đăng nhập thiết bị ngay khi vào trang cài đặt.
  useEffect(() => {
    fetchStatsAndDevices();
  }, [fetchStatsAndDevices]);

  // Cập nhật ảnh đại diện mới vào state, localStorage, store xác thực và phát sự kiện đồng bộ cho các thành phần khác.
  const syncAvatarLocally = (avatarUri: string | null) => {
    const next = { ...docInfo, avatarUri };
    setDocInfo(next);
    setEditForm((prev) => ({ ...prev, avatarUri }));
    localStorage.setItem('seca_doctor_profile_custom', JSON.stringify(next));
    useDoctorAuthStore.getState().updateUser({ avatar_url: avatarUri });
    window.dispatchEvent(new Event('doctor-profile-updated'));
  };

  // Đọc file ảnh bác sĩ vừa chọn thành data URL để hiển thị tức thì và tải lên máy chủ lưu trữ.
  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result);
      syncAvatarLocally(dataUrl);
      // Thử tải ảnh đại diện qua endpoint upload multipart trước và chuyển sang cập nhật JSON nếu tải file thất bại.
      try {
        const updatedMe = await authApi.uploadAvatar(file);
        if (updatedMe?.avatar_url) {
          syncAvatarLocally(updatedMe.avatar_url);
        }
        showToast('Đã cập nhật ảnh đại diện Bác sĩ thành công.');
      } catch {
        // Dự phòng lưu ảnh đại diện dạng data URL qua API updateMe và báo lỗi nếu máy chủ vẫn từ chối.
        try {
          const updatedMe = await authApi.updateMe({ avatar_url: dataUrl });
          if (updatedMe?.avatar_url) {
            syncAvatarLocally(updatedMe.avatar_url);
          }
          showToast('Đã cập nhật ảnh đại diện Bác sĩ thành công.');
        } catch {
          showToast('Không thể lưu ảnh đại diện lên máy chủ.');
        }
      }
    };
    reader.readAsDataURL(file);
  };

  // Đặt lại ảnh đại diện bác sĩ về mặc định ở giao diện cục bộ và gửi yêu cầu xóa ảnh trên máy chủ.
  const handleResetAvatar = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    syncAvatarLocally(null);
    // Gọi API xóa ảnh đại diện trên máy chủ và fallback sang cập nhật avatar_url rỗng nếu endpoint xóa gặp lỗi.
    try {
      await authApi.deleteAvatar();
    } catch {
      // Thử xóa liên kết avatar bằng API updateMe và bỏ qua lỗi mạng để giữ trải nghiệm đặt lại cục bộ mượt mà.
      try {
        await authApi.updateMe({ avatar_url: null });
      } catch {}
    }
    showToast('Đã đặt lại ảnh đại diện mặc định (Chữ M nền xanh y tế).');
  };

  // Kiểm tra tên không rỗng, chuẩn hóa thông tin chuyên môn bác sĩ rồi lưu đồng thời vào máy chủ và localStorage.
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editForm.name.trim()) return;
    setSavingProfile(true);
    // Cập nhật hồ sơ bác sĩ ở local, store và máy chủ trong khối try/finally để luôn tắt trạng thái đang lưu.
    try {
      const updated: DoctorProfileInfo = {
        ...editForm,
        name: editForm.name.trim(),
        gender: editForm.gender || 'Nam',
        degree: editForm.degree.trim(),
        specialty: editForm.specialty.trim(),
        hospital: editForm.hospital.trim(),
        department: editForm.department.trim(),
        phone: editForm.phone.trim(),
      };
      setDocInfo(updated);
      localStorage.setItem('seca_doctor_profile_custom', JSON.stringify(updated));
      const userPayload = {
        full_name: updated.name,
        specialty: updated.specialty,
        workplace: updated.hospital,
        ...({ gender: updated.gender } as any),
      };
      useDoctorAuthStore.getState().updateUser({
        ...userPayload,
        ...(updated.avatarUri === null ? { avatar_url: null } : {}),
      });
      window.dispatchEvent(new Event('doctor-profile-updated'));
      // Đồng bộ xóa ảnh cũ hoặc cập nhật thông tin bác sĩ lên API và bỏ qua lỗi để không chặn đóng modal.
      try {
        if (updated.avatarUri === null && user?.avatar_url) {
          await authApi.deleteAvatar();
        }
        await authApi.updateMe(userPayload);
      } catch {
        // ignore
      }
      setActiveModal('NONE');
      showToast('Đã cập nhật hồ sơ chuyên môn Bác sĩ thành công.');
    } finally {
      setSavingProfile(false);
    }
  };

  // Kiểm tra hợp lệ mật khẩu cũ, độ dài 8-16 ký tự và khớp xác nhận trước khi gọi API đổi mật khẩu.
  const handleSavePassword = async (oldPwd: string, newPwd: string, confirmPwd: string) => {
    setPwdError('');
    if (!oldPwd.trim()) return setPwdError('Vui lòng nhập mật khẩu hiện tại.');
    if (newPwd.length < 8 || newPwd.length > 16) {
      return setPwdError('Mật khẩu mới phải từ 8-16 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.');
    }
    if (newPwd !== confirmPwd) return setPwdError('Mật khẩu xác nhận không khớp với mật khẩu mới.');
    if (oldPwd === newPwd) return setPwdError('Mật khẩu mới phải khác mật khẩu hiện tại.');

    setSavingPwd(true);
    // Gửi yêu cầu đổi mật khẩu bác sĩ lên máy chủ, bắt lỗi API từ chối để hiển thị thông báo chi tiết.
    try {
      await authApi.changePassword({
        current_password: oldPwd,
        new_password: newPwd,
        confirm_new_password: confirmPwd,
      });
      setActiveModal('NONE');
      showToast('Đã thay đổi mật khẩu tài khoản Bác sĩ thành công.');
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      setPwdError(
        typeof detail === 'string'
          ? detail
          : 'Không thể đổi mật khẩu. Vui lòng kiểm tra lại mật khẩu hiện tại.'
      );
    } finally {
      setSavingPwd(false);
    }
  };

  // Thu hồi phiên đăng nhập trên thiết bị được chọn, tải lại danh sách thiết bị và thông báo kết quả.
  const handleRevokeTerminal = async (terminalId: string) => {
    // Gọi API xóa phiên đăng nhập thiết bị và bắt lỗi mạng hoặc máy chủ để báo không thể thu hồi phiên.
    try {
      await authApi.deleteTerminal(terminalId);
      await fetchStatsAndDevices();
      showToast('Đã thu hồi phiên đăng nhập thành công.');
    } catch {
      showToast('Không thể thu hồi phiên đăng nhập.');
    }
  };

  const doctorInitial = getDoctorInitial(docInfo.name);
  const hasMobile = terminals.some((t) => t.device_type === 'mobile');

  const alertSwitches: AlertSwitchItem[] = [
    {
      title: 'Thông báo sinh hiệu bất thường',
      sub: 'Hiển thị thông báo khi nhịp tim hoặc SpO2 của bệnh nhân vượt ngưỡng an toàn',
      val: notifyEmergency,
      onToggle: () => {
        const nextVal = !notifyEmergency;
        setNotifyEmergency(nextVal);
        localStorage.setItem('@doctor_notify_emergency', String(nextVal));
        showToast('Đã cập nhật: Thông báo sinh hiệu bất thường');
      },
    },
    {
      title: 'Thông báo sự cố khẩn cấp (Té ngã / SOS)',
      sub: 'Hiển thị thông báo ưu tiên khi phát hiện té ngã hoặc bệnh nhân nhấn SOS',
      val: notifyFallAlert,
      onToggle: () => {
        const nextVal = !notifyFallAlert;
        setNotifyFallAlert(nextVal);
        localStorage.setItem('@doctor_notify_fall_alert', String(nextVal));
        showToast('Đã cập nhật: Thông báo sự cố khẩn cấp (Té ngã / SOS)');
      },
    },
    {
      title: 'Nhắc lịch khám định kỳ',
      sub: 'Gửi thông báo nhắc trước giờ thăm khám (24h & 2h)',
      val: notifyAppt,
      onToggle: () => {
        const nextVal = !notifyAppt;
        setNotifyAppt(nextVal);
        localStorage.setItem('@doctor_notify_appt', String(nextVal));
        showToast('Đã cập nhật: Nhắc lịch khám định kỳ');
      },
    },
  ];

  const menuActions: SettingsMenuAction[] = [
    {
      icon: Monitor,
      bg: 'bg-indigo-600',
      title: 'Thiết bị đang đăng nhập (Web & App)',
      sub: hasMobile
        ? 'Đang mở song song trên cả Máy tính (Web) & Điện thoại (App)'
        : 'Đang mở trên Cổng Web Máy tính',
      onClick: () => {
        setActiveModal('DEVICES');
        fetchStatsAndDevices();
      },
    },
    {
      icon: KeyRound,
      bg: 'bg-sky-600',
      title: 'Đổi mật khẩu',
      sub: 'Bảo mật tài khoản đăng nhập Cổng Bác sĩ',
      onClick: () => {
        setPwdError('');
        setActiveModal('PASSWORD');
      },
    },
    {
      icon: FileCheck2,
      bg: 'bg-emerald-600',
      title: 'Chính sách & Bảo mật dữ liệu',
      sub: 'Tiêu chuẩn an toàn hồ sơ bệnh án điện tử',
      onClick: () => setActiveModal('COMPLIANCE'),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarChange} />

      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-xs font-semibold text-white shadow-xl animate-in fade-in">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>{toastMsg}</span>
        </div>
      )}

      <div>
        <h1 className="font-heading text-xl lg:text-2xl font-extrabold text-slate-900 dark:text-white">
          Cài đặt & Hồ sơ Bác sĩ
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Quản lý thông tin hành nghề, chứng chỉ CCHN, thiết bị đăng nhập và cài đặt hệ thống
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <DoctorProfileColumn
          docInfo={docInfo}
          doctorInitial={doctorInitial}
          patientCount={patientCount}
          appointmentCount={appointmentCount}
          onPreviewAvatar={() => setIsPreviewAvatarOpen(true)}
          onTriggerFileInput={() => fileInputRef.current?.click()}
          onResetAvatar={handleResetAvatar}
          onOpenEdit={() => {
            setEditForm(docInfo);
            setActiveModal('EDIT_PROFILE');
          }}
        />

        <SettingsPreferencesColumn
          alertSwitches={alertSwitches}
          menuActions={menuActions}
          isDarkMode={isDarkMode}
          onToggleDarkMode={toggleDarkMode}
          onOpenLogout={() => setActiveModal('LOGOUT')}
        />
      </div>

      {/* MODALS */}
      {activeModal === 'EDIT_PROFILE' && (
        <DoctorEditProfileModal
          editForm={editForm}
          setEditForm={setEditForm}
          doctorInitial={doctorInitial}
          savingProfile={savingProfile}
          onClose={() => setActiveModal('NONE')}
          onSave={handleSaveProfile}
          onTriggerFileInput={() => fileInputRef.current?.click()}
        />
      )}

      {activeModal === 'PASSWORD' && (
        <DoctorChangePasswordModal
          onClose={() => setActiveModal('NONE')}
          onSavePassword={handleSavePassword}
          pwdError={pwdError}
          savingPwd={savingPwd}
        />
      )}

      {activeModal === 'DEVICES' && (
        <DoctorDevicesModal
          terminals={terminals}
          loadingTerminals={loadingTerminals}
          onRefresh={fetchStatsAndDevices}
          onRevokeTerminal={handleRevokeTerminal}
          onClose={() => setActiveModal('NONE')}
        />
      )}

      {activeModal === 'COMPLIANCE' && <DoctorComplianceModal onClose={() => setActiveModal('NONE')} />}

      {activeModal === 'LOGOUT' && <DoctorLogoutModal onClose={() => setActiveModal('NONE')} onLogout={logout} />}

      <AvatarPreviewModal
        isOpen={isPreviewAvatarOpen}
        docInfo={docInfo}
        doctorInitial={doctorInitial}
        onClose={() => setIsPreviewAvatarOpen(false)}
        onChangeAvatar={() => fileInputRef.current?.click()}
        onResetAvatar={handleResetAvatar}
      />
    </div>
  );
};
export default SettingsPage;
