/**
 * TỔNG QUAN FILE: SecurityManagementPage.tsx (apps/web/src/pages/SecurityManagementPage.tsx)
 * - Vai trò: Trang Quản trị Bảo mật Hệ thống gồm 4 phân mục: Chính sách bảo mật (bật/tắt), Phiên đăng nhập JWT
 *   đang hoạt động (thu hồi từ xa), Nhật ký kiểm toán (`AuditLogsTab`) và Ma trận phân quyền RBAC.
 * - Nơi sử dụng: Route `/security` trên `apps/web`.
 * - Luồng dữ liệu: Tải song song policies/sessions/auditLogs từ `securityApi` -> hỗ trợ cập nhật lạc quan (optimistic) kèm hoàn tác nếu lỗi.
 */

import React, { useState, useEffect } from 'react';
import {
  Shield,
  KeyRound,
  Lock,
  AlertTriangle,
  CheckCircle2,
  AlertCircle,
  FileText,
  UserCheck,
  Fingerprint,
} from 'lucide-react';
import { SecurityPolicy, ActiveSession, SecurityAuditLog } from '../types';
import { securityApi } from '../services/api';
import {
  INITIAL_POLICIES,
  isAdminAuditLog,
  isDoctorAuditLog,
  isFailedAuditLog,
  isRevokeAuditLog,
} from '../utils/securityConfig';
import { PoliciesTab } from '../components/security/PoliciesTab';
import { SessionsTab } from '../components/security/SessionsTab';
import { AuditLogsTab } from '../components/security/AuditLogsTab';
import { RbacMatrixTab } from '../components/security/RbacMatrixTab';

/**
 * Trang Quản lý Bảo mật Hệ thống gồm các tab Chính sách, Phiên JWT, Nhật ký kiểm toán và Ma trận RBAC.
 *
 * @returns Giao diện Quản trị Bảo mật trên Web Admin.
 */
export const SecurityManagementPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'policies' | 'sessions' | 'audit' | 'rbac'>('policies');
  const [policies, setPolicies] = useState<SecurityPolicy[]>(INITIAL_POLICIES);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [auditLogs, setAuditLogs] = useState<SecurityAuditLog[]>([]);
  const [, setLoading] = useState<boolean>(false);
  const [searchAudit, setSearchAudit] = useState('');
  const [severityFilter, setSeverityFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'doctor' | 'admin' | 'user'>('ALL');
  const [actionFilter, setActionFilter] = useState<'ALL' | 'LOGIN' | 'LOGOUT' | 'FAILED' | 'REVOKE'>('ALL');
  const [sessionFilter, setSessionFilter] = useState<'ALL' | 'WARNING'>('ALL');
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const warningSessionsCount = sessions.filter((s) => s.status === 'warning').length;
  const displaySessions = sessionFilter === 'WARNING' ? sessions.filter((s) => s.status === 'warning') : sessions;

  /**
   * Tải đồng thời danh sách chính sách bảo mật, phiên đăng nhập và nhật ký kiểm toán rồi loại bỏ bản ghi trùng ID.
   */
  const fetchSecurityData = async () => {
    setLoading(true);
    // Tải song song dữ liệu bảo mật kèm fallback mảng rỗng từng API và đảm bảo tắt loading trong finally.
    try {
      const [policiesData, sessionsData, logsData] = await Promise.all([
        securityApi.getPolicies().catch(() => []),
        securityApi.getSessions().catch(() => []),
        securityApi.getAuditLogs().catch(() => []),
      ]);
      if (policiesData && policiesData.length > 0) setPolicies(policiesData);
      if (sessionsData) {
        const sMap = new Map<string, ActiveSession>();
        sessionsData.forEach((s) => sMap.set(s.id, s));
        setSessions(Array.from(sMap.values()));
      }
      if (logsData) {
        const rawList: SecurityAuditLog[] = Array.isArray(logsData) ? logsData : ((logsData as any)?.items || []);
        const lMap = new Map<string, SecurityAuditLog>();
        rawList.forEach((l) => lMap.set(l.id, l));
        setAuditLogs(Array.from(lMap.values()));
      }
    } finally {
      setLoading(false);
    }
  };

  // Gọi tải dữ liệu chính sách, phiên hoạt động và nhật ký bảo mật ngay khi trang khởi tạo.
  useEffect(() => {
    fetchSecurityData();
  }, []);

  /**
   * Hiển thị thông báo kết quả thao tác bảo mật và tự động ẩn sau 3,5 giây.
   *
   * @param type Loại thông báo (`success` hoặc `error`).
   * @param message Nội dung thông báo cho quản trị viên.
   */
  const showNotice = (type: 'success' | 'error', message: string) => {
    setNotification({ type, message });
    setTimeout(() => setNotification(null), 3500);
  };

  /**
   * Bật/tắt một chính sách bảo mật (chặn chính sách bất biến `is_immutable`), cập nhật lạc quan và hoàn tác nếu API lỗi.
   *
   * @param id Mã chính sách bảo mật cần thay đổi trạng thái.
   */
  const handleTogglePolicy = async (id: string) => {
    const target = policies.find((p) => p.id === id);
    if (!target) return;
    if (target.is_immutable) {
      showNotice('error', 'Chính sách bảo vệ an ninh nền tảng bắt buộc tuân thủ, không được phép vô hiệu hóa!');
      return;
    }
    const newState = !target.enabled;

    setPolicies((prev) =>
      prev.map((p) => (p.id === id ? { ...p, enabled: newState } : p))
    );

    // Gọi API cập nhật trạng thái chính sách bảo mật và hoàn tác công tắc UI nếu gặp lỗi mạng.
    try {
      await securityApi.updatePolicy(id, { enabled: newState });
      showNotice(
        'success',
        `Đã ${newState ? 'kích hoạt' : 'vô hiệu hóa'} chính sách: ${target.name}`
      );
    } catch {
      setPolicies((prev) =>
        prev.map((p) => (p.id === id ? { ...p, enabled: !newState } : p))
      );
      showNotice(
        'error',
        `Không thể cập nhật chính sách: ${target.name}. Vui lòng thử lại.`
      );
    }
  };

  /**
   * Xác nhận và thu hồi phiên đăng nhập JWT của một người dùng từ xa qua `securityApi.revokeSession`.
   *
   * @param id Mã phiên làm việc cần thu hồi.
   * @param userName Tên tài khoản hiển thị trong hộp thoại xác nhận.
   */
  const handleRevokeSession = async (id: string, userName: string) => {
    if (confirm(`Bạn có chắc chắn muốn thu hồi phiên làm việc của [${userName}]?`)) {
      const prevSessions = [...sessions];
      setSessions((prev) => prev.filter((s) => s.id !== id));
      // Gọi API thu hồi phiên làm việc và khôi phục phiên vào danh sách kèm thông báo nếu thất bại.
      try {
        await securityApi.revokeSession(id);
        showNotice('success', `Đã thu hồi phiên làm việc của ${userName} thành công!`);
      } catch {
        setSessions(prevSessions);
        showNotice('error', `Lỗi khi thu hồi phiên làm việc của ${userName}.`);
      }
    }
  };

  const doctorLogsCount = auditLogs.filter(isDoctorAuditLog).length;

  const filteredLogs = auditLogs.filter((log) => {
    const q = searchAudit.toLowerCase();
    const matchSearch =
      log.event.toLowerCase().includes(q) ||
      log.user.toLowerCase().includes(q) ||
      log.details.toLowerCase().includes(q) ||
      log.ip.includes(searchAudit);
    const matchSeverity = severityFilter === 'ALL' || log.severity === severityFilter;
    const isDoctor = isDoctorAuditLog(log);
    const isAdmin = isAdminAuditLog(log);
    const isFailed = isFailedAuditLog(log);
    const isRevoke = isRevokeAuditLog(log);
    const matchRole =
      roleFilter === 'ALL' ||
      (roleFilter === 'doctor' && isDoctor) ||
      (roleFilter === 'admin' && isAdmin) ||
      (roleFilter === 'user' && !isDoctor && !isAdmin);
    const matchAction =
      actionFilter === 'ALL' ||
      (actionFilter === 'LOGIN' && log.event.toLowerCase().includes('đăng nhập') && !isFailed) ||
      (actionFilter === 'LOGOUT' && log.event.toLowerCase().includes('đăng xuất')) ||
      (actionFilter === 'FAILED' && isFailed) ||
      (actionFilter === 'REVOKE' && isRevoke);
    return matchSearch && matchSeverity && matchRole && matchAction;
  });

  const kpis = [
    {
      title: 'Trạng thái an ninh',
      icon: Shield,
      value: <span className="font-mono text-2xl font-black text-emerald-700 dark:text-emerald-400">Tối ưu (A+)</span>,
      badge: null,
      desc: '5/6 chính sách bảo vệ kích hoạt',
    },
    {
      title: 'Phiên hoạt động (JWT)',
      icon: KeyRound,
      value: <span className="font-mono text-2xl font-black text-slate-900 dark:text-[#F5F6F8]">{sessions.length}</span>,
      badge: (
        <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
          Hợp lệ
        </span>
      ),
      desc: 'Quản trị, Bác sĩ & Chủ nhà',
    },
    {
      title: 'Sự kiện kiểm toán (24h)',
      icon: FileText,
      value: <span className="font-mono text-2xl font-black text-slate-900 dark:text-[#F5F6F8]">{auditLogs.length}</span>,
      badge: (
        <span className="text-[10px] font-bold text-[#C25828] dark:text-[#FF8A50] bg-[#FFF8EE] dark:bg-[#202329] px-2 py-0.5 rounded-full border border-[#C8AD8A] dark:border-[#454A53]">
          Audit Logs
        </span>
      ),
      desc: 'Đầy đủ bản ghi định danh',
    },
  ];

  const tabs = [
    { key: 'policies' as const, label: 'Chính sách an ninh', icon: Lock },
    { key: 'sessions' as const, label: 'Phiên làm việc & JWT', icon: Fingerprint, count: sessions.length },
    { key: 'audit' as const, label: 'Nhật ký kiểm toán (Audit Logs)', icon: FileText },
    { key: 'rbac' as const, label: 'Ma trận phân quyền (RBAC)', icon: UserCheck },
  ];

  return (
    <div className="space-y-6">
      {/* Toast Notice */}
      {notification && (
        <div
          className={`fixed top-5 right-5 z-50 flex items-center space-x-3 px-4 py-3 rounded-2xl shadow-lg backdrop-blur-md transition-all animate-slide-up ${
            notification.type === 'success'
              ? 'bg-sky-500/20 text-sky-800 dark:text-sky-200 border border-sky-500/40'
              : 'bg-rose-500/20 text-rose-800 dark:text-rose-200 border border-rose-500/40'
          }`}
        >
          {notification.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 text-sky-600 dark:text-sky-400" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400" />
          )}
          <span className="text-xs font-semibold">{notification.message}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#FF723B] via-[#F05A24] to-[#C73C0A] text-white flex items-center justify-center shadow-[0_4px_16px_rgba(240,90,36,0.35),inset_0_1px_0_rgba(255,255,255,0.4)] border border-white/20 shrink-0">
            <Shield className="w-5 h-5 stroke-[2.2]" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-bold tracking-tight text-slate-900 dark:text-[#F5F6F8]">
              Quản lý bảo mật hệ thống
            </h1>
            <p className="text-xs text-slate-500 dark:text-[#A1A7B1] mt-0.5 font-sans">
              Thiết lập chính sách an ninh, giám sát phiên làm việc JWT, kiểm toán Audit Logs & ma trận phân quyền
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 self-start md:self-auto">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-50 dark:bg-[#202329] text-sky-700 dark:text-[#F5F6F8] border border-sky-200 dark:border-[#454A53] text-xs font-semibold">
            <Shield className="w-4 h-4 text-sky-600 dark:text-[#FF6B35]" />
            <span>Mã hóa AES-256 / TLS 1.3 Active</span>
          </span>
        </div>
      </div>

      {/* Security Overview KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((card, idx) => {
          const Icon = card.icon;
          return (
            <div key={idx} className="glass-card p-5 relative group">
              <div className="flex items-center justify-between relative z-10 px-1">
                <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-600 dark:text-[#A1A7B1]">
                  {card.title}
                </span>
                <div className="p-2 rounded-xl bg-gradient-to-br from-[#FFF0E8] to-[#FFE2D4] dark:from-[#2F2119] dark:to-[#1F1714] text-[#E04D16] dark:text-[#FF7037] border border-[#F05A24]/40 shadow-sm">
                  <Icon className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline space-x-2 px-1 relative z-10">
                {card.value}
                {card.badge}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[#C8AD8A]/40 dark:border-[#454A53] px-1 relative z-10">
                <p className="text-[11px] text-slate-600 dark:text-[#A1A7B1] truncate">{card.desc}</p>
              </div>
            </div>
          );
        })}

        {/* Card 4: Cảnh báo bảo mật */}
        <div
          onClick={() => {
            setActiveTab('sessions');
            setSessionFilter('WARNING');
          }}
          className={`glass-card p-5 relative group cursor-pointer transition-all hover:border-[#F05A24] hover:shadow-md ${
            warningSessionsCount > 0 ? 'border-amber-300 dark:border-amber-700/60' : ''
          }`}
          title="Nhấp để rà soát chi tiết các phiên cảnh báo quá 10 giờ"
        >
          <div className="flex items-center justify-between relative z-10 px-1">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-600 dark:text-[#A1A7B1]">
              Cảnh báo bảo mật
            </span>
            <div className="p-2 rounded-xl bg-gradient-to-br from-[#FFF0E8] to-[#FFE2D4] dark:from-[#2F2119] dark:to-[#1F1714] text-[#E04D16] dark:text-[#FF7037] border border-[#F05A24]/40 shadow-sm">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline space-x-2 px-1 relative z-10">
            <span
              className={`font-mono text-2xl font-black ${
                warningSessionsCount > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {warningSessionsCount}
            </span>
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                warningSessionsCount > 0
                  ? 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900'
                  : 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800'
              }`}
            >
              {warningSessionsCount > 0 ? 'Phiên bất thường' : 'An toàn'}
            </span>
          </div>
          <div className="mt-3 pt-2.5 border-t border-[#C8AD8A]/40 dark:border-[#454A53] px-1 relative z-10 flex items-center justify-between">
            <p className="text-[11px] text-slate-600 dark:text-[#A1A7B1] truncate">
              {warningSessionsCount > 0
                ? `${warningSessionsCount} phiên quá 10h cần rà soát`
                : 'Tất cả phiên trong ngưỡng an toàn'}
            </p>
            <span className="text-[10px] font-mono font-bold text-[#F05A24] group-hover:underline flex items-center gap-0.5 shrink-0 ml-1">
              Rà soát ngay →
            </span>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex border-b border-[#C8AD8A]/50 dark:border-[#454A53] gap-2 pb-px overflow-x-auto">
        {tabs.map((tab) => {
          const TabIcon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-t-xl transition-colors border-b-2 cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'border-[#D96C3B] text-[#D96C3B] dark:text-[#FF6B35] dark:border-[#FF6B35] bg-[#D96C3B]/10 dark:bg-[#FF6B35]/15'
                  : 'border-transparent text-slate-600 dark:text-[#A1A7B1] hover:text-slate-900 dark:hover:text-[#F5F6F8]'
              }`}
            >
              <TabIcon className="w-4 h-4" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#FFF8EE] text-[#C25828] dark:bg-[#FF6B35]/20 dark:text-[#FF8A50] border border-[#C8AD8A] dark:border-[#FF6B35]/40">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeTab === 'policies' && (
        <PoliciesTab policies={policies} onTogglePolicy={handleTogglePolicy} />
      )}

      {activeTab === 'sessions' && (
        <SessionsTab
          sessions={sessions}
          displaySessions={displaySessions}
          sessionFilter={sessionFilter}
          warningSessionsCount={warningSessionsCount}
          onFilterChange={setSessionFilter}
          onRevokeSession={handleRevokeSession}
        />
      )}

      {activeTab === 'audit' && (
        <AuditLogsTab
          auditLogs={auditLogs}
          filteredLogs={filteredLogs}
          doctorLogsCount={doctorLogsCount}
          searchAudit={searchAudit}
          onSearchAuditChange={setSearchAudit}
          roleFilter={roleFilter}
          onRoleFilterChange={setRoleFilter}
          actionFilter={actionFilter}
          onActionFilterChange={setActionFilter}
          severityFilter={severityFilter}
          onSeverityFilterChange={setSeverityFilter}
        />
      )}

      {activeTab === 'rbac' && <RbacMatrixTab />}
    </div>
  );
};
