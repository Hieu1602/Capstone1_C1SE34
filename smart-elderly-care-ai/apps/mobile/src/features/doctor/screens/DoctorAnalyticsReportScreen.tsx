/**
 * TỔNG QUAN FILE:
 * Màn hình báo cáo và phân tích biểu đồ sinh hiệu chuỗi thời gian dành cho Bác sĩ:
 * chọn bệnh nhân, lọc theo khoảng ngày/chỉ số và xem chi tiết từng ngày kèm tóm tắt AI.
 */
// DoctorAnalyticsReportScreen.tsx
// Phân tích đồ thị y khoa chuỗi thời gian, đánh giá sức khỏe AI dành cho Bác sĩ
// Hỗ trợ chọn bệnh nhân từ danh sách toàn bộ người cao tuổi phụ trách

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { View, ScrollView, TouchableOpacity, ActivityIndicator, StatusBar } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRoute, useFocusEffect, useNavigation } from '@react-navigation/native';

import { useTheme } from '../../../store/useThemeStore';
import { doctorApi } from '../../../services/api';
import { LocalizedText } from '../../../i18n/LocalizedComponents';

import {
  PatientOption,
  AnalyticsData,
  TrendItem,
  PatientSelectionView,
  AnalyticsOverviewCards,
  AnalyticsTrendChart,
  AnalyticsVitalsTable,
  DayVitalsDetailModal,
  DayFilterSelectorModal,
} from '../components';
import { removeVietnameseTones } from '../utils/text';
import { mapDoctorPatientItem } from './DoctorAnalyticsHelpers';
import { DoctorAnalyticsDetailHeader } from './DoctorAnalyticsDetailHeader';
import { styles } from './DoctorAnalyticsReportScreen.styles';

export type { PatientOption };

// Màn hình báo cáo và phân tích dữ liệu sinh hiệu chi tiết của bệnh nhân
export default function DoctorAnalyticsReportScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { isDarkMode, colors } = useTheme();

  const [patients, setPatients] = useState<PatientOption[]>([]);
  const paramId = route.params?.patientId;
  const paramPatient = route.params?.patient;
  const [hasSwitchedPatient, setHasSwitchedPatient] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState<PatientOption | null>(() => {
    if (paramPatient && paramPatient.id) return paramPatient;
    if (paramId) {
      return {
        id: String(paramId),
        name: 'Đang tải...',
        age: 0,
        gender: '',
        condition: '',
        deviceId: '',
        healthStatus: 'NORMAL',
      };
    }
    return null;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'WARNING' | 'NORMAL'>('ALL');

  const [days, setDays] = useState<number>(7);
  const [chartMode, setChartMode] = useState<'HR' | 'SPO2' | 'BP' | 'TEMP' | 'STEPS'>('HR');
  const [selectedMetricFilter, setSelectedMetricFilter] = useState<'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP'>('ALL');
  const [selectedFilteredDate, setSelectedFilteredDate] = useState<string | null>(null);
  const [isDayFilterModalVisible, setIsDayFilterModalVisible] = useState(false);

  const [selectedDayDetail, setSelectedDayDetail] = useState<TrendItem | null>(null);
  const [isDayModalVisible, setIsDayModalVisible] = useState(false);

  const [loading, setLoading] = useState(false);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);

  // 1. Tải danh sách bệnh nhân
  const loadPatients = useCallback(async () => {
    // Tải danh sách bệnh nhân do bác sĩ phụ trách và bỏ qua lỗi mạng im lặng để giữ ổn định màn hình.
    try {
      const res = await doctorApi.getPatients();
      if (res.data && Array.isArray(res.data)) {
        setPatients(res.data.map((item: any) => mapDoctorPatientItem(item)));
      }
    } catch {}
  }, []);

  // Kích hoạt tải danh sách bệnh nhân lần đầu khi màn hình báo cáo phân tích sức khỏe được khởi tạo.
  useEffect(() => {
    loadPatients();
  }, [loadPatients]);

  useFocusEffect(
    useCallback(() => {
      loadPatients();
    }, [loadPatients])
  );

  // 2. Tự động chọn bệnh nhân nếu có param truyền vào
  useEffect(() => {
    if (hasSwitchedPatient) return;
    if (route.params?.patient && route.params.patient.id) {
      setSelectedPatient(route.params.patient);
    }
    const pId = route.params?.patientId;
    if (pId) {
      const found = patients.find((p) => String(p.id) === String(pId));
      if (found) {
        setSelectedPatient(found);
      } else {
        doctorApi
          .getPatientDetail(String(pId))
          .then((res) => {
            if (res.data) setSelectedPatient(mapDoctorPatientItem(res.data, String(pId)));
          })
          .catch(() => {});
      }
    }
  }, [route.params?.patientId, route.params?.patient, patients, hasSwitchedPatient]);

  // 3. Tải phân tích khi chọn bệnh nhân
  const fetchAnalytics = useCallback(async () => {
    if (!selectedPatient) return;
    // Gọi API lấy báo cáo phân tích sức khỏe bệnh nhân, xóa dữ liệu cũ về null nếu lỗi mạng và tắt trạng thái loading.
    try {
      setLoading(true);
      const res = await doctorApi.getAnalytics(selectedPatient.id, days);
      if (res.data) setAnalytics(res.data);
    } catch {
      setAnalytics(null);
    } finally {
      setLoading(false);
    }
  }, [selectedPatient, days]);

  // Tự động tải lại dữ liệu phân tích sức khỏe mỗi khi bác sĩ chọn bệnh nhân mới hoặc hàm tải thay đổi.
  useEffect(() => {
    if (selectedPatient) fetchAnalytics();
  }, [selectedPatient, fetchAnalytics]);

  // Lọc bệnh nhân
  const filteredPatients = useMemo(() => {
    const qNorm = removeVietnameseTones(searchQuery.trim());
    return patients.filter((p) => {
      const matchesSearch =
        qNorm === '' ||
        removeVietnameseTones(p.name).includes(qNorm) ||
        removeVietnameseTones(p.condition).includes(qNorm) ||
        removeVietnameseTones(p.houseName || '').includes(qNorm);

      if (!matchesSearch) return false;
      if (filterStatus === 'WARNING') return p.healthStatus === 'WARNING' || p.healthStatus === 'DANGER';
      if (filterStatus === 'NORMAL') return p.healthStatus === 'NORMAL';
      return true;
    });
  }, [patients, searchQuery, filterStatus]);

  const warningCount = patients.filter((p) => p.healthStatus === 'WARNING' || p.healthStatus === 'DANGER').length;
  const normalCount = patients.filter((p) => p.healthStatus === 'NORMAL').length;

  const trends = analytics?.daily_trends || [];

  // Lấy dữ liệu của ngày đang được lọc (nếu có)
  const filteredDayItem = useMemo(() => {
    // Trả về null khi chưa chọn ngày cụ thể để tránh dò tìm nhầm dữ liệu xu hướng sinh hiệu trong mảng trends.
    if (!selectedFilteredDate) return null;
    return trends.find((t) => t.date === selectedFilteredDate) || null;
  }, [trends, selectedFilteredDate]);

  // Handler khi nhấn xem chi tiết 1 ngày bất kỳ
  const handlePressDay = (dayItem: TrendItem) => {
    setSelectedDayDetail(dayItem);
    setIsDayModalVisible(true);
  };

  // Cập nhật bộ lọc chỉ số sinh hiệu và chuyển chế độ biểu đồ khi chọn riêng lẻ HR, SPO2, BP hoặc TEMP.
  const handleSelectMetricFilter = (m: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP') => {
    setSelectedMetricFilter(m);
    if (m !== 'ALL') setChartMode(m as any);
  };

  // =========================================================================
  // GIAO DIỆN 1: DANH SÁCH CHỌN BỆNH NHÂN
  // =========================================================================
  if (!selectedPatient) {
    if (paramId && !hasSwitchedPatient) {
      return (
        <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
          <ActivityIndicator size="large" color="#2563EB" />
        </View>
      );
    }
    return (
      <PatientSelectionView
        insets={insets}
        isDarkMode={isDarkMode}
        colors={colors}
        patients={patients}
        filteredPatients={filteredPatients}
        searchQuery={searchQuery}
        filterStatus={filterStatus}
        warningCount={warningCount}
        normalCount={normalCount}
        onSearchChange={setSearchQuery}
        onFilterChange={setFilterStatus}
        onSelectPatient={(p) => {
          setHasSwitchedPatient(false);
          setSelectedPatient(p);
        }}
        onReload={loadPatients}
        onBack={() => navigation.goBack()}
      />
    );
  }

  // =========================================================================
  // GIAO DIỆN 2: CHI TIẾT BÁO CÁO BỆNH NHÂN ĐƯỢC CHỌN
  // =========================================================================
  return (
    <View style={[styles.container, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      <DoctorAnalyticsDetailHeader
        topInset={insets.top}
        isDarkMode={isDarkMode}
        colors={colors}
        selectedPatient={selectedPatient}
        days={days}
        selectedFilteredDate={selectedFilteredDate}
        selectedMetricFilter={selectedMetricFilter}
        onBack={() => navigation.goBack()}
        onSwitchPatient={() => {
          setHasSwitchedPatient(true);
          setSelectedPatient(null);
        }}
        onReload={fetchAnalytics}
        onSelectDays={(d) => {
          setSelectedFilteredDate(null);
          setDays(d);
        }}
        onOpenDayFilterModal={() => setIsDayFilterModalVisible(true)}
        onClearFilteredDate={() => setSelectedFilteredDate(null)}
        onSelectMetricFilter={handleSelectMetricFilter}
      />

      <ScrollView contentContainerStyle={styles.detailScrollContent} showsVerticalScrollIndicator={false}>
        {loading && <ActivityIndicator size="small" color="#2563EB" style={{ marginVertical: 10 }} />}

        {/* Banner thông báo khi đang lọc theo ngày cụ thể */}
        {selectedFilteredDate && (
          <View style={[styles.activeFilterBanner, { backgroundColor: isDarkMode ? '#1E3A8A44' : '#EFF6FF', borderColor: '#BFDBFE' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
              <Ionicons name="funnel" size={15} color="#2563EB" />
              <LocalizedText style={[styles.activeFilterBannerText, { color: isDarkMode ? '#93C5FD' : '#1E40AF' }]}>
                Đang lọc dữ liệu ngày: <LocalizedText style={{ fontWeight: '800' }}>{selectedFilteredDate}</LocalizedText>
              </LocalizedText>
            </View>
            <TouchableOpacity
              style={styles.activeFilterActionBtn}
              onPress={() => {
                const found = trends.find((t) => t.date === selectedFilteredDate);
                if (found) handlePressDay(found);
              }}
            >
              <Ionicons name="analytics" size={13} color="#2563EB" style={{ marginRight: 3 }} />
              <LocalizedText style={styles.activeFilterActionBtnText}>Xem 24h</LocalizedText>
            </TouchableOpacity>
            <TouchableOpacity style={styles.activeFilterClearBtn} onPress={() => setSelectedFilteredDate(null)}>
              <LocalizedText style={styles.activeFilterClearBtnText}>Bỏ lọc</LocalizedText>
              <Ionicons name="close" size={13} color="#64748B" />
            </TouchableOpacity>
          </View>
        )}

        {/* Thẻ đánh giá lâm sàng & các chỉ số thống kê */}
        <AnalyticsOverviewCards
          selectedPatient={selectedPatient}
          analytics={analytics}
          filteredDayItem={filteredDayItem}
          selectedMetricFilter={selectedMetricFilter}
          onSelectMetricFilter={handleSelectMetricFilter}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* Biểu đồ diễn tiến */}
        <AnalyticsTrendChart
          selectedPatient={selectedPatient}
          trends={trends}
          chartMode={chartMode}
          selectedFilteredDate={selectedFilteredDate}
          onChartModeChange={(m) => {
            setChartMode(m);
            if (m !== 'STEPS') setSelectedMetricFilter(m);
          }}
          onPressDay={handlePressDay}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* Bảng nhật ký sinh hiệu */}
        <AnalyticsVitalsTable
          trends={trends}
          filterMetric={selectedMetricFilter}
          selectedFilteredDate={selectedFilteredDate}
          onPressDay={handlePressDay}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* Modal chi tiết sinh hiệu 24h của ngày bất kỳ */}
        <DayVitalsDetailModal
          visible={isDayModalVisible}
          onClose={() => setIsDayModalVisible(false)}
          dayItem={selectedDayDetail}
          selectedPatient={selectedPatient}
          onSelectFilterDate={(dateStr) => setSelectedFilteredDate(dateStr)}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* Modal bộ lọc ngày */}
        <DayFilterSelectorModal
          visible={isDayFilterModalVisible}
          onClose={() => setIsDayFilterModalVisible(false)}
          trends={trends}
          selectedFilteredDate={selectedFilteredDate}
          onSelectDate={(d) => setSelectedFilteredDate(d)}
          onViewDetail={handlePressDay}
          isDarkMode={isDarkMode}
          colors={colors}
        />
      </ScrollView>
    </View>
  );
}
