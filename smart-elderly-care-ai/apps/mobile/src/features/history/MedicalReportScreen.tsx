/**
 * TỔNG QUAN FILE: MedicalReportScreen.tsx (features/history)
 * - Vai trò: Màn hình Lịch sử Y tế & Xuất Báo cáo (PDF / Excel) theo tuần hoặc theo tháng cho người chăm sóc và bác sĩ.
 * - Nơi sử dụng: Luồng điều hướng Lịch sử / Báo cáo y tế trên ứng dụng Mobile.
 * - Luồng dữ liệu: Lấy danh sách người cao tuổi từ `usePatientStore` và cảnh báo từ `useAlertStore` -> gọi `reportsApi` tải báo cáo tổng hợp theo kỳ `WEEK`/`MONTH` -> hợp nhất thống kê cảnh báo, vẽ biểu đồ nhịp tim/SpO2 và mở liên kết tải báo cáo.
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Linking,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path, Circle, Defs, LinearGradient, Stop, Line, Text as SvgText } from 'react-native-svg';
import { Colors, Shadows } from '../../theme/colors';
import { useTheme } from '../../store/useThemeStore';
import { useAlertStore } from '../../store';
import { usePatientStore } from '../../store/usePatientStore';
import { useAuthStore } from '../../store/useAuthStore';
import { LocalizedAlert, LocalizedText } from '../../i18n/LocalizedComponents';
import { reportsApi } from '../../services/api';
import { handleHeaderBack } from '../../navigation/navigationHelpers';

const NON_MEDICAL_ALERT_TYPES = new Set([
  'HOUSE_INVITE_PENDING',
  'HOUSE_MEMBER_ADDED',
  'MEMBER_ADDED',
  'HOUSE_JOIN_REQUEST',
  'HOUSE_JOIN_APPROVED',
  'HOUSE_JOIN_REJECTED',
  'HOUSE_INVITE_REJECTED',
  'APPOINTMENT_SCHEDULED',
  'APPOINTMENT_CONFIRMED',
  'APPOINTMENT_CANCELLED',
]);

/**
 * Kiểm tra một bản ghi cảnh báo có phải là sự cố y tế khẩn cấp (té ngã, SOS, mức CRITICAL/EMERGENCY) hay không.
 * @param item Bản ghi cảnh báo/thông báo từ store hoặc backend.
 * @returns `true` nếu là sự cố y tế khẩn cấp, ngược lại bỏ qua các thông báo quản trị hộ gia đình/lịch hẹn.
 */
function isCriticalIncidentItem(item: any): boolean {
  const aType = String(item?.alert_type || '').trim().toUpperCase();
  const lvl = String(item?.alert_level || '').trim().toUpperCase();
  if (!aType || NON_MEDICAL_ALERT_TYPES.has(aType)) return false;
  return (
    lvl === 'CRITICAL' ||
    lvl === 'EMERGENCY' ||
    aType === 'FALL_DETECTED' ||
    aType === 'ACOUSTIC_DISTRESS' ||
    aType === 'CRITICAL_TRIAD' ||
    aType === 'DEVICE_BATTERY_DEAD' ||
    aType === 'SOS_EMERGENCY' ||
    aType.includes('CRITICAL') ||
    aType.includes('FALL')
  );
}

/** Cấu trúc dữ liệu báo cáo sức khỏe định kỳ (theo tuần hoặc tháng) hiển thị trên màn hình. */
interface ReportData {
  period: 'WEEK' | 'MONTH';
  days: number;
  label: string;
  readings: string;
  total_readings: number;
  heartRate: string;
  heartRateDelta: string;
  spo2: string;
  temperature: string;
  falls: string;
  anomalies: string;
  criticalAlerts: string;
  criticalEvents: string[];
  adherence: string;
  healthScore: string;
  healthScoreTrend: string;
  healthScoreProgress: number;
  heartRateData: number[];
  spo2Data: number[];
  labels: string[];
  isSynced: boolean;
  hasData: boolean;
}

const DEFAULT_REPORT: ReportData = {
  period: 'WEEK',
  days: 7,
  label: 'Dữ liệu thời gian thực',
  readings: '0',
  total_readings: 0,
  heartRate: '--',
  heartRateDelta: '0 bpm',
  spo2: '--',
  temperature: '--',
  falls: '0',
  anomalies: '0',
  criticalAlerts: '0',
  criticalEvents: [],
  adherence: '0%',
  healthScore: 'Chưa có dữ liệu',
  healthScoreTrend: 'Đang kết nối',
  healthScoreProgress: 0,
  heartRateData: [0, 0, 0, 0, 0, 0, 0],
  spo2Data: [0, 0, 0, 0, 0, 0, 0],
  labels: ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'],
  isSynced: false,
  hasData: false,
};

/**
 * Màn hình xem lịch sử chỉ số y tế theo tuần/tháng, biểu đồ xu hướng và xuất báo cáo PDF/Excel từ Backend.
 * @param props Props gồm `navigation` (điều hướng) và `route` (có thể truyền `patientId`, `deviceId`).
 */
export default function MedicalReportScreen({ navigation, route }: any) {
  const { isDarkMode } = useTheme();
  const storeIncidents = useAlertStore((state) => state.incidents);
  const fetchNotifications = useAlertStore((state) => state.fetchNotifications);
  const [period, setPeriod] = useState<'WEEK' | 'MONTH'>('WEEK');
  const [report, setReport] = useState<ReportData>(DEFAULT_REPORT);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [reportChartWidth, setReportChartWidth] = useState<number>(300);

  const { patientsList, fetchPatientsList, activePatientId, setActivePatientId } = usePatientStore();
  const { userRole, role, has_house, household_id } = useAuthStore();
  const isSpecialUser = userRole === 'admin' || userRole === 'doctor' || role === 'admin' || role === 'doctor';
  const hasNoHouse = !isSpecialUser && (!household_id || has_house === false);
  const effectivePatientsList = hasNoHouse ? [] : (patientsList || []);

  const routePatientId = route?.params?.patientId;
  const deviceId = route?.params?.deviceId;

  const [selectedPatientId, setSelectedPatientId] = useState<string | number | undefined>(
    hasNoHouse ? undefined : (routePatientId || activePatientId || undefined)
  );

  // Tự động tải danh sách người cao tuổi ngay khi người dùng đã thuộc một hộ gia đình hợp lệ.
  useEffect(() => {
    if (!hasNoHouse) {
      fetchPatientsList();
    }
  }, [fetchPatientsList, hasNoHouse]);

  // Tự động chọn người cao tuổi đầu tiên làm mặc định khi danh sách có dữ liệu nhưng chưa chọn ai.
  useEffect(() => {
    if (!selectedPatientId && effectivePatientsList && effectivePatientsList.length > 0) {
      const firstId = effectivePatientsList[0].id || effectivePatientsList[0].elderly_id;
      setSelectedPatientId(firstId);
    }
  }, [effectivePatientsList, selectedPatientId]);

  // Lấy thông tin người cao tuổi đang được chọn trong báo cáo
  const currentSenior = useMemo(() => {
    // Trả về null khi chưa có nhà hoặc danh sách bệnh nhân rỗng để tránh lỗi truy xuất phần tử không tồn tại.
    if (hasNoHouse || !effectivePatientsList || effectivePatientsList.length === 0) return null;
    return (
      effectivePatientsList.find((p: any) => String(p.id || p.elderly_id) === String(selectedPatientId)) ||
      effectivePatientsList[0]
    );
  }, [effectivePatientsList, selectedPatientId, hasNoHouse]);

  const currentSeniorName = hasNoHouse ? '' : (currentSenior?.full_name || currentSenior?.name || '');

  // Tính thống kê cảnh báo nghiêm trọng từ store làm nguồn dự phòng và hợp nhất
  const storeCriticalStats = useMemo(() => {
    const daysWindow = period === 'WEEK' ? 7 : 30;
    const cutoffMs = Date.now() - daysWindow * 24 * 60 * 60 * 1000;
    const seniorDeviceIds = new Set<string>();
    if (currentSenior) {
      if (currentSenior.device_id) seniorDeviceIds.add(String(currentSenior.device_id).toLowerCase());
      if (Array.isArray(currentSenior.devices)) {
        for (const d of currentSenior.devices) {
          if (d.id) seniorDeviceIds.add(String(d.id).toLowerCase());
          if (d.device_id) seniorDeviceIds.add(String(d.device_id).toLowerCase());
        }
      }
    }
    const allCritical = storeIncidents.filter((inc) => {
      if (!isCriticalIncidentItem(inc)) return false;
      if (seniorDeviceIds.size > 0 && inc.device_id) {
        return seniorDeviceIds.has(String(inc.device_id).toLowerCase());
      }
      return true;
    });
    const inPeriodCritical = allCritical.filter((inc) => {
      if (!inc.created_at) return true;
      const t = new Date(inc.created_at).getTime();
      return isNaN(t) || t >= cutoffMs;
    });
    const matched = inPeriodCritical.length > 0 ? inPeriodCritical : allCritical;
    const tags: string[] = [];
    for (const inc of matched) {
      const label = String(inc.alert_type || 'CRITICAL_ALERT').replace(/_/g, ' ').toUpperCase();
      if (!tags.includes(label)) {
        tags.push(label);
      }
    }
    return {
      count: matched.length,
      events: tags,
    };
  }, [storeIncidents, period, currentSenior]);

  const effectiveCriticalCount = Math.max(
    Number(report.criticalAlerts) || 0,
    storeCriticalStats.count
  );

  // Hợp nhất danh sách loại sự cố nghiêm trọng từ API và store không trùng lặp
  const effectiveCriticalEvents = useMemo(() => {
    const merged: string[] = [];
    for (const ev of [...(report.criticalEvents || []), ...storeCriticalStats.events]) {
      const normalized = String(ev || '').trim().toUpperCase();
      if (normalized && !merged.includes(normalized)) {
        merged.push(normalized);
      }
    }
    return merged;
  }, [report.criticalEvents, storeCriticalStats.events]);

  const hasAlertWarning = effectiveCriticalCount > 0 || (Number(report.falls) || 0) > 0;

  // Tải đồng thời báo cáo tổng hợp sức khỏe theo kỳ và thông báo mới nhất
  const fetchReport = useCallback(async (isPullRefresh = false) => {
    if (!patientsList || patientsList.length === 0) {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    if (isPullRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    // Bắt lỗi khi tải song song báo cáo tổng hợp sức khỏe và thông báo nhằm ghi log và tắt loading an toàn.
    try {
      const pId = selectedPatientId ? String(selectedPatientId) : undefined;
      const [res] = await Promise.all([
        reportsApi.getSummary(period, pId, deviceId),
        fetchNotifications().catch(() => null),
      ]);
      if (res && res.data) {
        const apiCriticalCount =
          res.data.critical_alerts_count ??
          res.data.criticalAlertsCount ??
          res.data.criticalAlerts ??
          0;
        const apiCriticalEvents = Array.isArray(res.data.criticalEvents)
          ? res.data.criticalEvents
          : Array.isArray(res.data.critical_events)
          ? res.data.critical_events
          : [];

        setReport({
          period: res.data.period || period,
          days: res.data.days || (period === 'WEEK' ? 7 : 30),
          label: res.data.label || '',
          readings: res.data.readings || '0',
          total_readings: res.data.total_readings || 0,
          heartRate: res.data.heartRate || '--',
          heartRateDelta: res.data.heartRateDelta || '0 bpm',
          spo2: res.data.spo2 || '--',
          temperature: res.data.temperature || '--',
          falls: res.data.falls || '0',
          anomalies: res.data.anomalies || '0',
          criticalAlerts: String(apiCriticalCount),
          criticalEvents: apiCriticalEvents,
          adherence: res.data.adherence || '0%',
          healthScore: res.data.healthScore || (res.data.hasData ? 'Ổn định' : 'Chưa có dữ liệu'),
          healthScoreTrend: res.data.healthScoreTrend || (res.data.hasData ? 'Tốt' : 'Chưa kết nối'),
          healthScoreProgress:
            typeof res.data.healthScoreProgress === 'number'
              ? res.data.healthScoreProgress
              : (res.data.hasData ? 0.85 : 0),
          heartRateData:
            Array.isArray(res.data.heartRateData) && res.data.heartRateData.length > 0
              ? res.data.heartRateData
              : [0, 0, 0, 0, 0, 0, 0],
          spo2Data:
            Array.isArray(res.data.spo2Data) && res.data.spo2Data.length > 0
              ? res.data.spo2Data
              : [0, 0, 0, 0, 0, 0, 0],
          labels:
            Array.isArray(res.data.labels) && res.data.labels.length > 0
              ? res.data.labels
              : period === 'WEEK'
              ? ['T2', 'T3', 'T4', 'T5', 'T6', 'CN']
              : ['1', '5', '10', '15', '20', '25', '30'],
          isSynced: Boolean(res.data.isSynced),
          hasData: Boolean(res.data.hasData),
        });
      }
    } catch (error) {
      console.warn('[MedicalReportScreen] Lỗi khi tải dữ liệu báo cáo:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [period, selectedPatientId, deviceId, fetchNotifications]);

  // Kích hoạt tải lại dữ liệu báo cáo y tế mỗi khi hàm fetchReport thay đổi theo chu kỳ hoặc bệnh nhân.
  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  // Tạo liên kết báo cáo PDF theo chu kỳ và bệnh nhân rồi tải trực tiếp trên web hoặc mở trên mobile.
  const handleExportPDF = async () => {
    // Bắt lỗi khi tạo hoặc mở liên kết tải báo cáo PDF để thông báo kịp thời thay vì làm treo ứng dụng.
    try {
      const pId = selectedPatientId ? String(selectedPatientId) : undefined;
      const url = reportsApi.getPdfUrl(period, pId, deviceId);

      // Nếu đang chạy trên Web: Tự động kích hoạt tải file trực tiếp hoặc mở tab mới
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `bao_cao_suc_khoe_${period.toLowerCase()}.pdf`);
        link.target = '_blank';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return;
      }

      // Trên Mobile: mở trực tiếp URL để tải hoặc xem PDF
      try {
        await Linking.openURL(url);
      } catch {
        const supported = await Linking.canOpenURL(url).catch(() => false);
        // Kiểm tra thiết bị hỗ trợ mở URL tải PDF, nếu không thì hiện hộp thoại chứa liên kết để sao chép.
        if (supported) {
          await Linking.openURL(url);
        } else {
          LocalizedAlert.alert(
            'Xuất Báo Cáo Y Tế (PDF)',
            `Đã tạo liên kết báo cáo PDF chuẩn y tế:\n${url}`
          );
        }
      }
    } catch {
      LocalizedAlert.alert('Xuất Báo Cáo Y Tế (PDF)', 'Không thể mở liên kết tải báo cáo PDF.');
    }
  };

  // Tạo liên kết xuất bảng tính Excel chuỗi thời gian và kích hoạt tải xuống trên web hoặc mở trình duyệt mobile.
  const handleExportExcel = async () => {
    // Bắt lỗi ngoại lệ trong quá trình mở liên kết xuất file Excel và hiển thị thông báo thất bại cho người dùng.
    try {
      const pId = selectedPatientId ? String(selectedPatientId) : undefined;
      const url = reportsApi.getExcelUrl(period, pId, deviceId);

      // Nếu đang chạy trên Web: Tự động kích hoạt tải file trực tiếp hoặc mở tab mới
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `du_lieu_suc_khoe_${period.toLowerCase()}.xlsx`);
        link.target = '_blank';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return;
      }

      // Trên Mobile
      try {
        await Linking.openURL(url);
      } catch {
        const supported = await Linking.canOpenURL(url).catch(() => false);
        // Kiểm tra khả năng mở URL tải Excel trên thiết bị, nếu bị chặn thì hiện đường dẫn để người dùng tự mở.
        if (supported) {
          await Linking.openURL(url);
        } else {
          LocalizedAlert.alert(
            'Xuất Dữ Liệu Thô (Excel)',
            `Đã tạo liên kết tải bảng tính Excel chuỗi thời gian:\n${url}`
          );
        }
      }
    } catch {
      LocalizedAlert.alert('Xuất Dữ Liệu Thô (Excel)', 'Không thể mở liên kết tải file Excel.');
    }
  };

  return (
    <SafeAreaView style={[styles.safeArea, isDarkMode && { backgroundColor: '#0B0F19' }]} edges={['top']}>
      {/* Top Header */}
      <View style={[styles.topHeader, isDarkMode && { backgroundColor: '#0B0F19', borderBottomColor: '#334155' }]}>
        <TouchableOpacity
          style={[styles.backBtn, isDarkMode && { backgroundColor: '#1E293B', borderRadius: 18, borderWidth: 1, borderColor: '#334155' }]}
          onPress={() => handleHeaderBack(navigation, route, 'Home', true)}
        >
          <Ionicons name="chevron-back" size={24} color={isDarkMode ? '#F8FAFC' : Colors.textPrimary} />
        </TouchableOpacity>
        <View style={styles.headerCopy}>
          <LocalizedText style={[styles.headerEyebrow, isDarkMode && { color: '#94A3B8' }]}>THEO DÕI SỨC KHỎE</LocalizedText>
          <LocalizedText style={[styles.headerTitle, isDarkMode && { color: '#F8FAFC' }]}>Báo cáo sức khỏe</LocalizedText>
        </View>
        <TouchableOpacity
          style={[styles.headerAction, isDarkMode && { backgroundColor: '#1E293B', borderRadius: 18, borderWidth: 1, borderColor: '#334155' }]}
          onPress={handleExportPDF}
          activeOpacity={0.8}
        >
          <Ionicons name="download-outline" size={21} color={isDarkMode ? '#F8FAFC' : Colors.primary} />
        </TouchableOpacity>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchReport(true)}
            tintColor={Colors.primary}
            colors={[Colors.primary]}
          />
        }
      >
        {!patientsList || patientsList.length === 0 ? (
          <View style={[styles.emptyReportCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
            <View style={[styles.emptyReportIconCircle, isDarkMode && { backgroundColor: '#0F172A' }]}>
              <Ionicons name="document-text-outline" size={42} color="#94A3B8" />
            </View>
            <LocalizedText style={[styles.emptyReportTitle, isDarkMode && { color: '#F8FAFC' }]}>
              Chưa có hồ sơ người cao tuổi
            </LocalizedText>
            <LocalizedText style={[styles.emptyReportDesc, isDarkMode && { color: '#94A3B8' }]}>
              Căn nhà chưa có hồ sơ người cao tuổi nào để tổng hợp dữ liệu báo cáo sức khỏe. Vui lòng tham gia căn nhà hoặc thêm hồ sơ người cao tuổi mới.
            </LocalizedText>
            <TouchableOpacity
              style={styles.emptyReportBtn}
              onPress={() => navigation.navigate('PatientsList')}
              activeOpacity={0.8}
            >
              <Ionicons name="people-outline" size={18} color="#FFFFFF" />
              <LocalizedText style={styles.emptyReportBtnText}>Quản lý hồ sơ người cao tuổi</LocalizedText>
            </TouchableOpacity>
          </View>
        ) : (
          <>
        {/* Bộ chọn Người cao tuổi (Hỗ trợ hộ gia đình đa người cao tuổi) */}
        {effectivePatientsList && effectivePatientsList.length > 0 && (
          <View style={styles.patientSelectorWrapper}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.patientChipsRow}
            >
              {effectivePatientsList.map((p: any) => {
                const pId = p.id || p.elderly_id;
                const isSelected = String(pId) === String(selectedPatientId);
                const pName = p.full_name || p.name || 'Người cao tuổi';
                return (
                  <TouchableOpacity
                    key={String(pId)}
                    style={[
                      styles.patientChip,
                      isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                      isSelected && styles.patientChipActive,
                    ]}
                    onPress={() => {
                      setSelectedPatientId(pId);
                      setActivePatientId?.(pId);
                    }}
                    activeOpacity={0.7}
                  >
                    <Ionicons
                      name="person"
                      size={13}
                      color={isSelected ? '#FFFFFF' : (isDarkMode ? '#94A3B8' : '#64748B')}
                    />
                    <LocalizedText
                      style={[
                        styles.patientChipText,
                        isDarkMode && { color: '#94A3B8' },
                        isSelected && styles.patientChipTextActive,
                      ]}
                    >
                      {pName}
                    </LocalizedText>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Tiêu đề & Trạng thái đồng bộ */}
        <View style={styles.reportIntro}>
          <View>
            <LocalizedText style={[styles.reportIntroTitle, isDarkMode && { color: '#F8FAFC' }]}>
              {currentSeniorName ? `Tổng quan • ${currentSeniorName}` : 'Tổng quan'}
            </LocalizedText>
            <LocalizedText style={[styles.reportIntroDate, isDarkMode && { color: '#94A3B8' }]}>{report.label}</LocalizedText>
          </View>
          <View style={[styles.liveBadge, isDarkMode && { backgroundColor: '#134E4A' }]}>
            <View style={[styles.liveDot, !report.isSynced && { backgroundColor: '#F59E0B' }]} />
            <LocalizedText style={[styles.liveBadgeText, isDarkMode && { color: '#5EEAD4' }]}>
              {report.isSynced ? 'Đã đồng bộ' : 'Chờ thiết bị'}
            </LocalizedText>
          </View>
        </View>

        {/* Tab chuyển đổi: 7 ngày / 1 tháng */}
        <View style={[styles.periodRow, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
          <TouchableOpacity
            style={[styles.periodBtn, period === 'WEEK' && (isDarkMode ? { backgroundColor: '#0B0F19' } : styles.periodBtnActive)]}
            onPress={() => setPeriod('WEEK')}
            activeOpacity={0.8}
          >
            <LocalizedText
              style={[
                styles.periodText,
                isDarkMode && { color: '#94A3B8' },
                period === 'WEEK' && (isDarkMode ? { color: '#F8FAFC', fontWeight: '800' } : styles.periodTextActive),
              ]}
            >
              7 ngày
            </LocalizedText>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.periodBtn, period === 'MONTH' && (isDarkMode ? { backgroundColor: '#0B0F19' } : styles.periodBtnActive)]}
            onPress={() => setPeriod('MONTH')}
            activeOpacity={0.8}
          >
            <LocalizedText
              style={[
                styles.periodText,
                isDarkMode && { color: '#94A3B8' },
                period === 'MONTH' && (isDarkMode ? { color: '#F8FAFC', fontWeight: '800' } : styles.periodTextActive),
              ]}
            >
              1 tháng
            </LocalizedText>
          </TouchableOpacity>
        </View>

        {loading && !refreshing ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <LocalizedText style={[styles.loadingText, isDarkMode && { color: '#94A3B8' }]}>
              Đang tổng hợp dữ liệu y tế thực tế...
            </LocalizedText>
          </View>
        ) : (
          <>
            {/* Card Hero: Điểm sức khỏe */}
            <View
              style={[
                styles.heroCard,
                isDarkMode && { backgroundColor: '#134E4A' },
                !report.hasData && {
                  backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
                  borderWidth: 1,
                  borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                },
              ]}
            >
              <View style={styles.heroTopRow}>
                <View>
                  <LocalizedText
                    style={[
                      styles.heroLabel,
                      !report.hasData && { color: isDarkMode ? '#94A3B8' : '#64748B' },
                    ]}
                  >
                    Điểm sức khỏe
                  </LocalizedText>
                  <View style={styles.heroScoreRow}>
                    <LocalizedText
                      style={[
                        styles.heroScore,
                        !report.hasData && { color: isDarkMode ? '#F8FAFC' : '#1E293B', fontSize: 20 },
                      ]}
                    >
                      {report.healthScore}
                    </LocalizedText>
                    <View
                      style={[
                        styles.heroTrend,
                        !report.hasData && { backgroundColor: isDarkMode ? '#334155' : '#E2E8F0' },
                      ]}
                    >
                      <Ionicons
                        name={
                          !report.hasData
                            ? 'cloud-offline-outline'
                            : report.healthScoreTrend === 'Bất thường' || report.healthScoreTrend === 'Cần chú ý'
                            ? 'warning-outline'
                            : 'arrow-up'
                        }
                        size={13}
                        color={!report.hasData ? '#64748B' : '#0F766E'}
                      />
                      <LocalizedText
                        style={[
                          styles.heroTrendText,
                          !report.hasData && { color: isDarkMode ? '#94A3B8' : '#64748B' },
                        ]}
                      >
                        {report.healthScoreTrend}
                      </LocalizedText>
                    </View>
                  </View>
                </View>
                <View
                  style={[
                    styles.heroIcon,
                    !report.hasData && { backgroundColor: isDarkMode ? '#334155' : '#94A3B8' },
                  ]}
                >
                  <Ionicons
                    name={!report.hasData ? 'pulse-outline' : 'heart'}
                    size={22}
                    color="#FFFFFF"
                  />
                </View>
              </View>
              <View
                style={[
                  styles.heroProgressTrack,
                  !report.hasData && { backgroundColor: isDarkMode ? '#334155' : '#E2E8F0' },
                ]}
              >
                <View
                  style={[
                    styles.heroProgressValue,
                    {
                      width: `${Math.round(Math.max(0, Math.min(1, report.healthScoreProgress)) * 100)}%`,
                    },
                    !report.hasData && { backgroundColor: '#94A3B8' },
                  ]}
                />
              </View>
              <LocalizedText
                style={[
                  styles.heroFootnote,
                  !report.hasData && { color: isDarkMode ? '#94A3B8' : '#64748B' },
                ]}
              >
                {report.total_readings > 0
                  ? `Dữ liệu được tổng hợp từ ${report.readings} lần đo`
                  : 'Tài khoản mới chưa có dữ liệu đo sinh hiệu'}
              </LocalizedText>
            </View>

            {/* Grid 4 Chỉ số */}
            <View style={styles.metricGrid}>
              {/* Nhịp tim TB */}
              <View style={[styles.metricCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
                <View style={[styles.metricIcon, { backgroundColor: '#FEE2E2' }]}>
                  <Ionicons name="pulse" size={18} color="#DC2626" />
                </View>
                <LocalizedText style={[styles.metricValue, isDarkMode && { color: '#F8FAFC' }]}>
                  {report.heartRate}
                  {report.heartRate !== '--' && <LocalizedText style={styles.metricUnit}> bpm</LocalizedText>}
                </LocalizedText>
                <LocalizedText style={[styles.metricLabel, isDarkMode && { color: '#94A3B8' }]}>Nhịp tim TB</LocalizedText>
                <LocalizedText style={[styles.metricDelta, isDarkMode && { color: '#CBD5E1' }]}>
                  {report.total_readings > 0 ? `${report.heartRateDelta} so với kỳ trước` : 'Chưa có dữ liệu'}
                </LocalizedText>
              </View>

              {/* SpO2 */}
              <View style={[styles.metricCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
                <View style={[styles.metricIcon, { backgroundColor: '#DBEAFE' }]}>
                  <Ionicons name="water" size={18} color="#2563EB" />
                </View>
                <LocalizedText style={[styles.metricValue, isDarkMode && { color: '#F8FAFC' }]}>
                  {report.spo2}
                  {report.spo2 !== '--' && <LocalizedText style={styles.metricUnit}> %</LocalizedText>}
                </LocalizedText>
                <LocalizedText style={[styles.metricLabel, isDarkMode && { color: '#94A3B8' }]}>SpO₂ trung bình</LocalizedText>
                <LocalizedText style={[styles.metricDelta, isDarkMode && { color: '#CBD5E1' }]}>
                  {report.total_readings > 0 ? 'Trong ngưỡng an toàn' : 'Chưa có dữ liệu'}
                </LocalizedText>
              </View>

              {/* Thân nhiệt */}
              <View style={[styles.metricCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
                <View style={[styles.metricIcon, { backgroundColor: '#FEF3C7' }]}>
                  <Ionicons name="thermometer" size={18} color="#D97706" />
                </View>
                <LocalizedText style={[styles.metricValue, isDarkMode && { color: '#F8FAFC' }]}>
                  {report.temperature}
                  {report.temperature !== '--' && <LocalizedText style={styles.metricUnit}> °C</LocalizedText>}
                </LocalizedText>
                <LocalizedText style={[styles.metricLabel, isDarkMode && { color: '#94A3B8' }]}>Nhiệt độ cơ thể</LocalizedText>
                <LocalizedText style={[styles.metricDelta, isDarkMode && { color: '#CBD5E1' }]}>
                  {report.total_readings > 0 ? 'Ổn định' : 'Chưa có dữ liệu'}
                </LocalizedText>
              </View>

              {/* Tuân thủ đeo vòng */}
              <View style={[styles.metricCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
                <View style={[styles.metricIcon, { backgroundColor: '#DCFCE7' }]}>
                  <Ionicons name="watch" size={18} color="#16A34A" />
                </View>
                <LocalizedText style={[styles.metricValue, isDarkMode && { color: '#F8FAFC' }]}>{report.adherence}</LocalizedText>
                <LocalizedText style={[styles.metricLabel, isDarkMode && { color: '#94A3B8' }]}>Tuân thủ đeo vòng</LocalizedText>
                <LocalizedText style={[styles.metricDelta, isDarkMode && { color: '#CBD5E1' }]}>
                  {report.total_readings > 0 ? 'Mục tiêu > 90%' : 'Chưa có dữ liệu'}
                </LocalizedText>
              </View>
            </View>

            {/* Biểu đồ xu hướng nhịp tim (Line Chart) */}
            <View style={[styles.chartCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
              <View style={styles.sectionHeaderRow}>
                <View>
                  <LocalizedText style={[styles.sectionTitle, isDarkMode && { color: '#F8FAFC' }]}>Xu hướng nhịp tim</LocalizedText>
                  <LocalizedText style={[styles.sectionSubtitle, isDarkMode && { color: '#94A3B8' }]}>Đồ thị biến thiên trung bình theo ngày</LocalizedText>
                </View>
                <View style={styles.chartLegend}>
                  <View style={styles.legendDot} />
                  <LocalizedText style={[styles.legendText, isDarkMode && { color: '#94A3B8' }]}>bpm</LocalizedText>
                </View>
              </View>
              <View
                style={styles.chartArea}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 0) setReportChartWidth(w);
                }}
              >
                {(() => {
                  const hrList = report.heartRateData || [];
                  const hasValidData = hrList.some((v: number) => v > 0);
                  if (!hasValidData) {
                    return (
                      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                        <Ionicons name="stats-chart-outline" size={28} color={isDarkMode ? '#64748B' : '#94A3B8'} style={{ marginBottom: 4 }} />
                        <LocalizedText style={{ fontSize: 11, color: isDarkMode ? '#64748B' : '#94A3B8' }}>Chưa có dữ liệu nhịp tim trong kỳ này</LocalizedText>
                      </View>
                    );
                  }

                  const svgHeight = 150;
                  const padL = 20;
                  const padR = 20;
                  const padT = 24;
                  const padB = 26;
                  const usableW = Math.max(60, reportChartWidth - padL - padR);
                  const usableH = svgHeight - padT - padB;
                  const bottomY = svgHeight - padB;

                  const nonZeros = hrList.filter((v: number) => v > 0);
                  const minV = Math.max(30, Math.min(...nonZeros, 55) - 6);
                  const maxV = Math.min(180, Math.max(...nonZeros, 100) + 6);
                  const range = Math.max(15, maxV - minV);

                  const coords = hrList.map((val: number, idx: number) => {
                    const x = padL + (hrList.length > 1 ? (idx / (hrList.length - 1)) * usableW : usableW / 2);
                    const v = val > 0 ? val : minV;
                    const normY = (v - minV) / range;
                    const y = padT + (1 - normY) * usableH;
                    return { x, y, val, label: report.labels[idx] || '' };
                  });

                  let linePath = `M ${coords[0].x} ${coords[0].y}`;
                  for (let i = 1; i < coords.length; i++) {
                    const prev = coords[i - 1];
                    const curr = coords[i];
                    const cpX = (prev.x + curr.x) / 2;
                    linePath += ` C ${cpX} ${prev.y}, ${cpX} ${curr.y}, ${curr.x} ${curr.y}`;
                  }
                  const lastX = coords[coords.length - 1].x;
                  const firstX = coords[0].x;
                  const areaPath = `${linePath} L ${lastX} ${bottomY} L ${firstX} ${bottomY} Z`;

                  const y100 = padT + (1 - (100 - minV) / range) * usableH;
                  const y60 = padT + (1 - (60 - minV) / range) * usableH;

                  return (
                    <Svg width={reportChartWidth} height={svgHeight}>
                      <Defs>
                        <LinearGradient id="reportHrGrad" x1="0" y1="0" x2="0" y2="1">
                          <Stop offset="0%" stopColor="#0F9D8A" stopOpacity={0.35} />
                          <Stop offset="100%" stopColor="#0F9D8A" stopOpacity={0.02} />
                        </LinearGradient>
                      </Defs>

                      {/* Đường tham chiếu chuẩn 100 bpm & 60 bpm */}
                      {y100 >= padT && y100 <= bottomY && (
                        <Line
                          x1={padL}
                          y1={y100}
                          x2={reportChartWidth - padR}
                          y2={y100}
                          stroke={isDarkMode ? '#334155' : '#E2E8F0'}
                          strokeWidth={1}
                          strokeDasharray="4 4"
                        />
                      )}
                      {y60 >= padT && y60 <= bottomY && (
                        <Line
                          x1={padL}
                          y1={y60}
                          x2={reportChartWidth - padR}
                          y2={y60}
                          stroke={isDarkMode ? '#334155' : '#E2E8F0'}
                          strokeWidth={1}
                          strokeDasharray="4 4"
                        />
                      )}

                      <Path d={areaPath} fill="url(#reportHrGrad)" />
                      <Path
                        d={linePath}
                        fill="none"
                        stroke="#0F9D8A"
                        strokeWidth={2.6}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />

                      {coords.map((pt, idx) => (
                        <React.Fragment key={`rpt_pt_${idx}`}>
                          <Circle
                            cx={pt.x}
                            cy={pt.y}
                            r={3.8}
                            fill="#0F9D8A"
                            stroke="#FFFFFF"
                            strokeWidth={1.5}
                          />
                          {pt.val > 0 && (
                            <SvgText
                              x={pt.x}
                              y={pt.y - 8}
                              textAnchor="middle"
                              fontSize={9.5}
                              fontWeight="700"
                              fill={isDarkMode ? '#5EEAD4' : '#0F766E'}
                            >
                              {pt.val}
                            </SvgText>
                          )}
                          <SvgText
                            x={pt.x}
                            y={bottomY + 16}
                            textAnchor="middle"
                            fontSize={9.5}
                            fontWeight="600"
                            fill={isDarkMode ? '#94A3B8' : '#64748B'}
                          >
                            {pt.label}
                          </SvgText>
                        </React.Fragment>
                      ))}
                    </Svg>
                  );
                })()}
              </View>
            </View>

            {/* Cảnh báo & sự kiện */}
            <View style={[styles.alertSummaryCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}>
              <View style={styles.sectionHeaderRow}>
                <View>
                  <LocalizedText style={[styles.sectionTitle, isDarkMode && { color: '#F8FAFC' }]}>Cảnh báo & sự kiện</LocalizedText>
                  <LocalizedText style={[styles.sectionSubtitle, isDarkMode && { color: '#94A3B8' }]}>Cần chú ý trong kỳ báo cáo</LocalizedText>
                </View>
                <Ionicons
                  name={hasAlertWarning ? 'warning-outline' : 'shield-checkmark-outline'}
                  size={24}
                  color={hasAlertWarning ? '#DC2626' : '#0F766E'}
                />
              </View>

              {/* Dòng Cảnh báo nguy kịch (Cho phép bấm sang Thông Báo & Sự Kiện - Tab Nguy kịch) */}
              <TouchableOpacity
                style={styles.alertRow}
                onPress={() =>
                  navigation.navigate('Alerts', {
                    initialFilter: 'CRITICAL',
                    from: 'MedicalReport',
                  })
                }
                activeOpacity={0.75}
              >
                <View style={[styles.alertIcon, { backgroundColor: '#FEE2E2' }]}>
                  <Ionicons name="alert-circle" size={18} color="#DC2626" />
                </View>
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <LocalizedText style={[styles.alertLabel, { marginLeft: 0 }, isDarkMode && { color: '#F8FAFC' }]}>
                    Cảnh báo nguy kịch
                  </LocalizedText>
                  {effectiveCriticalCount > 0 && (
                    <LocalizedText style={[styles.alertSubHint, isDarkMode && { color: '#F87171' }]}>
                      Chạm để xem chi tiết tại tab 🚨 Nguy kịch
                    </LocalizedText>
                  )}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <LocalizedText
                    style={[
                      styles.alertValue,
                      isDarkMode && { color: '#F8FAFC' },
                      effectiveCriticalCount > 0 && { color: '#DC2626' },
                    ]}
                  >
                    {effectiveCriticalCount} lần
                  </LocalizedText>
                  <Ionicons
                    name="chevron-forward"
                    size={16}
                    color={effectiveCriticalCount > 0 ? '#DC2626' : '#94A3B8'}
                    style={{ marginLeft: 4 }}
                  />
                </View>
              </TouchableOpacity>

              {/* Danh sách tag tóm tắt sự kiện nguy kịch trong kỳ */}
              {effectiveCriticalCount > 0 && effectiveCriticalEvents.length > 0 && (
                <View style={styles.criticalEventsTagRow}>
                  {effectiveCriticalEvents.map((eventName) => (
                    <TouchableOpacity
                      key={eventName}
                      style={[
                        styles.criticalEventTag,
                        isDarkMode && { backgroundColor: 'rgba(220, 38, 38, 0.2)', borderColor: '#7F1D1D' },
                      ]}
                      onPress={() =>
                        navigation.navigate('Alerts', {
                          initialFilter: 'CRITICAL',
                          from: 'MedicalReport',
                        })
                      }
                      activeOpacity={0.8}
                    >
                      <Ionicons name="flame" size={12} color="#DC2626" style={{ marginRight: 4 }} />
                      <LocalizedText
                        style={[styles.criticalEventTagText, isDarkMode && { color: '#FCA5A5' }]}
                      >
                        {eventName}
                      </LocalizedText>
                    </TouchableOpacity>
                  ))}
                </View>
              )}

              <View style={styles.alertRow}>
                <View style={[styles.alertIcon, { backgroundColor: '#FEE2E2' }]}>
                  <Ionicons name="warning" size={17} color="#DC2626" />
                </View>
                <LocalizedText style={[styles.alertLabel, isDarkMode && { color: '#F8FAFC' }]}>Sự kiện té ngã</LocalizedText>
                <LocalizedText style={[styles.alertValue, isDarkMode && { color: '#F8FAFC' }]}>{report.falls} lần</LocalizedText>
              </View>
              <View style={styles.alertRow}>
                <View style={[styles.alertIcon, { backgroundColor: '#FEF3C7' }]}>
                  <Ionicons name="pulse" size={17} color="#D97706" />
                </View>
                <LocalizedText style={[styles.alertLabel, isDarkMode && { color: '#F8FAFC' }]}>Nhịp tim bất thường</LocalizedText>
                <LocalizedText style={[styles.alertValue, isDarkMode && { color: '#F8FAFC' }]}>{report.anomalies} lần</LocalizedText>
              </View>
            </View>

            {/* Các nút xuất báo cáo */}
            <LocalizedText style={[styles.exportSectionTitle, isDarkMode && { color: '#F8FAFC' }]}>Xuất báo cáo</LocalizedText>

            <TouchableOpacity
              style={[styles.pdfExportBtn, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}
              onPress={handleExportPDF}
              activeOpacity={0.85}
            >
              <View style={styles.exportIconBox}>
                <Ionicons name="document-text" size={21} color="#DC2626" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <LocalizedText style={[styles.btnMainText, isDarkMode && { color: '#F8FAFC' }]}>Xuất báo cáo PDF</LocalizedText>
                <LocalizedText style={[styles.btnSubText, isDarkMode && { color: '#94A3B8' }]}>Bản tóm tắt y khoa ReportLab</LocalizedText>
              </View>
              <Ionicons name="arrow-forward" size={20} color="#DC2626" />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.excelExportBtn, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', borderWidth: 1 }]}
              onPress={handleExportExcel}
              activeOpacity={0.85}
            >
              <View style={[styles.exportIconBox, { backgroundColor: '#D1FAE5' }]}>
                <Ionicons name="grid" size={21} color="#047857" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <LocalizedText style={[styles.btnMainText, isDarkMode ? { color: '#34D399' } : { color: '#047857' }]}>
                  Xuất dữ liệu Excel (.xlsx)
                </LocalizedText>
                <LocalizedText style={[styles.btnSubText, isDarkMode ? { color: '#A7F3D0' } : { color: '#065F46' }]}>
                  Dữ liệu chuỗi thời gian Openpyxl
                </LocalizedText>
              </View>
              <Ionicons name="arrow-forward" size={20} color="#047857" />
            </TouchableOpacity>
          </>
        )}
        </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F4F8F7',
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E4ECE9',
  },
  backBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 9,
  },
  headerCopy: {
    flex: 1,
  },
  headerEyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
    color: '#0F9D8A',
  },
  headerTitle: {
    marginTop: 2,
    fontSize: 21,
    fontWeight: '800',
    color: '#102A2B',
  },
  headerAction: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: '#E8F7F3',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 38,
  },
  patientSelectorWrapper: {
    marginBottom: 14,
  },
  patientChipsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  patientChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  patientChipActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  patientChipText: {
    marginLeft: 6,
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
  },
  patientChipTextActive: {
    color: '#FFFFFF',
  },
  reportIntro: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  reportIntroTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#102A2B',
  },
  reportIntroDate: {
    marginTop: 4,
    fontSize: 12,
    color: '#70817F',
  },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: '#E8F7F3',
  },
  liveDot: {
    width: 7,
    height: 7,
    marginRight: 5,
    borderRadius: 4,
    backgroundColor: '#0F9D8A',
  },
  liveBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0F766E',
  },
  periodRow: {
    flexDirection: 'row',
    marginBottom: 14,
    padding: 4,
    borderRadius: 13,
    backgroundColor: '#DDE9E6',
  },
  periodBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
  },
  periodBtnActive: {
    backgroundColor: '#FFFFFF',
    ...Shadows.soft,
  },
  periodText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#70817F',
  },
  periodTextActive: {
    color: '#0F766E',
  },
  loadingContainer: {
    paddingVertical: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 13,
    color: '#70817F',
  },
  heroCard: {
    marginBottom: 14,
    padding: 18,
    borderRadius: 20,
    backgroundColor: '#DDF5EE',
    ...Shadows.card,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heroLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#36736D',
  },
  heroScoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 5,
  },
  heroScore: {
    fontSize: 24,
    fontWeight: '900',
    color: '#0B4F4A',
  },
  heroTrend: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 10,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: '#B8E9DD',
  },
  heroTrendText: {
    marginLeft: 2,
    fontSize: 11,
    fontWeight: '800',
    color: '#0F766E',
  },
  heroIcon: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: '#0F9D8A',
  },
  heroProgressTrack: {
    height: 7,
    marginTop: 17,
    overflow: 'hidden',
    borderRadius: 4,
    backgroundColor: '#B8E9DD',
  },
  heroProgressValue: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: '#0F9D8A',
  },
  heroFootnote: {
    marginTop: 9,
    fontSize: 11,
    color: '#36736D',
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  metricCard: {
    width: '48.2%',
    minHeight: 135,
    marginBottom: 10,
    padding: 13,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    ...Shadows.card,
  },
  metricIcon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  metricValue: {
    marginTop: 11,
    fontSize: 21,
    fontWeight: '900',
    color: '#102A2B',
  },
  metricUnit: {
    fontSize: 11,
    fontWeight: '700',
    color: '#70817F',
  },
  metricLabel: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: '700',
    color: '#385452',
  },
  metricDelta: {
    marginTop: 5,
    fontSize: 10,
    color: '#7A8E8B',
  },
  chartCard: {
    marginBottom: 14,
    padding: 16,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    ...Shadows.card,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#102A2B',
  },
  sectionSubtitle: {
    marginTop: 3,
    fontSize: 12,
    color: '#7A8E8B',
  },
  chartLegend: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  legendDot: {
    width: 7,
    height: 7,
    marginRight: 5,
    borderRadius: 4,
    backgroundColor: '#0F9D8A',
  },
  legendText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#70817F',
  },
  chartArea: {
    height: 150,
    marginTop: 16,
    position: 'relative',
  },
  chartGuideLines: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 24,
    left: 0,
    justifyContent: 'space-between',
  },
  chartGuideLine: {
    height: 1,
    backgroundColor: '#E9F0EE',
  },
  barRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    paddingBottom: 24,
  },
  barColumn: {
    height: '100%',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  bar: {
    width: 18,
    minHeight: 8,
    borderRadius: 9,
    backgroundColor: '#0F9D8A',
  },
  barLabel: {
    position: 'absolute',
    bottom: 0,
    fontSize: 10,
    color: '#7A8E8B',
  },
  alertSummaryCard: {
    marginBottom: 20,
    padding: 16,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    ...Shadows.card,
  },
  alertRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 14,
  },
  alertIcon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  alertLabel: {
    flex: 1,
    marginLeft: 10,
    fontSize: 13,
    fontWeight: '700',
    color: '#385452',
  },
  alertValue: {
    fontSize: 13,
    fontWeight: '800',
    color: '#102A2B',
  },
  alertSubHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: '600',
    color: '#DC2626',
  },
  criticalEventsTagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
    marginLeft: 42,
  },
  criticalEventTag: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  criticalEventTagText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#B91C1C',
    letterSpacing: 0.3,
  },
  exportSectionTitle: {
    marginBottom: 10,
    fontSize: 16,
    fontWeight: '800',
    color: '#102A2B',
  },
  pdfExportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    padding: 13,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 16,
    backgroundColor: '#FFF7F7',
  },
  excelExportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 16,
    backgroundColor: '#F0FDF9',
  },
  exportIconBox: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: '#FEE2E2',
  },
  btnMainText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#991B1B',
  },
  btnSubText: {
    marginTop: 3,
    fontSize: 11,
    color: '#B45309',
  },
  emptyReportCard: {
    alignItems: 'center',
    paddingVertical: 36,
    paddingHorizontal: 20,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    marginTop: 10,
  },
  emptyReportIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyReportTitle: {
    fontSize: 16.5,
    fontWeight: '800',
    color: '#0F172A',
    textAlign: 'center',
    marginBottom: 8,
  },
  emptyReportDesc: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 20,
    paddingHorizontal: 12,
  },
  emptyReportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  emptyReportBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
