/**
 * TỔNG QUAN FILE: AlertDetailModal.tsx (features/alerts/components)
 * - Vai trò: Modal xem nhanh chi tiết lâm sàng của một cảnh báo/sự cố ngay tại chỗ (có biểu đồ cửa sổ sinh hiệu và nút xác nhận đã xử lý).
 * - Nơi sử dụng: Mở khi người dùng chọn một mục từ danh sách cảnh báo (`AlertsListScreen`).
 * - Luồng dữ liệu: Nhận `item` + `currentVitals` từ store -> phân tích mức độ qua `analyzeAlertDetails` -> tải bổ sung sinh hiệu nếu cảnh báo té ngã cũ -> cho phép xem `AlertWindowChart` hoặc bấm `onConfirmHandled`.
 */

import React, { useEffect, useState } from 'react';
import { View, Modal, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Colors } from '../../../theme/colors';
import { useHealthStore } from '../../../store/useHealthStore';
import { usePatientStore } from '../../../store/usePatientStore';
import { useDeviceStore } from '../../../store/useDeviceStore';
import {
  getAlertConfig,
  getMedicationReminderActionLabel,
  analyzeAlertDetails,
  extractAudioEvidence,
  resolveAlertPatientName,
  formatFriendlyTime,
} from '../utils/alertConfig';
import { AudioEvidenceCard } from './AudioEvidenceCard';
import { AlertWindowChart } from './AlertWindowChart';
import { styles } from './AlertDetailModal.styles';

/** Props đầu vào cho modal xem nhanh và đánh giá lâm sàng cảnh báo. */
interface AlertDetailModalProps {
  /** Cờ bật/tắt hiển thị modal. */
  visible: boolean;
  /** Dữ liệu cảnh báo/sự cố đang xem chi tiết. */
  item: any;
  /** Callback đóng modal. */
  onClose: () => void;
  /** Callback đánh dấu đã xử lý cảnh báo. */
  onConfirmHandled: (item: any) => Promise<void> | void;
  /** Cờ báo đang gửi API xác nhận (khóa nút tránh bấm trùng). */
  isResponding?: boolean;
  /** Cờ bật/tắt chế độ giao diện tối. */
  isDarkMode?: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors?: any;
  /** Đối tượng `navigation` để điều hướng tới màn hình sự cố đầy đủ khi cần. */
  navigation?: any;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Trả về mã màu hiển thị chỉ số lâm sàng tương ứng mức độ (`danger`, `warning`, hoặc bình thường).
 * @param status Trạng thái phân tích của chỉ số (`'danger' | 'warning' | string`).
 */
const getMetricStatusColor = (status: string): string =>
  status === 'danger' ? '#DC2626' : status === 'warning' ? '#EA580C' : '#10B981';

/**
 * Định dạng hậu tố tên người phụ trách đã xác nhận xử lý cảnh báo (ẩn chuỗi UUID thô).
 * @param item Bản ghi cảnh báo chứa `acknowledged_by_name` hoặc `acknowledged_by`.
 */
const formatAcknowledgedBy = (item: any): string => {
  const name = item.acknowledged_by_name?.trim();
  if (name) return ` bởi ${name}`;
  const raw = item.acknowledged_by ? String(item.acknowledged_by).trim() : '';
  if (!raw) return '';
  return UUID_REGEX.test(raw) ? ' bởi Bác sĩ / Người phụ trách' : ` bởi ${raw}`;
};

/**
 * Kiểm tra loại cảnh báo sinh hiệu có hỗ trợ mở biểu đồ cửa sổ biến thiên (`AlertWindowChart`) hay không.
 * @param alertType Mã loại cảnh báo (ví dụ: `HIGH_HEART_RATE`, `LOW_SPO2`, `CRITICAL_TRIAD`).
 */
const supportsWindowChart = (alertType?: string): boolean =>
  Boolean(
    alertType?.includes('HEART') ||
      alertType?.includes('_HR_') ||
      alertType?.includes('ARRHYTHMIA') ||
      alertType?.includes('FALL_DETECTED') ||
      alertType === 'HIGH_FEVER' ||
      alertType === 'FEVER_TACHYCARDIA' ||
      alertType === 'CARDIO_COLLAPSE' ||
      alertType === 'TACHYCARDIA' ||
      alertType === 'BRADYCARDIA' ||
      alertType?.includes('SPO2') ||
      alertType?.includes('TEMP') ||
      alertType === 'CRITICAL_TRIAD' ||
      alertType === 'EXERTION_HYPOXIA'
  );

/**
 * Modal hiển thị phân tích chi tiết cảnh báo sinh hiệu/té ngã kèm biểu đồ xu hướng và nút xác nhận đã xử lý.
 */
export const AlertDetailModal: React.FC<AlertDetailModalProps> = ({
  visible,
  item,
  onClose,
  onConfirmHandled,
  isResponding = false,
  isDarkMode = false,
  colors = {},
  navigation,
}) => {
  const { t } = useTranslation();
  const currentVitals = useHealthStore((s) => s.currentVitals);
  const fetchVitals = useHealthStore((s) => s.fetchVitals);
  const patientsList = usePatientStore((s) => s.patientsList);
  const devices = useDeviceStore((s) => s.iotDevices);
  const [showWindowChart, setShowWindowChart] = useState(false);

  // Đặt lại trạng thái ẩn biểu đồ khi đóng mở modal hoặc đổi sang cảnh báo khác để tránh hiển thị dữ liệu cũ
  useEffect(() => {
    setShowWindowChart(false);
  }, [visible, item?.id]);

  // Tự động tải lại chỉ số sinh hiệu mới nhất khi mở cảnh báo té ngã mà dữ liệu hiện tại quá hai phút
  useEffect(() => {
    const isFall = item?.alert_type === 'FALL_DETECTED' || item?.alert_type === 'AI_FALL_DETECTED';
    const ts = currentVitals?.timestamp;
    const isFresh = Boolean(ts && Math.abs(Date.now() - ts) <= 2 * 60 * 1000);
    if (visible && isFall && !isFresh) {
      fetchVitals().catch(() => {});
    }
  }, [visible, item?.id, item?.alert_type, currentVitals?.timestamp, fetchVitals]);

  // Thoát sớm trả về null khi chưa có dữ liệu cảnh báo được chọn để tránh lỗi truy cập thuộc tính rỗng
  if (!item) return null;

  const assessment = analyzeAlertDetails(item, currentVitals);
  const audioEvidence = extractAudioEvidence(item);
  const cfg = getAlertConfig(item.alert_type, item.notes, item.message, item.alert_level);
  const patientName = resolveAlertPatientName(item, patientsList, devices);
  // Hàm định dạng mốc thời gian thân thiện cho cảnh báo kết hợp chuỗi dịch đa ngôn ngữ i18n theo số đếm
  const formatTime = (ts: any) =>
    formatFriendlyTime(ts, (k, c) => (c === undefined ? t(k) : t(k, { count: c })));

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View
          style={[
            styles.alertDetailModalCard,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}
        >
          {/* Header: Icon, Tiêu đề, Nút Đóng X (Không tự ý đánh dấu đã xử lý khi bấm X) */}
          <View style={styles.alertDetailHeader}>
            <View style={[styles.alertDetailIconCircle, { backgroundColor: assessment.severityBg }]}>
              <Ionicons name={cfg.iconName as any} size={22} color={assessment.severityColor} />
            </View>
            <View style={{ flex: 1, marginRight: 8 }}>
              <Text
                style={[styles.alertDetailTitle, isDarkMode && { color: colors.textPrimary || '#FFFFFF' }]}
                numberOfLines={2}
              >
                {cfg.title}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <View style={[styles.alertDetailSeverityBadge, { backgroundColor: assessment.severityBg }]}>
                  <Text style={[styles.alertDetailSeverityText, { color: assessment.severityColor }]}>
                    {assessment.severityLabel}
                  </Text>
                </View>
                {patientName ? (
                  <View style={styles.patientBadge}>
                    <Ionicons name="person" size={11} color="#0F766E" />
                    <Text style={styles.patientBadgeText} numberOfLines={1}>
                      {patientName}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
            <TouchableOpacity
              style={styles.alertDetailCloseBtn}
              onPress={onClose}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Ionicons name="close" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={{ maxHeight: 380 }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingVertical: 4 }}
          >
            {/* 1. Nội dung thông báo tóm tắt */}
            <View
              style={[
                styles.alertDetailSection,
                isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <Ionicons name="information-circle" size={16} color={Colors.primary} />
                <Text
                  style={[
                    styles.alertDetailSectionTitle,
                    isDarkMode && { color: colors.textPrimary || '#FFFFFF' },
                  ]}
                >
                  Nội dung cảnh báo
                </Text>
              </View>
              <Text style={[styles.alertDetailBody, isDarkMode && { color: '#E2E8F0' }]}>
                {item.message}
              </Text>
            </View>

            {/* 2. Thông số / chỉ số đo được */}
            {assessment.metrics.length > 0 && (
              <View style={{ marginTop: 10 }}>
                <Text
                  style={[
                    styles.alertDetailSectionSub,
                    isDarkMode && { color: colors.textSecondary || '#94A3B8' },
                  ]}
                >
                  THÔNG SỐ THỜI ĐIỂM GHI NHẬN
                </Text>
                <View style={styles.metricsGrid}>
                  {assessment.metrics.map((m, idx) => {
                    const statusColor = getMetricStatusColor(m.status);
                    return (
                      <View
                        key={idx}
                        style={[
                          styles.metricGridItem,
                          isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                          m.status === 'danger' && {
                            borderColor: '#F87171',
                            backgroundColor: isDarkMode ? '#450A0A' : '#FEF2F2',
                          },
                        ]}
                      >
                        <Ionicons name={m.icon as any} size={15} color={statusColor} />
                        <Text
                          style={[
                            styles.metricGridLabel,
                            isDarkMode && { color: colors.textSecondary || '#94A3B8' },
                          ]}
                        >
                          {m.label}
                        </Text>
                        <Text style={[styles.metricGridValue, { color: statusColor }]}>{m.value}</Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            )}

            {/* 2b. Bằng chứng âm thanh AI (nếu có đoạn ghi âm hoặc câu nói thu được) */}
            {audioEvidence && (
              <AudioEvidenceCard
                audio={audioEvidence}
                deviceId={item.device_id}
                isDarkMode={isDarkMode}
                colors={colors}
              />
            )}

            {/* 3. Tóm tắt nguyên nhân & Đánh giá Bác sĩ AI */}
            <View
              style={[
                styles.aiAdviceBox,
                isDarkMode && {
                  backgroundColor: 'rgba(234, 88, 12, 0.1)',
                  borderColor: 'rgba(234, 88, 12, 0.3)',
                },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <Ionicons name="sparkles" size={16} color="#EA580C" />
                <Text style={styles.aiAdviceHeader}>Nguyên nhân & Hướng dẫn Bác sĩ AI</Text>
              </View>
              <Text style={[styles.aiAdviceText, isDarkMode && { color: '#FED7AA' }]}>
                • <Text style={{ fontWeight: '700' }}>Nguyên nhân:</Text> {assessment.rootCause}
              </Text>
              <Text style={[styles.aiAdviceText, { marginTop: 4 }, isDarkMode && { color: '#FED7AA' }]}>
                • <Text style={{ fontWeight: '700' }}>Xử lý ngay:</Text> {assessment.doctorAdvice}
              </Text>
            </View>

            {/* 4. Thông tin nguồn & thời gian */}
            <View style={styles.deviceMetaRow}>
              <Ionicons name="time-outline" size={13} color="#94A3B8" />
              <Text style={styles.deviceMetaText}>
                Thời điểm: {formatTime(item.created_at)} • Nguồn: {item.device_id || 'BLE Smart Band'}
              </Text>
            </View>
          </ScrollView>

          {/* 5. Khối Xác nhận đã nhận / xác nhận xử lý */}
          <View style={styles.alertDetailFooter}>
            {item.is_acknowledged ? (
              <View style={styles.handledStatusBox}>
                <Ionicons name="checkmark-done-circle" size={18} color="#16A34A" />
                <Text style={styles.handledStatusText}>
                  {item.alert_type === 'MEDICATION_REMINDER'
                    ? `Đã xác nhận "${getMedicationReminderActionLabel(item)}"${formatAcknowledgedBy(item)} lúc ${formatTime(item.acknowledged_at)}`
                    : `Đã xác nhận xử lý${formatAcknowledgedBy(item)} lúc ${formatTime(item.acknowledged_at)}`}
                </Text>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.confirmHandledBtn}
                onPress={() => onConfirmHandled(item)}
                activeOpacity={0.85}
                disabled={isResponding}
              >
                {isResponding ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <>
                    <Ionicons name="shield-checkmark" size={18} color="#FFF" />
                    <Text style={styles.confirmHandledBtnText}>
                      {item.alert_type === 'MEDICATION_REMINDER'
                        ? getMedicationReminderActionLabel(item)
                        : item.alert_type === 'HELP_CALL_CHECK'
                          ? 'Đã kiểm tra, cụ vẫn ổn'
                          : 'Xác nhận đã nhận & xử lý'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            )}

            {/* Nút phụ: Xem biểu đồ tĩnh ±1 phút quanh thời điểm cảnh báo */}
            {supportsWindowChart(item.alert_type) && (
              <>
                {showWindowChart && (
                  <AlertWindowChart alertItem={item} isDarkMode={isDarkMode} colors={colors} />
                )}
                <TouchableOpacity
                  style={styles.secondaryDetailBtn}
                  onPress={() => setShowWindowChart((prev) => !prev)}
                  activeOpacity={0.7}
                >
                  <Text style={styles.secondaryDetailBtnText}>
                    {showWindowChart ? 'Ẩn biểu đồ đoạn cảnh báo' : 'Xem biểu đồ đoạn cảnh báo'}
                  </Text>
                </TouchableOpacity>
              </>
            )}

            {item.alert_type === 'PERSON_DETECTED' && navigation && (
              <TouchableOpacity
                style={styles.secondaryDetailBtn}
                onPress={() => {
                  onClose();
                  navigation.navigate('CameraDetail', {
                    cameraId: item.device_id || 'cam_living_room',
                    tab: 'playback',
                  });
                }}
                activeOpacity={0.7}
              >
                <Text style={styles.secondaryDetailBtnText}>Mở camera xem lại hiện trường</Text>
              </TouchableOpacity>
            )}

            {(item.alert_type === 'FALL_DETECTED' ||
              item.alert_type === 'ACOUSTIC_DISTRESS' ||
              Boolean(audioEvidence) ||
              item.thumbnail_url ||
              item.video_clip_url) &&
              navigation && (
              <TouchableOpacity
                style={styles.secondaryDetailBtn}
                onPress={() => {
                  onClose();
                  navigation.navigate('IncidentDetail', {
                    incidentId: item.id,
                    id: item.id,
                    device_id: item.device_id,
                    type:
                      item.alert_type === 'FALL_DETECTED'
                        ? 'FALL'
                        : item.alert_type === 'ACOUSTIC_DISTRESS'
                        ? 'ACOUSTIC'
                        : item.alert_type,
                    alert_type: item.alert_type,
                    alert_level: item.alert_level || 'CRITICAL',
                    confidence:
                      item.confidence != null ? `${Math.round(Number(item.confidence) * 100)}%` : undefined,
                    time: item.created_at ?? new Date().toISOString(),
                    created_at: item.created_at ?? new Date().toISOString(),
                    message: item.message,
                    notes: item.notes ?? null,
                    clipAvailable: Boolean(item.video_clip_url || item.thumbnail_url),
                    thumbnail_url: item.thumbnail_url ?? null,
                    video_clip_url: item.video_clip_url ?? null,
                    is_acknowledged: item.is_acknowledged ?? false,
                  });
                }}
                activeOpacity={0.7}
              >
                <Text style={styles.secondaryDetailBtnText}>Xem ảnh & video bằng chứng AI</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
};
