/**
 * TỔNG QUAN FILE: RoleListView.tsx (apps/web/src/components/role-manager)
 * - Vai trò: Màn hình chính liệt kê các vai trò hệ thống kèm ô tìm kiếm, thống kê thành viên và menu thao tác.
 * - Ai gọi / Nơi sử dụng: Component quản lý phân quyền vai trò (RoleManager) trong Web Admin.
 * - Luồng dữ liệu: Nhận danh sách `roles`, `users` và các callback thao tác từ cha -> lọc vai trò theo từ khóa, đếm số thành viên thuộc từng vai trò và render lưới/bảng thẻ vai trò.
 */
import React from 'react';
import {
  Shield,
  Search,
  Plus,
  Lock,
  Eye,
  Edit2,
  MoreVertical,
  Trash2,
  Copy,
  Users,
} from 'lucide-react';
import { SystemRole } from './types';
import { User } from '../../types';

/** Props đầu vào cho danh sách vai trò `RoleListView`. */
interface RoleListViewProps {
  /** Danh sách vai trò hiện có trong hệ thống. */
  roles: SystemRole[];
  /** Danh sách người dùng dùng để đếm số thành viên đang gán mỗi vai trò. */
  users: User[];
  /** Từ khóa tìm kiếm vai trò hiện tại. */
  searchQuery: string;
  /** Callback cập nhật từ khóa tìm kiếm. */
  onSearchChange: (query: string) => void;
  /** Callback mở giao diện tạo vai trò mới. */
  onCreateNewRole: () => void;
  /** Callback xem chi tiết cấu hình quyền của một vai trò. */
  onInspectRole: (role: SystemRole) => void;
  /** Callback mở chế độ chỉnh sửa một vai trò. */
  onEditRole: (role: SystemRole) => void;
  /** Callback nhân bản cấu hình quyền sang vai trò mới. */
  onCloneRole: (role: SystemRole) => void;
  /** Callback xóa vai trò tùy chỉnh theo `roleId`. */
  onDeleteRole: (roleId: string) => void;
  /** ID vai trò đang mở menu thao tác ngữ cảnh (hoặc `null` nếu đóng). */
  openMenuRoleId: string | null;
  /** Callback bật/tắt menu thao tác của một thẻ vai trò. */
  onToggleMenu: (e: React.MouseEvent, roleId: string) => void;
}

/**
 * Hiển thị danh sách vai trò kèm thanh tìm kiếm, thống kê số người dùng và các nút quản lý vai trò.
 *
 * @param props - Danh sách vai trò, người dùng, trạng thái tìm kiếm/menu và các handler thao tác.
 */
export const RoleListView: React.FC<RoleListViewProps> = ({
  roles,
  users,
  searchQuery,
  onSearchChange,
  onCreateNewRole,
  onInspectRole,
  onEditRole,
  onCloneRole,
  onDeleteRole,
  openMenuRoleId,
  onToggleMenu,
}) => {
  // Lọc vai trò theo tìm kiếm
  const filteredRoles = roles.filter(
    (r) =>
      r.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      r.description.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // Đếm thành viên thực tế của từng vai trò
  const countMembers = (role: SystemRole) => {
    return users.filter((u) => {
      if (role.target_role === 'user') return u.role === 'user' || (u.role as string) === 'owner';
      if (role.target_role === 'caregiver') return u.role === 'caregiver' || (u.role as string) === 'member';
      return u.role === role.target_role;
    }).length;
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header Hành động & Tìm kiếm */}
      <div className="glass-card p-4 sm:p-5 border border-slate-200 dark:border-[#454A53] rounded-2xl bg-white/90 dark:bg-[#17191E] shadow-sm">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 sm:gap-4">
          {/* Input tìm kiếm vai trò */}
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Tìm kiếm vai trò"
              className="w-full pl-10 pr-4 py-2 text-sm rounded-xl bg-slate-100 dark:bg-[#202329] border border-slate-200 dark:border-[#454A53] text-slate-900 dark:text-[#F5F6F8] placeholder-slate-400 dark:placeholder-[#727984] focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/40 transition-all font-sans"
            />
          </div>

          {/* Nút Tạo Vai Trò */}
          <button
            onClick={onCreateNewRole}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 dark:bg-gradient-to-r dark:from-[#FF6B35] dark:to-[#E95724] dark:hover:from-[#FF8A50] dark:hover:to-[#FF6B35] dark:shadow-[0_0_16px_rgba(255,107,53,0.2)] shadow-md shadow-indigo-600/20 cursor-pointer transition-all shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>Tạo Vai Trò</span>
          </button>
        </div>

        {/* Dòng ghi chú hỗ trợ */}
        <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-[#454A53] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-[#A1A7B1]">
          <p>
            Các thành viên sử dụng màu của vai trò cao nhất trong danh sách. Kéo và sắp xếp thứ tự ưu tiên vai trò.{' '}
            <span className="text-sky-600 dark:text-[#FF8A50] hover:underline cursor-pointer">
              Cần hỗ trợ về quyền?
            </span>
          </p>
          <span className="text-[11px] font-mono font-semibold text-slate-400 dark:text-[#727984]">
            Tổng số: {roles.length} vai trò
          </span>
        </div>
      </div>

      {/* Bảng danh sách Vai trò - overflow-visible để không bị che menu 3 chấm */}
      <div className="glass-card border border-slate-200 dark:border-[#454A53] rounded-2xl bg-white/90 dark:bg-[#17191E] overflow-visible relative shadow-sm">
        {/* Header Bảng */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-3.5 border-b border-slate-200/80 dark:border-[#454A53] text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#A1A7B1] bg-slate-50/80 dark:bg-[#202329] rounded-t-2xl">
          <div className="flex items-center gap-2">
            <span>Vai trò — {filteredRoles.length}</span>
          </div>
          <div className="flex items-center gap-8 sm:gap-12 pr-4 sm:pr-6">
            <span>Thành viên</span>
            <span className="w-20 text-right">Thao tác</span>
          </div>
        </div>

        {/* Danh sách các dòng vai trò */}
        <div className="divide-y divide-slate-100 dark:divide-[#454A53]">
          {filteredRoles.map((role, idx) => {
            const memberCount = countMembers(role);
            const isMenuOpen = openMenuRoleId === role.id;
            const isNearBottom = idx >= Math.max(0, filteredRoles.length - 2);

            return (
              <div
                key={role.id}
                onClick={() => onInspectRole(role)}
                className="flex items-center justify-between px-5 sm:px-6 py-3.5 hover:bg-slate-100/60 dark:hover:bg-[#292D34] cursor-pointer transition-colors group relative"
              >
                {/* Cột Tên vai trò & Icon khiên màu & Ổ khóa */}
                <div className="flex items-center gap-3 min-w-0 pr-4">
                  <div
                    className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 shadow-xs"
                    style={{ backgroundColor: role.color }}
                  >
                    <Shield className="w-2.5 h-2.5 text-white stroke-[2.5]" />
                  </div>

                  <span className="text-sm font-semibold text-slate-800 dark:text-[#F5F6F8] truncate group-hover:text-sky-600 dark:group-hover:text-[#FF8A50] transition-colors">
                    {role.name}
                  </span>

                  {role.is_system && (
                    <span
                      title="Vai trò cốt lõi hệ thống — Được bảo vệ chống xóa"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-200/80 dark:bg-[#202329] text-slate-600 dark:text-[#A1A7B1] shrink-0"
                    >
                      <Lock className="w-2.5 h-2.5" />
                      <span>Hệ thống</span>
                    </span>
                  )}
                </div>

                {/* Cột Số thành viên & Các nút thao tác */}
                <div className="flex items-center gap-8 sm:gap-12 shrink-0 pr-4 sm:pr-6">
                  {/* Số thành viên với icon người */}
                  <div className="flex items-center gap-1.5 text-xs font-mono font-semibold text-slate-600 dark:text-[#F5F6F8] w-12 justify-end">
                    <span>{memberCount}</span>
                    <Users className="w-3.5 h-3.5 text-slate-400" />
                  </div>

                  {/* Nút Xem chi tiết, Chỉnh sửa, và Menu 3 chấm */}
                  <div className="flex items-center gap-1 relative w-20 justify-end">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectRole(role);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 dark:hover:text-[#FF8A50] hover:bg-slate-100 dark:hover:bg-[#202329] transition-colors cursor-pointer"
                      title="Xem chi tiết vai trò"
                    >
                      <Eye className="w-4 h-4" />
                    </button>

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditRole(role);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 dark:hover:text-[#FBBF24] hover:bg-slate-100 dark:hover:bg-[#202329] transition-colors cursor-pointer"
                      title="Chỉnh sửa vai trò"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      onClick={(e) => onToggleMenu(e, role.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F5F6F8] hover:bg-slate-100 dark:hover:bg-[#202329] transition-colors cursor-pointer"
                      title="Tùy chọn khác"
                    >
                      <MoreVertical className="w-4 h-4" />
                    </button>

                    {/* Dropdown Menu 3 chấm */}
                    {isMenuOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className={`absolute right-0 ${
                          isNearBottom ? 'bottom-full mb-2 origin-bottom-right' : 'top-full mt-1.5 origin-top-right'
                        } w-48 rounded-xl bg-white dark:bg-[#202329] border border-slate-200 dark:border-[#454A53] shadow-2xl py-1.5 z-50 animate-scale-in text-xs font-sans`}
                      >
                        <button
                          onClick={() => {
                            onInspectRole(role);
                          }}
                          className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-[#F5F6F8] hover:bg-slate-100 dark:hover:bg-[#292D34] cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-400" />
                          <span>Xem chi tiết</span>
                        </button>

                        <button
                          onClick={() => {
                            onEditRole(role);
                          }}
                          className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-[#F5F6F8] hover:bg-slate-100 dark:hover:bg-[#292D34] cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5 text-amber-500" />
                          <span>Chỉnh sửa quyền</span>
                        </button>

                        <button
                          onClick={() => {
                            onCloneRole(role);
                          }}
                          className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-[#F5F6F8] hover:bg-slate-100 dark:hover:bg-[#292D34] cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5 text-sky-500" />
                          <span>Nhân bản vai trò</span>
                        </button>

                        {!role.is_system && (
                          <>
                            <div className="my-1 border-t border-slate-100 dark:border-[#454A53]" />
                            <button
                              onClick={() => {
                                onDeleteRole(role.id);
                              }}
                              className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer font-semibold"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                              <span>Xóa vai trò</span>
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

