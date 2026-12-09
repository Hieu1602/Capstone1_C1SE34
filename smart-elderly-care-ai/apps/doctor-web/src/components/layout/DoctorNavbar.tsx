/**
 * TỔNG QUAN FILE: DoctorNavbar.tsx (apps/doctor-web/src/components/layout/DoctorNavbar.tsx)
 * - Vai trò: Thanh điều hướng trên cùng của Cổng Bác sĩ (`apps/doctor-web`), cung cấp ô tìm kiếm nhanh phím tắt `⌘K`/`Ctrl+K`,
 *   nút đổi giao diện Sáng/Tối, chuông trung tâm thông báo lâm sàng đồng bộ 2 chiều với Mobile App và menu tài khoản bác sĩ.
 * - Nơi sử dụng: Bên trong `DoctorLayout.tsx`.
 * - Luồng dữ liệu: Tải danh sách thông báo tổng hợp (`fetchDoctorNavbarNotifications`) -> lắng nghe `doctorWebSocket` & `NOTIFS_SYNC_EVENT`
 *   -> xử lý đánh dấu đã đọc, xác nhận sự cố và mở modal chi tiết.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Moon, Sun, X } from 'lucide-react';
import { useDoctorAuthStore } from '../../store/useDoctorAuthStore';
import { householdApi, incidentsApi } from '../../services/api';
import { doctorWebSocket } from '../../services/websocket';
import type { Incident } from '../../types';
import { NotificationDetailModal, UnifiedNotification } from '../clinical/notifications/NotificationDetailModal';
import {
  getStoredReadIds,
  markAllAsRead,
  markAsRead,
  toggleReadStatus,
  syncReadToServer,
  NOTIFS_SYNC_EVENT,
  syncReadsFromServer,
  handleReadsWsMessage,
  SyncPayload,
} from '../../utils/notificationSync';
import { isNotificationReadInSet, applyAcknowledgeToItem } from '../../utils/notificationBuilder';
import { fetchDoctorNavbarNotifications } from './navbarNotifications';
import { NotificationBellPopover } from './NotificationBellPopover';
import { DoctorProfileMenu } from './DoctorProfileMenu';
import { useDoctorAvatar } from '../../hooks/useDoctorAvatar';
import { getDoctorInitial } from '../../utils/text';

const NOTIF_REFRESH_EVENTS = [
  'ALERT_NEW',
  'INITIAL_ALERTS',
  'INCIDENT_RESOLVED',
  'INCIDENT_ESCALATED',
  'INCIDENTS_ACKNOWLEDGED',
];

/**
 * Thanh điều hướng trên cùng của Cổng Bác sĩ với tìm kiếm nhanh, chuyển theme Sáng/Tối và trung tâm thông báo.
 *
 * @returns Header Navbar hoàn chỉnh kèm popover chuông thông báo và modal chi tiết sự cố.
 */
export const DoctorNavbar: React.FC = () => {
  const navigate = useNavigate();
  const { user, logout } = useDoctorAuthStore();
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [isDark, setIsDark] = useState<boolean>(() => {
    return document.documentElement.classList.contains('dark') || localStorage.getItem('@doctor_theme') === 'dark';
  });

  const [notifications, setNotifications] = useState<UnifiedNotification[]>([]);
  const [selectedNotif, setSelectedNotif] = useState<UnifiedNotification | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const notifDropdownRef = useRef<HTMLDivElement | null>(null);
  const doctorName = user?.full_name || 'BS. Trần Văn Minh';
  const doctorInitial = getDoctorInitial(doctorName);

  const doctorAvatar = useDoctorAvatar();

  /**
   * Chuyển đổi giao diện Sáng / Tối trên thẻ `<html>` và lưu lựa chọn vào `localStorage`.
   */
  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('@doctor_theme', next ? 'dark' : 'light');
  };

  // Lắng nghe sự kiện đồng bộ trạng thái đọc/chưa đọc toàn cục từ bất kỳ component nào (0ms)
  useEffect(() => {
    // Đồng bộ trạng thái đã đọc giữa thanh thông báo và các màn hình khác qua CustomEvent
    const handleSync = (e: Event) => {
      const customEvent = e as CustomEvent<SyncPayload>;
      const nextSet = customEvent.detail?.readIds
        ? new Set(customEvent.detail.readIds)
        : getStoredReadIds();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: isNotificationReadInSet(n, nextSet) })));
    };

    window.addEventListener(NOTIFS_SYNC_EVENT, handleSync);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener(NOTIFS_SYNC_EVENT, handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, []);

  /**
   * Tải danh sách thông báo lâm sàng tổng hợp cho chuông Navbar (giữ danh sách cũ nếu lỗi mạng).
   */
  const fetchNotifData = useCallback(async () => {
    // Tải danh sách thông báo tổng hợp và bỏ qua lỗi mạng để giữ nguyên danh sách cũ
    try {
      const list = await fetchDoctorNavbarNotifications(user?.id);
      setNotifications(list);
    } catch {
      // Fallback
    }
  }, [user?.id]);

  // Lắng nghe dữ liệu ban đầu và WebSocket Real-time
  useEffect(() => {
    fetchNotifData();
    syncReadsFromServer();
    const interval = setInterval(fetchNotifData, 30000);
    const unsubscribe = doctorWebSocket.subscribe((data) => {
      // Thiết bị khác (App bác sĩ) của chính tài khoản này vừa đọc thông báo
      if (handleReadsWsMessage(data)) return;
      if (NOTIF_REFRESH_EVENTS.includes(data?.type) || data?.alert_type) {
        fetchNotifData();
      }
    });

    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [fetchNotifData]);

  // Phím tắt ⌘K để focus tìm kiếm
  useEffect(() => {
    // Bắt tổ hợp phím Ctrl+K hoặc Cmd+K để focus nhanh vào ô tìm kiếm trên navbar
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Đóng dropdown khi click ra ngoài
  useEffect(() => {
    // Đóng menu dropdown thông báo khi người dùng click ra bên ngoài vùng chứa danh sách
    const handleClickOutside = (e: MouseEvent) => {
      if (notifDropdownRef.current && !notifDropdownRef.current.contains(e.target as Node)) {
        setShowNotifMenu(false);
      }
    };
    if (showNotifMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showNotifMenu]);

  // Đánh dấu đã đọc tất cả
  const handleMarkAllRead = async () => {
    // Gọi API xác nhận tất cả sự cố và ghi cảnh báo thay vì chặn cập nhật đã đọc cục bộ
    try {
      incidentsApi.acknowledgeAll().catch(console.warn);
    } catch (err) {
      console.warn('Acknowledge all backend fallback:', err);
    }
    const eligible = notifications.filter((n) => n.type !== 'INVITE' || n.isRead);
    const allIds = eligible.map((n) => n.id);
    const rawIds = eligible.map((n) => n.rawIncidentId || '').filter(Boolean);
    markAllAsRead(allIds, rawIds);
    setNotifications((prev) =>
      prev.map((n) => (n.type !== 'INVITE' || n.isRead ? { ...n, isRead: true } : n))
    );
  };

  /**
   * Đảo trạng thái Đã đọc <-> Chưa đọc cho một dòng thông báo cụ thể (ngăn nổi bọt sự kiện click vào dòng).
   *
   * @param e Sự kiện click chuột từ nút đánh dấu đọc.
   * @param item Mục thông báo cần đổi trạng thái đọc.
   */
  const handleToggleSingleRead = (e: React.MouseEvent, item: UnifiedNotification) => {
    e.stopPropagation();
    if (!item.isRead && item.rawIncidentId) {
      syncReadToServer(item.rawIncidentId, item.rawIncident);
    }
    const { isRead } = toggleReadStatus(item.id, item.rawIncidentId);
    setNotifications((prev) =>
      prev.map((n) =>
        n.id === item.id || (n.rawIncidentId && n.rawIncidentId === item.rawIncidentId)
          ? { ...n, isRead }
          : n
      )
    );
  };

  /**
   * Đánh dấu đã đọc khi bác sĩ click vào một thông báo, đồng bộ lên server và mở modal chi tiết.
   *
   * @param item Mục thông báo vừa được chọn.
   */
  const handleNotificationClick = (item: UnifiedNotification) => {
    markAsRead(item.id, item.rawIncidentId);
    syncReadToServer(item.rawIncidentId, item.rawIncident);
    setNotifications((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)));
    setShowNotifMenu(false);
    setSelectedNotif(item);
    setShowDetailModal(true);
  };

  /**
   * Gửi xác nhận tiếp nhận sự cố (Acknowledge) lên backend, đánh dấu đã đọc và cập nhật UI ngay lập tức.
   *
   * @param item Thông báo sự cố cần bác sĩ xác nhận tiếp nhận.
   */
  const handleAcknowledgeNotification = async (item: UnifiedNotification) => {
    if (item.rawIncidentId) {
      // Gọi API xác nhận sự cố và ghi log nếu lỗi để vẫn đánh dấu đã đọc trên UI
      try {
        await incidentsApi.acknowledge(item.rawIncidentId);
      } catch (err) {
        console.warn('Acknowledge incident error:', err);
      }
    }
    markAsRead(item.id, item.rawIncidentId);
    const labelDoctorName = user?.full_name ? `BS. ${user.full_name}` : 'Bác sĩ phụ trách';
    // So khớp thông báo theo id hoặc rawIncidentId để cập nhật đồng thời danh sách và modal chi tiết
    const matchesItem = (n: UnifiedNotification) =>
      n.id === item.id || Boolean(n.rawIncidentId && n.rawIncidentId === item.rawIncidentId);

    setNotifications((prev) => prev.map((n) => (matchesItem(n) ? applyAcknowledgeToItem(n, labelDoctorName) : n)));
    setSelectedNotif((curr) => (curr && matchesItem(curr) ? applyAcknowledgeToItem(curr, labelDoctorName) : curr));
  };

  // Tách memberId từ ghi chú sự cố rồi gửi chấp nhận hoặc từ chối lời mời vào nhà
  const handleRespondInvite = async (incident: Incident, action: 'accept' | 'reject') => {
    const memberIdMatch = (incident.notes || incident.note || '')?.match(/MEMBER_ID:([a-fA-F0-9-]+)/);
    const memberId = memberIdMatch?.[1] || incident.device_id || incident.id;
    // Gửi phản hồi lời mời, xác nhận sự cố và tải lại thông báo trong khối bắt lỗi an toàn
    try {
      await householdApi.respondInvite(memberId, action);
      await incidentsApi.acknowledge(incident.id, action === 'accept' ? 'Đã đồng ý vào nhà' : 'Đã từ chối vào nhà');
      fetchNotifData();
    } catch (e) {
      console.warn('Respond invite error:', e);
    }
  };

  // Điều hướng thanh tìm kiếm nhanh tới trang lịch hẹn, cài đặt hoặc tìm kiếm bệnh nhân
  const handleQuickSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickSearch.trim();
    if (!raw) return;
    const q = raw.toLowerCase();
    // Phân loại từ khóa tìm kiếm nhanh để chuyển đúng route lịch khám, cài đặt hay bệnh nhân
    if (q.includes('lịch') || q.includes('hẹn') || q.includes('khám')) {
      navigate('/appointments');
    } else if (q.includes('cài đặt') || q.includes('mật khẩu') || q.includes('hồ sơ bác sĩ')) {
      navigate('/settings');
    } else {
      navigate(`/patients?search=${encodeURIComponent(raw)}`);
    }
  };

  return (
    <header className="sticky top-0 z-30 flex h-16 w-full items-center justify-between gap-4 border-b border-slate-200/80 bg-white/95 px-6 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#131C31]/95 shrink-0">
      {/* Bên trái: Brand & Định danh Bác sĩ gia đình */}
      <div
        onClick={() => navigate('/')}
        className="flex cursor-pointer items-center space-x-3 shrink-0"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white p-1 border border-slate-200/80 shadow-xs dark:bg-slate-800 dark:border-slate-700 overflow-hidden shrink-0">
          <img
            src="/assets/logo.png"
            alt="SECA Logo"
            className="h-full w-full object-contain"
          />
        </div>
        <div>
          <div className="flex items-center space-x-2">
            <span className="font-heading text-base font-bold tracking-tight text-slate-900 dark:text-white">
              SmartCare AI
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 hidden sm:block">
            Phân hệ Chăm sóc & Theo dõi Sức khỏe Người cao tuổi
          </p>
        </div>
      </div>

      {/* Chính giữa: Thanh tìm kiếm nhanh toàn hệ thống */}
      <form
        onSubmit={handleQuickSearchSubmit}
        className="hidden lg:flex flex-1 max-w-md items-center relative"
      >
        <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-slate-400" />
        <input
          ref={searchInputRef}
          type="text"
          value={quickSearch}
          onChange={(e) => setQuickSearch(e.target.value)}
          placeholder="Tìm nhanh bệnh nhân, lịch khám, hồ sơ y tế..."
          className="w-full rounded-xl border border-slate-200/90 bg-[#F4F7FE]/80 py-2 pl-10 pr-10 text-xs font-medium text-slate-800 placeholder-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-100 dark:placeholder-slate-500"
        />
        {quickSearch && (
          <button
            type="button"
            onClick={() => {
              setQuickSearch('');
              searchInputRef.current?.focus();
            }}
            title="Xóa từ khóa"
            className="absolute right-2.5 flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </form>

      {/* Bên phải: Nền tối, Chuông thông báo & Hồ sơ Bác sĩ */}
      <div className="flex items-center space-x-2.5 shrink-0">
        {/* Nút Chuyển đổi Chế độ Nền tối / Nền sáng */}
        <button
          onClick={toggleTheme}
          className="rounded-xl p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800"
          title={isDark ? 'Chuyển sang Chế độ sáng' : 'Chuyển sang Chế độ nền tối (Trực ca đêm)'}
        >
          {isDark ? <Sun className="h-5 w-5 text-amber-500" /> : <Moon className="h-5 w-5" />}
        </button>

        {/* Nút Chuông thông báo & Popover Thông báo như trên App */}
        <NotificationBellPopover
          dropdownRef={notifDropdownRef}
          isOpen={showNotifMenu}
          onToggleOpen={() => {
            setShowNotifMenu(!showNotifMenu);
            setShowProfileMenu(false);
            if (!showNotifMenu) fetchNotifData();
          }}
          notifications={notifications}
          onMarkAllRead={handleMarkAllRead}
          onToggleSingleRead={handleToggleSingleRead}
          onNotificationClick={handleNotificationClick}
          onViewAll={() => {
            setShowNotifMenu(false);
            navigate('/notifications');
          }}
        />

        {/* Thông tin Bác sĩ & Menu Dropdown */}
        <DoctorProfileMenu
          isOpen={showProfileMenu}
          onToggleOpen={() => {
            setShowProfileMenu(!showProfileMenu);
            setShowNotifMenu(false);
          }}
          doctorName={doctorName}
          doctorInitial={doctorInitial}
          doctorAvatar={doctorAvatar}
          doctorPhone={user?.phone}
          onNavigateSettings={() => {
            setShowProfileMenu(false);
            navigate('/settings');
          }}
          onLogout={logout}
        />
      </div>

      {/* Modal / Tab Chi tiết Thông báo Bác sĩ */}
      <NotificationDetailModal
        isOpen={showDetailModal}
        notif={selectedNotif}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedNotif(null);
        }}
        onAcknowledge={handleAcknowledgeNotification}
        onNavigate={(url) => {
          setShowDetailModal(false);
          setSelectedNotif(null);
          navigate(url);
        }}
        onRespondInvite={handleRespondInvite}
      />
    </header>
  );
};
