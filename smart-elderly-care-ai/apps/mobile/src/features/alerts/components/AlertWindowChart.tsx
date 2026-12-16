/**
 * TỔNG QUAN FILE: AlertWindowChart.tsx (apps/mobile/src/features/alerts/components/AlertWindowChart.tsx)
 * - Vai trò: Vẽ biểu đồ SVG diễn biến Nhịp tim, SpO2 hoặc Thân nhiệt trong cửa sổ 2 phút (±60 giây quanh thời điểm cảnh báo).
 * - Nơi sử dụng: Màn hình chi tiết cảnh báo/sự cố trên `apps/mobile`.
 * - Luồng dữ liệu: Phân tích loại cảnh báo (`alert_type`) + trích xuất ngưỡng từ `message` -> gọi `vitalsApi.getHistory`
 *   lấy các mẫu trong ±60s -> downsample có giữ điểm cực trị -> vẽ đường cong SVG kèm vạch ngưỡng tham chiếu.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, ActivityIndicator } from 'react-native';
import Svg, { Path, Circle, Defs, LinearGradient, Stop, Line, Text as SvgText } from 'react-native-svg';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { vitalsApi } from '../../../services/api';
import { useDeviceStore } from '../../../store/useDeviceStore';

/** Props đầu vào cho biểu đồ cửa sổ cảnh báo AlertWindowChart. */
interface AlertWindowChartProps {
  /** Bản ghi cảnh báo chứa `alert_type`, `message`, `created_at` và `device_id`/`elderly_id`. */
  alertItem: any;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode?: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors?: any;
}

/** Cấu trúc một điểm dữ liệu đã chuẩn hóa để vẽ lên đồ thị SVG. */
interface ChartPoint {
  /** Dấu thời gian Unix (milliseconds). */
  ts: number;
  /** Giá trị sinh hiệu đo được (bpm, % hoặc °C). */
  value: number;
  /** Nhãn giờ hiển thị trên trục hoành (`HH:mm` hoặc `HH:mm:ss`). */
  label: string;
}

/**
 * Định dạng dấu thời gian Unix thành chuỗi giờ:phút hoặc giờ:phút:giây.
 *
 * @param ts Thời điểm tính theo mili-giây.
 * @param showSeconds Nếu `true` sẽ kèm cả giây (`HH:mm:ss`) khi số điểm ít.
 * @returns Chuỗi thời gian đã định dạng.
 */
function formatHm(ts: number, showSeconds: boolean): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!showSeconds) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Biểu đồ SVG trực quan hóa biến thiên chỉ số sinh hiệu trong cửa sổ ±60 giây quanh thời điểm phát sinh cảnh báo.
 *
 * @param props Dữ liệu sự cố/cảnh báo và cấu hình màu sắc giao diện.
 * @returns Khối biểu đồ SVG hoặc trạng thái đang tải / không có dữ liệu.
 */
export const AlertWindowChart: React.FC<AlertWindowChartProps> = ({
  alertItem,
  isDarkMode = false,
  colors = {},
}) => {
  const iotDevices = useDeviceStore((s) => s.iotDevices);
  const [loading, setLoading] = useState(true);
  const [points, setPoints] = useState<ChartPoint[]>([]);

  const alertType = String(alertItem?.alert_type || '').toUpperCase();
  const msg = String(alertItem?.message || '');
  const isSpo2 = alertType.includes('SPO2') || alertType.includes('HYPOXIA');
  const isTemp = alertType.includes('TEMP') || alertType === 'HIGH_FEVER';
  const isLowHr = alertType === 'BRADYCARDIA' || alertType === 'LOW_HEART_RATE';

  const metricLabel = isSpo2 ? 'SpO2 (%)' : isTemp ? 'Thân nhiệt (°C)' : 'Nhịp tim (bpm)';
  const strokeColor = isSpo2 ? '#0284C7' : isTemp ? '#EA580C' : '#EF4444';

  // Trích xuất giá trị ngưỡng cảnh báo số học (SpO2, nhiệt độ hoặc nhịp tim) từ nội dung thông báo
  const thresholdVal = useMemo(() => {
    const m = isSpo2
      ? msg.match(/(?:vượt|dưới|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2,3})\s*%/i)
      : isTemp
      ? msg.match(/(?:vượt|dưới|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2}(?:\.\d)?)\s*°?C/i)
      : msg.match(/(?:vượt|dưới|trên|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2,3})\s*(?:bpm|nhịp\/phút)/i);
    return m ? parseFloat(m[1]) : null;
  }, [msg, isSpo2, isTemp]);

  // Chuẩn hóa dấu thời gian tạo cảnh báo (milliseconds) để làm tâm cửa sổ truy vấn 2 phút
  const alertMs = useMemo(() => {
    const parsed = alertItem?.created_at ? new Date(alertItem.created_at).getTime() : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [alertItem?.created_at]);

  // Tải lịch sử sinh hiệu quanh mốc cảnh báo và hủy cập nhật state nếu component unmount trước khi API phản hồi
  useEffect(() => {
    let active = true;
    // Truy vấn dữ liệu sinh hiệu từ thiết bị trong hai phút quanh cảnh báo và lấy mẫu giữ lại điểm cực trị
    const loadWindow = async () => {
      setLoading(true);
      // Gọi API lấy dữ liệu sinh hiệu, xử lý điểm biểu đồ và xóa rỗng dữ liệu nếu truy vấn gặp lỗi
      try {
        const startMs = alertMs - 60_000;
        const endMs = alertMs + 60_000;
        const vnDate = new Date(alertMs + 7 * 3600_000).toISOString().slice(0, 10);

        // Té ngã do camera báo: lấy số đo từ vòng đeo của người đó, không phải từ camera.
        const isCameraAlert = alertType.includes('FALL_DETECTED');
        let deviceId = alertItem?.device_id && !isCameraAlert ? String(alertItem.device_id) : '';
        if (!deviceId && alertItem?.elderly_id) {
          const matched = iotDevices.find(
            (d: any) => String(d.elderly_id) === String(alertItem.elderly_id) && d.type !== 'CAMERA'
          );
          if (matched) deviceId = String(matched.id || matched.deviceId || '');
        }
        if (!deviceId && isCameraAlert) {
          if (active) setPoints([]);
          return;
        }
        if (!deviceId) deviceId = 'BLE_BAND_001';

        const res = await vitalsApi.getHistory(
          deviceId,
          500,
          vnDate,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString()
        );
        const rows = Array.isArray(res?.data) ? res.data : [];

        const rawPoints: { ts: number; value: number }[] = [];
        for (const r of rows) {
          const rawTime = r?.time || r?.timestamp || r?.created_at;
          const ts = typeof rawTime === 'number' ? rawTime : new Date(rawTime).getTime();
          if (!Number.isFinite(ts) || ts < startMs || ts > endMs) continue;

          const val = isSpo2
            ? Number(r?.spo2)
            : isTemp
            ? Number(r?.skin_temp_max ?? r?.body_temp)
            : Number(r?.heart_rate);
          if (Number.isFinite(val) && val > 0) {
            rawPoints.push({ ts, value: isTemp ? Number(val.toFixed(1)) : Math.round(val) });
          }
        }

        rawPoints.sort((a, b) => a.ts - b.ts);

        // Downsample while always preserving the consecutive points around the extreme value
        let sampled = rawPoints;
        if (rawPoints.length > 10) {
          let extremeIdx = 0;
          for (let i = 1; i < rawPoints.length; i++) {
            if (isSpo2 || isLowHr ? rawPoints[i].value < rawPoints[extremeIdx].value : rawPoints[i].value > rawPoints[extremeIdx].value) {
              extremeIdx = i;
            }
          }
          const picked = new Set<number>([0, rawPoints.length - 1]);
          for (let offset = -2; offset <= 1; offset++) {
            const idx = extremeIdx + offset;
            if (idx >= 0 && idx < rawPoints.length) picked.add(idx);
          }
          const step = (rawPoints.length - 1) / 5;
          for (let k = 1; k < 5; k++) picked.add(Math.round(k * step));
          sampled = Array.from(picked)
            .sort((a, b) => a - b)
            .map((idx) => rawPoints[idx]);
        }

        const formatted = sampled.map((p) => ({
          ts: p.ts,
          value: p.value,
          label: formatHm(p.ts, sampled.length <= 6),
        }));

        if (active) setPoints(formatted);
      } catch {
        if (active) setPoints([]);
      } finally {
        if (active) setLoading(false);
      }
    };
    loadWindow();
    return () => {
      active = false;
    };
  }, [alertItem?.id, alertItem?.device_id, alertItem?.elderly_id, alertMs, isSpo2, isTemp, isLowHr, iotDevices]);

  // Tính toán tọa độ điểm SVG, đường ngưỡng và đường gấp khúc biểu đồ sinh hiệu quanh cảnh báo
  const chart = useMemo(() => {
    // Trả về null khi chưa có điểm dữ liệu sinh hiệu hợp lệ để tránh tính toán trục tọa độ SVG bị lỗi
    if (points.length === 0) return null;
    const width = 280;
    const height = 118;
    const padX = 20;
    const padTop = 20;
    const padBottom = 22;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;

    const vals = points.map((p) => p.value);
    if (thresholdVal !== null) vals.push(thresholdVal);
    const minV = Math.min(...vals) - (isTemp ? 0.5 : 4);
    const maxV = Math.max(...vals) + (isTemp ? 0.5 : 4);
    const span = Math.max(maxV - minV, 1);

    const coords = points.map((p, i) => {
      const x = points.length === 1 ? width / 2 : padX + (i / (points.length - 1)) * plotW;
      const y = padTop + (1 - (p.value - minV) / span) * plotH;
      return { ...p, x, y };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath =
      coords.length > 1
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
        : '';
    const thresholdY =
      thresholdVal !== null ? padTop + (1 - (thresholdVal - minV) / span) * plotH : null;

    return { width, height, padX, padTop, plotH, coords, linePath, areaPath, thresholdY };
  }, [points, thresholdVal, isTemp]);

  return (
    <View
      style={[
        styles.container,
        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={[styles.title, isDarkMode && { color: colors.textPrimary || '#F8FAFC' }]}>
          Biểu đồ đoạn cảnh báo ({formatHm(alertMs - 60_000, false)} - {formatHm(alertMs + 60_000, false)})
        </Text>
        <Text style={[styles.unit, { color: strokeColor }]}>{metricLabel}</Text>
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="small" color={strokeColor} />
          <Text style={[styles.emptyText, isDarkMode && { color: '#94A3B8' }]}>
            Đang tải dữ liệu đoạn ±1 phút...
          </Text>
        </View>
      ) : !chart ? (
        <View style={styles.centerBox}>
          <Text style={[styles.emptyText, isDarkMode && { color: '#94A3B8' }]}>
            Không có điểm dữ liệu cảm biến trong khoảng ±1 phút quanh thời điểm cảnh báo.
          </Text>
        </View>
      ) : (
        <Svg width="100%" height={chart.height} viewBox={`0 0 ${chart.width} ${chart.height}`}>
          <Defs>
            <LinearGradient id="alertAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
              <Stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
            </LinearGradient>
          </Defs>

          {chart.thresholdY !== null && (
            <>
              <Line
                x1={chart.padX}
                y1={chart.thresholdY}
                x2={chart.width - chart.padX}
                y2={chart.thresholdY}
                stroke="#F59E0B"
                strokeWidth={1}
                strokeDasharray="4,3"
              />
              <SvgText
                x={chart.width - chart.padX}
                y={chart.thresholdY - 4}
                fontSize="8.5"
                fontWeight="600"
                fill="#D97706"
                textAnchor="end"
              >
                Ngưỡng {thresholdVal}
              </SvgText>
            </>
          )}

          {chart.areaPath ? <Path d={chart.areaPath} fill="url(#alertAreaGrad)" /> : null}
          {chart.coords.length > 1 ? (
            <Path d={chart.linePath} fill="none" stroke={strokeColor} strokeWidth={2.2} />
          ) : null}

          {chart.coords.map((c, idx) => {
            const isAlertPoint =
              thresholdVal !== null &&
              (isSpo2 || isLowHr ? c.value < thresholdVal : c.value > thresholdVal);
            return (
              <React.Fragment key={`${c.ts}_${idx}`}>
                <Circle
                  cx={c.x}
                  cy={c.y}
                  r={isAlertPoint ? 4.2 : 3.2}
                  fill={isAlertPoint ? strokeColor : '#FFFFFF'}
                  stroke={strokeColor}
                  strokeWidth={2}
                />
                <SvgText
                  x={c.x}
                  y={c.y - 7}
                  fontSize="9"
                  fontWeight={isAlertPoint ? '700' : '600'}
                  fill={isDarkMode ? '#E2E8F0' : '#334155'}
                  textAnchor="middle"
                >
                  {c.value}
                </SvgText>
                {(idx === 0 || idx === chart.coords.length - 1 || idx % 2 === 0) && (
                  <SvgText
                    x={c.x}
                    y={chart.height - 5}
                    fontSize="8"
                    fill={isDarkMode ? '#94A3B8' : '#64748B'}
                    textAnchor="middle"
                  >
                    {c.label}
                  </SvgText>
                )}
              </React.Fragment>
            );
          })}
        </Svg>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: 10,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
    gap: 8,
  },
  title: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#1E293B',
    flex: 1,
  },
  unit: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  centerBox: {
    height: 88,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  emptyText: {
    fontSize: 11.5,
    color: '#64748B',
    textAlign: 'center',
  },
});
