/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthDetailHelpers.ts (apps/mobile/src/features/health/screens)
 * ============================================================================
 * - Vai trò: Tập hợp các hàm thuần tính toán dữ liệu và ánh xạ thiết bị cho màn hình `HealthDetailScreen`.
 * - Ai gọi / Nơi sử dụng: `HealthDetailScreen.tsx`.
 * - Các nhóm hàm chính:
 *   1. Chuẩn hóa & ánh xạ vòng đeo tay 1-1: `normalizeStr`, `isSmartbandDevice`, `findAssignedBand`.
 *   2. Trạng thái & tùy chọn ngày: `buildDateOptions`, `computeBandDisplayStatus`.
 *   3. Tiền xử lý & tìm mốc tua timeline: `parseDayVitals`, `findClosestVital` (lệch <= ±180p, nối gói live <= 2p).
 *   4. Tổng hợp biểu đồ & trung bình: `buildChartDataForDay` (giới hạn <= 30 điểm), `computeDailyAvgHR`,
 *      `computeWeekData`, `computeDailySteps`.
 */
// Cung cấp các hàm tiện ích chuẩn hóa tiếng Việt, ghép đúng vòng đeo tay theo bệnh nhân và xử lý dữ liệu ngày.
import { formatDateYMD, getTodayStr } from '../components/health/useHealthTabConfig';

/** Chuẩn hóa chuỗi tiếng Việt về chữ thường không dấu (chuyển `đ -> d`) để đối chiếu tên người đeo. */
export function normalizeStr(s: any) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

/** Kiểm tra một thiết bị IoT có phải vòng đeo tay thông minh / smartwatch không dựa theo type, icon và tên. */
export function isSmartbandDevice(d: any) {
  if (!d) return false;
  const type = String(d.type || '').toLowerCase();
  const icon = String(d.icon || '').toLowerCase();
  const name = String(d.name || '').toLowerCase();
  const devType = String(d.device_type || '').toLowerCase();
  return (
    type === 'watch' ||
    type === 'smartband' ||
    type === 'band' ||
    icon === 'watch' ||
    devType.includes('band') ||
    devType.includes('watch') ||
    name.includes('smartband') ||
    name.includes('smart band') ||
    name.includes('band') ||
    name.includes('xiaomi') ||
    name.includes('vòng') ||
    name.includes('đồng hồ')
  );
}

/**
 * Xác định duy nhất vòng đeo tay BLE được gán cho bệnh nhân đang chọn (ưu tiên `elderly_id`, sau đó `wearer_name`,
 * cuối cùng chỉ fallback cho người cao tuổi đầu tiên nếu vòng chưa gán tên/ID để tránh trộn dữ liệu giữa các cụ).
 */
export function findAssignedBand(
  iotDevices: any[],
  selectedPatientId: any,
  currentPatient: any,
  patientDisplayName: string,
  patientsList: any[]
) {
  const pName = normalizeStr(patientDisplayName);
  const pId = String(selectedPatientId || currentPatient?.id || currentPatient?.elderly_id || '');

  const bands = (iotDevices || []).filter(isSmartbandDevice);
  // Trả về null ngay khi không có thiết bị vòng đeo tay nào nhằm tránh gán nhầm dữ liệu sức khỏe của cụ khác.
  if (bands.length === 0) return null;

  // 1. Khớp theo ID người cao tuổi
  const matchById = bands.find(
    (d: any) => Boolean(d.elderly_id && pId && String(d.elderly_id).toLowerCase() === pId.toLowerCase())
  );
  if (matchById) return matchById;

  // 2. Khớp theo tên người đeo (wearer_name)
  if (pName) {
    const matchByName = bands.find((d: any) => Boolean(d.wearer_name && normalizeStr(d.wearer_name) === pName));
    if (matchByName) return matchByName;
  }

  // 3. Fallback cho người cao tuổi đầu tiên (nếu có vòng chưa gán trong nhà)
  const isFirstPatient =
    !patientsList || patientsList.length === 0 || (patientsList[0]?.id && String(patientsList[0].id) === pId);

  if (isFirstPatient && bands.length > 0) {
    const candidate = bands.find((d: any) => {
      if (!d.wearer_name && !d.elderly_id) return true;
      if (d.wearer_name && pName && normalizeStr(d.wearer_name) === pName) return true;
      return false;
    });
    return candidate || (bands.length === 1 && !bands[0].wearer_name ? bands[0] : null);
  }

  return null;
}

/** Tạo 4 chip chọn ngày nhanh gần nhất (Hôm nay, Hôm qua, 2 ngày trước, 3 ngày trước) theo `YYYY-MM-DD`. */
export function buildDateOptions() {
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  const twoDaysAgo = new Date(Date.now() - 86400000 * 2);
  const threeDaysAgo = new Date(Date.now() - 86400000 * 3);

  return [
    { label: 'Hôm nay', sub: `${today.getDate()}/${today.getMonth() + 1}`, value: formatDateYMD(today) },
    { label: 'Hôm qua', sub: `${yesterday.getDate()}/${yesterday.getMonth() + 1}`, value: formatDateYMD(yesterday) },
    { label: '2 ngày trước', sub: `${twoDaysAgo.getDate()}/${twoDaysAgo.getMonth() + 1}`, value: formatDateYMD(twoDaysAgo) },
    { label: '3 ngày trước', sub: `${threeDaysAgo.getDate()}/${threeDaysAgo.getMonth() + 1}`, value: formatDateYMD(threeDaysAgo) },
  ];
}

/** Tính trạng thái khớp luồng WebSocket hiện tại, chuỗi hiển thị % pin và cờ phát hiện té ngã từ vòng tay. */
export function computeBandDisplayStatus(assignedBand: any, currentVitals: any) {
  const isCurrentMatching = Boolean(
    assignedBand &&
      (currentVitals as any)?.device_id &&
      (String((currentVitals as any)?.device_id).toLowerCase() === String(assignedBand.deviceId || '').toLowerCase() ||
        String((currentVitals as any)?.device_id).toLowerCase() === String(assignedBand.id || '').toLowerCase()) &&
      currentVitals.bracelet_connected !== false
  );
  const batteryDisplay = assignedBand
    ? isCurrentMatching && currentVitals.bracelet_battery !== null && currentVitals.bracelet_battery !== undefined
      ? `${currentVitals.bracelet_battery}%`
      : assignedBand.isOnline
      ? `${(assignedBand as any).batteryLevel || 85}%`
      : 'Ngoại tuyến'
    : 'Chưa gán vòng';
  const isFallDetected = Boolean(isCurrentMatching && currentVitals.fall_detected);
  return { isCurrentMatching, batteryDisplay, isFallDetected };
}

/** Tiền xử lý mảng bản ghi trong ngày một lần để gắn sẵn `_minutes` (0..1439) và nhãn `_label` (`HH:MM`). */
export function parseDayVitals(dayVitals: any[]) {
  if (!dayVitals || dayVitals.length === 0) return [];
  return dayVitals.map((v) => {
    const rawDate = v.recorded_at || v.time || v.created_at;
    const d = rawDate ? new Date(rawDate) : null;
    const isValid = Boolean(d && !isNaN(d.getTime()));
    return {
      ...v,
      _minutes: isValid && d ? d.getHours() * 60 + d.getMinutes() : -1,
      _label: isValid && d ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '--:--',
    };
  });
}

/**
 * Tìm bản ghi sinh hiệu gần nhất với mốc phút đang tua (`scrubberMinutes`), giới hạn trong cửa sổ ±180 phút;
 * tự động ghép/bổ sung bản tin WebSocket trực tiếp nếu bản tin còn mới dưới 2 phút.
 */
export function findClosestVital(
  parsedDayVitals: any[],
  scrubberMinutes: number,
  selectedDate: string,
  currentVitals: any,
  assignedBand: any
) {
  const isToday = selectedDate === getTodayStr();
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  // Nếu đang xem hôm nay mà tua vào thời điểm tương lai -> chưa có dữ liệu
  if (isToday && scrubberMinutes > nowMinutes) return null;

  let best: any = null;
  let minDiff = 999999;
  if (parsedDayVitals && parsedDayVitals.length > 0) {
    for (let i = 0; i < parsedDayVitals.length; i++) {
      const v = parsedDayVitals[i];
      const vMinutes = v._minutes;
      if (vMinutes < 0) continue;
      if (isToday && vMinutes > nowMinutes) continue;

      const diff = Math.abs(vMinutes - scrubberMinutes);
      // Gắn kết nếu bản ghi nằm trong khoảng +-180 phút (3 tiếng) quanh giờ tua (ưu tiên mẫu mới nhất khi cùng phút)
      if (diff <= minDiff && diff <= 180) {
        minDiff = diff;
        best = v;
      }
    }
    // Nếu là ngày trong quá khứ có dữ liệu mà chưa khớp nấc tua thì chọn bản ghi gần nhất trong ngày
    if (!best && !isToday && parsedDayVitals.length > 0) {
      best = parsedDayVitals[parsedDayVitals.length - 1];
    }
  }

  // Chỉ dùng giá trị sinh hiệu real-time từ WebSocket nếu bản tin THỰC SỰ MỚI (trong vòng 2 phút) và đúng thiết bị
  const isLiveFresh = (() => {
    if (!assignedBand || !currentVitals?.heart_rate || currentVitals.bracelet_connected === false) return false;
    const curDev = String((currentVitals as any)?.device_id || '').toLowerCase();
    const assDev = String(assignedBand.deviceId || (assignedBand as any).device_id || assignedBand.id || '').toLowerCase();
    if (!curDev || !assDev || (curDev !== assDev && !curDev.includes(assDev) && !assDev.includes(curDev))) {
      return false;
    }
    const vTime = (currentVitals as any)?.time || (currentVitals as any)?.recorded_at || currentVitals?.timestamp;
    if (!vTime) return false;
    const timeMs = typeof vTime === 'number' ? vTime : new Date(vTime).getTime();
    if (isNaN(timeMs)) return false;
    return Math.abs(Date.now() - timeMs) <= 2 * 60 * 1000;
  })();

  if (!best && isToday && Math.abs(scrubberMinutes - nowMinutes) <= 60 && isLiveFresh) {
    return {
      id: 'realtime_live',
      time: now.toISOString(),
      recorded_at: now.toISOString(),
      heart_rate: currentVitals.heart_rate,
      spo2: currentVitals.spo2,
      steps: (currentVitals as any)?.steps,
      fall_detected: currentVitals.fall_detected,
      activity_state: (currentVitals as any)?.activity_state || 'Sinh hoạt',
      sound_state: (currentVitals as any)?.acoustic_status || 'Bình thường',
    };
  }

  if (best && isToday && Math.abs(scrubberMinutes - nowMinutes) <= 60 && isLiveFresh) {
    return {
      ...best,
      steps: best.steps ?? (currentVitals as any)?.steps ?? null,
      activity_state: best.activity_state || (currentVitals as any)?.activity_state || 'Sinh hoạt',
    };
  }

  return best;
}

/** Lấy mẫu đều tối đa 30 điểm dữ liệu trong ngày để vẽ biểu đồ đường mượt (60fps) và luôn giữ điểm cuối. */
export function buildChartDataForDay(parsedDayVitals: any[]) {
  if (!parsedDayVitals || parsedDayVitals.length === 0) return [];

  const step = Math.max(1, Math.ceil(parsedDayVitals.length / 30));
  const sampled: any[] = [];
  for (let i = 0; i < parsedDayVitals.length; i += step) {
    sampled.push(parsedDayVitals[i]);
  }
  const lastItem = parsedDayVitals[parsedDayVitals.length - 1];
  if (sampled[sampled.length - 1]?.id !== lastItem?.id) {
    sampled.push(lastItem);
  }

  return sampled.map((v) => ({
    id: v.id,
    label: v._label,
    hr: v.heart_rate,
    spo2: v.spo2,
    temp: v.body_temp ?? v.skin_temp_max,
    activity: v.activity || v.activity_state || 'Sinh hoạt',
    minute: v._minutes >= 0 ? v._minutes : 0,
  }));
}

/** Tính nhịp tim trung bình trong ngày (bpm) từ các bản ghi có `heart_rate` dạng số. */
export function computeDailyAvgHR(dayVitals: any[]) {
  if (!dayVitals || dayVitals.length === 0) return '--';
  const valid = dayVitals.filter((v) => typeof v.heart_rate === 'number');
  if (valid.length === 0) return '--';
  const sum = valid.reduce((acc, cur) => acc + cur.heart_rate, 0);
  return `${Math.round(sum / valid.length)} bpm`;
}

/** Tổng hợp chỉ số trung bình Nhịp tim, SpO2, Bước chân và mảng điểm biểu đồ cho chế độ xem 7/30 ngày. */
export function computeWeekData(rangeVitals: any[]) {
  const list = rangeVitals && Array.isArray(rangeVitals) && rangeVitals.length > 0 ? rangeVitals : [];
  const validHR = list.map((v) => v.heartRate ?? v.heart_rate).filter((h) => typeof h === 'number' && h > 0);
  const validSpO2 = list.map((v) => v.spo2).filter((s) => typeof s === 'number' && s > 0);
  const validSteps = list.map((v) => v.steps).filter((s) => typeof s === 'number' && s > 0);

  const avgHR = validHR.length > 0 ? (validHR.reduce((a, b) => a + b, 0) / validHR.length).toFixed(1) : '--';
  const avgSpO2 = validSpO2.length > 0 ? Math.round(validSpO2.reduce((a, b) => a + b, 0) / validSpO2.length).toString() : '--';
  const avgSteps = validSteps.length > 0 ? Math.round(validSteps.reduce((a, b) => a + b, 0) / validSteps.length).toLocaleString() : '--';

  const chart = list.map((v) => {
    let label = '';
    if (v.date) {
      const parts = String(v.date).split('-');
      label = parts.length === 3 ? `${parts[2]}/${parts[1]}` : String(v.date);
    } else {
      const rawDate = v.recorded_at || v.time || v.created_at;
      const d = rawDate ? new Date(rawDate) : new Date();
      label = `${d.getDate()}/${d.getMonth() + 1}`;
    }
    return {
      label,
      hr: v.heartRate ?? v.heart_rate ?? 0,
    };
  });

  return { avgHR, avgSpO2, avgSteps, chart };
}

/** Tính số bước chân cao nhất trong ngày (lấy `max` giữa lịch sử ngày và giá trị realtime hôm nay từ đúng vòng tay). */
export function computeDailySteps(dayVitals: any[], selectedDate: string, assignedBand: any, currentVitals: any) {
  const dayStepValues = (dayVitals || [])
    .map((v: any) => v?.steps)
    .filter((s: any) => typeof s === 'number' && s >= 0);
  const maxDay = dayStepValues.length > 0 ? Math.max(...dayStepValues) : null;
  const isToday = selectedDate === getTodayStr();
  const liveSteps = (currentVitals as any)?.steps;
  if (isToday && assignedBand && typeof liveSteps === 'number' && liveSteps >= 0) {
    return maxDay !== null ? Math.max(maxDay, liveSteps) : liveSteps;
  }
  return maxDay;
}
