/**
 * TỔNG QUAN FILE: DoctorSidebar.tsx (doctor-web/components/layout)
 * - Vai trò: Thanh menu điều hướng cố định bên trái của cổng Web Bác sĩ gồm Trang chủ, Lịch khám, Danh sách bệnh nhân, Thông báo và Cài đặt.
 * - Nơi sử dụng: Bố cục khung chính (`DoctorLayout` / `App.tsx`) trên cổng Doctor Web.
 * - Luồng dữ liệu: Khai báo danh sách route `NavLink` -> tự động làm nổi bật mục đang truy cập bằng `isActive` của React Router.
 */

import React from 'react';
import { NavLink } from 'react-router-dom';
import { Home, CalendarDays, Users, Bell, Settings } from 'lucide-react';

/**
 * Thanh sidebar bên trái điều hướng giữa các phân hệ lâm sàng và cài đặt tài khoản trên Web Bác sĩ.
 */
export const DoctorSidebar: React.FC = () => {
  const settingsItem = {
    to: '/settings',
    label: 'Cài đặt',
    icon: Settings,
    description: 'Hồ sơ bác sĩ & bảo mật hệ thống',
  };

  const navItems = [
    {
      to: '/',
      label: 'Trang chủ',
      icon: Home,
      description: 'Ca khám hôm nay & cảnh báo',
    },
    {
      to: '/appointments',
      label: 'Lịch khám',
      icon: CalendarDays,
      description: 'Lên lịch & nhắc nhở qua loa',
    },
    {
      to: '/patients',
      label: 'Danh sách bệnh nhân',
      icon: Users,
      description: 'Hồ sơ bệnh án & sinh hiệu',
    },
    {
      to: '/notifications',
      label: 'Thông báo',
      icon: Bell,
      description: 'Cảnh báo y tế & sự cố khẩn cấp',
    },
  ];

  /**
   * Render một liên kết điều hướng `NavLink` trên sidebar kèm icon và mô tả ngắn.
   * @param item Phần tử cấu hình route gồm `to`, `label`, `icon` và `description`.
   */
  const renderNavItem = (item: (typeof navItems)[number]) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.to === '/'}
        className={({ isActive }) =>
          `group flex items-start space-x-3 rounded-2xl px-3.5 py-3 text-xs font-semibold transition-all duration-150 ${
            isActive
              ? 'bg-blue-600 text-white shadow-blue-200 shadow-lg dark:shadow-none'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/60 dark:hover:text-white'
          }`
        }
      >
        {({ isActive }) => (
          <>
            <Icon
              className={`h-5 w-5 shrink-0 transition-transform duration-150 group-hover:scale-110 ${
                isActive ? 'text-white' : 'text-slate-400 group-hover:text-blue-600 dark:text-slate-400 dark:group-hover:text-blue-400'
              }`}
            />
            <div className="flex-1 min-w-0">
              <p className="truncate font-semibold">{item.label}</p>
              <p
                className={`truncate text-[10px] font-normal ${
                  isActive ? 'text-blue-100' : 'text-slate-400 dark:text-slate-400'
                }`}
              >
                {item.description}
              </p>
            </div>
          </>
        )}
      </NavLink>
    );
  };

  return (
    <aside className="w-64 shrink-0 border-r border-slate-200/80 bg-white dark:bg-[#131C31] dark:border-slate-800/80 h-full flex flex-col justify-between p-4 overflow-y-auto select-none z-20">
      <div>
        {/* Nhãn phân loại */}
        <p className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-400">
          Nghiệp vụ lâm sàng
        </p>

        <nav className="mt-2.5 space-y-1.5">{navItems.map(renderNavItem)}</nav>
      </div>

      {/* Cài đặt & Footer dưới cùng */}
      <div className="space-y-3 pt-4">
        <div className="border-t border-slate-100 dark:border-slate-800/80 pt-3">
          {renderNavItem(settingsItem)}
        </div>
        <div className="border-t border-slate-100 dark:border-slate-800/80 pt-3 text-center">
          <p className="text-[10px] font-medium text-slate-400 dark:text-slate-500">SmartCare AI Doctor Portal v2.4.0</p>
          <p className="text-[10px] text-slate-400 dark:text-slate-500">Bảo mật tiêu chuẩn Y tế</p>
        </div>
      </div>
    </aside>
  );
};
