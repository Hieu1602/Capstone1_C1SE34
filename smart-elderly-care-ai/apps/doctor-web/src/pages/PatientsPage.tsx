/**
 * TỔNG QUAN FILE: PatientsPage.tsx (apps/doctor-web/src/pages/PatientsPage.tsx)
 * - Vai trò: Trang Quản lý Danh bạ Bệnh nhân Người cao tuổi và Ngăn kéo Hồ sơ chi tiết (Patient Detail Drawer) cho Bác sĩ:
 *   tìm kiếm/lọc bệnh nhân, xem bệnh án, đồ thị sinh hiệu, kê đơn thuốc, đặt lịch khám và liên hệ người nhà.
 * - Nơi sử dụng: Route `/patients` trên `apps/doctor-web`.
 * - Tối ưu nổi bật: Dùng bộ nhớ đệm `patientDrawerCache` + dữ liệu optimistic từ thẻ bệnh nhân giúp mở ngăn kéo tức thì (0ms)
 *   trong khi tải ngầm song song 4 API (chi tiết, phân tích, đơn thuốc, lịch khám).
 */

import React, { useEffect, useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { doctorApi } from '../services/api';
import { doctorWebSocket } from '../services/websocket';
import { useDoctorDataStore } from '../store/useDoctorDataStore';
import { removeVietnameseTones } from '../utils/text';
import {
  DoctorPatientCard,
  DoctorPatientDetail,
  PrescriptionItem,
  AppointmentItem,
  AnalyticsData,
} from '../types';
import { PrescriptionModal } from '../components/clinical/prescriptions/PrescriptionModal';
import { MedicalRecordModal } from '../components/clinical/patients/MedicalRecordModal';
import { NewAppointmentModal } from '../components/clinical/appointments/NewAppointmentModal';
import { PatientCard, PatientDetailDrawer, FamilyContactModal, DrawerTabKey } from '../components/clinical';
import {
  VitalFilterState,
  computeVitalFilter,
  getTodayYMD,
} from '../utils/dateFilter';
import { Search, RefreshCw, X, Users, AlertTriangle, Watch } from 'lucide-react';
import { isAtRisk } from '../utils/patientStatus';

/** Cấu trúc bản ghi bộ nhớ đệm cho ngăn kéo chi tiết của một bệnh nhân. */
interface PatientDrawerCacheEntry {
  detail: DoctorPatientDetail;
  analyticsByKey: Record<string, AnalyticsData>;
  prescriptions: PrescriptionItem[];
  appointments: AppointmentItem[];
  updatedAt: number;
}

/**
 * Tạo khóa cache duy nhất cho dữ liệu biểu đồ sinh hiệu dựa theo chế độ xem và khoảng ngày lọc.
 *
 * @param f Bộ lọc sinh hiệu hiện tại (`mode`, `days`, `startDate`, `endDate`).
 * @returns Chuỗi khóa cache duy nhất.
 */
const getAnalyticsCacheKey = (f: VitalFilterState) =>
  `${f.mode}:${f.days || 7}:${f.startDate || ''}:${f.endDate || ''}`;

const patientDrawerCache = new Map<string, PatientDrawerCacheEntry>();

/**
 * Trang Danh bạ Bệnh nhân kèm ngăn kéo chi tiết hồ sơ y tế, đồ thị sinh hiệu, đơn thuốc và lịch khám.
 *
 * @returns Giao diện quản lý bệnh nhân của Cổng Bác sĩ.
 */
export const PatientsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    patients,
    appointments: storeAppointments,
    isLoadingPatients,
    isRevalidating,
    fetchPatients: loadPatients,
  } = useDoctorDataStore();

  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('search') || '');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'NORMAL' | 'WARNING' | 'OFFLINE' | 'ONLINE'>('ALL');

  // Đồng bộ từ khóa tìm kiếm từ query param search trên URL vào state tìm kiếm của trang bệnh nhân.
  useEffect(() => {
    const qFromUrl = searchParams.get('search');
    if (qFromUrl !== null && qFromUrl !== searchQuery) {
      setSearchQuery(qFromUrl);
    }
  }, [searchParams]);

  /**
   * Cập nhật từ khóa tìm kiếm bệnh nhân vào state và đồng bộ lên query param `?search=` trên URL.
   *
   * @param val Chuỗi tìm kiếm mới từ ô input.
   */
  const handleSearchChange = (val: string) => {
    setSearchQuery(val);
    if (val.trim()) {
      setSearchParams({ search: val.trim() });
    } else {
      setSearchParams({});
    }
  };

  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [patientDetail, setPatientDetail] = useState<DoctorPatientDetail | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [prescriptions, setPrescriptions] = useState<PrescriptionItem[]>([]);
  const [patientAppointments, setPatientAppointments] = useState<AppointmentItem[]>([]);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isLoadingAnalytics, setIsLoadingAnalytics] = useState(false);
  const [isLoadingPrescriptions, setIsLoadingPrescriptions] = useState(false);
  const [isLoadingAppointments, setIsLoadingAppointments] = useState(false);
  const [vitalFilter, setVitalFilter] = useState<VitalFilterState>(() =>
    computeVitalFilter('WEEK', getTodayYMD())
  );

  const [showPrescriptionModal, setShowPrescriptionModal] = useState(false);
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [showAppointmentModal, setShowAppointmentModal] = useState(false);
  const [contactModalPatient, setContactModalPatient] = useState<DoctorPatientCard | null>(null);

  // Tải danh sách bệnh nhân khi khởi tạo trang hoặc khi hàm loadPatients thay đổi.
  useEffect(() => {
    loadPatients();
  }, [loadPatients]);

  // Tự động mở ngăn kéo chi tiết bệnh nhân khi URL có query param id khác với bệnh nhân đang chọn.
  useEffect(() => {
    const idFromUrl = searchParams.get('id');
    if (idFromUrl && idFromUrl !== selectedPatientId) {
      handleSelectPatient(idFromUrl);
    }
  }, [searchParams]);

  // Đồng bộ lịch hẹn từ store vào ngăn kéo chi tiết bệnh nhân đang mở và cập nhật lại cache của bệnh nhân đó.
  useEffect(() => {
    if (!selectedPatientId || storeAppointments.length === 0) return;
    const synced = storeAppointments.filter((a) => a.patient_id === selectedPatientId);
    setPatientAppointments(synced);
    const cached = patientDrawerCache.get(selectedPatientId);
    if (cached) {
      cached.appointments = synced;
    }
  }, [selectedPatientId, storeAppointments]);

  // Lắng nghe sự kiện WebSocket thay đổi đơn thuốc để xóa cache và tải lại đơn thuốc của bệnh nhân đang xem.
  useEffect(() => {
    return doctorWebSocket.subscribe((event: any) => {
      const aType = String(event?.alert_type || event?.type || event?.data?.alert_type || '');
      if (!['PRESCRIPTION_CREATED', 'PRESCRIPTION_UPDATED', 'PRESCRIPTION_DELETED'].includes(aType)) return;
      const pid = String(event?.data?.patient_id || event?.data?.elderly_id || event?.patient_id || '');
      if (!pid) return;
      patientDrawerCache.delete(pid);
      if (selectedPatientId && pid === String(selectedPatientId)) {
        doctorApi.getPrescriptions(pid).then((list) => setPrescriptions(list)).catch(() => {});
      }
    });
  }, [selectedPatientId]);

  /**
   * Mở ngăn kéo hồ sơ chi tiết của một bệnh nhân: hiển thị ngay từ `patientDrawerCache` hoặc dữ liệu optimistic,
   * sau đó tải song song chi tiết, phân tích sinh hiệu, đơn thuốc và lịch hẹn khi cần làm mới.
   *
   * @param patientId ID hồ sơ bệnh nhân cần mở.
   * @param forceRefresh Đặt `true` để bỏ qua cache và ép tải lại toàn bộ dữ liệu mới từ server.
   */
  const handleSelectPatient = async (patientId: string, forceRefresh = false) => {
    // 1. Mở Drawer tức thì (0ms) với dữ liệu có sẵn hoặc từ Cache
    setSelectedPatientId(patientId);
    const cached = patientDrawerCache.get(patientId);
    const cardData = patients.find((p) => p.id === patientId);
    const filterKey = getAnalyticsCacheKey(vitalFilter);

    if (cached && !forceRefresh) {
      setPatientDetail(cached.detail);
      setAnalytics(cached.analyticsByKey[filterKey] || null);
      setPrescriptions(cached.prescriptions);
      setPatientAppointments(cached.appointments);
      setIsLoadingDetail(false);
      setIsLoadingAnalytics(false);
      setIsLoadingPrescriptions(false);
      setIsLoadingAppointments(false);
      return;
    }

    const storeApts = storeAppointments.filter((a) => a.patient_id === patientId);

    // Dựng ngay dữ liệu Optimistic từ thẻ bệnh nhân đang có trên danh sách
    if (cardData && !forceRefresh) {
      setPatientDetail({
        id: cardData.id,
        name: cardData.name,
        age: cardData.age,
        gender: cardData.gender,
        blood_type: cardData.blood_type || 'O+',
        avatar_url: cardData.avatar_url || undefined,
        house_name: cardData.house_name,
        house_address: cardData.house_address,
        heart_rate: cardData.is_online ? cardData.heart_rate : null,
        spo2: cardData.is_online ? cardData.spo2 : null,
        blood_pressure: cardData.is_online ? cardData.blood_pressure : null,
        skin_temp_max: cardData.is_online ? cardData.skin_temp_max : null,
        health_status: cardData.health_status,
        is_online: cardData.is_online,
        conditions: [],
      });
      setAnalytics(null);
      setPrescriptions([]);
      setPatientAppointments(storeApts);
    }

    // 2. Tải song song cả 4 API (kể cả Analytics cho Tab Đồ thị) để chuyển tab không cần chờ
    setIsLoadingDetail(true);
    setIsLoadingAnalytics(true);
    setIsLoadingPrescriptions(true);
    setIsLoadingAppointments(storeApts.length === 0);

    const [detailRes, rxRes, aptRes, analyticsRes] = await Promise.allSettled([
      doctorApi.getPatientDetail(patientId),
      doctorApi.getPrescriptions(patientId),
      doctorApi.getAppointments(undefined, patientId),
      doctorApi.getAnalytics(patientId, vitalFilter.days, vitalFilter.startDate, vitalFilter.endDate),
    ]);

    const nextDetail =
      detailRes.status === 'fulfilled'
        ? detailRes.value
        : cached?.detail || (cardData ? { id: cardData.id, name: cardData.name, conditions: [] } : null);
    const nextRx = rxRes.status === 'fulfilled' ? rxRes.value : (cached?.prescriptions || []);
    const nextApt = aptRes.status === 'fulfilled' ? aptRes.value : (cached?.appointments || storeApts);
    const nextAnalytics =
      analyticsRes.status === 'fulfilled' ? analyticsRes.value : (cached?.analyticsByKey[filterKey] || null);

    if (nextDetail) setPatientDetail(nextDetail);
    setPrescriptions(nextRx);
    setPatientAppointments(nextApt);
    setAnalytics(nextAnalytics);
    setIsLoadingDetail(false);
    setIsLoadingAnalytics(false);
    setIsLoadingPrescriptions(false);
    setIsLoadingAppointments(false);

    if (nextDetail) {
      const nextAnalyticsMap = { ...(cached?.analyticsByKey || {}) };
      if (nextAnalytics) nextAnalyticsMap[filterKey] = nextAnalytics;
      patientDrawerCache.set(patientId, {
        detail: nextDetail,
        analyticsByKey: nextAnalyticsMap,
        prescriptions: nextRx,
        appointments: nextApt,
        updatedAt: Date.now(),
      });
    }
  };

  // Đóng ngăn kéo chi tiết bệnh nhân và xóa tham số id khỏi URL trong khi vẫn giữ lại từ khóa tìm kiếm.
  const handleCloseDrawer = () => {
    setSelectedPatientId(null);
    if (searchParams.has('id')) {
      const q = searchParams.get('search');
      setSearchParams(q ? { search: q } : {}, { replace: true });
    }
  };

  // Dùng cache nếu đã prefetch trước; chỉ gọi API khi chưa có trong cache cho bộ lọc hiện tại
  const loadAnalytics = async (patientId: string, filter: VitalFilterState) => {
    const key = getAnalyticsCacheKey(filter);
    const cached = patientDrawerCache.get(patientId);
    if (cached?.analyticsByKey[key]) {
      setAnalytics(cached.analyticsByKey[key]);
      return;
    }
    setIsLoadingAnalytics(true);
    // Gọi API lấy dữ liệu phân tích sinh hiệu theo bộ lọc ngày, lưu cache và giữ nguyên dữ liệu cũ nếu lỗi mạng.
    try {
      const data = await doctorApi.getAnalytics(patientId, filter.days, filter.startDate, filter.endDate);
      setAnalytics(data);
      if (cached) cached.analyticsByKey[key] = data;
    } catch {
      // Giữ nguyên dữ liệu cache nếu có
    } finally {
      setIsLoadingAnalytics(false);
    }
  };

  // Kích hoạt tải dữ liệu biểu đồ sinh hiệu khi bác sĩ chuyển sang tab VITALS của bệnh nhân đang chọn.
  const handleDrawerTabChange = async (tab: DrawerTabKey) => {
    if (tab === 'VITALS' && selectedPatientId) await loadAnalytics(selectedPatientId, vitalFilter);
  };

  // Lưu bộ lọc thời gian sinh hiệu mới và gọi API tải lại biểu đồ cho bệnh nhân đang xem.
  const handleVitalFilterChange = async (newFilter: VitalFilterState) => {
    setVitalFilter(newFilter);
    if (selectedPatientId) await loadAnalytics(selectedPatientId, newFilter);
  };

  // Xóa cache ngăn kéo của bệnh nhân đang chọn rồi buộc tải lại cả thông tin chi tiết lẫn danh sách bệnh nhân.
  const handleRefreshDetail = async () => {
    if (selectedPatientId) {
      patientDrawerCache.delete(selectedPatientId);
      await handleSelectPatient(selectedPatientId, true);
      await loadPatients(true);
    }
  };

  // Tổng hợp số lượng bệnh nhân theo trạng thái trực tuyến, cảnh báo và ngoại tuyến
  const stats = useMemo(() => {
    const total = patients.length;
    const online = patients.filter((p) => p.is_online).length;
    const warning = patients.filter(isAtRisk).length;
    return { total, warning, online, normal: online - warning, offline: total - online };
  }, [patients]);

  // Lọc danh sách bệnh nhân theo từ khóa không dấu (tên, nhà, mã hồ sơ, SĐT) và trạng thái
  const filteredPatients = useMemo(() => {
    const rawQ = searchQuery.trim();
    const qNorm = removeVietnameseTones(rawQ);
    const cleanPhoneQ = rawQ.replace(/[^0-9]/g, '');

    return patients.filter((p, idx) => {
      let matchesSearch = true;
      if (rawQ) {
        const mrCode = `mr-${String(idx + 1).padStart(3, '0')}`;
        const nameNorm = removeVietnameseTones(p.name);
        const houseNorm = removeVietnameseTones(p.house_name || '');
        const addrNorm = removeVietnameseTones(p.house_address || '');
        const medNorm = removeVietnameseTones(p.medical_history || '');
        const phone = (p.emergency_contact_phone || '').replace(/[^0-9]/g, '');

        matchesSearch =
          nameNorm.includes(qNorm) ||
          p.name.toLowerCase().includes(rawQ.toLowerCase()) ||
          houseNorm.includes(qNorm) ||
          addrNorm.includes(qNorm) ||
          medNorm.includes(qNorm) ||
          mrCode.includes(qNorm) ||
          (cleanPhoneQ.length > 0 && phone.includes(cleanPhoneQ));
      }

      const isWarn = isAtRisk(p);
      // Lọc giữ lại bệnh nhân đang trực tuyến và không có cảnh báo bất thường khi chọn bộ lọc NORMAL.
      if (statusFilter === 'NORMAL') return matchesSearch && Boolean(p.is_online) && !isWarn;
      // Lọc giữ lại các bệnh nhân đang có trạng thái cảnh báo sức khỏe bất thường khi chọn bộ lọc WARNING.
      if (statusFilter === 'WARNING') return matchesSearch && isWarn;
      // Lọc giữ lại các bệnh nhân có thiết bị đang ngoại tuyến khi chọn bộ lọc OFFLINE.
      if (statusFilter === 'OFFLINE') return matchesSearch && !p.is_online;
      // Lọc giữ lại các bệnh nhân có thiết bị đang trực tuyến khi chọn bộ lọc ONLINE.
      if (statusFilter === 'ONLINE') return matchesSearch && Boolean(p.is_online);
      return matchesSearch;
    });
  }, [patients, searchQuery, statusFilter]);

  const summaryCards = [
    {
      key: 'ALL' as const,
      title: 'Tất cả bệnh nhân',
      value: stats.total,
      sub: 'Hồ sơ người cao tuổi đang phụ trách',
      badge: '100% Hồ sơ',
      icon: Users,
      circleBg: 'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400',
      badgeBg: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300',
    },
    {
      key: 'WARNING' as const,
      title: 'Đang cảnh báo sinh hiệu',
      value: stats.warning,
      sub: 'Nhịp tim hoặc SpO2 cần theo dõi sát',
      badge: stats.warning > 0 ? 'Cần chú ý' : 'An toàn',
      icon: AlertTriangle,
      circleBg: 'bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400',
      badgeBg: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    },
    {
      key: 'ONLINE' as const,
      title: 'Đang đeo Smartband',
      value: `${stats.online}/${stats.total}`,
      sub: 'Thiết bị đeo tay truyền tín hiệu IoT',
      badge: 'Trực tuyến',
      icon: Watch,
      circleBg: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400',
      badgeBg: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    },
  ];

  const pillFilters = [
    { key: 'ALL' as const, label: `Tất cả (${stats.total})` },
    { key: 'WARNING' as const, label: `Cần lưu ý (${stats.warning})` },
    { key: 'NORMAL' as const, label: `Ổn định (${stats.normal})` },
    { key: 'OFFLINE' as const, label: `Ngoại tuyến (${stats.offline})` },
    { key: 'ONLINE' as const, label: `Đang đeo Smartband (${stats.online})` },
  ];

  // Tìm thẻ bệnh nhân tương ứng trong danh sách đang theo dõi để đồng bộ sinh hiệu live vào Drawer
  const selectedPatientCard = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) || undefined,
    [patients, selectedPatientId]
  );

  // Đồng bộ chỉ số sinh hiệu real-time từ store sang Drawer đang mở
  useEffect(() => {
    if (!selectedPatientCard) return;
    setPatientDetail((prev) => {
      if (!prev || prev.id !== selectedPatientCard.id) return prev;
      if (
        prev.heart_rate === selectedPatientCard.heart_rate &&
        prev.spo2 === selectedPatientCard.spo2 &&
        prev.skin_temp_max === selectedPatientCard.skin_temp_max
      ) {
        return prev;
      }
      return {
        ...prev,
        heart_rate: selectedPatientCard.heart_rate ?? prev.heart_rate,
        spo2: selectedPatientCard.spo2 ?? prev.spo2,
        skin_temp_max: selectedPatientCard.skin_temp_max ?? prev.skin_temp_max,
      };
    });
  }, [selectedPatientCard]);

  // Lấy vị trí bệnh nhân đang chọn để tạo mã hồ sơ MR-xxx hiển thị nhất quán
  const selectedPatientIdx = useMemo(
    () => patients.findIndex((p) => p.id === selectedPatientId),
    [patients, selectedPatientId]
  );

  const selectedMrCode = selectedPatientIdx >= 0
    ? `MR-${String(selectedPatientIdx + 1).padStart(3, '0')}`
    : 'MR-001';

  return (
    <div className="space-y-6">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl lg:text-2xl font-extrabold text-slate-900 dark:text-white font-heading">
            Danh Sách Bệnh Nhân Người Cao Tuổi
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Quản lý hồ sơ bệnh án điện tử, giám sát chỉ số sinh hiệu thời gian thực và phác đồ điều trị
          </p>
        </div>
        <button
          onClick={() => loadPatients(true)}
          disabled={isRevalidating}
          className="flex items-center space-x-2 self-start sm:self-auto rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50 transition-all cursor-pointer dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRevalidating ? 'animate-spin text-blue-600' : ''}`} />
          <span>Làm mới dữ liệu</span>
        </button>
      </div>

      {/* 2. Hàng 3 Thẻ Tóm Tắt Phân Loại Nhanh */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {summaryCards.map((card) => {
          const Icon = card.icon;
          const active = statusFilter === card.key;
          return (
            <div
              key={card.key}
              onClick={() => setStatusFilter(card.key)}
              className={`cursor-pointer rounded-2xl border bg-white dark:bg-[#131C31] p-5 transition-all shadow-xs hover:shadow-md ${
                active ? 'border-blue-500 ring-2 ring-blue-500/10 dark:border-blue-500 dark:ring-blue-500/20' : 'border-slate-200/80 dark:border-slate-800/80 hover:border-blue-200 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center space-x-3.5">
                  <div className={`flex h-12 w-12 items-center justify-center rounded-full ${card.circleBg}`}>
                    <Icon className="h-6 w-6" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-400">{card.title}</p>
                    <div className="mt-1 flex items-baseline space-x-2">
                      {isLoadingPatients && patients.length === 0 ? (
                        <div className="h-7 w-12 rounded-lg bg-slate-200 dark:bg-slate-700 animate-pulse my-0.5" />
                      ) : (
                        <span className="text-2xl font-extrabold text-slate-900 dark:text-white">{card.value}</span>
                      )}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${card.badgeBg}`}>
                        {card.badge}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
              <p className="mt-3 text-[11px] text-slate-400 font-medium">{card.sub}</p>
            </div>
          );
        })}
      </div>

      {/* 3. Thanh tìm kiếm & Bộ lọc dạng Pill */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white dark:bg-[#131C31] dark:border-slate-800/80 p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          {pillFilters.map((b) => {
            const active = statusFilter === b.key;
            return (
              <button
                key={b.key}
                onClick={() => setStatusFilter(b.key)}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-bold transition-all ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/20'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white'
                }`}
              >
                {b.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-96">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Tìm theo tên bệnh nhân (vd: Nguyễn Văn A, van a), SĐT, hộ gia đình..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-9 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-hidden dark:border-slate-700/60 dark:bg-[#0F172A] dark:text-slate-100 dark:placeholder-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#0F172A]"
          />
          {searchQuery && (
            <button
              onClick={() => handleSearchChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-md"
              title="Xóa tìm kiếm"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 4. Danh sách thẻ bệnh nhân trực quan */}
      {isLoadingPatients && patients.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-slate-200/80 bg-white dark:bg-[#131C31] dark:border-slate-800/80 p-5 shadow-xs animate-pulse space-y-4"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div className="h-12 w-12 rounded-full bg-slate-200 dark:bg-slate-700 shrink-0" />
                  <div className="space-y-2">
                    <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-700" />
                    <div className="h-3 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                  </div>
                </div>
                <div className="h-6 w-16 rounded-full bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="space-y-2 pt-2">
                <div className="h-3 w-full rounded bg-slate-100 dark:bg-slate-800" />
                <div className="h-3 w-4/5 rounded bg-slate-100 dark:bg-slate-800" />
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
                <div className="h-4 w-24 rounded bg-slate-200 dark:bg-slate-700" />
                <div className="h-4 w-16 rounded bg-slate-200 dark:bg-slate-700" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredPatients.length === 0 ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white dark:bg-[#131C31] dark:border-slate-800/80 p-12 text-center shadow-xs">
          <Users className="mx-auto h-10 w-10 text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Không tìm thấy bệnh nhân phù hợp</p>
          <p className="mt-1 text-xs text-slate-400">
            Thử thay đổi từ khóa tìm kiếm hoặc chuyển sang bộ lọc "Tất cả".
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredPatients.map((patient, idx) => {
            const isDanger = Boolean(patient.is_online) && patient.health_status === 'DANGER';
            const isWarning = Boolean(patient.is_online) && (patient.health_status === 'WARNING' || isDanger);
            const mrCode = `MR-${String(idx + 1).padStart(3, '0')}`;

            return (
              <PatientCard
                key={patient.id}
                patient={patient}
                mrCode={mrCode}
                isDanger={isDanger}
                isWarning={isWarning}
                onSelect={handleSelectPatient}
                onContactFamily={(p) => setContactModalPatient(p)}
              />
            );
          })}
        </div>
      )}

      {/* 5. Drawer Chi tiết Hồ sơ Bệnh án (Clinical-Grade Electronic Health Record - EHR) */}
      {selectedPatientId && patientDetail && (
        <PatientDetailDrawer
          patientDetail={patientDetail}
          selectedPatientCard={selectedPatientCard}
          selectedMrCode={selectedMrCode}
          prescriptions={prescriptions}
          patientAppointments={patientAppointments}
          analytics={analytics}
          isLoadingDetail={isLoadingDetail}
          isLoadingAnalytics={isLoadingAnalytics}
          isLoadingPrescriptions={isLoadingPrescriptions}
          isLoadingAppointments={isLoadingAppointments}
          vitalFilter={vitalFilter}
          onVitalFilterChange={handleVitalFilterChange}
          onTabChange={handleDrawerTabChange}
          onClose={handleCloseDrawer}
          onOpenRecordModal={() => setShowRecordModal(true)}
          onOpenPrescriptionModal={() => setShowPrescriptionModal(true)}
          onOpenAppointmentModal={() => setShowAppointmentModal(true)}
          onThresholdsSaved={handleRefreshDetail}
          onRefresh={handleRefreshDetail}
        />
      )}

      {showPrescriptionModal && selectedPatientId && patientDetail && (
        <PrescriptionModal
          patientId={selectedPatientId}
          patientName={patientDetail.name || 'Bệnh nhân'}
          prescriptions={prescriptions}
          onClose={() => setShowPrescriptionModal(false)}
          onRefresh={handleRefreshDetail}
        />
      )}

      {showRecordModal && patientDetail && (
        <MedicalRecordModal
          patient={patientDetail}
          onClose={() => setShowRecordModal(false)}
          onRefresh={handleRefreshDetail}
        />
      )}

      {showAppointmentModal && (
        <NewAppointmentModal
          patients={patients}
          initialPatientId={selectedPatientId || undefined}
          onClose={() => setShowAppointmentModal(false)}
          onSuccess={handleRefreshDetail}
        />
      )}

      {/* 6. Modal Liên hệ Khẩn cấp Gia đình */}
      {contactModalPatient && (
        <FamilyContactModal
          patient={contactModalPatient}
          onClose={() => setContactModalPatient(null)}
        />
      )}
    </div>
  );
};
export default PatientsPage;
