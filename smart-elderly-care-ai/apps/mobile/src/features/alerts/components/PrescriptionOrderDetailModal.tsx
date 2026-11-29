import React from 'react';
import { Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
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

interface PrescriptionOrderDetailModalProps {
  visible: boolean;
  group: PrescriptionGroup<any> | null;
  isDarkMode: boolean;
  colors: any;
  onClose: () => void;
  canDelete?: boolean;
  deletingRxId?: string | null;
  onDelete?: (firstItem: any) => void;
}

export const PrescriptionOrderDetailModal: React.FC<PrescriptionOrderDetailModalProps> = ({
  visible,
  group,
  isDarkMode,
  colors,
  onClose,
  canDelete = false,
  deletingRxId,
  onDelete,
}) => {
  const bgCard = colors?.card || (isDarkMode ? '#1E293B' : '#FFFFFF');
  const borderCol = colors?.border || (isDarkMode ? '#334155' : '#E2E8F0');
  const textTitle = colors?.textPrimary || (isDarkMode ? '#F8FAFC' : '#0F172A');
  const textSub = colors?.textSecondary || (isDarkMode ? '#94A3B8' : '#64748B');

  return (
    <Modal visible={visible && Boolean(group)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={localStyles.backdrop}>
        <View style={[localStyles.card, { backgroundColor: bgCard, borderColor: borderCol }]}>
          {group &&
            (() => {
              const dateRangeText = formatRxDateRange(group.startDate, group.endDate, group.createdAt);
              const rxCode = formatPrescriptionCode(group.items[0]?.id);
              const isActive = isPrescriptionActive(group.items[0]?.status, group.endDate);
              const dailySchedule = buildDailyDoseSchedule(group.items);

              return (
                <>
                  <View style={[localStyles.header, { borderBottomColor: borderCol }]}>
                    <View style={{ flex: 1 }}>
                      <LocalizedText style={{ fontSize: 16, fontWeight: '800', color: textTitle }}>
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
                      <LocalizedText style={{ fontSize: 12, color: '#2563EB', fontWeight: '600', marginBottom: 4 }}>
                        📅 {dateRangeText}
                      </LocalizedText>
                    ) : null}

                    {group.generalNotes ? (
                      <LocalizedText style={{ fontSize: 12, color: textSub, fontStyle: 'italic', marginBottom: 8 }}>
                        Dặn dò: {group.generalNotes}
                      </LocalizedText>
                    ) : null}

                    <LocalizedText style={{ fontSize: 12, fontWeight: '700', color: textTitle, marginTop: 4, marginBottom: 6 }}>
                      Danh sách thuốc ({group.items.length} loại)
                    </LocalizedText>

                    {group.items.map((rx: any, idx: number) => {
                      const sessionCount = rx.schedule_times?.length || 1;
                      return (
                        <View
                          key={rx.id || `${rx.medication_name}-${idx}`}
                          style={{
                            marginTop: idx > 0 ? 8 : 0,
                            paddingTop: idx > 0 ? 8 : 0,
                            borderTopWidth: idx > 0 ? 1 : 0,
                            borderTopColor: borderCol,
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
                            <LocalizedText style={[localStyles.rxName, { color: textTitle }]}>
                              {idx + 1}. {rx.medication_name}
                            </LocalizedText>
                            {rx.quantity ? (
                              <View
                                style={[
                                  localStyles.qtyBadge,
                                  { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' },
                                ]}
                              >
                                <LocalizedText style={{ fontSize: 10.5, fontWeight: '700', color: '#0284C7' }}>
                                  Tổng: {rx.quantity}
                                </LocalizedText>
                              </View>
                            ) : null}
                          </View>

                          <LocalizedText style={localStyles.rxMeta}>
                            Liều: {rx.dosage} • {sessionCount} buổi/ngày • {rx.frequency || 'Hàng ngày'}
                          </LocalizedText>

                          {rx.instructions ? (
                            <LocalizedText style={[localStyles.rxInstructions, { color: textSub }]}>
                              Cách dùng: {rx.instructions}
                            </LocalizedText>
                          ) : null}

                          {rx.schedule_times && rx.schedule_times.length > 0 && (
                            <View style={localStyles.timesRow}>
                              {rx.schedule_times.map((t: string) => (
                                <View
                                  key={t}
                                  style={[localStyles.timeChip, isDarkMode && { backgroundColor: '#1E293B' }]}
                                >
                                  <Ionicons name="alarm-outline" size={11} color={Colors.primary} />
                                  <LocalizedText style={[localStyles.timeText, isDarkMode && { color: '#E2E8F0' }]}>
                                    {formatSessionTimeLabel(t)}
                                  </LocalizedText>
                                </View>
                              ))}
                            </View>
                          )}
                        </View>
                      );
                    })}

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
});
