/**
 * TỔNG QUAN FILE: HealthChartSection.tsx (apps/mobile/src/features/health/components/HealthChartSection.tsx)
 * - Vai trò: Vẽ biểu đồ đường sóng (SVG Bezier Line Chart) trực quan hóa biến thiên nhịp tim theo giờ/ngày,
 *   vẽ 2 đường ngưỡng cảnh báo `hrMin`/`hrMax` và đánh dấu điểm dữ liệu khớp với thanh tua thời gian (Timeline Scrubber).
 * - Nơi sử dụng: Màn hình Chi tiết Sức khỏe (`HealthDetailScreen`) trong `apps/mobile` (Tác giả gốc: Phan Nguyễn Giáng My).
 * - Luồng dữ liệu: Nhận mảng `chartData`, `scrubberMinutes`, `hrMin`, `hrMax` -> tính đường cong SVG bằng `useMemo` -> render SVG hoặc Empty State.
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { View, StyleSheet, ScrollView, Dimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path, Circle, Defs, LinearGradient, Stop, Line, Text as SvgText } from 'react-native-svg';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Shadows } from '../../../theme/colors';

const SCREEN_WIDTH = Dimensions.get('window').width;

/** Cấu trúc một điểm dữ liệu trên biểu đồ nhịp tim. */
interface ChartPoint {
  /** Nhãn trục hoành hiển thị (ví dụ giờ hoặc ngày). */
  label: string;
  /** Giá trị nhịp tim (bpm) tại thời điểm đo. */
  hr: number;
  /** ID bản ghi dữ liệu gốc (tùy chọn). */
  id?: any;
  /** Mốc phút trong ngày (0..1439) dùng để đối chiếu với thanh tua thời gian. */
  minute?: number;
}

/** Props đầu vào cho component biểu đồ nhịp tim HealthChartSection. */
interface HealthChartSectionProps {
  /** Tiêu đề chính của khối biểu đồ (ví dụ: Nhịp tim theo giờ). */
  chartTitle: string;
  /** Dòng mô tả phụ hiển thị bên dưới tiêu đề. */
  chartSubtitle: string;
  /** Chuỗi giá trị nhịp tim trung bình đã định dạng để hiển thị nhanh. */
  chartAvg: string;
  /** Mảng các điểm dữ liệu nhịp tim dùng để vẽ đường sóng SVG. */
  chartData: ChartPoint[];
  /** Bản ghi sinh hiệu gần nhất với vị trí thanh tua hiện tại (nếu có). */
  closestVital?: any;
  /** Vị trí phút hiện tại trên thanh tua thời gian để đánh dấu ghim trên đồ thị. */
  scrubberMinutes?: number;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
  /** Ngưỡng nhịp tim thấp cảnh báo của bệnh nhân – dùng vẽ đường tham chiếu dưới trên biểu đồ. */
  hrMin: number;
  /** Ngưỡng nhịp tim cao cảnh báo của bệnh nhân – dùng vẽ đường tham chiếu trên trên biểu đồ. */
  hrMax: number;
}

/**
 * Biểu đồ đường sóng SVG hiển thị diễn biến nhịp tim, vạch ngưỡng tham chiếu và điểm ghim theo thanh tua thời gian.
 *
 * @param props Dữ liệu điểm nhịp tim, ngưỡng tham chiếu và thông số giao diện.
 * @returns Khối thẻ chứa biểu đồ SVG hoặc trạng thái trống khi chưa có dữ liệu.
 */
export const HealthChartSection: React.FC<HealthChartSectionProps> = React.memo(({
  chartTitle,
  chartSubtitle,
  chartAvg,
  chartData,
  closestVital,
  scrubberMinutes,
  isDarkMode,
  colors,
  hrMin,
  hrMax,
}) => {
  const [containerWidth, setContainerWidth] = useState(SCREEN_WIDTH - 64);
  const scrollRef = useRef<any>(null);

  const chartHeight = 150;
  const pointSpacing = 46;
  // Chuẩn hóa chuỗi dữ liệu biểu đồ an toàn để tránh lỗi render khi rỗng
  const safeChartData = useMemo(
    () =>
      (chartData || []).filter(
        (p) => p && typeof p.hr === 'number' && Number.isFinite(p.hr) && p.hr > 0
      ),
    [chartData]
  );
  const hasData = safeChartData.length > 0;
  const svgWidth = hasData
    ? Math.max(containerWidth, safeChartData.length * pointSpacing)
    : containerWidth;

  const padLeft = 24;
  const padRight = 24;
  const padTop = 32;
  const padBottom = 28;
  const usableW = Math.max(60, svgWidth - padLeft - padRight);
  const usableH = chartHeight - padTop - padBottom;
  const bottomY = chartHeight - padBottom;

  // Tối ưu hóa: Memoize việc tính toán đường cong SVG Bezier để không tính lại khi chỉ tua scrubber
  const { coords, linePath, areaPath, yLow, yHigh } = useMemo(() => {
    if (!hasData) {
      return { coords: [], linePath: '', areaPath: '', yLow: 0, yHigh: 0 };
    }
    const hrs = safeChartData.map((p) => p.hr);
    // Trục Y luôn bao gồm cả 2 vạch ngưỡng để vạch cảnh báo luôn hiển thị
    const minVal = Math.max(30, Math.min(...hrs, hrMin) - 8);
    const maxVal = Math.min(220, Math.max(...hrs, hrMax) + 8);
    const range = Math.max(20, maxVal - minVal);

    const baseCoords = safeChartData.map((point, idx) => {
      const x = padLeft + (safeChartData.length > 1 ? (idx / (safeChartData.length - 1)) * usableW : usableW / 2);
      const normY = (point.hr - minVal) / range;
      const y = padTop + (1 - normY) * usableH;
      return {
        x: Number.isFinite(x) ? x : padLeft,
        y: Number.isFinite(y) ? y : padTop + usableH / 2,
        hr: point.hr,
        label: point.label || '',
        id: point.id,
        minute: point.minute,
      };
    });

    let lPath = '';
    let aPath = '';
    if (baseCoords.length > 1) {
      lPath = `M ${baseCoords[0].x} ${baseCoords[0].y}`;
      for (let i = 1; i < baseCoords.length; i++) {
        const prev = baseCoords[i - 1];
        const curr = baseCoords[i];
        const cpX = (prev.x + curr.x) / 2;
        lPath += ` C ${cpX} ${prev.y}, ${cpX} ${curr.y}, ${curr.x} ${curr.y}`;
      }
      const lastX = baseCoords[baseCoords.length - 1].x;
      const firstX = baseCoords[0].x;
      aPath = `${lPath} L ${lastX} ${bottomY} L ${firstX} ${bottomY} Z`;
    } else if (baseCoords.length === 1) {
      lPath = `M ${padLeft} ${baseCoords[0].y} L ${padLeft + usableW} ${baseCoords[0].y}`;
      aPath = `${lPath} L ${padLeft + usableW} ${bottomY} L ${padLeft} ${bottomY} Z`;
    }

    const _yLow = padTop + (1 - (hrMin - minVal) / range) * usableH;
    const _yHigh = padTop + (1 - (hrMax - minVal) / range) * usableH;

    return {
      coords: baseCoords,
      linePath: lPath,
      areaPath: aPath,
      yLow: _yLow,
      yHigh: _yHigh,
    };
  }, [safeChartData, hasData, usableW, usableH, bottomY, hrMin, hrMax]);

  // Chỉ highlight duy nhất 1 điểm gần nhất với mốc scrubber thay vì mọi điểm trong +/-45 phút
  const closestIdx = useMemo(() => {
    if (!closestVital || scrubberMinutes === undefined || coords.length === 0) return -1;
    if (closestVital.id !== undefined) {
      const byId = coords.findIndex((pt) => pt.id === closestVital.id);
      if (byId !== -1) return byId;
    }
    let bestIdx = -1;
    let bestDiff = 45;
    coords.forEach((pt, idx) => {
      if (pt.minute !== undefined) {
        const diff = Math.abs(pt.minute - scrubberMinutes);
        if (diff <= bestDiff) {
          bestDiff = diff;
          bestIdx = idx;
        }
      }
    });
    return bestIdx;
  }, [coords, closestVital, scrubberMinutes]);

  // Tự động cuộn biểu đồ sức khỏe về cuối trục thời gian khi có dữ liệu mới nhất hoặc chưa chọn điểm.
  useEffect(() => {
    if (hasData && (closestIdx === coords.length - 1 || closestIdx === -1)) {
      const t = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 50);
      return () => clearTimeout(t);
    }
  }, [hasData, coords.length, closestIdx]);

  return (
    <View
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width - 32;
        if (w > 120) setContainerWidth(w);
      }}
      style={[styles.chartCard, isDarkMode && { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
    >
      <View style={styles.chartCardHeader}>
        <View style={{ flex: 1, marginRight: 8 }}>
          <Text style={[styles.chartCardTitle, isDarkMode && { color: colors.textPrimary }]}>{chartTitle}</Text>
          {chartSubtitle ? (
            <Text style={[styles.chartCardSubtitle, isDarkMode && { color: colors.textSecondary }]}>{chartSubtitle}</Text>
          ) : null}
        </View>
        <View style={styles.chartAvgBadge}>
          <Text style={styles.chartAvgText}>{chartAvg}</Text>
        </View>
      </View>

      {hasData ? (
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.barsScrollContainer}
        >
          <View>
            <Svg width={svgWidth} height={chartHeight}>
              <Defs>
                <LinearGradient id="healthDetailGrad" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#EF4444" stopOpacity={0.28} />
                  <Stop offset="100%" stopColor="#EF4444" stopOpacity={0.02} />
                </LinearGradient>
              </Defs>

              {/* Vạch ngưỡng cảnh báo nhịp tim của bệnh nhân (khớp dòng "Ngưỡng cảnh báo") */}
              {yHigh >= padTop && yHigh <= bottomY && (
                <Line
                  x1={padLeft}
                  y1={yHigh}
                  x2={svgWidth - padRight}
                  y2={yHigh}
                  stroke={isDarkMode ? '#334155' : '#E2E8F0'}
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
              )}
              {yLow >= padTop && yLow <= bottomY && (
                <Line
                  x1={padLeft}
                  y1={yLow}
                  x2={svgWidth - padRight}
                  y2={yLow}
                  stroke={isDarkMode ? '#334155' : '#E2E8F0'}
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
              )}

              {/* Vùng đổ màu gradient dưới đường cong */}
              <Path d={areaPath} fill="url(#healthDetailGrad)" />

              {/* Đường cong nhịp tim mềm mại */}
              <Path
                d={linePath}
                fill="none"
                stroke="#EF4444"
                strokeWidth={2.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Các điểm đo và nhãn */}
              {coords.map((pt, idx) => {
                const isClosest = idx === closestIdx;

                return (
                  <React.Fragment key={`pt_${idx}`}>
                    {isClosest && (
                      <Line
                        x1={pt.x}
                        y1={padTop - 6}
                        x2={pt.x}
                        y2={bottomY}
                        stroke="#EF4444"
                        strokeWidth={1.8}
                        strokeDasharray="3 3"
                        opacity={0.85}
                      />
                    )}

                    <Circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isClosest ? 5.5 : 3.5}
                      fill={isClosest ? '#DC2626' : isDarkMode ? '#F87171' : '#EF4444'}
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />

                    {isClosest ? (
                      <SvgText
                        x={pt.x}
                        y={pt.y - 12}
                        textAnchor="middle"
                        fontSize={11}
                        fontWeight="800"
                        fill={isDarkMode ? '#F87171' : '#DC2626'}
                      >
                        {pt.hr} bpm
                      </SvgText>
                    ) : (
                    <SvgText
                      x={pt.x}
                      y={pt.y - 8}
                      textAnchor="middle"
                      fontSize={9.5}
                      fontWeight="600"
                      fill={isDarkMode ? '#94A3B8' : '#64748B'}
                    >
                      {pt.hr}
                    </SvgText>
                  )}

                  <SvgText
                    x={pt.x}
                    y={bottomY + 18}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={isClosest ? '800' : '500'}
                    fill={isClosest ? (isDarkMode ? '#F87171' : '#DC2626') : isDarkMode ? '#64748B' : '#94A3B8'}
                  >
                    {pt.label}
                  </SvgText>
                </React.Fragment>
              );
            })}
          </Svg>
          </View>
        </ScrollView>
      ) : (
        <View style={styles.emptyChartBox}>
          <Ionicons name="stats-chart-outline" size={32} color={isDarkMode ? '#64748B' : '#94A3B8'} style={{ marginBottom: 6 }} />
          <Text style={[styles.emptyChartText, { color: colors.textMuted }]}>
            Chưa có dữ liệu đo để vẽ biểu đồ
          </Text>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  chartCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...Shadows.soft,
  },
  chartCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  chartCardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  chartCardSubtitle: {
    fontSize: 12,
    color: '#64748B',
  },
  chartAvgBadge: {
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  chartAvgText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563EB',
  },
  barsScrollContainer: {
    paddingVertical: 4,
  },
  emptyChartBox: {
    paddingVertical: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyChartText: {
    fontSize: 12,
    textAlign: 'center',
  },
});

export default HealthChartSection;


