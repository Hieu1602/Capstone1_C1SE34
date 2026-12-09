/**
 * TỔNG QUAN FILE: RolePermissionsTab.tsx (apps/web/src/components/role-manager)
 * - Vai trò: Tab quản lý ma trận phân quyền của vai trò theo từng nhóm chức năng, hỗ trợ tìm kiếm và bật/tắt nhanh cả nhóm hoặc từng quyền.
 * - Ai gọi / Nơi sử dụng: Giao diện chi tiết vai trò (`RoleManager`) trong Web Admin.
 * - Luồng dữ liệu: Lọc danh mục quyền từ `SECA_PERMISSION_CATEGORIES` theo `searchQuery` -> hiển thị switch/trạng thái quyền dựa trên `draftRole.permissions` và phát callback khi chỉnh sửa.
 */
import React from 'react';
import { Search, Info, Sliders } from 'lucide-react';
import { SystemRole, PermissionCategory } from './types';
import { SECA_PERMISSION_CATEGORIES } from './constants';

/** Props đầu vào cho tab ma trận phân quyền `RolePermissionsTab`. */
interface RolePermissionsTabProps {
  /** Bản nháp vai trò chứa danh sách mã quyền `permissions` hiện tại. */
  draftRole: SystemRole;
  /** Cờ cho phép bật/tắt quyền hay chỉ xem. */
  isEditMode: boolean;
  /** Từ khóa tìm kiếm tên/mô tả quyền hạn. */
  searchQuery: string;
  /** Callback cập nhật từ khóa tìm kiếm quyền. */
  onSearchChange: (query: string) => void;
  /** Callback bật/tắt một quyền đơn lẻ theo `permId`. */
  onTogglePermission: (permId: string) => void;
  /** Callback bật hoặc tắt toàn bộ quyền thuộc một nhóm `PermissionCategory`. */
  onToggleCategoryPermissions: (cat: PermissionCategory, enableAll: boolean) => void;
}

/**
 * Tab tìm kiếm và bật/tắt chi tiết phân quyền theo từng nhóm chức năng cho vai trò.
 *
 * @param props - Bản nháp vai trò, trạng thái chỉnh sửa, từ khóa tìm kiếm và các handler thay đổi quyền.
 */
export const RolePermissionsTab: React.FC<RolePermissionsTabProps> = ({
  draftRole,
  isEditMode,
  searchQuery,
  onSearchChange,
  onTogglePermission,
  onToggleCategoryPermissions,
}) => {
  // Lọc các quyền hạn theo search query
  const filteredCategories = SECA_PERMISSION_CATEGORIES.map((cat) => {
    const matchedPerms = cat.permissions.filter(
      (p) =>
        p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        cat.title.toLowerCase().includes(searchQuery.toLowerCase())
    );
    return { ...cat, permissions: matchedPerms };
  }).filter((cat) => cat.permissions.length > 0);

  return (
    <div className="space-y-6">
      {/* Banner thông báo trạng thái Chỉ đọc nếu đang ở chế độ xem */}
      {!isEditMode && (
        <div className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-100 dark:bg-[#202329] border border-slate-200 dark:border-[#454A53] text-xs text-slate-600 dark:text-[#A1A7B1]">
          <Info className="w-4 h-4 text-sky-500 shrink-0" />
          <span>
            Bạn đang ở <b>Chế độ xem (Chỉ đọc)</b>. Để kích hoạt hoặc thu hồi các quyền bên dưới, vui lòng bấm nút <b>"Chỉnh sửa vai trò"</b> ở góc trên bên phải.
          </span>
        </div>
      )}

      {/* Input tìm kiếm quyền hạn */}
      <div className="relative max-w-md">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Tìm kiếm quyền hạn"
          className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl bg-slate-100 dark:bg-[#202329] border border-slate-200 dark:border-[#454A53] text-slate-900 dark:text-[#F5F6F8] placeholder-slate-400 dark:placeholder-[#727984] focus:outline-none focus:ring-1 focus:ring-[#FF6B35]/40 font-sans"
        />
      </div>

      {/* Danh sách các nhóm quyền hạn */}
      <div className="space-y-6">
        {filteredCategories.map((cat) => {
          const CategoryIcon = cat.icon || Sliders;
          const catPermIds = cat.permissions.map((p) => p.id);
          const activeCount = catPermIds.filter((pid) =>
            draftRole.permissions.includes(pid)
          ).length;
          const isAllActive = activeCount === catPermIds.length && catPermIds.length > 0;

          return (
            <div
              key={cat.id}
              className="space-y-3 p-4 rounded-2xl bg-slate-50/70 dark:bg-[#17191E] border border-slate-200/80 dark:border-[#454A53]"
            >
              {/* Tiêu đề nhóm quyền */}
              <div className="flex items-center justify-between pb-2 border-b border-slate-200/60 dark:border-[#454A53]">
                <div className="flex items-center gap-2">
                  <CategoryIcon className={`w-4 h-4 ${cat.color}`} />
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-[#F5F6F8] font-mono">
                    {cat.title}
                  </span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200 dark:bg-[#202329] text-slate-600 dark:text-[#A1A7B1]">
                    {activeCount}/{catPermIds.length}
                  </span>
                </div>

                {isEditMode && (
                  <button
                    type="button"
                    onClick={() => onToggleCategoryPermissions(cat, !isAllActive)}
                    className="text-[11px] font-bold text-sky-600 dark:text-[#FF8A50] hover:underline cursor-pointer"
                  >
                    {isAllActive ? 'Tắt tất cả' : 'Bật tất cả'}
                  </button>
                )}
              </div>

              {/* Các quyền trong nhóm */}
              <div className="space-y-3 pt-1">
                {cat.permissions.map((perm) => {
                  const isChecked = draftRole.permissions.includes(perm.id);

                  return (
                    <div
                      key={perm.id}
                      className="flex items-start justify-between gap-4 py-2 hover:bg-slate-100/50 dark:hover:bg-[#202329] rounded-xl px-2 transition-colors"
                    >
                      <div className="space-y-0.5 flex-1">
                        <span className="text-xs font-bold text-slate-800 dark:text-[#F5F6F8] block">
                          {perm.name}
                        </span>
                        <p className="text-[11px] text-slate-500 dark:text-[#A1A7B1] leading-relaxed font-sans">
                          {perm.description}
                        </p>
                      </div>

                      {/* Smooth Toggle Switch */}
                      <button
                        type="button"
                        role="switch"
                        disabled={!isEditMode}
                        aria-checked={isChecked}
                        onClick={() => {
                          if (isEditMode) onTogglePermission(perm.id);
                        }}
                        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                          isEditMode
                            ? 'cursor-pointer focus:ring-2 focus:ring-[#FF6B35]/30'
                            : 'cursor-not-allowed opacity-60'
                        } ${
                          isChecked
                            ? 'bg-sky-500 dark:bg-[#FF6B35]'
                            : 'bg-slate-300 dark:bg-[#202329] dark:border dark:border-[#454A53]'
                        }`}
                        title={
                          isEditMode
                            ? (isChecked ? 'Bấm để tắt' : 'Bấm để bật')
                            : 'Chế độ xem - Hãy bấm nút "Chỉnh sửa vai trò" để thay đổi quyền'
                        }
                      >
                        <span
                          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                            isChecked ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

