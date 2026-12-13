/**
 * TỔNG QUAN FILE: AuditLogsTab.tsx (apps/web/src/components/security/AuditLogsTab.tsx)
 * - Vai trò: Hiển thị bảng nhật ký kiểm tra bảo mật (Audit Logs) và thanh công cụ lọc theo từ khóa,
 *   vai trò tài khoản, loại hành động và mức độ nghiêm trọng.
 * - Nơi sử dụng: Màn hình Quản trị Bảo mật của cổng Web Admin (apps/web).
 * - Luồng dữ liệu: Nhận danh sách log đã lọc cùng bộ state/callback từ component cha -> render bộ lọc -> hiển thị bảng log.
 */
import React from 'react';
import { Filter, Search } from 'lucide-react';
import { SecurityAuditLog } from '../../types';
import { isDoctorAuditLog, isFailedAuditLog, isRevokeAuditLog, SEVERITY_BADGE_STYLES } from '../../utils/securityConfig';

/** Props đầu vào cho component AuditLogsTab. */
interface AuditLogsTabProps {
  /** Toàn bộ danh sách nhật ký bảo mật gốc (dùng để thống kê tổng quan). */
  auditLogs: SecurityAuditLog[];
  /** Danh sách nhật ký đã được lọc theo các tiêu chí hiện tại để hiển thị lên bảng. */
  filteredLogs: SecurityAuditLog[];
  /** Tổng số bản ghi nhật ký phát sinh từ nhóm tài khoản bác sĩ. */
  doctorLogsCount: number;
  /** Chuỗi từ khóa tìm kiếm theo tên, email hoặc mô tả hành động. */
  searchAudit: string;
  /** Hàm cập nhật từ khóa tìm kiếm khi người dùng nhập vào ô search. */
  onSearchAuditChange: (val: string) => void;
  /** Bộ lọc vai trò tài khoản đang chọn (`ALL`, `doctor`, `admin`, `user`). */
  roleFilter: 'ALL' | 'doctor' | 'admin' | 'user';
  /** Hàm thay đổi bộ lọc vai trò. */
  onRoleFilterChange: (val: 'ALL' | 'doctor' | 'admin' | 'user') => void;
  /** Bộ lọc loại hành động đăng nhập/thu hồi phiên đang chọn. */
  actionFilter: 'ALL' | 'LOGIN' | 'LOGOUT' | 'FAILED' | 'REVOKE';
  /** Hàm thay đổi bộ lọc loại hành động. */
  onActionFilterChange: (val: 'ALL' | 'LOGIN' | 'LOGOUT' | 'FAILED' | 'REVOKE') => void;
  /** Bộ lọc mức độ nghiêm trọng của sự kiện bảo mật. */
  severityFilter: string;
  /** Hàm thay đổi bộ lọc mức độ nghiêm trọng. */
  onSeverityFilterChange: (val: string) => void;
}

/**
 * Hiển thị tab nhật ký kiểm tra bảo mật kèm bộ lọc đa điều kiện.
 *
 * @param props Dữ liệu log bảo mật và các callback điều khiển bộ lọc.
 * @returns Giao diện thanh lọc và bảng nhật ký kiểm tra bảo mật.
 */
export const AuditLogsTab: React.FC<AuditLogsTabProps> = ({
  auditLogs,
  filteredLogs,
  doctorLogsCount,
  searchAudit,
  onSearchAuditChange,
  roleFilter,
  onRoleFilterChange,
  actionFilter,
  onActionFilterChange,
  severityFilter,
  onSeverityFilterChange,
}) => {
  return (
    <div className="space-y-4">
      {/* Thanh tìm kiếm từ khóa và bộ chọn lọc theo vai trò, hành động, mức độ */}
      <div className="flex flex-col lg:flex-row gap-3 justify-between items-start lg:items-center">
        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder="Tìm sự kiện, IP, người dùng..."
            value={searchAudit}
            onChange={(e) => onSearchAuditChange(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-sky-200 dark:border-[#454A53] bg-white dark:bg-[#202329] text-slate-900 dark:text-[#F5F6F8] placeholder:text-slate-400 dark:placeholder:text-[#727984] focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/40"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={roleFilter}
            onChange={(e) => onRoleFilterChange(e.target.value as any)}
            className="text-xs py-1.5 px-3 rounded-xl border border-sky-200 dark:border-[#454A53] bg-white dark:bg-[#202329] text-slate-900 dark:text-[#F5F6F8]"
          >
            <option value="ALL">Mọi đối tượng</option>
            <option value="doctor">🩺 Bác sĩ (Doctor Web)</option>
            <option value="admin">🛡️ Quản trị viên (Admin)</option>
            <option value="user">👤 Người dùng / Gia đình</option>
          </select>

          <select
            value={actionFilter}
            onChange={(e) => onActionFilterChange(e.target.value as any)}
            className="text-xs py-1.5 px-3 rounded-xl border border-sky-200 dark:border-[#454A53] bg-white dark:bg-[#202329] text-slate-900 dark:text-[#F5F6F8]"
          >
            <option value="ALL">Mọi hành động</option>
            <option value="LOGIN">Đăng nhập thành công</option>
            <option value="FAILED">⚠️ Đăng nhập thất bại / Khóa</option>
            <option value="REVOKE">🔄 Thu hồi (Revoke)</option>
            <option value="LOGOUT">Đăng xuất</option>
          </select>

          <select
            value={severityFilter}
            onChange={(e) => onSeverityFilterChange(e.target.value)}
            className="text-xs py-1.5 px-3 rounded-xl border border-sky-200 dark:border-[#454A53] bg-white dark:bg-[#202329] text-slate-900 dark:text-[#F5F6F8]"
          >
            <option value="ALL">Mọi mức độ</option>
            <option value="low">Thấp (Low)</option>
            <option value="medium">Trung bình (Medium)</option>
            <option value="high">Cao (High)</option>
            <option value="critical">Nghiêm trọng (Critical)</option>
          </select>
        </div>
      </div>

      {/* Hàng nút lọc nhanh một chạm kèm bộ đếm từng loại nhật ký */}
      {/* Quick filter pills */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-[11px] font-semibold text-slate-400">Lọc nhanh:</span>
        <button
          type="button"
          onClick={() => {
            onRoleFilterChange('ALL');
            onActionFilterChange('ALL');
            onSeverityFilterChange('ALL');
          }}
          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
            roleFilter === 'ALL' && actionFilter === 'ALL' && severityFilter === 'ALL'
              ? 'bg-sky-600 text-white shadow-xs'
              : 'bg-slate-100 dark:bg-[#202329] text-slate-600 dark:text-[#A1A7B1] hover:bg-slate-200'
          }`}
        >
          Tất cả ({auditLogs.length})
        </button>
        <button
          type="button"
          onClick={() => onRoleFilterChange(roleFilter === 'doctor' ? 'ALL' : 'doctor')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
            roleFilter === 'doctor'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100'
          }`}
        >
          <span>🩺 Bác sĩ ({doctorLogsCount})</span>
        </button>
        <button
          type="button"
          onClick={() => onActionFilterChange(actionFilter === 'LOGIN' ? 'ALL' : 'LOGIN')}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
            actionFilter === 'LOGIN'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
          }`}
        >
          <span>Đăng nhập</span>
        </button>
        <button
          type="button"
          onClick={() => onActionFilterChange(actionFilter === 'FAILED' ? 'ALL' : 'FAILED')}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
            actionFilter === 'FAILED'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100'
          }`}
        >
          <span>⚠️ Thất bại ({auditLogs.filter(isFailedAuditLog).length})</span>
        </button>
        <button
          type="button"
          onClick={() => onActionFilterChange(actionFilter === 'REVOKE' ? 'ALL' : 'REVOKE')}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
            actionFilter === 'REVOKE'
              ? 'bg-amber-600 text-white shadow-xs'
              : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100'
          }`}
        >
          <span>🔄 Thu hồi ({auditLogs.filter(isRevokeAuditLog).length})</span>
        </button>
        <button
          type="button"
          onClick={() => onActionFilterChange(actionFilter === 'LOGOUT' ? 'ALL' : 'LOGOUT')}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
            actionFilter === 'LOGOUT'
              ? 'bg-purple-600 text-white shadow-xs'
              : 'bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-100'
          }`}
        >
          <span>Đăng xuất</span>
        </button>
      </div>

      {/* Danh sách chi tiết nhật ký kiểm toán bảo mật hoặc trạng thái rỗng */}
      <div className="glass-card divide-y divide-sky-100 dark:divide-[#454A53]">
        {filteredLogs.length > 0 ? (
          filteredLogs.map((log, idx) => {
            // Phân loại nhanh sự kiện (bác sĩ, đăng xuất, thất bại, thu hồi, đăng nhập) để gắn huy hiệu màu
            const isDoctorLog = isDoctorAuditLog(log);
            const isLogout = log.event.toLowerCase().includes('đăng xuất');
            const isFailed = isFailedAuditLog(log);
            const isRevoke = isRevokeAuditLog(log);
            const isLogin = log.event.toLowerCase().includes('đăng nhập') && !isFailed;
            const severityStyle = SEVERITY_BADGE_STYLES[log.severity] || SEVERITY_BADGE_STYLES.low;

            return (
              <div key={`${log.id}-${idx}`} className="p-4 hover:bg-sky-50/40 dark:hover:bg-[#202329] transition-colors">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase font-mono ${severityStyle}`}>
                      {log.severity}
                    </span>
                    <span className="font-semibold text-xs text-slate-900 dark:text-[#F5F6F8]">
                      {log.event}
                    </span>
                    {isDoctorLog && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                        🩺 Bác sĩ
                      </span>
                    )}
                    {isLogout && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                        Đăng xuất
                      </span>
                    )}
                    {isRevoke && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                        🔄 Thu hồi
                      </span>
                    )}
                    {isFailed && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                        ⚠️ Thất bại
                      </span>
                    )}
                    {isLogin && !isLogout && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        Đăng nhập
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 dark:text-[#727984]">
                    {log.timestamp}
                  </span>
                </div>

                <p className="mt-2 text-xs text-slate-600 dark:text-[#A1A7B1] font-sans">
                  {log.details}
                </p>

                <div className="mt-2.5 flex items-center gap-4 text-[11px] text-slate-500 dark:text-[#727984] font-mono">
                  <span>
                    Người thực hiện: <b className="text-slate-700 dark:text-[#F5F6F8]">{log.user}</b>
                  </span>
                  <span>
                    IP nguồn: <b className="text-slate-700 dark:text-[#F5F6F8]">{log.ip}</b>
                  </span>
                </div>
              </div>
            );
          })
        ) : (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-[#A1A7B1]">
            Chưa có nhật ký kiểm toán nào được ghi nhận trong cơ sở dữ liệu.
          </div>
        )}
      </div>
    </div>
  );
};
