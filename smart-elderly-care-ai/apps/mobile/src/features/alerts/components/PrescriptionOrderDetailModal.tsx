/**
 * TỔNG QUAN FILE: PrescriptionOrderDetailModal.tsx (apps/mobile/src/features/alerts/components/PrescriptionOrderDetailModal.tsx)
 * - Vai trò: Modal hiển thị chi tiết một toa thuốc hoàn chỉnh, lịch nhắc uống theo khung giờ trong ngày,
 *   tô nổi bật các thay đổi mới do bác sĩ vừa chỉnh sửa và hỗ trợ xác nhận đã xem / xóa toa thuốc.
 * - Nơi sử dụng: Màn hình Danh sách Cảnh báo/Thông báo (`AlertsListScreen`) và chi tiết nhắc thuốc trên `apps/mobile`.
 * - Luồng dữ liệu: Nhận object toa thuốc `group` (`PrescriptionGroup`) -> gom lịch uống theo buổi (`buildDailyDoseSchedule`)
 *   -> highlight trường thay đổi (`highlightFields`) -> hiển thị nút xác nhận hoặc xóa (nếu có quyền).
 */
import React from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { Colors } from '../../../theme/colors';
import {
  buildDailyDoseSchedule,
  formatPrescriptionCode,
  formatRxDateRange,
  formatSessionTimeLabel,
  isPrescriptionActive,
  type PrescriptionGroup,
} from '../../doctor/utils/prescriptionUtils';

/** Props đầu vào cho modal xem chi tiết toa thuốc PrescriptionOrderDetailModal. */
interface PrescriptionOrderDetailModalProps {
  /** Bật/tắt hiển thị modal. */
  visible: boolean;
  /** Nhóm đơn thuốc đã gom theo toa (`null` nếu chưa chọn toa nào). */
  group: PrescriptionGroup<any> | null;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
  /** Callback đóng modal. */
  onClose: () => void;
  /** Cho phép hiển thị nút xóa đơn thuốc hay không (tùy quyền tài khoản). */
  canDelete?: boolean;
  /** ID đơn thuốc đang trong tiến trình xóa để vô hiệu hóa bấm trùng. */
  deletingRxId?: string | null;
  /** Callback xóa đơn thuốc khi người dùng bấm biểu tượng thùng rác. */
  onDelete?: (firstItem: any) => void;
  /** ID mục thuốc cần tô nổi bật khi vừa có cập nhật từ bác sĩ. */
  highlightRxId?: string | null;
  /** Danh sách tên trường dữ liệu cần tô màu vàng nổi bật (ví dụ `['diagnosis', 'dosage']`). */
  highlightFields?: string[];
  /** Đoạn tóm tắt nội dung thay đổi mới nhất do bác sĩ cập nhật. */
  changeSummary?: string | null;
  /** Cờ cho biết người nhà/bệnh nhân đã bấm xác nhận xem thay đổi đơn thuốc chưa. */
  isAcknowledged?: boolean;
  /** Cờ loading khi đang gửi API xác nhận đã xem. */
  isConfirming?: boolean;
  /** Callback gửi xác nhận đã xem thông báo cập nhật đơn thuốc. */
  onConfirmAcknowledge?: () => void;
}

/**
 * Modal hiển thị chi tiết toa thuốc, lịch nhắc uống theo khung giờ và thông tin cập nhật từ bác sĩ.
 *
 * @param props Dữ liệu toa thuốc, thông tin highlight thay đổi và các callback thao tác.
 * @returns Giao diện Modal chi tiết đơn thuốc.
 */
export const PrescriptionOrderDetailModal: React.FC<PrescriptionOrderDetailModalProps> = ({
  visible,
  group,
  isDarkMode,
  colors,
  onClose,
  canDelete = false,
  deletingRxId,
  onDelete,
  highlightRxId,
  highlightFields = [],
  changeSummary,
  isAcknowledged = false,
  isConfirming = false,
  onConfirmAcknowledge,
}) => {
  const bgCard = colors?.card || (isDarkMode ? '#1E293B' : '#FFFFFF');
  const borderCol = colors?.border || (isDarkMode ? '#334155' : '#E2E8F0');
  const textTitle = colors?.textPrimary || (isDarkMode ? '#F8FAFC' : '#0F172A');
  const textSub = colors?.textSecondary || (isDarkMode ? '#94A3B8' : '#64748B');
  // Tập hợp các trường cần tô nổi bật khi đơn thuốc vừa được cập nhật
  const hlSet = new Set(highlightFields);
  const hlBg = isDarkMode ? 'rgba(245, 158, 11, 0.16)' : '#FEF3C7';
  const hlBorder = '#F59E0B';
  const hlText = isDarkMode ? '#FCD34D' : '#B45309';

  return (
    <Modal visible={visible && Boolean(group)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={localStyles.backdrop}>
        <View style={[localStyles.card, { backgroundColor: bgCard, borderColor: borderCol }]}>
          {group &&
            (() => {
              // Chuẩn bị dải ngày hiệu lực, mã đơn, trạng thái đang dùng và lịch uống gom theo khung giờ
              const dateRangeText = formatRxDateRange(group.startDate, group.endDate, group.createdAt);
              const rxCode = formatPrescriptionCode(group.items[0]?.id);
              const isActive = isPrescriptionActive(group.items[0]?.status, group.endDate);
              const dailySchedule = buildDailyDoseSchedule(group.items);

              return (
                <>
                  <View style={[localStyles.header, { borderBottomColor: borderCol }]}>
                    <View style={{ flex: 1 }}>
                      <LocalizedText
                        style={{
                          fontSize: 16,
                          fontWeight: '800',
                          color: hlSet.has('diagnosis') ? hlText : textTitle,
                          backgroundColor: hlSet.has('diagnosis') ? hlBg : 'transparent',
                          alignSelf: 'flex-start',
                          paddingHorizontal: hlSet.has('diagnosis') ? 6 : 0,
                          borderRadius: 6,
                        }}
                      >
                        {group.title}
                      </LocalizedText>
                      <LocalizedText style={{ fontSize: 11.5, fontWeight: '600', color: textSub, marginTop: 2 }}>
                        Mã đơn: {rxCode}
                      </LocalizedText>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {canDelete && onDelete && group.items[0] && (
                        <TouchableOpacity
                          onPress={() => {
                            onClose();
                            onDelete(group.items[0]);
                          }}
                          disabled={Boolean(deletingRxId)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Ionicons name="trash-outline" size={18} color="#EF4444" />
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={onClose}
                        style={{ padding: 4 }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Ionicons name="close" size={20} color={textSub} />
                      </TouchableOpacity>
                    </View>
                  </View>

                  <ScrollView
                    showsVerticalScrollIndicator={false}
                    style={{ marginTop: 10 }}
                    contentContainerStyle={{ paddingRight: 4 }}
                  >
                    {/* Khối tóm tắt nội dung thay đổi từ bác sĩ nếu có */}
                    {changeSummary ? (
                      <View
                        style={{
                          backgroundColor: hlBg,
                          borderColor: hlBorder,
                          borderWidth: 1,
                          borderRadius: 10,
                          padding: 10,
                          marginBottom: 10,
                        }}
                      >
                        <LocalizedText style={{ fontSize: 11.5, fontWeight: '800', color: hlText, marginBottom: 2 }}>
                          Nội dung bác sĩ vừa thay đổi
                        </LocalizedText>
                        <LocalizedText style={{ fontSize: 12, color: isDarkMode ? '#FDE68A' : '#78350F', lineHeight: 17 }}>
                          {changeSummary}
                        </LocalizedText>
                      </View>
                    ) : null}

                    {/* Huy hiệu trạng thái toa thuốc (Đang dùng / Đã hoàn thành) và tên bác sĩ kê đơn */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                      <View
                        style={{
                          backgroundColor: isActive
                            ? isDarkMode
                              ? '#064E3B'
                              : '#DCFCE7'
                            : isDarkMode
                              ? '#334155'
                              : '#F1F5F9',
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 999,
                        }}
                      >
                        <LocalizedText
                          style={{
                            fontSize: 11,
                            fontWeight: '700',
                            color: isActive ? '#047857' : '#64748B',
                          }}
                        >
                          {isActive ? 'Đang dùng' : 'Đã hoàn thành'}
                        </LocalizedText>
                      </View>
                      <LocalizedText style={{ fontSize: 12, color: textSub }}>
                        {group.isFamilyAdded
                          ? `Người nhà tự thêm${group.doctorName ? ` · ${group.doctorName}` : ''}`
                          : `Bác sĩ kê: ${
                              group.doctorName
                                ? `BS. ${String(group.doctorName).replace(/^(BS\.?|Bác sĩ)\s*/i, '')}`
                                : 'Bác sĩ phụ trách'
                            }`}
                      </LocalizedText>
                    </View>

                    {dateRangeText ? (
                      <LocalizedText
                        style={{
                          fontSize: 12,
                          color: hlSet.has('dates') ? hlText : '#2563EB',
                          fontWeight: '700',
                          marginBottom: 4,
                          backgroundColor: hlSet.has('dates') ? hlBg : 'transparent',
                          alignSelf: 'flex-start',
                          paddingHorizontal: hlSet.has('dates') ? 6 : 0,
                          paddingVertical: hlSet.has('dates') ? 2 : 0,
                          borderRadius: 6,
                        }}
                      >
                        📅 {dateRangeText}
                      </LocalizedText>
                    ) : null}

                    {group.generalNotes ? (
                      <LocalizedText
                        style={{
                          fontSize: 12,
                          color: hlSet.has('instructions') ? hlText : textSub,
                          fontStyle: 'italic',
                          marginBottom: 8,
                          backgroundColor: hlSet.has('instructions') ? hlBg : 'transparent',
                          paddingHorizontal: hlSet.has('instructions') ? 6 : 0,
                          paddingVertical: hlSet.has('instructions') ? 3 : 0,
                          borderRadius: 6,
                        }}
                      >
                        Dặn dò: {group.generalNotes}
                      </LocalizedText>
                    ) : null}

                    <LocalizedText style={{ fontSize: 12, fontWeight: '700', color: textTitle, marginTop: 4, marginBottom: 6 }}>
                      Danh sách thuốc ({group.items.length} loại)
                    </LocalizedText>

                    {/* Danh sách chi tiết từng thuốc: tô viền/nền vàng những trường bác sĩ vừa thay đổi */}
                    {group.items.map((rx: any, idx: number) => {
                      const sessionCount = rx.schedule_times?.length || 1;
                      const isMedHighlighted = Boolean(highlightRxId) && String(rx.id) === String(highlightRxId);
                      // Kiểm tra một trường thông tin của thuốc đang chọn có nằm trong danh sách bác sĩ vừa chỉnh sửa để tô nổi bật
                      const isFieldHl = (f: string) => isMedHighlighted && hlSet.has(f);
                      return (
                        <View
                          key={rx.id || `${rx.medication_name}-${idx}`}
                          style={{
                            marginTop: idx > 0 ? 8 : 0,
                            paddingTop: idx > 0 ? 8 : 0,
                            borderTopWidth: idx > 0 && !isMedHighlighted ? 1 : 0,
                            borderTopColor: borderCol,
                            ...(isMedHighlighted
                              ? {
                                  backgroundColor: hlBg,
                                  borderWidth: 1.5,
                                  borderColor: hlBorder,
                                  borderRadius: 10,
                                  padding: 10,
                                }
                              : {}),
                          }}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              paddingRight: 2,
                            }}
                          >
                            <LocalizedText
                              style={[
                                localStyles.rxName,
                                { color: isFieldHl('medication_name') ? hlText : textTitle },
                              ]}
                            >
                              {idx + 1}. {rx.medication_name}
                              {isMedHighlighted ? '  •  Mới cập nhật' : ''}
                            </LocalizedText>
                            {rx.quantity ? (
                              <View
                                style={[
                                  localStyles.qtyBadge,
                                  {
                                    backgroundColor: isFieldHl('quantity')
                                      ? hlBg
                                      : isDarkMode
                                        ? '#1E3A8A'
                                        : '#EFF6FF',
                                    borderColor: isFieldHl('quantity') ? hlBorder : '#0284C7',
                                  },
                                ]}
                              >
                                <LocalizedText
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: '700',
                                    color: isFieldHl('quantity') ? hlText : '#0284C7',
                                  }}
                                >
                                  Tổng: {rx.quantity}
                                </LocalizedText>
                              </View>
                            ) : null}
                          </View>

                          <LocalizedText
                            style={[
                              localStyles.rxMeta,
                              (isFieldHl('dosage') || isFieldHl('frequency')) && { color: hlText },
                            ]}
                          >
                            Liều: {rx.dosage} • {sessionCount} buổi/ngày • {rx.frequency || 'Hàng ngày'}
                          </LocalizedText>

                          {rx.instructions ? (
                            <LocalizedText
                              style={[
                                localStyles.rxInstructions,
                                { color: isFieldHl('instructions') ? hlText : textSub },
                              ]}
                            >
                              Cách dùng: {rx.instructions}
                            </LocalizedText>
                          ) : null}

                          {rx.schedule_times && rx.schedule_times.length > 0 && (
                            <View style={localStyles.timesRow}>
                              {rx.schedule_times.map((t: string) => (
                                <View
                                  key={t}
                                  style={[
                                    localStyles.timeChip,
                                    isDarkMode && { backgroundColor: '#1E293B' },
                                    isFieldHl('schedule_times') && {
                                      backgroundColor: isDarkMode ? '#78350F' : '#FDE68A',
                                      paddingHorizontal: 6,
                                      paddingVertical: 2,
                                      borderRadius: 6,
                                    },
                                  ]}
                                >
                                  <Ionicons
                                    name="alarm-outline"
                                    size={11}
                                    color={isFieldHl('schedule_times') ? hlText : Colors.primary}
                                  />
                                  <LocalizedText
                                    style={[
                                      localStyles.timeText,
                                      isDarkMode && { color: '#E2E8F0' },
                                      isFieldHl('schedule_times') && { color: hlText, fontWeight: '700' },
                                    ]}
                                  >
                                    {formatSessionTimeLabel(t)}
                                  </LocalizedText>
                                </View>
                              ))}
                            </View>
                          )}
                        </View>
                      );
                    })}

                    {/* Lịch nhắc uống thuốc gom theo khung giờ trong ngày */}
                    {dailySchedule.length > 0 && (
                      <View
                        style={[
                          localStyles.scheduleBox,
                          {
                            backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                            borderColor: borderCol,
                          },
                        ]}
                      >
                        <LocalizedText style={{ fontSize: 11.5, fontWeight: '700', color: textTitle, marginBottom: 6 }}>
                          Lịch nhắc
                        </LocalizedText>
                        {dailySchedule.map((slot) => (
                          <View key={slot.time} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 4 }}>
                            <LocalizedText style={{ fontSize: 11.5, fontWeight: '700', color: Colors.primary, width: 42 }}>
                              {slot.time}
                            </LocalizedText>
                            <LocalizedText style={{ fontSize: 11.5, color: textSub, flex: 1, lineHeight: 16 }}>
                              {slot.summary}
                            </LocalizedText>
                          </View>
                        ))}
                      </View>
                    )}
                  </ScrollView>

                  {/* Thanh nút chân modal: Đóng và nút Xác nhận đã xem thay đổi từ bác sĩ (nếu chưa ack) */}
                  <View style={[localStyles.footerRow, { borderTopColor: borderCol }]}>
                    <TouchableOpacity
                      style={[
                        localStyles.closeBtn,
                        {
                          backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9',
                          borderColor: borderCol,
                        },
                      ]}
                      onPress={onClose}
                      disabled={isConfirming}
                      activeOpacity={0.75}
                    >
                      <LocalizedText style={{ fontSize: 13.5, fontWeight: '700', color: textSub }}>Đóng</LocalizedText>
                    </TouchableOpacity>
                    {onConfirmAcknowledge && !isAcknowledged && (
                      <TouchableOpacity
                        style={[localStyles.confirmBtn, isConfirming && { opacity: 0.7 }]}
                        onPress={onConfirmAcknowledge}
                        disabled={isConfirming}
                        activeOpacity={0.8}
                      >
                        {isConfirming ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <>
                            <Ionicons name="checkmark-circle" size={17} color="#FFFFFF" />
                            <LocalizedText style={{ fontSize: 13.5, fontWeight: '700', color: '#FFFFFF' }}>
                              Xác nhận
                            </LocalizedText>
                          </>
                        )}
                      </TouchableOpacity>
                    )}
                  </View>
                </>
              );
            })()}
        </View>
      </View>
    </Modal>
  );
};

const localStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    borderRadius: 16,
    padding: 16,
    maxHeight: '86%',
    borderWidth: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
    borderBottomWidth: 1,
    paddingBottom: 10,
  },
  rxName: {
    fontSize: 13.5,
    fontWeight: '700',
    flex: 1,
    minWidth: 0,
    marginRight: 8,
  },
  qtyBadge: {
    borderColor: '#0284C7',
    borderWidth: 0.8,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    flexShrink: 0,
    marginRight: 2,
  },
  rxMeta: {
    fontSize: 12,
    color: '#0284C7',
    fontWeight: '600',
    marginTop: 2,
  },
  rxInstructions: {
    fontSize: 12,
    marginBottom: 6,
  },
  timesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  timeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeText: {
    fontSize: 11,
    color: '#6366F1',
    fontWeight: '600',
  },
  scheduleBox: {
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  closeBtn: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtn: {
    flex: 1.4,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#16A34A',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
});
