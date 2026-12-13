/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthTrendsCard.tsx (apps/mobile/src/features/health/components)
 * ============================================================================
 * - Vai trò: Khối "Xu hướng sinh hiệu hôm nay" hiển thị trên Trang chủ (`HomeScreen`).
 * - Ai gọi / Nơi sử dụng: `HomeScreen` truyền `currentVitals`, `patient` và `patientDevice` vào.
 * - Luồng dữ liệu:
 *   1. Kiểm tra dữ liệu còn mới (`checkIsLiveFresh`) và ràng buộc bệnh nhân đã gán đồng hồ BLE.
 *   2. Gọi `fetchThresholds` theo `patientDevice` để lấy ngưỡng nhịp tim/SpO2 mới nhất từ `useHealthStore`.
 *   3. Dùng custom hooks `useHeartRateTrendHistory` & `useTodayActivityStats`, tính hình học biểu đồ
 *      và render 3 thẻ: `HeartRateMiniCard`, `ActivityMiniCard`, `Spo2RulerCard`.
 */
// ==============================================================================
// TỆP: HealthTrendsCard.tsx
// PHÂN HỆ: Thẻ "Xu hướng sức khỏe hôm nay" trên Trang chủ (HomeScreen)
// TÁC GIẢ: Phan Nguyễn Giáng My
// MÔ TẢ CHỨC NĂNG:
//   - Hiển thị 2 biểu đồ mini trực quan: Nhịp tim 12h qua (Mini Line Chart) &
//     Độ bão hòa oxy trong máu SpO2 (Thước đo phân vùng 90% - 100%).
//   - Tự động kiểm tra dữ liệu thực tế từ cảm biến: nếu chưa có bản ghi từ Database
//     sẽ hiển thị trạng thái rỗng ("Chưa có dữ liệu" / "--"), không dùng dữ liệu giả.
// ==============================================================================

import React, { useEffect, useState } from 'react';
import { useHealthStore } from '../../../store/useHealthStore';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import {
  checkIsLiveFresh,
  useHeartRateTrendHistory,
  useTodayActivityStats,
  buildMiniLineChartGeometry,
  getTrendStatusBadge,
} from './health/healthTrendsHelpers';
import { healthTrendsStyles as styles } from './health/healthTrendsStyles';
import { HeartRateMiniCard } from './health/HeartRateMiniCard';
import { ActivityMiniCard } from './health/ActivityMiniCard';
import { Spo2RulerCard } from './health/Spo2RulerCard';

/** Props truyền vào thẻ tổng hợp xu hướng sinh hiệu trên Trang chủ. */
interface HealthTrendsCardProps {
  navigation: any;
  isDarkMode: boolean;
  colors: any;
  currentVitals?: any;
  patient?: any;
  patientDevice?: any;
}

/**
 * Component tổng hợp xu hướng nhịp tim, mức độ vận động và thước đo SpO2 trong ngày,
 * kèm huy hiệu đánh giá tổng trạng và điều hướng sang `HealthDetail` khi bấm từng thẻ.
 */
export function HealthTrendsCard({
  navigation,
  isDarkMode,
  colors,
  currentVitals,
  patientDevice,
}: HealthTrendsCardProps) {
  // Kiểm tra dữ liệu WebSocket/cache hiện tại còn trong ngưỡng tươi mới hay đã cũ
  const isLiveFresh = checkIsLiveFresh(currentVitals);
  const algoSettings = useHealthStore((s) => s.algoSettings);
  const fetchThresholds = useHealthStore((s) => s.fetchThresholds);
  const thresholdDevId = patientDevice ? patientDevice.id || patientDevice.deviceId : null;

  // Tự động tải ngưỡng cảnh báo sinh hiệu theo thiết bị mỗi khi mã thiết bị cần theo dõi thay đổi.
  useEffect(() => {
    if (thresholdDevId) fetchThresholds(thresholdDevId);
  }, [thresholdDevId, fetchThresholds]);

  // Kiểm tra sự tồn tại của dữ liệu nhịp tim và SpO2 thực tế từ vòng đeo tay BLE
  // BẮT BUỘC: 1 đồng hồ chỉ kết nối với 1 cụ. Nếu cụ chưa gán đồng hồ -> không có dữ liệu nhịp tim & SpO2
  const hasHR = Boolean(
    patientDevice &&
      isLiveFresh &&
      currentVitals?.heart_rate !== null &&
      currentVitals?.heart_rate !== undefined
  );
  const hasSpO2 = Boolean(
    patientDevice &&
      isLiveFresh &&
      currentVitals?.spo2 !== null &&
      currentVitals?.spo2 !== undefined
  );
  const hasAnyData = hasHR || hasSpO2;

  // Lấy lịch sử nhịp tim 12h và thống kê tỷ lệ vận động trong ngày từ hook helper
  const hrBars = useHeartRateTrendHistory(patientDevice, currentVitals, hasHR);
  const activityStats = useTodayActivityStats(patientDevice, currentVitals, hasAnyData);
  const [chartWidth, setChartWidth] = useState(140);

  // Tính nhịp tim hiển thị & trung bình ngày; fallback sang điểm đo hiện tại nếu lịch sử chưa có bar nào
  const hrValue = hasHR ? currentVitals.heart_rate : null;
  const displayBars = hrBars.length > 0 ? hrBars : hasHR ? [{ time: 'Hiện tại', val: hrValue }] : [];
  const avgHR =
    displayBars.length > 0
      ? Math.round(displayBars.reduce((s, c) => s + c.val, 0) / displayBars.length)
      : hrValue;

  // Quy đổi SpO2 (thang 90..100%) thành phần trăm vị trí kim trên thước đo (giới hạn 4%..96% để không chạm mép)
  const spo2Value = hasSpO2 ? currentVitals.spo2 : null;
  const spo2PinPercent = spo2Value !== null ? Math.min(96, Math.max(4, (spo2Value - 90) * 10)) : 0;

  // Tính tọa độ SVG cho biểu đồ đường nhịp tim và badge trạng thái bình thường / cần chú ý
  const geometry = buildMiniLineChartGeometry(displayBars, chartWidth, avgHR, algoSettings);
  const statusBadge = getTrendStatusBadge(hasAnyData, geometry.lastPt.val, spo2Value, isDarkMode, algoSettings);

  return (
    <View style={styles.trendSectionContainer}>
      {/* Tiêu đề mục + Huy hiệu đánh giá nhanh trạng thái sinh hiệu */}
      <View style={styles.trendSectionHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="stats-chart" size={17} color={Colors.primary} />
          <Text style={[styles.trendSectionTitle, isDarkMode && { color: colors.textPrimary }]}>
            Xu hướng sinh hiệu hôm nay
          </Text>
        </View>
        <View style={[styles.trendStandardBadge, { backgroundColor: statusBadge.bg }]}>
          <Ionicons name={statusBadge.icon} size={13} color={statusBadge.color} />
          <Text style={[styles.trendStandardBadgeText, { color: statusBadge.color }]}>
            {statusBadge.text}
          </Text>
        </View>
      </View>

      {/* Hàng 2 thẻ biểu đồ mini */}
      <View style={styles.miniChartsRow}>
        <HeartRateMiniCard
          isDarkMode={isDarkMode}
          colors={colors}
          hasHR={hasHR}
          avgHR={avgHR}
          displayBars={displayBars}
          geometry={geometry}
          chartWidth={chartWidth}
          onChartWidthChange={setChartWidth}
          onPress={() => navigation.navigate('HealthDetail', { metric: 'heartRate' })}
        />

        <ActivityMiniCard
          isDarkMode={isDarkMode}
          colors={colors}
          hasAnyData={hasAnyData}
          activityStats={activityStats}
          onPress={() => navigation.navigate('HealthDetail', { metric: 'activity' })}
        />
      </View>

      {/* Thẻ 3: Toàn chiều rộng bên dưới - Thước đo Oxy máu SpO2 */}
      <Spo2RulerCard
        isDarkMode={isDarkMode}
        colors={colors}
        hasSpO2={hasSpO2}
        spo2Value={spo2Value}
        spo2PinPercent={spo2PinPercent}
        minSpO2={algoSettings.minSpO2}
        onPress={() => navigation.navigate('HealthDetail', { metric: 'spo2' })}
      />
    </View>
  );
}

export default HealthTrendsCard;
