/**
 * TỔNG QUAN FILE: RealtimeDashboardScreen.tsx (apps/mobile/src/features/home/screens/RealtimeDashboardScreen.tsx)
 * - Vai trò: Màn hình theo dõi chỉ số sinh hiệu (nhịp tim, SpO2, nhiệt độ da, số bước) và cảnh báo té ngã thời gian thực qua WebSocket.
 * - Nơi sử dụng: Luồng theo dõi trực tiếp thiết bị trong ứng dụng di động `apps/mobile`.
 * - Luồng dữ liệu: Kết nối `vitalsWS` theo `activeDevice.device_id` -> nhận `VitalPayload` -> cập nhật `useVitalStore` -> hiển thị thẻ sinh hiệu và biểu đồ.
 */

import React, { useEffect, useCallback } from 'react';
import { View, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import VitalCard from '../../health/components/VitalCard';
import HeartRateChart from '../../health/components/HeartRateChart';
import { vitalsWS } from '../../../services/websocket';
import type { VitalPayload } from '../../../services/websocket';
import { useVitalStore } from '../../../store/useVitalStore';
import { LocalizedText } from '../../../i18n/LocalizedComponents';


/**
 * Màn hình theo dõi chỉ số sinh hiệu và phát hiện té ngã trực tiếp qua kết nối WebSocket.
 *
 * @returns Giao diện theo dõi sinh hiệu thời gian thực kèm trạng thái kết nối và pull-to-refresh.
 */
export default function RealtimeDashboardScreen() {
  const { currentVitals, setVitals, activeDevice, isConnected, setConnected, algoSettings } =
    useVitalStore();
  const [refreshing, setRefreshing] = React.useState(false);

  // ---- WebSocket connection ----
  useEffect(() => {
    const deviceId = activeDevice?.device_id ?? 'hub-001';

    vitalsWS.connect(deviceId);
    setConnected(true);

    const unsub = vitalsWS.subscribe((data: VitalPayload) => {
      setVitals({
        heart_rate:    data.heart_rate ?? null,
        spo2:          data.spo2 ?? null,
        skin_temp_max: data.skin_temp_max ?? null,
        person_count:  data.person_count ?? null,
        fall_detected: data.fall_detected ?? false,
        timestamp:     data.timestamp,
        steps:         data.steps ?? null,
      });
    });

    return () => {
      unsub();
      vitalsWS.disconnect();
      setConnected(false);
    };
  }, [activeDevice?.device_id]);

  /**
   * Kéo xuống để làm mới dữ liệu hiển thị trên màn hình theo dõi trực tiếp.
   */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    // TODO: Fetch latest from REST API
    window.setTimeout(() => setRefreshing(false), 1000);
  }, []);

  /**
   * Xác định mã màu cảnh báo dựa trên ngưỡng SpO2 và nhịp tim đã cấu hình trong `algoSettings`.
   *
   * @param hr Nhịp tim hiện tại (bpm), hoặc `null` nếu chưa có số đo.
   * @param spo2 Nồng độ oxy máu SpO2 hiện tại (%), hoặc `null` nếu chưa có số đo.
   * @returns Mã màu hex (`#EF4444` đỏ nguy hiểm, `#F97316` cam cảnh báo, `#22C55E` xanh bình thường).
   */
  const getAlertColor = (hr: number | null, spo2: number | null): string => {
    if (spo2 !== null && spo2 < algoSettings.minSpO2) return '#EF4444';
    if (hr !== null && (hr > algoSettings.maxHeartRate || hr < algoSettings.minHeartRate)) return '#F97316';
    return '#22C55E';
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <LocalizedText style={styles.headerTitle}>Theo dõi sức khỏe</LocalizedText>
        <View style={[styles.statusDot, { backgroundColor: isConnected ? '#22C55E' : '#6B7280' }]} />
        <LocalizedText style={styles.statusText}>{isConnected ? 'Trực tiếp' : 'Ngoại tuyến'}</LocalizedText>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#3B82F6" />}
      >
        {/* Fall Alert Banner */}
        {currentVitals.fall_detected && (
          <View style={styles.alertBanner}>
            <LocalizedText style={styles.alertBannerText}>🚨 PHÁT HIỆN TÉ NGÃ!</LocalizedText>
          </View>
        )}

        {/* Vital Cards Grid */}
        <View style={styles.grid}>
          <VitalCard
            icon="heart"
            label="Nhịp tim"
            value={currentVitals.heart_rate}
            unit="bpm"
            normalRange={{ min: 60, max: 100 }}
            color="#EF4444"
          />
          {currentVitals.spo2 != null && (
            <VitalCard
              icon="water"
              label="SpO₂"
              value={currentVitals.spo2}
              unit="%"
              normalRange={{ min: 95, max: 100 }}
              color="#3B82F6"
            />
          )}
          {currentVitals.steps != null && (
            <VitalCard
              icon="footsteps"
              label="Số bước chân"
              value={currentVitals.steps}
              unit="bước"
              normalRange={{ min: 3000, max: 10000 }}
              color="#10B981"
            />
          )}
          <VitalCard
            icon="person"
            label="Phát hiện người"
            value={currentVitals.person_count}
            unit="người"
            color="#8B5CF6"
          />
        </View>

        {/* Heart Rate Chart */}
        <View style={styles.chartSection}>
          <LocalizedText style={styles.sectionTitle}>Biểu đồ nhịp tim (24h)</LocalizedText>
          <HeartRateChart />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
  headerTitle: { flex: 1, color: '#F8FAFC', fontSize: 20, fontWeight: '700' },
  statusDot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  statusText: { color: '#94A3B8', fontSize: 13 },
  content: { padding: 16, paddingBottom: 32 },
  alertBanner: {
    backgroundColor: '#EF4444',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    alignItems: 'center',
  },
  alertBannerText: { color: '#FFF', fontSize: 18, fontWeight: '800' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  chartSection: { marginTop: 24 },
  sectionTitle: { color: '#F8FAFC', fontSize: 16, fontWeight: '600', marginBottom: 12 },
});
