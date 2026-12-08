/**
 * TỔNG QUAN FILE: DoctorPatientTable.tsx (doctor-web/components/dashboard)
 * - Vai trò: Hiển thị bảng theo dõi bệnh nhân thời gian thực trên Dashboard Bác sĩ kèm tìm kiếm, lọc trạng thái (`ALL`/`ALERT`/`STABLE`/`OFFLINE`), sinh hiệu live và mức độ cảnh báo.
 * - Nơi sử dụng: Trang chủ Dashboard của cổng Web Bác sĩ (`DoctorDashboardPage`).
 * - Luồng dữ liệu: Nhận danh sách `patients` đã lọc và state search/filter -> hiển thị dòng sinh hiệu (`Vital`) & huy hiệu trạng thái -> gọi `onSelectPatient` khi bác sĩ bấm một dòng.
 */
import React from 'react';
import { Search, Filter, Heart, Activity, WifiOff, LucideIcon } from 'lucide-react';
import { DoctorPatientCard } from '../../types';
import { formatGender } from '../../utils/formatters';
import { getPatientAvatar } from '../../utils/patientAvatar';

/** Props đầu vào cho bảng theo dõi bệnh nhân trên Dashboard Bác sĩ. */
export interface DoctorPatientTableProps {
  /** Danh sách thẻ bệnh nhân hiển thị trong bảng. */
  patients: DoctorPatientCard[];
  /** Chuỗi từ khóa tìm kiếm theo tên hoặc hộ gia đình. */
  tableSearch: string;
  /** Callback cập nhật từ khóa tìm kiếm. */
  onSearchChange: (val: string) => void;
  /** Bộ lọc trạng thái đang kích hoạt (`ALL`, `ALERT`, `STABLE`, `OFFLINE`). */
  tableFilter: 'ALL' | 'ALERT' | 'STABLE' | 'OFFLINE';
  /** Callback đổi bộ lọc trạng thái. */
  onFilterChange: (val: 'ALL' | 'ALERT' | 'STABLE' | 'OFFLINE') => void;
  /** Callback tùy chọn mở nhanh modal tạo lịch khám. */
  onOpenCreateAppointment?: () => void;
  /** Callback mở chi tiết hồ sơ khi bấm vào một hàng bệnh nhân. */
  onSelectPatient: (patientId: string) => void;
  /** Cờ hiển thị skeleton khi bảng đang tải dữ liệu. */
  loading?: boolean;
}

const FILTERS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'ALERT', label: 'Cần chú ý' },
  { key: 'STABLE', label: 'Ổn định' },
  { key: 'OFFLINE', label: 'Ngoại tuyến' },
] as const;

const COLUMNS = ['Mã HS', 'Tên bệnh nhân', 'Tuổi / Giới tính', 'Hộ gia đình', 'Chỉ số thời gian thực', 'Mức độ cảnh báo'];

// Class của ô khung chờ cho 4 cột giữa
const SKELETON_BARS = [
  'h-4 w-20 rounded bg-slate-200 dark:bg-slate-800',
  'h-4 w-24 rounded bg-slate-200 dark:bg-slate-800',
  'h-4 w-28 rounded bg-slate-100 dark:bg-slate-800/60',
  'h-5 w-24 rounded-full bg-slate-100 dark:bg-slate-800/60',
];

const STATUS_BADGES = {
  danger: {
    label: 'Khẩn cấp',
    box: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300',
    dot: 'bg-rose-500 animate-ping',
  },
  warning: {
    label: 'Cần chú ý',
    box: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  stable: {
    label: 'Ổn định',
    box: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  offline: {
    label: 'Ngoại tuyến',
    box: 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
    dot: 'bg-slate-400',
  },
};

/** Xác định cấu hình badge trạng thái (Ngoại tuyến, Khẩn cấp, Cần chú ý hoặc Ổn định) cho một bệnh nhân. */
const getStatusBadge = (p: DoctorPatientCard) => {
  if (!p.is_online) return STATUS_BADGES.offline;
  // Ưu tiên gán nhãn trạng thái Khẩn cấp khi bệnh nhân đang trực tuyến có chỉ số health_status ở mức DANGER.
  if (p.health_status === 'DANGER') return STATUS_BADGES.danger;
  return p.health_status === 'WARNING' ? STATUS_BADGES.warning : STATUS_BADGES.stable;
};

/**
 * Hiển thị một ô chỉ số sinh hiệu gọn kèm icon; render dấu `"—"` khi thiết bị chưa có số liệu trực tuyến.
 * @param props Gồm `icon`, màu `color` và chuỗi giá trị `value`.
 */
const Vital = ({ icon: Icon, color, value }: { icon: LucideIcon; color: string; value: string | null }) => (
  <span
    className={`inline-flex items-center gap-1 ${
      value ? 'font-bold text-slate-800 dark:text-slate-200' : 'text-slate-400 dark:text-slate-500 font-medium'
    }`}
  >
    <Icon className={`h-3.5 w-3.5 ${value ? color : ''}`} />
    {value || '—'}
  </span>
);

/**
 * Bảng theo dõi bệnh nhân thời gian thực kèm ô tìm kiếm, bộ lọc trạng thái và điều hướng mở chi tiết bệnh án.
 */
export const DoctorPatientTable: React.FC<DoctorPatientTableProps> = ({
  patients,
  tableSearch,
  onSearchChange,
  tableFilter,
  onFilterChange,
  onSelectPatient,
  loading = false,
}) => {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm dark:border-slate-800/80 dark:bg-[#131C31]">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-5">
        <div>
          <h3 className="font-heading text-base font-extrabold text-slate-900 dark:text-white">
            Bảng Theo dõi Bệnh nhân & Cảnh báo Lâm sàng
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Giám sát chỉ số sinh hiệu thời gian thực, phân tầng nguy cơ và truy cập nhanh bệnh án điện tử
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          {/* Ô tìm kiếm trong bảng */}
          <div className="relative flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Tìm tên bệnh nhân, căn hộ..."
              className="w-full sm:w-60 rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700/60 dark:bg-[#0F172A] dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-[#0F172A]"
            />
          </div>

          {/* Nút lọc nhanh */}
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1 shrink-0 dark:border-slate-700/60 dark:bg-[#0F172A]">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => onFilterChange(f.key)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                  tableFilter === f.key
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!loading && patients.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-10 text-center">
          <Filter className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Không có bệnh nhân nào khớp với bộ lọc hiện tại.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {COLUMNS.map((column) => (
                  <th key={column} className="py-3 px-3">{column}</th>
                ))}
                <th className="py-3 px-3 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {patients.length === 0 && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="animate-pulse">
                  <td className="py-3.5 px-3"><div className="h-4 w-12 rounded bg-slate-200 dark:bg-slate-800" /></td>
                  <td className="py-3.5 px-3">
                    <div className="flex items-center space-x-3">
                      <div className="h-9 w-9 rounded-full bg-slate-200 dark:bg-slate-800 shrink-0" />
                      <div className="space-y-1.5 flex-1">
                        <div className="h-4 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                        <div className="h-3 w-16 rounded bg-slate-100 dark:bg-slate-800/60" />
                      </div>
                    </div>
                  </td>
                  {SKELETON_BARS.map((bar, j) => (
                    <td key={j} className="py-3.5 px-3"><div className={bar} /></td>
                  ))}
                  <td className="py-3.5 px-3 text-right"><div className="inline-block h-7 w-20 rounded-lg bg-slate-200 dark:bg-slate-800" /></td>
                </tr>
              ))}
              {patients.map((patient, idx) => {
                const badge = getStatusBadge(patient);
                const mrCode = `MR-${String(idx + 1).padStart(3, '0')}`;

                return (
                  <tr
                    key={patient.id}
                    onClick={() => onSelectPatient(patient.id)}
                    className="group cursor-pointer transition-colors hover:bg-blue-50/40 dark:hover:bg-slate-800/50"
                  >
                    <td className="py-3.5 px-3 font-mono font-bold text-slate-500 dark:text-slate-400">
                      {mrCode}
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="flex items-center gap-3">
                        <div className="relative inline-block shrink-0">
                          <div className="flex h-9 w-9 items-center justify-center rounded-xl overflow-hidden bg-blue-100 text-xs font-extrabold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                            {patient.avatar_url ? (
                              <img
                                src={getPatientAvatar(patient.avatar_url)!}
                                alt={patient.name}
                                className="h-full w-full object-cover"
                                onError={(e) => {
                                  (e.target as HTMLElement).style.display = 'none';
                                }}
                              />
                            ) : (
                              patient.name.charAt(0)
                            )}
                          </div>
                          {patient.is_online && (
                            <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white shadow-xs z-10 dark:ring-slate-900" />
                          )}
                        </div>
                        <div>
                          <p className="font-bold text-slate-900 group-hover:text-blue-600 dark:text-white dark:group-hover:text-blue-400">
                            {patient.name}
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-400">
                            {patient.medical_history || 'Tăng huyết áp • Theo dõi định kỳ'}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-medium text-slate-600 dark:text-slate-300">
                      {patient.age} tuổi • {formatGender(patient.gender)}
                    </td>
                    <td className="py-3.5 px-3 text-slate-600 dark:text-slate-300">
                      {patient.house_name || 'Gia đình bệnh nhân'}
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="flex items-center gap-3">
                        <Vital
                          icon={Heart}
                          color="text-rose-500"
                          value={patient.is_online && patient.heart_rate != null ? `${patient.heart_rate} bpm` : null}
                        />
                        <Vital
                          icon={Activity}
                          color="text-blue-500"
                          value={patient.is_online && patient.spo2 != null ? `${patient.spo2}%` : null}
                        />
                        {!patient.is_online && (
                          <span title="Thiết bị ngoại tuyến">
                            <WifiOff className="h-3 w-3 text-slate-400 dark:text-slate-500" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-3">
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.box}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPatient(patient.id);
                        }}
                        className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-xs font-bold text-blue-600 transition hover:bg-blue-600 hover:text-white dark:border-blue-800/60 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white cursor-pointer"
                      >
                        Xem hồ sơ
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
