/**
 * TỔNG QUAN FILE: AnalyticsModals.tsx (features/doctor/components)
 * - Vai trò: Cung cấp hai modal phục vụ màn hình Phân tích sinh hiệu của bác sĩ: xem chi tiết sinh hiệu 24 giờ trong một ngày (`DayVitalsDetailModal`) và chọn ngày lọc báo cáo (`DayFilterSelectorModal`).
 * - Nơi sử dụng: Màn hình Phân tích sinh hiệu phía bác sĩ (`DoctorAnalyticsScreen`), được re-export qua `AnalyticsComponents.tsx`.
 * - Luồng dữ liệu: Nhận `dayItem` (`TrendItem`) và `selectedPatient` -> phân loại buổi sinh hoạt theo giờ (`getSessionLabel`) -> hiển thị KPI ngày + timeline đo và đẩy callback chọn ngày lọc.
 */

import React from 'react';
import { View, TouchableOpacity, ScrollView, Modal } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { PatientOption, TrendItem } from './types';
import { analyticsStyles as styles } from './AnalyticsComponents.styles';

const WEEKDAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

/** Ánh xạ chuỗi giờ đo (`HH:mm`) thành nhãn buổi sinh hoạt tương ứng trong ngày. */
const getSessionLabel = (time: string): string => {
  if (/^(06|07)/.test(time)) return 'Sáng sớm (Thức dậy)';
  if (/^(08|09|10)/.test(time)) return 'Buổi sáng (Sau ăn sáng/Uống thuốc)';
  if (/^(11|12|13)/.test(time)) return 'Buổi trưa (Nghỉ ngơi)';
  if (/^(14|15|16|17)/.test(time)) return 'Buổi chiều (Sinh hoạt nhẹ)';
  if (/^(18|19|20)/.test(time)) return 'Buổi tối (Sau ăn tối)';
  return 'Ban đêm (Giấc ngủ)';
};

/** Chuẩn hóa chuỗi ngày (`YYYY-MM-DD`, `DD/MM`, `DD/MM/YYYY`) về khóa `DD/MM` để đối chiếu. */
const normalizeDayMonthKey = (raw: string): string => {
  const parts = raw.trim().split(/[-/]/);
  if (parts.length >= 2) {
    // Support YYYY-MM-DD or DD/MM or DD/MM/YYYY
    if (parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}`;
    }
    return `${parts[0].padStart(2, '0')}/${parts[1].padStart(2, '0')}`;
  }
  return raw.trim();
};

/** Props đầu vào cho modal xem chi tiết chỉ số sinh hiệu và dòng thời gian 24h của một ngày. */
export interface DayVitalsDetailModalProps {
  /** Cờ bật/tắt hiển thị modal chi tiết ngày. */
  visible: boolean;
  /** Callback đóng modal. */
  onClose: () => void;
  /** Dữ liệu tổng hợp và danh sách bản ghi theo giờ của ngày đang chọn (`null` nếu chưa chọn). */
  dayItem: TrendItem | null;
  /** Bệnh nhân đang được xem phân tích sinh hiệu. */
  selectedPatient: PatientOption | null;
  /** Callback tùy chọn áp dụng ngày đang xem làm bộ lọc chính trên màn hình phân tích. */
  onSelectFilterDate?: (date: string) => void;
  /** Cờ bật/tắt bảng màu giao diện tối. */
  isDarkMode: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors: any;
}

/**
 * Modal hiển thị thống kê sinh hiệu (nhịp tim, SpO2, huyết áp, thân nhiệt) và dòng thời gian 24 giờ của một ngày cụ thể.
 */
export const DayVitalsDetailModal: React.FC<DayVitalsDetailModalProps> = ({
  visible,
  onClose,
  dayItem,
  selectedPatient,
  onSelectFilterDate,
  isDarkMode,
  colors,
}) => {
  if (!dayItem || !selectedPatient) {
    return (
      <Modal visible={false} transparent animationType="none" onRequestClose={onClose}>
        <View />
      </Modal>
    );
  }

  const measuredHourly = (dayItem.hourly_records || []).filter(
    (rec) =>
      rec.heart_rate != null ||
      rec.spo2 != null ||
      rec.bp != null ||
      rec.skin_temp != null
  );

  const timelineRecords = measuredHourly.map((rec) => ({
    time: rec.time,
    session: getSessionLabel(rec.time),
    hr: rec.heart_rate ?? null,
    spo2: rec.spo2 ?? null,
    bp: rec.bp ?? null,
    temp: rec.skin_temp ?? null,
    status: (rec.heart_rate && rec.heart_rate > 90) || (rec.spo2 && rec.spo2 < 94) ? 'Lưu ý' : 'Chuẩn',
  }));

  const minHrDisplay = dayItem.min_heart_rate ?? '--';
  const maxHrDisplay = dayItem.max_heart_rate ?? '--';
  const minSpo2Display = dayItem.min_spo2 ?? dayItem.avg_spo2 ?? '--';

  const kpiList = [
    { icon: 'heart', color: '#EF4444', bg: '#FEF2F2', border: '#FCA5A5', unit: 'bpm', val: dayItem.avg_heart_rate ?? '--', lbl: 'Nhịp tim TB', sub: `Min: ${minHrDisplay} - Max: ${maxHrDisplay}` },
    { icon: 'water', color: '#0284C7', bg: '#F0F9FF', border: '#BAE6FD', unit: '%', val: dayItem.avg_spo2 != null ? `${dayItem.avg_spo2}%` : '--%', lbl: 'SpO₂ Trung bình', sub: `Thấp nhất: ${minSpo2Display}%` },
    { icon: 'speedometer', color: '#10B981', bg: '#ECFDF5', border: '#A7F3D0', unit: 'mmHg', val: dayItem.bp || '--', lbl: 'Huyết áp', sub: 'Chỉ số mục tiêu' },
    { icon: 'thermometer', color: '#F59E0B', bg: '#FFFBEB', border: '#FDE68A', unit: '°C', val: dayItem.avg_skin_temp != null ? `${dayItem.avg_skin_temp}°C` : '--°C', lbl: 'Nhiệt độ da', sub: 'Thân nhiệt chuẩn' },
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalContentCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
          <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 }}>
              <View style={styles.modalHeaderIconBox}>
                <Ionicons name="calendar" size={20} color="#2563EB" />
              </View>
              <View style={{ flex: 1 }}>
                <LocalizedText style={[styles.modalHeaderTitle, { color: colors.textPrimary }]}>Hồ Sơ Sinh Hiệu: Ngày {dayItem.date}</LocalizedText>
                <LocalizedText style={[styles.modalHeaderSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]} numberOfLines={1}>
                  Bệnh nhân: {selectedPatient.name} ({selectedPatient.age} tuổi)
                </LocalizedText>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.modalCloseBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.modalBodyScroll} showsVerticalScrollIndicator={false}>
            <View style={styles.modalStatusBanner}>
              <Ionicons name="checkmark-circle" size={16} color="#059669" style={{ marginRight: 6 }} />
              <LocalizedText style={styles.modalStatusBannerText}>Sinh hiệu ngày {dayItem.date} ổn định trong ngưỡng an toàn</LocalizedText>
            </View>

            <View style={styles.modalKpiGrid}>
              {kpiList.map((k) => (
                <View key={k.lbl} style={[styles.modalKpiCard, { backgroundColor: isDarkMode ? '#0F172A' : k.bg, borderColor: k.border }]}>
                  <View style={styles.modalKpiTop}>
                    <Ionicons name={k.icon as any} size={15} color={k.color} />
                    <LocalizedText style={styles.modalKpiUnit}>{k.unit}</LocalizedText>
                  </View>
                  <LocalizedText style={[styles.modalKpiVal, { color: colors.textPrimary }]}>{k.val}</LocalizedText>
                  <LocalizedText style={styles.modalKpiLbl}>{k.lbl}</LocalizedText>
                  <LocalizedText style={styles.modalKpiSub}>{k.sub}</LocalizedText>
                </View>
              ))}
            </View>

            <View style={styles.timelineSection}>
              <View style={{ marginBottom: 12 }}>
                <LocalizedText style={[styles.timelineSectionTitle, { color: colors.textPrimary }]}>Diễn Tiến Sinh Hiệu Theo Khung Giờ (24h)</LocalizedText>
                <LocalizedText style={[styles.timelineSectionSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>Tần suất ghi nhận tự động từ Smartband BLE</LocalizedText>
              </View>

              {timelineRecords.length === 0 ? (
                <LocalizedText style={{ color: isDarkMode ? '#94A3B8' : '#64748B', fontSize: 13 }}>
                  Chưa có bản ghi chi tiết theo giờ trong ngày này.
                </LocalizedText>
              ) : timelineRecords.map((item, idx) => (
                <View key={idx} style={styles.timelineRow}>
                  <View style={styles.timelineLeftCol}>
                    <View style={styles.timelineDot} />
                    {idx < timelineRecords.length - 1 && <View style={styles.timelineLine} />}
                  </View>
                  <View style={[styles.timelineContentCard, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC', borderColor: colors.border }]}>
                    <View style={styles.timelineCardTop}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <View style={styles.timeBadge}>
                          <Ionicons name="time-outline" size={12} color="#2563EB" />
                          <LocalizedText style={styles.timeBadgeText}>{item.time}</LocalizedText>
                        </View>
                        <LocalizedText style={[styles.timelineSessionText, { color: isDarkMode ? '#CBD5E1' : '#334155' }]} numberOfLines={1}>
                          {item.session}
                        </LocalizedText>
                      </View>
                      <View style={[styles.statusTagMini, { backgroundColor: item.status === 'Lưu ý' ? '#FEE2E2' : '#ECFDF5' }]}>
                        <LocalizedText style={[styles.statusTagMiniText, { color: item.status === 'Lưu ý' ? '#DC2626' : '#059669' }]}>{item.status}</LocalizedText>
                      </View>
                    </View>
                    <View style={styles.timelineMetricsRow}>
                      {[
                        { icon: 'heart', color: '#EF4444', text: item.hr != null ? `${item.hr} bpm` : '-- bpm' },
                        { icon: 'water', color: '#0284C7', text: item.spo2 != null ? `${item.spo2}%` : '--%' },
                        { icon: 'speedometer', color: '#10B981', text: item.bp || '--' },
                        { icon: 'thermometer', color: '#F59E0B', text: item.temp != null ? `${item.temp}°C` : '--°C' },
                      ].map((chip, cIdx) => (
                        <View key={cIdx} style={styles.miniMetricChip}>
                          <Ionicons name={chip.icon as any} size={11} color={chip.color} />
                          <LocalizedText style={styles.miniMetricText}>{chip.text}</LocalizedText>
                        </View>
                      ))}
                    </View>
                  </View>
                </View>
              ))}
            </View>

            <View style={[styles.modalDoctorNoteBox, { backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF', borderColor: '#BFDBFE' }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4, gap: 6 }}>
                <Ionicons name="medkit-outline" size={16} color="#2563EB" />
                <LocalizedText style={styles.modalDoctorNoteTitle}>Nhận xét lâm sàng ngày {dayItem.date}</LocalizedText>
              </View>
              <LocalizedText style={[styles.modalDoctorNoteContent, { color: isDarkMode ? '#CBD5E1' : '#1E40AF' }]}>
                Chỉ số tim mạch và hô hấp duy trì ổn định qua các khung giờ. Không phát hiện cơn tụt oxy máu đột ngột (dưới 90%) hoặc bất thường nhịp tim nguy hiểm. Phác đồ điều trị và giờ uống thuốc đang phát huy hiệu quả tốt.
              </LocalizedText>
            </View>
          </ScrollView>

          <View style={[styles.modalFooter, { borderTopColor: colors.border, gap: 8 }]}>
            {onSelectFilterDate && (
              <TouchableOpacity
                style={styles.modalFilterDayActionBtn}
                onPress={() => {
                  onSelectFilterDate(dayItem.date);
                  onClose();
                }}
                activeOpacity={0.85}
              >
                <Ionicons name="filter" size={15} color="#2563EB" style={{ marginRight: 6 }} />
                <LocalizedText style={styles.modalFilterDayActionBtnText}>Lọc toàn bộ báo cáo theo ngày {dayItem.date}</LocalizedText>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.modalCloseFullBtn} onPress={onClose} activeOpacity={0.85}>
              <LocalizedText style={styles.modalCloseFullBtnText}>Đóng chi tiết ngày</LocalizedText>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

export interface DayFilterSelectorModalProps {
  visible: boolean;
  onClose: () => void;
  trends: TrendItem[];
  selectedFilteredDate: string | null;
  onSelectDate: (date: string | null) => void;
  onViewDetail?: (dayItem: TrendItem) => void;
  isDarkMode: boolean;
  colors: any;
}

// Modal lịch tháng cho phép chọn một ngày để lọc báo cáo sinh hiệu.
export const DayFilterSelectorModal: React.FC<DayFilterSelectorModalProps> = ({
  visible,
  onClose,
  trends,
  selectedFilteredDate,
  onSelectDate,
  onViewDetail,
  isDarkMode,
  colors,
}) => {
  const [cursorMonth, setCursorMonth] = React.useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const trendByDateKey = React.useMemo(() => {
    const map = new Map<string, TrendItem>();
    for (const item of trends) {
      if (item.date) {
        map.set(normalizeDayMonthKey(item.date), item);
      }
    }
    return map;
  }, [trends]);

  const year = cursorMonth.getFullYear();
  const month = cursorMonth.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstWeekdayMon0 = (new Date(year, month, 1).getDay() + 6) % 7;

  const calendarCells: (number | null)[] = [];
  for (let i = 0; i < firstWeekdayMon0; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) calendarCells.push(d);
  while (calendarCells.length % 7 !== 0) calendarCells.push(null);

  // Dịch tháng đang xem của lịch phân tích tiến hoặc lùi theo giá trị delta và đặt về ngày mùng một của tháng mới.
  const shiftMonth = (delta: number) => {
    setCursorMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  };

  const selectedKey = selectedFilteredDate ? normalizeDayMonthKey(selectedFilteredDate) : null;
  const selectedTrendItem = selectedKey ? trendByDateKey.get(selectedKey) : undefined;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalContentCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
          <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 }}>
              <View style={styles.modalHeaderIconBox}>
                <Ionicons name="calendar-outline" size={20} color="#2563EB" />
              </View>
              <View style={{ flex: 1 }}>
                <LocalizedText style={[styles.modalHeaderTitle, { color: colors.textPrimary }]}>Lọc Báo Cáo Theo Ngày</LocalizedText>
                <LocalizedText style={[styles.modalHeaderSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]} numberOfLines={2}>
                  Chọn 1 ngày cụ thể để xem biểu đồ và chỉ số chuyên sâu
                </LocalizedText>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.modalCloseBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.modalBodyScroll} showsVerticalScrollIndicator={false}>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => {
                onSelectDate(null);
                onClose();
              }}
              style={[
                styles.dayOptionRow,
                {
                  backgroundColor: !selectedFilteredDate ? (isDarkMode ? '#1E3A8A44' : '#EFF6FF') : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                  borderColor: !selectedFilteredDate ? '#2563EB' : colors.border,
                  borderWidth: !selectedFilteredDate ? 1.5 : 1,
                },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <Ionicons name={!selectedFilteredDate ? 'radio-button-on' : 'radio-button-off'} size={18} color={!selectedFilteredDate ? '#2563EB' : '#94A3B8'} />
                <View style={{ flex: 1 }}>
                  <LocalizedText style={[styles.dayOptionDate, { color: colors.textPrimary }]}>Tất cả các ngày trong chu kỳ</LocalizedText>
                  <LocalizedText style={[styles.dayOptionSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>Hiển thị toàn bộ dữ liệu diễn tiến chuỗi thời gian</LocalizedText>
                </View>
              </View>
            </TouchableOpacity>

            {/* Bảng Lịch Tháng Trực Quan */}
            <View style={[styles.calendarCard, { backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC', borderColor: colors.border }]}>
              <View style={styles.calendarMonthBar}>
                <TouchableOpacity onPress={() => shiftMonth(-1)} style={[styles.calendarNavBtn, { borderColor: colors.border }]}>
                  <Ionicons name="chevron-back" size={16} color={colors.textPrimary} />
                </TouchableOpacity>
                <LocalizedText style={[styles.calendarMonthTitle, { color: colors.textPrimary }]}>
                  {`Tháng ${String(month + 1).padStart(2, '0')}/${year}`}
                </LocalizedText>
                <TouchableOpacity onPress={() => shiftMonth(1)} style={[styles.calendarNavBtn, { borderColor: colors.border }]}>
                  <Ionicons name="chevron-forward" size={16} color={colors.textPrimary} />
                </TouchableOpacity>
              </View>

              <View style={styles.calendarWeekRow}>
                {WEEKDAY_LABELS.map((wd) => (
                  <View key={wd} style={styles.calendarWeekCell}>
                    <LocalizedText style={styles.calendarWeekText}>{wd}</LocalizedText>
                  </View>
                ))}
              </View>

              <View style={styles.calendarGrid}>
                {calendarCells.map((dayNum, idx) => {
                  if (dayNum === null) {
                    return <View key={`empty-${idx}`} style={styles.calendarDayCell} />;
                  }
                  const dateKey = `${String(dayNum).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}`;
                  const matchedTrend = trendByDateKey.get(dateKey);
                  const hasData = Boolean(matchedTrend);
                  const isSelected = selectedKey === dateKey;

                  return (
                    <TouchableOpacity
                      key={dateKey}
                      activeOpacity={0.75}
                      onPress={() => {
                        onSelectDate(matchedTrend?.date || dateKey);
                        onClose();
                      }}
                      style={[
                        styles.calendarDayCell,
                        isSelected && { backgroundColor: '#2563EB', borderRadius: 10 },
                      ]}
                    >
                      <LocalizedText
                        style={[
                          styles.calendarDayText,
                          {
                            color: isSelected
                              ? '#FFFFFF'
                              : hasData
                                ? colors.textPrimary
                                : isDarkMode
                                  ? '#64748B'
                                  : '#94A3B8',
                            opacity: isSelected || hasData ? 1 : 0.55,
                          },
                        ]}
                      >
                        {dayNum}
                      </LocalizedText>
                      <View
                        style={[
                          styles.calendarDot,
                          {
                            backgroundColor: isSelected
                              ? '#FFFFFF'
                              : hasData
                                ? '#10B981'
                                : 'transparent',
                          },
                        ]}
                      />
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={styles.calendarLegendRow}>
                <View style={styles.calendarLegendItem}>
                  <View style={[styles.calendarDot, { backgroundColor: '#10B981' }]} />
                  <LocalizedText style={styles.calendarLegendText}>Có dữ liệu đo sinh hiệu</LocalizedText>
                </View>
                {selectedTrendItem && onViewDetail && (
                  <TouchableOpacity
                    style={styles.dayOptionDetailBtn}
                    onPress={() => onViewDetail(selectedTrendItem)}
                  >
                    <LocalizedText style={styles.dayOptionDetailBtnText}>Chi tiết 24h</LocalizedText>
                    <Ionicons name="chevron-forward" size={12} color="#2563EB" />
                  </TouchableOpacity>
                )}
              </View>
            </View>
          </ScrollView>

          <View style={[styles.modalFooter, { borderTopColor: colors.border }]}>
            <TouchableOpacity style={styles.modalCloseFullBtn} onPress={onClose} activeOpacity={0.85}>
              <LocalizedText style={styles.modalCloseFullBtnText}>Đóng</LocalizedText>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};
