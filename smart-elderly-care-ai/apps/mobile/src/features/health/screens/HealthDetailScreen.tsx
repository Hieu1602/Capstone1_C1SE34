/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthDetailScreen.tsx (apps/mobile/src/features/health/screens)
 * ============================================================================
 * - Vai trò: Màn hình Chi tiết Sức khỏe & Chỉ số Sinh hiệu chuyên sâu dành cho gia đình/bác sĩ.
 * - Ai gọi / Nơi sử dụng: Điều hướng từ `VitalsSummaryCard`, `HealthTrendsCard` hoặc `PatientMedicalRecordScreen`.
 * - Luồng dữ liệu chính:
 *   1. Kiểm tra quyền xem sức khỏe (`canViewHealth`) và đồng bộ danh sách cụ + ngưỡng cảnh báo từ `useVitalStore`.
 *   2. Xác định 1-1 vòng đeo tay của cụ đang chọn (`findAssignedBand`).
 *   3. Nạp dữ liệu theo ngày (`vitalsApi.getHistory` -> fallback `patientApi.getVitals`) hoặc 7/30 ngày
 *      (`vitalsApi.getDailySummary`), đồng thời nối bản tin WebSocket trực tiếp trong phạm vi 2 phút.
 *   4. Cho phép tua dòng thời gian (`HealthTimelineScrubber`), tổng hợp cấu hình thẻ/biểu đồ/AI Advice
 *      bằng `computeHealthTabConfig` và dẫn sang Hồ sơ Bệnh án Điện tử.
 */
/**
 * HealthDetailScreen.tsx
 * Màn hình Chi tiết Tình trạng Sức khỏe & Chỉ số Sinh hiệu người cao tuổi
 * Hệ thống Smart Elderly Care AI – Tích hợp Lọc dữ liệu theo ngày & Tua dòng thời gian (Interactive Timeline)
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LocalizedAlert as Alert } from '../../../i18n/LocalizedComponents';
import { useVitalStore } from '../../../store/useVitalStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { useTheme } from '../../../store/useThemeStore';
import { vitalsApi, patientApi } from '../../../services/api';

// Subcomponents đã được module hoá
import { HealthTimelineScrubber } from '../components/HealthTimelineScrubber';
import { HealthVitalsGrid } from '../components/HealthVitalsGrid';
import { HealthChartSection } from '../components/HealthChartSection';
import { HealthDatePickerModal } from '../components/HealthDatePickerModal';
import { HealthOverallBanner } from '../components/health/HealthOverallBanner';
import { HealthDateFilterBar } from '../components/health/HealthDateFilterBar';
import { HealthSensorStatusCard } from '../components/health/HealthSensorStatusCard';
import { HealthAiAdviceCard } from '../components/health/HealthAiAdviceCard';
import { HealthMedicalRecordLink } from '../components/health/HealthMedicalRecordLink';
import {
  TimeRange,
  formatDateYMD,
  formatDisplayDateVN,
  getTodayStr,
  getYesterdayStr,
  getDaysAgoStr,
  computeHealthTabConfig,
} from '../components/health/useHealthTabConfig';
import { styles } from './HealthDetailScreen.styles';
import {
  findAssignedBand,
  buildDateOptions,
  computeBandDisplayStatus,
  parseDayVitals,
  findClosestVital,
  buildChartDataForDay,
  computeDailyAvgHR,
  computeWeekData,
  computeDailySteps,
} from './HealthDetailHelpers';
import {
  HealthDetailHeaderBar,
  HealthPatientChips,
  HealthBandStatusBanner,
  HealthRangeSelector,
} from './HealthDetailBanners';

/**
 * Màn hình chi tiết theo dõi sinh hiệu, thanh tua dòng thời gian theo ngày và thống kê 7/30 ngày.
 */
export default function HealthDetailScreen({ navigation, route }: any) {
  const { isDarkMode, colors } = useTheme();
  // Đọc metric cần làm nổi bật và tab mặc định từ tham số điều hướng (nếu có)
  const metric = (route?.params?.focusMetric ?? route?.params?.metric) as 'heartRate' | 'activity' | 'spo2' | 'steps' | undefined;
  const initialTab = route?.params?.initialTab as 'today' | 'week' | 'month' | undefined;
  const {
    currentVitals, fetchVitals, patientsList, fetchPatientsList,
    activePatientId, setActivePatientId, iotDevices, syncAllWithBackend,
    algoSettings, fetchThresholds,
  } = useVitalStore();

  // Ưu tiên ID người cao tuổi truyền qua route -> activePatientId trong store -> người đầu danh sách
  const initialPatientId =
    route?.params?.patientId || activePatientId || (patientsList && patientsList[0]?.id) || undefined;
  const [selectedPatientId, setSelectedPatientId] = useState<any>(initialPatientId);

  // Đồng bộ toàn bộ dữ liệu với backend và tải danh sách bệnh nhân nếu store hiện tại đang trống khi mở màn hình.
  useEffect(() => {
    syncAllWithBackend?.();
    if (!patientsList || patientsList.length === 0) {
      fetchPatientsList?.();
    }
  }, [fetchPatientsList, patientsList, syncAllWithBackend]);

  // Xác định hồ sơ bệnh nhân đang xem và tên hiển thị dự phòng
  const currentPatient =
    (patientsList || []).find((p: any) => p.id == selectedPatientId || p.elderly_id == selectedPatientId) ||
    (patientsList && patientsList.length > 0 ? patientsList[0] : null);

  const patientDisplayName =
    currentPatient?.full_name || currentPatient?.name || route?.params?.patientName || '';

  // Tìm vòng đeo tay thông minh được gán cho bệnh nhân hiện tại (ràng buộc 1-1)
  const assignedBand = useMemo(
    () => findAssignedBand(iotDevices, selectedPatientId, currentPatient, patientDisplayName, patientsList),
    [iotDevices, selectedPatientId, currentPatient, patientDisplayName, patientsList]
  );

  const effectiveDevId = assignedBand ? (assignedBand.deviceId || assignedBand.id || 'BLE_BAND_001') : null;

  // Luôn lấy ngưỡng cảnh báo mới nhất từ server mỗi khi màn hình được mở / focus lại
  const thresholdDevId = assignedBand ? (assignedBand.id || assignedBand.deviceId) : null;
  useFocusEffect(
    useCallback(() => {
      if (thresholdDevId) fetchThresholds(thresholdDevId);
    }, [thresholdDevId, fetchThresholds])
  );

  // Kiểm tra phân quyền: chỉ Admin/Chủ hộ hoặc thành viên được cấp `can_view_health` mới được xem màn hình này
  const { permissions, userRole, role } = useAuthStore();
  const isOwnerOrAdmin =
    userRole === 'admin' || role === 'admin' || userRole === 'owner' || role === 'owner' ||
    permissions?.is_owner === true || permissions?.role_in_house === 'OWNER';
  const canViewHealth = isOwnerOrAdmin || Boolean(permissions?.can_view_health);

  // Kiểm tra quyền xem chỉ số sức khỏe do chủ hộ cấp và tự động quay lại màn hình trước nếu bị từ chối.
  useEffect(() => {
    // Chặn truy cập trái phép bằng thông báo mất quyền xem chỉ số sức khỏe rồi điều hướng thoát khỏi màn hình.
    if (!canViewHealth) {
      Alert.alert('Không có quyền truy cập', 'Chủ hộ đã tắt quyền xem chỉ số sức khỏe đối với tài khoản này.');
      navigation.goBack();
    }
  }, [canViewHealth, navigation]);

  const [selectedRange, setSelectedRange] = useState<TimeRange>(
    initialTab === 'week' ? 'WEEK' : initialTab === 'month' ? 'MONTH' : 'DAY'
  );
  const [highlightedMetric, setHighlightedMetric] = useState<string | null>(metric ?? null);
  const scrollRef = useRef<any>(null);

  // 1. Quản lý Lọc dữ liệu theo ngày (Date Filter)
  const dateOptions = useMemo(buildDateOptions, []);
  const [selectedDate, setSelectedDate] = useState<string>(() => formatDateYMD(new Date()));
  const [dayVitals, setDayVitals] = useState<any[]>([]);
  const [rangeVitals, setRangeVitals] = useState<any[]>([]);
  const [isLoadingVitals, setIsLoadingVitals] = useState(false);
  const [isCalendarModalVisible, setCalendarModalVisible] = useState(false);
  const [calendarInputDraft, setCalendarInputDraft] = useState(selectedDate);

  // Kiểm tra người dùng có đang xem một ngày tùy chọn khác mặc định hay không
  const isCustomDate = useMemo(
    () => !dateOptions.some((opt) => opt.value === selectedDate),
    [dateOptions, selectedDate]
  );

  // 2. Quản lý Tua dòng thời gian (Interactive Timeline Scrubber)
  const [scrubberMinutes, setScrubberMinutes] = useState<number>(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  const [isScrubbingTimeline, setIsScrubbingTimeline] = useState(false);

  /**
   * Tải dữ liệu sinh hiệu theo một ngày cụ thể từ Backend (`vitalsApi.getHistory`, fallback `patientApi.getVitals`).
   * Tự động đặt lại mốc thanh tua timeline về hiện tại (nếu hôm nay) hoặc mốc cuối ngày (nếu quá khứ).
   */
  const loadDateVitals = async (dateStr: string) => {
    setIsLoadingVitals(true);
    // Bọc luồng tải sinh hiệu theo ngày và xóa danh sách hiển thị cùng tắt spinner loading nếu xảy ra ngoại lệ.
    try {
      let vitals: any[] = [];
      // Chỉ gọi API lấy lịch sử theo mã vòng tay khi xác định được thiết bị hợp lệ để tránh truy vấn thừa.
      if (effectiveDevId) {
        // Bắt lỗi gọi vitalsApi.getHistory theo ngày để chuyển sang API dự phòng patientApi.getVitals mà không làm gián đoạn luồng tải.
        try {
          const res = await vitalsApi.getHistory(effectiveDevId, 5000, dateStr);
          if (res.data && Array.isArray(res.data) && res.data.length > 0) vitals = res.data;
        } catch (err) {
          console.warn('Lỗi vitalsApi.getHistory, fallback patientApi:', err);
        }
      }

      if (vitals.length === 0 && selectedPatientId && effectiveDevId) {
        const fbRes = await patientApi.getVitals(selectedPatientId, dateStr).catch(() => ({ data: [] }));
        if (fbRes.data && Array.isArray(fbRes.data) && fbRes.data.length > 0) vitals = fbRes.data;
      }

      setDayVitals(vitals);
      if (vitals.length > 0) {
        if (dateStr === getTodayStr()) {
          const now = new Date();
          setScrubberMinutes(now.getHours() * 60 + now.getMinutes());
        } else {
          const last = vitals[vitals.length - 1];
          const rawDate = last?.recorded_at || last?.time || last?.created_at;
          if (rawDate) {
            const d = new Date(rawDate);
            if (!isNaN(d.getTime())) setScrubberMinutes(d.getHours() * 60 + d.getMinutes());
          }
        }
      }
    } catch (e) {
      console.warn('Lỗi tải dữ liệu sinh hiệu ngày:', e);
      setDayVitals([]);
    } finally {
      setIsLoadingVitals(false);
    }
  };

  // Cập nhật real-time dữ liệu biểu đồ khi có bản tin WebSocket mới đổ về
  useEffect(() => {
    if (!assignedBand) return;
    if (selectedDate === getTodayStr() && currentVitals?.heart_rate && Number(currentVitals.heart_rate) > 0) {
      const vDevId = (currentVitals as any)?.device_id;
      if (vDevId && vDevId !== assignedBand.deviceId && vDevId !== assignedBand.id) return;

      const vTime = (currentVitals as any)?.time || (currentVitals as any)?.recorded_at || currentVitals?.timestamp;
      const timeMs = vTime ? (typeof vTime === 'number' ? vTime : new Date(vTime).getTime()) : 0;
      if (timeMs && Math.abs(Date.now() - timeMs) > 2 * 60 * 1000) return;

      setDayVitals((prev) => {
        const now = new Date();
        const newRecord = {
          id: `live_${Date.now()}`,
          time: now.toISOString(),
          recorded_at: now.toISOString(),
          heart_rate: currentVitals.heart_rate,
          spo2: currentVitals.spo2,
          steps: (currentVitals as any)?.steps,
          fall_detected: currentVitals.fall_detected,
          activity_state: (currentVitals as any)?.activity_state || 'Sinh hoạt',
        };
        if (prev.length > 0) {
          const last = prev[prev.length - 1];
          const lastTime = new Date(last.time || last.recorded_at).getTime();
          if (now.getTime() - lastTime < 3000) return [...prev.slice(0, -1), newRecord];
        }
        return [...prev, newRecord].slice(-5000);
      });
    }
  }, [currentVitals?.heart_rate, currentVitals?.spo2, currentVitals?.timestamp, selectedDate, assignedBand]);

  /**
   * Tải dữ liệu tổng hợp theo khoảng 7 ngày (`WEEK`) hoặc 30 ngày (`MONTH`),
   * ưu tiên endpoint `getDailySummary` và fallback sang `getHistory` nếu summary rỗng.
   */
  const loadRangeVitals = async (days: number) => {
    setIsLoadingVitals(true);
    // Bọc luồng tải tổng hợp dữ liệu tuần hoặc tháng và reset mảng rangeVitals về rỗng khi API lỗi hoặc thiếu thiết bị.
    try {
      if (!effectiveDevId) {
        setRangeVitals([]);
        return;
      }
      const res = await vitalsApi.getDailySummary(days, effectiveDevId).catch(() => ({ data: [] }));
      if (res.data && Array.isArray(res.data) && res.data.length > 0) {
        setRangeVitals(res.data);
      } else {
        const fb = await vitalsApi.getHistory(effectiveDevId, days * 20).catch(() => ({ data: [] }));
        setRangeVitals(fb.data && Array.isArray(fb.data) ? fb.data : []);
      }
    } catch (e) {
      console.warn('Lỗi tải dữ liệu lịch sử tuần/tháng:', e);
      setRangeVitals([]);
    } finally {
      setIsLoadingVitals(false);
    }
  };

  // Kích hoạt tải sinh hiệu realtime từ store một lần duy nhất ngay khi màn hình chi tiết sức khỏe vừa khởi tạo.
  useEffect(() => {
    fetchVitals();
  }, []);

  // Tự động nạp lại dữ liệu theo ngày hoặc theo khoảng 7 và 30 ngày mỗi khi đổi bộ lọc hoặc bệnh nhân.
  useEffect(() => {
    if (selectedRange === 'DAY') loadDateVitals(selectedDate);
    else loadRangeVitals(selectedRange === 'WEEK' ? 7 : 30);
  }, [selectedDate, selectedRange, selectedPatientId, effectiveDevId]);

  // Đồng bộ tab thời gian và làm nổi bật chỉ số sức khỏe tương ứng với tham số điều hướng truyền vào màn hình.
  useEffect(() => {
    if (initialTab) {
      if (initialTab === 'today') setSelectedRange('DAY');
      else if (initialTab === 'week') setSelectedRange('WEEK');
      else if (initialTab === 'month') setSelectedRange('MONTH');
    }
    if (metric) {
      setHighlightedMetric(metric);
      const timer = setTimeout(() => {
        if (metric === 'heartRate' || metric === 'spo2') scrollRef.current?.scrollTo({ y: 140, animated: true });
        else if (metric === 'activity' || metric === 'steps') scrollRef.current?.scrollTo({ y: 220, animated: true });
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [metric, initialTab]);

  const acousticStatus = currentVitals.acoustic_status ?? 'Bình thường';
  const { batteryDisplay, isFallDetected } = computeBandDisplayStatus(assignedBand, currentVitals);

  // Đồng bộ lại backend cùng dữ liệu ngày hoặc tuần tháng hiện tại rồi hiện thông báo làm mới thành công.
  const handleRefresh = async () => {
    await syncAllWithBackend?.();
    await fetchVitals();
    if (selectedRange === 'DAY') await loadDateVitals(selectedDate);
    else await loadRangeVitals(selectedRange === 'WEEK' ? 50 : 100);
    Alert.alert('Đồng bộ thành công', 'Dữ liệu sức khỏe từ Hub và vòng đeo tay đã được làm mới.');
  };

  // Tiền xử lý mốc phút trong ngày để tìm điểm gần nhất và vẽ biểu đồ 60fps
  const parsedDayVitals = useMemo(() => parseDayVitals(dayVitals), [dayVitals]);

  // Tự động cập nhật scrubberMinutes theo thời gian thực khi người dùng đang xem ở mốc hiện tại
  useEffect(() => {
    if (isScrubbingTimeline || selectedDate !== getTodayStr()) return;
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    setScrubberMinutes((prev) => (nowMins - prev >= 0 && nowMins - prev <= 5 ? nowMins : prev));
  }, [dayVitals, isScrubbingTimeline, selectedDate]);

  // Tìm bản ghi sinh hiệu gần nhất với mốc phút trên thanh timeline
  const closestVital = useMemo(
    () => findClosestVital(parsedDayVitals, scrubberMinutes, selectedDate, currentVitals, assignedBand),
    [parsedDayVitals, scrubberMinutes, selectedDate, currentVitals, assignedBand]
  );

  // Chuẩn bị dữ liệu biểu đồ theo ngày và các chỉ số tổng hợp trong tuần
  const chartDataForDay = useMemo(() => buildChartDataForDay(parsedDayVitals), [parsedDayVitals]);
  const dailyAvgHR = useMemo(() => computeDailyAvgHR(dayVitals), [dayVitals]);
  const weekData = useMemo(() => computeWeekData(rangeVitals), [rangeVitals]);
  // Tính tổng số bước chân trong ngày đang chọn
  const dailySteps = useMemo(
    () => computeDailySteps(dayVitals, selectedDate, assignedBand, currentVitals),
    [dayVitals, selectedDate, assignedBand, currentVitals]
  );

  // Lấy cấu hình hiển thị tương ứng với tab chỉ số sức khỏe đang chọn
  const currentTabConfig = useMemo(
    () =>
      computeHealthTabConfig({
        selectedRange, weekData, isFallDetected, dayVitals, closestVital,
        selectedDate, scrubberMinutes, dailyAvgHR, chartDataForDay, dailySteps,
        thresholds: algoSettings,
      }),
    [
      algoSettings, selectedRange, weekData, isFallDetected, dayVitals, closestVital,
      selectedDate, scrubberMinutes, dailyAvgHR, chartDataForDay, dailySteps,
    ]
  );

  const hasData = dayVitals && dayVitals.length > 0;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.background }]} edges={['top']}>
      {/* 1. Header có nút Back, Tên người cao tuổi & Nút Refresh */}
      <HealthDetailHeaderBar
        patientDisplayName={patientDisplayName}
        patientAge={currentPatient?.age}
        isDarkMode={isDarkMode}
        colors={colors}
        onBack={() => navigation.goBack()}
        onRefresh={handleRefresh}
      />

      <ScrollView
        ref={scrollRef}
        scrollEnabled={!isScrubbingTimeline}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <HealthPatientChips
          patientsList={patientsList}
          selectedPatientId={selectedPatientId}
          onSelectPatient={(pId) => {
            setSelectedPatientId(pId);
            setActivePatientId?.(pId);
          }}
          isDarkMode={isDarkMode}
        />

        <HealthBandStatusBanner
          assignedBand={assignedBand}
          patientDisplayName={patientDisplayName}
          isDarkMode={isDarkMode}
        />

        {/* 2. Banner Tình trạng Tổng quan */}
        <HealthOverallBanner
          bannerAlert={currentTabConfig.bannerAlert}
          bannerIcon={currentTabConfig.bannerIcon}
          bannerTitle={currentTabConfig.bannerTitle}
          bannerSubtitle={currentTabConfig.bannerSubtitle}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* 3. Bộ lọc dải thời gian (Theo ngày / 7 ngày qua / 30 ngày) */}
        <HealthRangeSelector
          selectedRange={selectedRange}
          onSelectRange={setSelectedRange}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* 4. Bộ chọn ngày */}
        {selectedRange === 'DAY' && (
          <HealthDateFilterBar
            selectedDate={selectedDate}
            setSelectedDate={setSelectedDate}
            dateOptions={dateOptions}
            isCustomDate={isCustomDate}
            isLoadingVitals={isLoadingVitals}
            hasDayVitals={hasData}
            formatDisplayDateVN={formatDisplayDateVN}
            formatDateYMD={formatDateYMD}
            onOpenCalendarModal={() => {
              setCalendarInputDraft(selectedDate);
              setCalendarModalVisible(true);
            }}
            isDarkMode={isDarkMode}
            colors={colors}
          />
        )}

        {/* 5. Thanh tua dòng thời gian */}
        {selectedRange === 'DAY' && (
          <HealthTimelineScrubber
            scrubberMinutes={scrubberMinutes}
            setScrubberMinutes={setScrubberMinutes}
            closestVital={closestVital}
            parsedDayVitals={parsedDayVitals}
            isLoadingVitals={isLoadingVitals}
            hasData={hasData}
            selectedDate={selectedDate}
            isDarkMode={isDarkMode}
            colors={colors}
            onScrubbingChange={setIsScrubbingTimeline}
          />
        )}

        {/* 6. Lưới 4 thẻ chỉ số sinh hiệu */}
        <HealthVitalsGrid
          card1={currentTabConfig.card1}
          card2={currentTabConfig.card2}
          card3={currentTabConfig.card3}
          card4={currentTabConfig.card4}
          highlightedMetric={highlightedMetric}
          setHighlightedMetric={setHighlightedMetric}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* 7. Biểu đồ dao động nhịp tim */}
        <HealthChartSection
          chartTitle={currentTabConfig.chartTitle}
          chartSubtitle={currentTabConfig.chartSubtitle}
          chartAvg={currentTabConfig.chartAvg}
          chartData={currentTabConfig.chartData}
          closestVital={closestVital}
          scrubberMinutes={scrubberMinutes}
          isDarkMode={isDarkMode}
          colors={colors}
          hrMin={algoSettings.minHeartRate}
          hrMax={algoSettings.maxHeartRate}
        />

        {/* 8. Link tới Hồ sơ Bệnh án Điện Tử */}
        <HealthMedicalRecordLink
          onPress={() => navigation.navigate('PatientMedicalRecord', {
            patientId: selectedPatientId,
            patientName: patientDisplayName,
          })}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* 9. Trạng thái Cảm biến & Môi trường */}
        <HealthSensorStatusCard
          batteryDisplay={batteryDisplay}
          acousticStatus={acousticStatus}
          isDarkMode={isDarkMode}
          colors={colors}
        />

        {/* 10. Lời khuyên Bác sĩ AI */}
        <HealthAiAdviceCard aiAdvice={currentTabConfig.aiAdvice} isDarkMode={isDarkMode} />
      </ScrollView>

      {/* Modal chọn ngày trên lịch */}
      <HealthDatePickerModal
        visible={isCalendarModalVisible}
        onClose={() => setCalendarModalVisible(false)}
        draftDate={calendarInputDraft}
        setDraftDate={setCalendarInputDraft}
        onConfirmDate={(val) => setSelectedDate(val)}
        todayStr={getTodayStr()}
        yesterdayStr={getYesterdayStr()}
        twoDaysAgoStr={getDaysAgoStr(2)}
        threeDaysAgoStr={getDaysAgoStr(3)}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </SafeAreaView>
  );
}
