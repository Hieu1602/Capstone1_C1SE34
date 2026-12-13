/**
 * TỔNG QUAN FILE: AppointmentsPage.tsx (apps/doctor-web/src/pages)
 * - Vai trò: Trang quản lý toàn bộ lịch hẹn khám & tái khám định kỳ cho Bác sĩ gia đình (lọc theo trạng thái/ngày/từ khóa, xác nhận, hoàn tất, dời lịch, hủy lịch).
 * - Ai gọi / Nơi sử dụng: Route `/appointments` trong `apps/doctor-web/src/App.tsx`.
 * - Luồng dữ liệu: Đọc `appointments`/`patients` từ `useDoctorDataStore` -> hỗ trợ deep-link `/appointments?apt=<id>`, đồng bộ cập nhật qua `doctorApi` và mở modal tạo/dời/hủy lịch.
 */

import React, { useEffect, useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { doctorApi } from '../services/api';
import { useDoctorDataStore } from '../store/useDoctorDataStore';
import { removeVietnameseTones } from '../utils/text';
import { getAppointmentTabCounts, isUpcomingAppointmentStatus } from '../utils/appointmentHelpers';
import { AppointmentItem } from '../types';
import { NewAppointmentModal } from '../components/clinical/appointments/NewAppointmentModal';
import { CancelAppointmentModal } from '../components/clinical/appointments/CancelAppointmentModal';
import { AppointmentWeekStrip } from '../components/clinical/appointments/AppointmentWeekStrip';
import { AppointmentCard } from '../components/clinical/appointments/AppointmentCard';
import { AppointmentSidebar } from '../components/clinical/appointments/AppointmentSidebar';
import {
  Plus,
  CheckCircle2,
  XCircle,
  Volume2,
  Search,
  RefreshCw,
  CalendarClock,
  Layers,
  Stethoscope,
} from 'lucide-react';
import { toLocalYMD } from '../utils/dateFilter';

/**
 * Trang quản lý lịch khám bệnh của bác sĩ với thanh tuần, bộ lọc trạng thái/từ khóa và các thao tác tạo/xác nhận/dời/hủy lịch.
 */
export const AppointmentsPage: React.FC = () => {
  const {
    appointments,
    patients,
    isLoadingAppointments,
    isRevalidating,
    fetchAllData,
  } = useDoctorDataStore();

  const [searchParams, setSearchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState<'UPCOMING' | 'COMPLETED' | 'CANCELLED' | 'ALL'>('UPCOMING');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [reschedulingApt, setReschedulingApt] = useState<AppointmentItem | null>(null);
  const [cancellingApt, setCancellingApt] = useState<AppointmentItem | null>(null);
  const [selectedDateStr, setSelectedDateStr] = useState<string | null>(() => searchParams.get('date'));
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Đọc tham số date trên URL để tự động lọc danh sách lịch khám đúng ngày được chọn
  useEffect(() => {
    const dateParam = searchParams.get('date');
    if (dateParam) setSelectedDateStr(dateParam);
  }, [searchParams]);

  // Mở từ thông báo (/appointments?apt=<id>): chọn đúng tab + ngày, cuộn tới và làm nổi bật lịch đó
  const focusAptId = searchParams.get('apt');
  const [highlightAptId, setHighlightAptId] = useState<string | null>(null);
  // Tìm lịch khám từ tham số apt trên URL, đợi tải xong mới báo lỗi nếu đã bị xóa
  useEffect(() => {
    if (!focusAptId) return;
    const target = appointments.find((a) => a.id === focusAptId);
    if (!target) {
      // Đợi dữ liệu tải xong mới kết luận lịch không còn (đã bị xóa)
      if (isLoadingAppointments || isRevalidating) return;
      showToast('Lịch khám này không còn tồn tại (có thể đã bị xóa).');
    } else {
      setStatusFilter(
        isUpcomingAppointmentStatus(target.status)
          ? 'UPCOMING'
          : target.status === 'COMPLETED' || target.status === 'CANCELLED'
            ? target.status
            : 'ALL',
      );
      setSearchQuery('');
      const dt = new Date(target.scheduled_at);
      setSelectedDateStr(isNaN(dt.getTime()) ? null : toLocalYMD(dt));
      setHighlightAptId(target.id);
    }
    // Xóa tham số để bấm lại cùng thông báo vẫn hoạt động và không khóa bộ lọc
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('apt');
        return next;
      },
      { replace: true },
    );
  }, [focusAptId, appointments, isLoadingAppointments, isRevalidating, setSearchParams]);

  // Cuộn màn hình tới thẻ lịch khám được chọn và tự tắt hiệu ứng nổi bật sau 4 giây
  useEffect(() => {
    if (!highlightAptId) return;
    const scrollTimer = setTimeout(() => {
      document.getElementById(`apt-${highlightAptId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    const clearTimer = setTimeout(() => setHighlightAptId(null), 4000);
    return () => {
      clearTimeout(scrollTimer);
      clearTimeout(clearTimer);
    };
  }, [highlightAptId]);

  // Hiển thị thông báo toast ngắn trên trang lịch khám và tự ẩn sau 3 giây
  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  // Tải toàn bộ dữ liệu lịch khám vào store ngay khi trang AppointmentsPage được mount
  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  // Gọi API xác nhận lịch khám, cập nhật trạng thái CONFIRMED trong store và báo toast cho bác sĩ
  const handleConfirmAppointment = async (apt: AppointmentItem) => {
    // Gọi API xác nhận lịch khám và báo toast lỗi nếu yêu cầu thất bại để tránh im lặng
    try {
      const updated = await doctorApi.confirmAppointment(apt.id);
      const store = useDoctorDataStore.getState();
      store.setAppointments(
        store.appointments.map((a) =>
          a.id === apt.id ? { ...a, ...updated, status: 'CONFIRMED', patient_name: apt.patient_name || updated?.patient_name } : a
        )
      );
      showToast(`Đã xác nhận lịch khám cho bệnh nhân ${apt.patient_name || ''}`);
      fetchAllData(true);
    } catch {
      showToast('Không thể xác nhận lịch khám lúc này.');
    }
  };

  // Đánh dấu hoàn tất ca khám kèm ghi chú lâm sàng, đồng bộ store và tải lại dữ liệu
  const handleComplete = async (apt: AppointmentItem) => {
    // Gọi API hoàn tất lịch khám, đồng bộ trạng thái COMPLETED vào store và báo toast nếu cập nhật thất bại.
    try {
      const updated = await doctorApi.completeAppointment(apt.id, apt.clinical_notes || 'Hoàn tất ca khám');
      const store = useDoctorDataStore.getState();
      store.setAppointments(
        store.appointments.map((a) =>
          a.id === apt.id ? { ...a, ...updated, status: 'COMPLETED', patient_name: apt.patient_name || updated?.patient_name } : a
        )
      );
      showToast(`Đã hoàn tất ca khám cho bệnh nhân ${apt.patient_name || ''}`);
      fetchAllData(true);
    } catch {
      showToast('Không thể cập nhật trạng thái lịch khám.');
    }
  };

  // Xác nhận hủy lịch khám kèm lý do, cập nhật trạng thái CANCELLED trong store và làm mới dữ liệu.
  const handleConfirmCancel = async (aptId: string, reason: string) => {
    // Gọi API hủy cuộc hẹn, cập nhật store sang CANCELLED kèm lý do và ném lại lỗi nếu thất bại.
    try {
      const cancelled = await doctorApi.cancelAppointment(aptId, reason);
      const store = useDoctorDataStore.getState();
      store.setAppointments(
        store.appointments.map((a) =>
          a.id === aptId
            ? { ...a, ...cancelled, status: 'CANCELLED', cancellation_reason: reason, patient_name: a.patient_name || cancelled?.patient_name }
            : a
        )
      );
      showToast('Đã hủy lịch hẹn khám và gửi thông báo tới gia đình.');
      fetchAllData(true);
    } catch (err) {
      showToast('Không thể hủy cuộc hẹn khám. Vui lòng thử lại.');
      throw err;
    }
  };

  // Lưu lịch khám đang chọn để dời lịch và mở modal tạo hoặc chỉnh sửa cuộc hẹn.
  const handleReschedule = (apt: AppointmentItem) => {
    setReschedulingApt(apt);
    setShowCreateModal(true);
  };

  // Hiển thị thông báo toast giải thích web chưa hỗ trợ phát loa thủ công vì hệ thống tự nhắc lịch.
  const handleBroadcastReminder = (_apt: AppointmentItem) => {
    showToast('Chưa hỗ trợ phát loa trực tiếp từ Web — hệ thống tự động phát trước 24 giờ & 2 giờ.');
  };

  const counts = useMemo(() => getAppointmentTabCounts(appointments), [appointments]);

  const q = removeVietnameseTones(searchQuery.trim());
  const filteredAppointments = appointments
    .filter((apt) => {
      const matchesSearch =
        !q ||
        removeVietnameseTones(apt.patient_name || '').includes(q) ||
        removeVietnameseTones(apt.clinical_notes || '').includes(q) ||
        removeVietnameseTones(apt.location || '').includes(q);
      const matchesStatus =
        statusFilter === 'ALL'
          ? true
          : statusFilter === 'UPCOMING'
            ? isUpcomingAppointmentStatus(apt.status)
            : apt.status === statusFilter;
      const matchesDate = !selectedDateStr
        ? true
        : (() => {
            // Kiểm tra ngày hẹn khớp ngày đang chọn và bắt lỗi parse ngày không hợp lệ để tránh crash bộ lọc.
            try {
              const dt = new Date(apt.scheduled_at);
              return !isNaN(dt.getTime()) && toLocalYMD(dt) === selectedDateStr;
            } catch {
              return false;
            }
          })();
      return matchesSearch && matchesStatus && matchesDate;
    })
    .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime());

  const filterTabs = [
    { key: 'UPCOMING' as const, label: 'Sắp tới', icon: CalendarClock, count: counts.UPCOMING },
    { key: 'COMPLETED' as const, label: 'Đã khám', icon: CheckCircle2, count: counts.COMPLETED },
    { key: 'CANCELLED' as const, label: 'Đã hủy', icon: XCircle, count: counts.CANCELLED },
    { key: 'ALL' as const, label: 'Tất cả', icon: Layers, count: counts.ALL },
  ];

  const activeTotal = counts.ALL - counts.CANCELLED;
  const completionRate = activeTotal > 0 ? Math.round((counts.COMPLETED / activeTotal) * 100) : 0;

  return (
    <div className="space-y-6">
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2.5 rounded-2xl bg-slate-900 px-4 py-3 text-xs font-semibold text-white shadow-xl animate-in fade-in">
          <Volume2 className="h-4 w-4 text-cyan-400" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* 1. Header Trang */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl lg:text-2xl font-extrabold text-slate-900 dark:text-white font-heading">
            Lịch Khám
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Điều phối lịch thăm khám tại nhà, tư vấn từ xa và đồng bộ nhắc nhở tự động qua Loa thông minh Hub
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={() => fetchAllData(true)}
            disabled={isRevalidating}
            className="flex items-center space-x-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50 transition-all cursor-pointer dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRevalidating ? 'animate-spin text-blue-600' : ''}`} />
            <span>Làm mới</span>
          </button>
          <button
            onClick={() => {
              setReschedulingApt(null);
              setShowCreateModal(true);
            }}
            className="flex items-center space-x-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-blue-500/25 hover:bg-blue-700 transition-all cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Đặt lịch mới</span>
          </button>
        </div>
      </div>

      {/* 2. Thanh Chọn Ngày Theo Tuần */}
      <AppointmentWeekStrip
        appointments={appointments}
        selectedDateStr={selectedDateStr}
        onSelectDate={setSelectedDateStr}
      />

      {/* 3. Thanh Tab Lọc có Icon & Thanh Tìm Kiếm */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-200 bg-white px-5 pt-3 rounded-t-2xl shadow-xs dark:border-slate-800/80 dark:bg-[#131C31]">
        <div className="flex items-center space-x-2 sm:space-x-6 overflow-x-auto">
          {filterTabs.map((tab) => {
            const Icon = tab.icon;
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setStatusFilter(tab.key)}
                className={`group relative flex items-center space-x-2 pb-3.5 pt-1 text-xs font-bold whitespace-nowrap transition-all border-b-2 cursor-pointer ${
                  active
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon
                  className={`h-4 w-4 transition-colors ${
                    active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-300'
                  }`}
                />
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold transition-colors ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 group-hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-slate-700'
                  }`}
                >
                  {isLoadingAppointments && appointments.length === 0 ? (
                    <span className="inline-block h-2 w-3 rounded-full bg-slate-300 dark:bg-slate-700 animate-pulse" />
                  ) : (
                    tab.count
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-80 pb-3 lg:pb-2.5">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm bệnh nhân, triệu chứng, địa điểm..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-4 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-hidden dark:border-slate-700/60 dark:bg-[#0F172A] dark:text-slate-100 dark:placeholder-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#0F172A]"
          />
        </div>
      </div>

      {/* 4. Bố cục 2 Cột bên dưới */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-4">
          {isLoadingAppointments && appointments.length === 0 ? (
            <div className="space-y-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs animate-pulse dark:border-slate-800/80 dark:bg-[#131C31]"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                    <div className="h-16 w-16 rounded-2xl bg-slate-200 dark:bg-slate-800 shrink-0" />
                    <div className="flex-1 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="h-5 w-40 rounded bg-slate-200 dark:bg-slate-800" />
                        <div className="h-4 w-20 rounded-full bg-slate-100 dark:bg-slate-800" />
                        <div className="h-4 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                      </div>
                      <div className="h-3.5 w-3/4 rounded bg-slate-100 dark:bg-slate-800" />
                      <div className="h-3 w-1/2 rounded bg-slate-100 dark:bg-slate-800" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : filteredAppointments.length === 0 ? (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-10 text-center shadow-xs dark:border-slate-800/80 dark:bg-[#131C31]">
              <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-blue-50 via-cyan-50 to-indigo-50 border border-blue-100 shadow-inner dark:from-blue-950/40 dark:via-cyan-950/30 dark:to-indigo-950/40 dark:border-blue-900/40">
                <Stethoscope className="h-10 w-10 text-blue-600 dark:text-blue-400" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                Chưa có lịch hẹn khám nào trong mục này
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Bác sĩ có thể tạo lịch khám định kỳ tại nhà, tư vấn từ xa hoặc đặt lịch nhắc nhở tự động phát qua loa
                thông minh Hub cho người cao tuổi.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                {selectedDateStr && (
                  <button
                    onClick={() => setSelectedDateStr(null)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 transition cursor-pointer dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    Xem tất cả các ngày
                  </button>
                )}
                <button
                  onClick={() => setShowCreateModal(true)}
                  className="inline-flex items-center space-x-2 rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-blue-500/25 hover:bg-blue-700 transition cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  <span>Tạo lịch khám đầu tiên</span>
                </button>
              </div>
            </div>
          ) : (
            filteredAppointments.map((apt) => (
              <AppointmentCard
                key={apt.id}
                apt={apt}
                highlighted={apt.id === highlightAptId}
                onBroadcastReminder={handleBroadcastReminder}
                onConfirm={handleConfirmAppointment}
                onReschedule={handleReschedule}
                onCancel={setCancellingApt}
                onComplete={handleComplete}
              />
            ))
          )}
        </div>

        <AppointmentSidebar
          counts={counts}
          completionRate={completionRate}
        />
      </div>

      {showCreateModal && (
        <NewAppointmentModal
          patients={patients}
          initialAppointment={
            reschedulingApt ||
            (selectedDateStr
              ? ({
                  id: '',
                  patient_id: '',
                  patient_name: '',
                  scheduled_at: `${selectedDateStr}T09:00:00`,
                  status: 'UPCOMING',
                } as AppointmentItem)
              : null)
          }
          onClose={() => {
            setShowCreateModal(false);
            setReschedulingApt(null);
          }}
          onSuccess={() => {
            showToast(reschedulingApt ? 'Đã cập nhật & dời lịch hẹn thành công!' : 'Đã tạo lịch hẹn khám mới!');
            fetchAllData(true);
          }}
        />
      )}

      <CancelAppointmentModal
        isOpen={Boolean(cancellingApt)}
        appointment={cancellingApt}
        onClose={() => setCancellingApt(null)}
        onConfirm={handleConfirmCancel}
      />
    </div>
  );
};
