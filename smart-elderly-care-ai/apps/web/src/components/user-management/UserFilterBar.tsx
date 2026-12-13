/**
 * TỔNG QUAN FILE: UserFilterBar.tsx (web/components/user-management)
 * - Vai trò: Thanh công cụ tìm kiếm theo tên/SĐT/nhà và bộ lọc đa chiều cho danh sách người dùng (vai trò, trạng thái khóa, mức độ ngủ đông).
 * - Nơi sử dụng: Trang Quản lý người dùng Web Admin (`UserManagementPage`).
 * - Luồng dữ liệu: Nhận các giá trị filter hiện tại và bộ đếm `stats` theo từng vai trò -> phát callback `on*Change` khi admin gõ hoặc chọn filter.
 */
import React from 'react';
import { Search, Filter } from 'lucide-react';

/** Props đầu vào cho thanh tìm kiếm và lọc danh sách tài khoản người dùng. */
interface UserFilterBarProps {
  /** Chuỗi từ khóa tìm kiếm theo họ tên, số điện thoại hoặc tên hộ gia đình. */
  searchQuery: string;
  /** Callback cập nhật từ khóa tìm kiếm. */
  onSearchChange: (value: string) => void;
  /** Bộ lọc vai trò đang chọn (`all`, `admin`, `doctor`, `owner`, `member`, `elderly`). */
  selectedRole: string;
  /** Callback đổi bộ lọc vai trò. */
  onRoleChange: (value: string) => void;
  /** Bộ lọc trạng thái khóa (`all`, `active`, `locked_auto`, `locked_admin`). */
  selectedStatus?: string;
  /** Callback đổi bộ lọc trạng thái tài khoản. */
  onStatusChange?: (value: string) => void;
  /** Bộ lọc mức độ ngủ đông tài khoản (`all`, `active`, `remind_3m`, `lock_6m`, `eligible_delete_1y`). */
  selectedDormancy?: string;
  /** Callback đổi bộ lọc mức độ ngủ đông. */
  onDormancyChange?: (value: string) => void;
  /** Tổng số tài khoản hiện có (hiển thị cạnh mục "Tất cả vai trò"). */
  totalUsers: number;
  /** Số lượng tài khoản chia theo từng nhóm vai trò. */
  stats: {
    admins: number;
    doctors: number;
    owners: number;
    members: number;
    elderly: number;
  };
}

/**
 * Thanh tìm kiếm và 3 dropdown lọc danh sách tài khoản theo vai trò, trạng thái và thời gian ngủ đông.
 */
export const UserFilterBar: React.FC<UserFilterBarProps> = ({
  searchQuery,
  onSearchChange,
  selectedRole,
  onRoleChange,
  selectedStatus = 'all',
  onStatusChange,
  selectedDormancy = 'all',
  onDormancyChange,
  totalUsers,
  stats,
}) => {
  return (
    <div className="glass-card p-4 flex flex-col gap-3">
      {/* Ô tìm kiếm người dùng & Bộ lọc */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5 w-full">
        <div className="relative flex-1 min-w-[260px]">
          <Search className="w-4 h-4 text-[#737780] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Tìm theo họ tên, số điện thoại, căn hộ..."
            className="w-full pl-9 pr-4 py-2 rounded-xl text-xs bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] placeholder:text-[#737780] dark:placeholder:text-[#727984] focus:outline-none focus:border-[#FF6B35] focus:ring-1 focus:ring-[#FF6B35]/30 transition-all font-sans"
          />
        </div>

        {/* Dropdown Lọc Vai trò */}
        <div className="relative w-full sm:w-auto shrink-0">
          <select
            value={selectedRole}
            onChange={(e) => onRoleChange(e.target.value)}
            className="w-full sm:w-auto px-3 py-2 rounded-xl text-xs font-semibold bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all cursor-pointer shadow-2xs font-sans"
          >
            <option value="all">Tất cả vai trò ({totalUsers})</option>
            <option value="admin">Quản trị viên ({stats.admins})</option>
            <option value="doctor">Bác sĩ chuyên khoa ({stats.doctors})</option>
            <option value="owner">Chủ nhà / Owner ({stats.owners})</option>
            <option value="member">Thành viên / Member ({stats.members})</option>
            <option value="elderly">Người cao tuổi ({stats.elderly})</option>
          </select>
        </div>

        {/* Dropdown Lọc Trạng thái (active, locked_auto, locked_admin) */}
        {onStatusChange && (
          <div className="relative w-full sm:w-auto shrink-0">
            <select
              value={selectedStatus}
              onChange={(e) => onStatusChange(e.target.value)}
              className="w-full sm:w-auto px-3 py-2 rounded-xl text-xs font-semibold bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all cursor-pointer shadow-2xs font-sans"
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="active">Đang hoạt động</option>
              <option value="locked_auto">Tự động khóa (Sai pass/Spam)</option>
              <option value="locked_admin">Admin khóa thủ công</option>
            </select>
          </div>
        )}

        {/* Dropdown Lọc Ngủ đông (Mốc 3 tháng, 6 tháng, 1 năm) */}
        {onDormancyChange && (
          <div className="relative w-full sm:w-auto shrink-0">
            <select
              value={selectedDormancy}
              onChange={(e) => onDormancyChange(e.target.value)}
              className="w-full sm:w-auto px-3 py-2 rounded-xl text-xs font-semibold bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all cursor-pointer shadow-2xs font-sans"
            >
              <option value="all">Tất cả mức hoạt động</option>
              <option value="active">Hoạt động bình thường</option>
              <option value="remind_3m">&gt; 3 tháng (Cảnh báo)</option>
              <option value="lock_6m">&gt; 6 tháng (Cần khóa)</option>
              <option value="eligible_delete_1y">&gt; 1 năm (Đủ đ/k xóa)</option>
            </select>
          </div>
        )}
      </div>

      {/* Bộ lọc phân loại vai trò (Quick Tabs) */}
      <div className="flex items-center flex-wrap gap-1.5 w-full">
        <button
          onClick={() => onRoleChange('all')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'all'
              ? 'bg-[#FF6B35] text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Tất cả ({totalUsers})
        </button>
        <button
          onClick={() => onRoleChange('admin')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'admin'
              ? 'bg-purple-600 text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Admin ({stats.admins})
        </button>
        <button
          onClick={() => onRoleChange('doctor')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'doctor'
              ? 'bg-sky-600 text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Bác sĩ ({stats.doctors})
        </button>
        <button
          onClick={() => onRoleChange('owner')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'owner'
              ? 'bg-[#FF6B35] text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Chủ nhà ({stats.owners})
        </button>
        <button
          onClick={() => onRoleChange('member')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'member'
              ? 'bg-blue-600 text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Thành viên ({stats.members})
        </button>
        <button
          onClick={() => onRoleChange('elderly')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold font-mono whitespace-nowrap transition-all cursor-pointer ${
            selectedRole === 'elderly'
              ? 'bg-rose-600 text-white shadow-sm font-bold'
              : 'btn-ghost py-1.5 px-3 text-xs'
          }`}
        >
          Người cao tuổi ({stats.elderly})
        </button>
      </div>
    </div>
  );
};
