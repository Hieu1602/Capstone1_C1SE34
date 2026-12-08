/**
 * TỔNG QUAN FILE: NotificationFilterBar.tsx (web/components/notification-management)
 * - Vai trò: Thanh tìm kiếm và bộ lọc đa tiêu chí cho danh sách thông báo hệ thống (trạng thái, phân loại, đối tượng nhận).
 * - Nơi sử dụng: Trang Quản lý thông báo (`NotificationManagementPage.tsx`).
 * - Luồng dữ liệu: Nhận giá trị search/filter hiện tại từ trang cha -> phát sự kiện `on*Change` khi quản trị viên nhập từ khóa hoặc đổi dropdown.
 */
import React from 'react';
import { Search, Filter } from 'lucide-react';

/** Props đầu vào cho thanh tìm kiếm và lọc danh sách thông báo hệ thống. */
interface NotificationFilterBarProps {
  /** Chuỗi từ khóa tìm theo tiêu đề hoặc nội dung. */
  searchTerm: string;
  /** Callback cập nhật từ khóa tìm kiếm. */
  onSearchChange: (value: string) => void;
  /** Bộ lọc trạng thái (`all`, `published`, `scheduled`, `draft`, `revoked`). */
  statusFilter: string;
  /** Callback đổi bộ lọc trạng thái. */
  onStatusFilterChange: (value: string) => void;
  /** Bộ lọc phân loại thông báo (`all`, `info`, `emergency`...). */
  typeFilter: string;
  /** Callback đổi bộ lọc phân loại. */
  onTypeFilterChange: (value: string) => void;
  /** Bộ lọc nhóm đối tượng nhận (`all`, `caregivers`, `doctors`, `elderly`). */
  audienceFilter: string;
  /** Callback đổi bộ lọc đối tượng nhận. */
  onAudienceFilterChange: (value: string) => void;
}

/**
 * Thanh tìm kiếm theo từ khóa và 3 dropdown lọc thông báo theo trạng thái, phân loại và đối tượng.
 */
export const NotificationFilterBar: React.FC<NotificationFilterBarProps> = ({
  searchTerm,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  typeFilter,
  onTypeFilterChange,
  audienceFilter,
  onAudienceFilterChange,
}) => {
  return (
    <div className="glass-card p-4 flex flex-col md:flex-row gap-3">
      {/* Search Input */}
      <div className="relative flex-1">
        <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#737780]" />
        <input
          type="text"
          placeholder="Tìm theo tiêu đề hoặc nội dung thông báo..."
          value={searchTerm}
          onChange={(e) => onSearchChange(e.target.value)}
          className="w-full pl-9 pr-3.5 py-2 rounded-xl text-xs bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] placeholder:text-[#737780] dark:placeholder:text-[#727984] focus:outline-none focus:border-[#FF6B35] focus:ring-1 focus:ring-[#FF6B35]/30 transition-all shadow-2xs"
        />
      </div>

      {/* Status Filter */}
      <div className="flex items-center gap-2">
        <Filter className="w-3.5 h-3.5 text-[#737780]" />
        <select
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value)}
          className="px-3 py-2 rounded-xl text-xs bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all shadow-2xs cursor-pointer"
        >
          <option value="all">Tất cả trạng thái</option>
          <option value="published">Đã phát hành</option>
          <option value="scheduled">Đã lên lịch</option>
          <option value="draft">Bản nháp</option>
          <option value="revoked">Đã thu hồi</option>
        </select>
      </div>

      {/* Type Filter */}
      <div>
        <select
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value)}
          className="w-full px-3 py-2 rounded-xl text-xs bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all shadow-2xs cursor-pointer"
        >
          <option value="all">Tất cả phân loại</option>
          <option value="info">Thông tin chung</option>
          <option value="system_maintenance">Bảo trì hệ thống</option>
          <option value="emergency">Khẩn cấp / Cảnh báo</option>
          <option value="health_tip">Lời khuyên sức khỏe</option>
          <option value="feature_update">Cập nhật tính năng</option>
        </select>
      </div>

      {/* Target Audience Filter */}
      <div>
        <select
          value={audienceFilter}
          onChange={(e) => onAudienceFilterChange(e.target.value)}
          className="w-full px-3 py-2 rounded-xl text-xs bg-[#F5F6F8] dark:bg-[#202329] border border-[#E7E9ED] dark:border-[#454A53] text-[#191B20] dark:text-[#F5F6F8] focus:outline-none focus:border-[#FF6B35] transition-all shadow-2xs cursor-pointer"
        >
          <option value="all">Tất cả đối tượng</option>
          <option value="caregivers">Gia đình & Người chăm sóc</option>
          <option value="doctors">Bác sĩ chuyên khoa</option>
          <option value="elderly">Người cao tuổi</option>
        </select>
      </div>
    </div>
  );
};
