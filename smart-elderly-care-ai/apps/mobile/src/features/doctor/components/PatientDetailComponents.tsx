/**
 * TỔNG QUAN FILE:
 * Tập hợp các section chính trong màn hình Chi tiết Bệnh nhân phía Bác sĩ: `PatientHeroCard`,
 * tab hồ sơ bệnh án, tab đơn thuốc đang điều trị và tab ngưỡng sinh hiệu.
 */
// PatientDetailComponents.tsx
// Tập hợp các component cho màn hình Chi tiết Bệnh nhân (Bác sĩ):
// 1. PatientHeroCard: Card Header tổng quan bệnh nhân (Avatar, tuổi, địa chỉ, Face ID, dải 4 sinh hiệu tức thời)
// 2. PatientRecordTab: Ghi chú bác sĩ, danh mục bệnh lý nền & dị ứng/dinh dưỡng
// 3. PatientPrescriptionsTab: Kê đơn & danh mục thuốc đang điều trị
// 4. PatientVitalsTab: Cấu hình ngưỡng sinh hiệu & nút mở báo cáo đồ thị

import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';
import { ConditionItem, PatientDetail, PrescriptionItem, getPatientAvatarUrl } from './types';
import { formatGenderVN } from '../../../utils/formatters';
import {
  buildDailyDoseSchedule,
  formatPrescriptionCode,
  formatRxDateRange,
  formatSessionTimeLabel,
  formatShortDate,
  groupPrescriptionsByOrder,
  isPrescriptionActive,
} from '../utils/prescriptionUtils';
import { KeyboardSafeView } from '../../../components/KeyboardSafeView';

// =============================================================
// 1. CARD HERO TỔNG QUAN BỆNH NHÂN (PatientHeroCard)
// =============================================================
export interface PatientHeroCardProps {
  detail: PatientDetail | null;
  isDarkMode: boolean;
  colors: any;
  onViewAnalytics: () => void;
}

// Hiển thị thẻ thông tin tổng quan, ảnh đại diện và trạng thái bệnh nhân
export const PatientHeroCard: React.FC<PatientHeroCardProps> = ({
  detail,
  isDarkMode,
  colors,
  onViewAnalytics,
}) => {
  const patientName = detail?.name || 'Bệnh nhân';
  const initialLetter = patientName.trim().split(/\s+/).slice(-1)[0]?.[0]?.toUpperCase() || 'A';

  const metaParts = [
    detail?.age ? `${detail.age} tuổi` : null,
    detail?.gender ? formatGenderVN(detail.gender, '') : null,
    detail?.blood_type ? `Nhóm máu ${detail.blood_type}` : null,
    detail?.bmi ? `BMI: ${detail.bmi}` : null,
  ].filter(Boolean);

  return (
    <View style={[heroStyles.heroCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
      <View style={heroStyles.heroRow}>
        <View style={heroStyles.avatarBig}>
          {detail?.avatar_url || patientName.includes('Nguyễn Văn A') ? (
            <Image
              source={{
                uri: getPatientAvatarUrl(
                  detail?.avatar_url || '/static/faces/fc51dc68-3ea2-4394-ac4b-906364ae425d.jpg'
                )!,
              }}
              style={heroStyles.avatarBigImg}
              resizeMode="cover"
            />
          ) : (
            <Text style={heroStyles.avatarBigText}>{initialLetter}</Text>
          )}
        </View>

        <View style={{ flex: 1, marginLeft: 12 }}>
          <View style={heroStyles.heroNameRow}>
            <Text style={[heroStyles.heroName, { color: colors.textPrimary }]} numberOfLines={1}>
              {patientName}
            </Text>
            {detail?.age ? (
              <View style={heroStyles.badgeAge}>
                <Text style={heroStyles.badgeAgeText}>{detail.age} tuổi</Text>
              </View>
            ) : null}
          </View>

          {metaParts.length > 0 ? (
            <Text style={[heroStyles.heroSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]} numberOfLines={1}>
              {metaParts.join(' • ')}
            </Text>
          ) : null}

          {detail?.house_name || detail?.house_address ? (
            <Text style={[heroStyles.heroAddress, { color: isDarkMode ? '#CBD5E1' : '#475569' }]} numberOfLines={1}>
              📍 {[detail?.house_name, detail?.house_address].filter(Boolean).join(' • ')}
            </Text>
          ) : null}

          {/* Huy hiệu Face ID */}
          <View style={heroStyles.faceIdPillRow}>
            <View
              style={[
                heroStyles.faceIdPill,
                detail?.has_face_enrolled
                  ? { backgroundColor: isDarkMode ? '#064E3B' : '#DCFCE7', borderColor: '#10B981' }
                  : { backgroundColor: isDarkMode ? '#451A03' : '#FEF3C7', borderColor: '#F59E0B' },
              ]}
            >
              <Ionicons
                name={detail?.has_face_enrolled ? 'scan-circle' : 'scan-outline'}
                size={12}
                color={detail?.has_face_enrolled ? '#10B981' : '#F59E0B'}
              />
              <Text style={[heroStyles.faceIdPillText, { color: detail?.has_face_enrolled ? '#047857' : '#B45309' }]}>
                {detail?.has_face_enrolled ? 'AI Face ID: Đã đăng ký' : 'Khuôn mặt: Chưa đăng ký'}
              </Text>
            </View>
          </View>
        </View>
      </View>

      {/* Dải 4 sinh hiệu tức thời */}
      <View style={heroStyles.metricsBar}>
        <View style={heroStyles.metricItem}>
          <Text style={[heroStyles.metricVal, { color: '#EF4444' }]}>
            {detail?.heart_rate ?? '--'} <Text style={heroStyles.metricUnit}>bpm</Text>
          </Text>
          <Text style={heroStyles.metricLabel}>Nhịp tim</Text>
        </View>
        <View style={heroStyles.metricDivider} />
        <View style={heroStyles.metricItem}>
          <Text style={[heroStyles.metricVal, { color: '#0284C7' }]}>
            {detail?.spo2 ? `${detail.spo2}%` : '--'}
          </Text>
          <Text style={heroStyles.metricLabel}>SpO₂</Text>
        </View>
        <View style={heroStyles.metricDivider} />
        <View style={heroStyles.metricItem}>
          <Text style={[heroStyles.metricVal, { color: '#10B981' }]}>
            {typeof detail?.steps === 'number' ? detail.steps.toLocaleString('vi-VN') : '--'}
          </Text>
          <Text style={heroStyles.metricLabel}>Bước chân</Text>
        </View>
        <View style={heroStyles.metricDivider} />
        <View style={heroStyles.metricItem}>
          <Text style={[heroStyles.metricVal, { color: '#F59E0B', fontSize: 13 }]} numberOfLines={1}>
            {detail?.activity_state || '--'}
          </Text>
          <Text style={heroStyles.metricLabel}>Tư thế</Text>
        </View>
      </View>

      <TouchableOpacity
        style={[heroStyles.heroReportBtn, { backgroundColor: isDarkMode ? '#0284C722' : '#E0F2FE' }]}
        activeOpacity={0.85}
        onPress={onViewAnalytics}
      >
        <Ionicons name="bar-chart" size={15} color="#0284C7" style={{ marginRight: 6 }} />
        <Text style={heroStyles.heroReportBtnText}>Xem Báo Cáo & Phân Tích Sinh Hiệu</Text>
        <Ionicons name="chevron-forward" size={14} color="#0284C7" />
      </TouchableOpacity>
    </View>
  );
};

// =============================================================
// 2. TAB BỆNH ÁN & BỆNH LÝ NỀN (PatientRecordTab)
// =============================================================
export interface PatientRecordTabProps {
  detail: PatientDetail | null;
  isDarkMode: boolean;
  colors: any;
  onOpenNotesModal: () => void;
  onOpenAddCondition: () => void;
  onOpenEditCondition: (c: ConditionItem) => void;
  onDeleteCondition: (id: string, name: string) => void;
  onOpenAllergiesDietModal: () => void;
}

// Hiển thị tab hồ sơ bệnh án, ghi chú, bệnh lý nền và dị ứng
export const PatientRecordTab: React.FC<PatientRecordTabProps> = ({
  detail,
  isDarkMode,
  colors,
  onOpenNotesModal,
  onOpenAddCondition,
  onOpenEditCondition,
  onDeleteCondition,
  onOpenAllergiesDietModal,
}) => {
  return (
    <View>
      {/* Ghi chú & dặn dò */}
      <View style={[tabStyles.sectionBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: '#3B82F644' }]}>
        <View style={tabStyles.sectionHeaderRow}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', marginRight: 8 }}>
            <Ionicons name="chatbox-ellipses" size={17} color={Colors.primary} style={{ marginRight: 6 }} />
            <Text style={[tabStyles.sectionTitle, { color: colors.textPrimary }]}>Ghi chú & Dặn dò Bác sĩ</Text>
          </View>
          <TouchableOpacity style={tabStyles.btnActionSmall} onPress={onOpenNotesModal}>
            <Ionicons name="create-outline" size={13} color={Colors.primary} style={{ marginRight: 2 }} />
            <Text style={tabStyles.btnActionSmallText}>Chỉnh sửa</Text>
          </TouchableOpacity>
        </View>

        <Text style={[tabStyles.notesContent, { color: isDarkMode ? '#E2E8F0' : '#334155' }]}>
          {detail?.doctor_notes || 'Chưa có lời dặn dò y tế nào cho bệnh nhân này.'}
        </Text>

        <View style={tabStyles.nextApptBox}>
          <Ionicons name="calendar-outline" size={14} color={Colors.primary} style={{ marginRight: 6 }} />
          <Text style={[tabStyles.nextApptText, { color: colors.textPrimary }]}>
            Lịch tái khám dự kiến:{' '}
            <Text style={{ fontWeight: '700', color: Colors.primary }}>
              {detail?.next_appointment || 'Chưa lên lịch'}
            </Text>
          </Text>
        </View>
      </View>

      {/* Danh mục bệnh lý nền */}
      <View style={[tabStyles.sectionBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
        <View style={tabStyles.sectionHeaderRow}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', marginRight: 8 }}>
            <Ionicons name="pulse" size={17} color="#DC2626" style={{ marginRight: 6 }} />
            <Text style={[tabStyles.sectionTitle, { color: colors.textPrimary }]}>
              Bệnh lý nền ({detail?.conditions?.length || 0})
            </Text>
          </View>
          <TouchableOpacity style={tabStyles.btnActionSmall} onPress={onOpenAddCondition}>
            <Ionicons name="add" size={14} color={Colors.primary} style={{ marginRight: 2 }} />
            <Text style={tabStyles.btnActionSmallText}>Thêm</Text>
          </TouchableOpacity>
        </View>

        {(!detail?.conditions || detail.conditions.length === 0) ? (
          <Text style={{ fontSize: 12.5, color: '#94A3B8', fontStyle: 'italic', marginVertical: 6 }}>
            Chưa có bệnh lý nền nào được ghi nhận.
          </Text>
        ) : (
          detail.conditions.map((item) => {
            const isDanger = item.severity === 'danger';
            const isWarning = item.severity === 'warning';
            return (
              <View
                key={item.id}
                style={[
                  tabStyles.conditionRow,
                  {
                    backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                    borderColor: isDanger ? '#EF444455' : isWarning ? '#F59E0B55' : colors.border,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[tabStyles.conditionName, { color: colors.textPrimary }]}>{item.name}</Text>
                    <View
                      style={[
                        tabStyles.badgeSeverity,
                        {
                          backgroundColor: isDanger ? '#FEE2E2' : isWarning ? '#FEF3C7' : '#DCFCE7',
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontSize: 10,
                          fontWeight: '700',
                          color: isDanger ? '#DC2626' : isWarning ? '#B45309' : '#059669',
                        }}
                      >
                        {isDanger ? 'Nguy cơ cao' : isWarning ? 'Cảnh báo' : 'Thông tin'}
                      </Text>
                    </View>
                  </View>
                  {item.note ? (
                    <Text style={[tabStyles.conditionNote, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
                      {item.note}
                    </Text>
                  ) : null}
                </View>

                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <TouchableOpacity onPress={() => onOpenEditCondition(item)}>
                    <Ionicons name="create-outline" size={18} color="#0284C7" />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => onDeleteCondition(item.id, item.name)}>
                    <Ionicons name="trash-outline" size={18} color="#EF4444" />
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </View>

      {/* Dị ứng & Dinh dưỡng */}
      <View style={[tabStyles.sectionBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
        <View style={tabStyles.sectionHeaderRow}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', marginRight: 8 }}>
            <Ionicons name="warning" size={17} color="#F59E0B" style={{ marginRight: 6 }} />
            <Text style={[tabStyles.sectionTitle, { color: colors.textPrimary }]}>Dị ứng & Chế độ Dinh dưỡng</Text>
          </View>
          <TouchableOpacity style={tabStyles.btnActionSmall} onPress={onOpenAllergiesDietModal}>
            <Ionicons name="create-outline" size={13} color={Colors.primary} style={{ marginRight: 2 }} />
            <Text style={tabStyles.btnActionSmallText}>Cập nhật</Text>
          </TouchableOpacity>
        </View>

        <View style={{ gap: 8 }}>
          <View style={[tabStyles.dietSubCard, { backgroundColor: isDarkMode ? '#0F172A' : '#FEF2F2', borderColor: '#FCA5A5' }]}>
            <View style={tabStyles.dietSubHeader}>
              <Ionicons name="alert-circle" size={14} color="#EF4444" style={{ marginRight: 4 }} />
              <Text style={[tabStyles.dietSubTitle, { color: '#DC2626' }]}>Dị ứng thuốc & thực phẩm:</Text>
            </View>
            <Text style={[tabStyles.dietSubContent, { color: isDarkMode ? '#CBD5E1' : '#334155' }]}>
              {detail?.drug_allergies || detail?.food_allergies
                ? [detail.drug_allergies ? `Thuốc: ${detail.drug_allergies}` : null, detail.food_allergies ? `Thức ăn: ${detail.food_allergies}` : null].filter(Boolean).join(' • ')
                : 'Không có dị ứng nào được báo cáo.'}
            </Text>
          </View>

          <View style={[tabStyles.dietSubCard, { backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF', borderColor: '#BFDBFE' }]}>
            <View style={tabStyles.dietSubHeader}>
              <Ionicons name="nutrition" size={14} color="#0284C7" style={{ marginRight: 4 }} />
              <Text style={[tabStyles.dietSubTitle, { color: '#0284C7' }]}>Chế độ ăn khuyến nghị:</Text>
            </View>
            <Text style={[tabStyles.dietSubContent, { color: isDarkMode ? '#CBD5E1' : '#334155' }]}>
              {detail?.dietary_notes || 'Chưa thiết lập chế độ dinh dưỡng chuyên biệt.'}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
};

// =============================================================
// 3. TAB ĐƠN THUỐC (PatientPrescriptionsTab)
// =============================================================
export interface PatientPrescriptionsTabProps {
  prescriptions: PrescriptionItem[];
  isDarkMode: boolean;
  colors: any;
  onOpenCreatePrescription?: (prefill?: {
    diagnosis?: string;
    generalNotes?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  }) => void;
  onOpenAddModal?: () => void;
  onOpenEditPrescription?: (item: PrescriptionItem) => void;
  onOpenEditModal?: (item: PrescriptionItem) => void;
  onDeletePrescription: (id: string, name: string) => void;
  onDeletePrescriptionGroup?: (ids: string[], title: string) => void;
  onUpdatePrescriptionGroup?: (
    ids: string[],
    updates: { diagnosis: string; general_notes: string; start_date: string; end_date: string }
  ) => Promise<void>;
  onToggleSpeakerReminder?: (id: string) => void | Promise<any>;
  onToggleSpeaker?: (item: PrescriptionItem) => void;
}

// Hiển thị và quản lý danh sách đơn thuốc theo nhóm của bệnh nhân
export const PatientPrescriptionsTab: React.FC<PatientPrescriptionsTabProps> = ({
  prescriptions,
  isDarkMode,
  colors,
  onOpenCreatePrescription,
  onOpenAddModal,
  onOpenEditPrescription,
  onOpenEditModal,
  onDeletePrescription,
  onDeletePrescriptionGroup,
  onUpdatePrescriptionGroup,
  onToggleSpeakerReminder,
  onToggleSpeaker,
}) => {
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [editPickerGroupKey, setEditPickerGroupKey] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editStartDateText, setEditStartDateText] = useState('');
  const [editEndDateText, setEditEndDateText] = useState('');
  const [isSavingGroupMeta, setIsSavingGroupMeta] = useState(false);
  const handleAdd = onOpenCreatePrescription || onOpenAddModal || (() => {});
  const handleEdit = onOpenEditPrescription || onOpenEditModal || (() => {});
  // Chuyển trạng thái nhắc nhở qua loa cho thuốc bằng callback ưu tiên theo ID hoặc theo đối tượng thuốc.
  const handleToggle = (item: PrescriptionItem) => {
    if (onToggleSpeakerReminder) onToggleSpeakerReminder(item.id);
    else if (onToggleSpeaker) onToggleSpeaker(item);
  };
  const groupedPrescriptions = groupPrescriptionsByOrder(prescriptions);
  const selectedGroup = groupedPrescriptions.find((g) => g.key === selectedGroupKey) || null;
  const editPickerGroup = groupedPrescriptions.find((g) => g.key === editPickerGroupKey) || null;

  // Nạp sẵn tên đơn thuốc, ghi chú và ngày bắt đầu kết thúc vào form khi mở popup sửa nhóm đơn.
  useEffect(() => {
    if (!editPickerGroup) return;
    setEditTitle(editPickerGroup.title || '');
    setEditNotes(editPickerGroup.generalNotes || '');
    setEditStartDateText(formatShortDate(editPickerGroup.startDate || editPickerGroup.createdAt) || '');
    setEditEndDateText(formatShortDate(editPickerGroup.endDate) || '');
  }, [editPickerGroupKey]);

  // Chuyển chuỗi ngày dd/mm/yyyy thành chuỗi ISO lúc 08:00 hoặc dùng ngày dự phòng nếu sai định dạng.
  const parseDmyToIso = (dmy: string, fallbackIso?: string | null): string => {
    const m = dmy.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      const dd = Number(m[1]);
      const mm = Number(m[2]) - 1;
      const yyyy = Number(m[3]);
      const d = new Date(yyyy, mm, dd, 8, 0, 0);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return fallbackIso || new Date().toISOString();
  };

  // Kiểm tra tên đơn hợp lệ rồi lưu tiêu đề, ghi chú và thời hạn mới cho cả nhóm đơn thuốc.
  const handleSaveGroupMeta = async () => {
    if (!editPickerGroup || !onUpdatePrescriptionGroup) return;
    // Chặn lưu chỉnh sửa nhóm đơn thuốc và hiện cảnh báo nếu bác sĩ để trống tên đơn hoặc chẩn đoán.
    if (!editTitle.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập tên đơn / chẩn đoán.');
      return;
    }
    // Bắt lỗi khi cập nhật siêu dữ liệu nhóm đơn thuốc lên server và quản lý trạng thái đang lưu.
    try {
      setIsSavingGroupMeta(true);
      const startIso = parseDmyToIso(editStartDateText, editPickerGroup.startDate || editPickerGroup.createdAt);
      const endIso = editEndDateText.trim()
        ? parseDmyToIso(editEndDateText, editPickerGroup.endDate)
        : new Date(new Date(startIso).getTime() + 4 * 86400_000).toISOString();
      await onUpdatePrescriptionGroup(
        editPickerGroup.items.map((m) => m.id),
        {
          diagnosis: editTitle.trim(),
          general_notes: editNotes.trim(),
          start_date: startIso,
          end_date: endIso,
        }
      );
      setEditPickerGroupKey(null);
      Alert.alert('Thành công', 'Đã cập nhật thông tin đơn thuốc.');
    } catch {
      Alert.alert('Lỗi', 'Không thể cập nhật thông tin đơn thuốc.');
    } finally {
      setIsSavingGroupMeta(false);
    }
  };

  return (
    <View>
      <TouchableOpacity style={tabStyles.btnPrescribeNew} onPress={() => handleAdd()} activeOpacity={0.85}>
        <Ionicons name="add-circle" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
        <Text style={tabStyles.btnPrescribeNewText}>Kê Đơn Thuốc Mới</Text>
      </TouchableOpacity>

      {groupedPrescriptions.length === 0 ? (
        <View style={tabStyles.emptyBox}>
          <Ionicons name="medkit-outline" size={42} color="#94A3B8" />
          <Text style={{ fontSize: 13, color: '#94A3B8', marginTop: 8, textAlign: 'center' }}>
            Bệnh nhân chưa có đơn thuốc nào đang điều trị.
          </Text>
        </View>
      ) : (
        groupedPrescriptions.map((group) => {
          const dateRangeText = formatRxDateRange(group.startDate, group.endDate, group.createdAt);
          const isActive = isPrescriptionActive(group.items[0]?.status, group.endDate);
          const rxCode = formatPrescriptionCode(group.items[0]?.id);

          return (
            <TouchableOpacity
              key={group.key}
              activeOpacity={0.8}
              onPress={() => setSelectedGroupKey(group.key)}
              style={[
                tabStyles.rxCard,
                {
                  backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                  borderColor: colors.border,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                },
              ]}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View
                    style={{
                      backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 6,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                      {rxCode}
                    </Text>
                  </View>
                  <Text
                    style={{ fontSize: 14.5, fontWeight: '800', color: '#0284C7', flex: 1, minWidth: 0 }}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {group.title}
                  </Text>
                  <View
                    style={{
                      backgroundColor: isActive ? (isDarkMode ? '#064E3B' : '#DCFCE7') : (isDarkMode ? '#334155' : '#F1F5F9'),
                      borderWidth: 1,
                      borderColor: isActive ? '#86EFAC' : '#CBD5E1',
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 999,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: isActive ? '#047857' : '#64748B' }}>
                      {isActive ? 'Đang dùng' : 'Đã hoàn thành'}
                    </Text>
                  </View>
                </View>

                <Text style={{ fontSize: 11.5, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 5 }} numberOfLines={1}>
                  {group.items.length} thuốc • {group.doctorName || 'Bác sĩ phụ trách'}
                  {dateRangeText ? ` • ${dateRangeText}` : ''}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
            </TouchableOpacity>
          );
        })
      )}

      {/* Modal Chi tiết Đơn thuốc khi bấm vào thẻ */}
      <Modal
        visible={Boolean(selectedGroup)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedGroupKey(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <View
            style={{
              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
              borderRadius: 16,
              padding: 16,
              maxHeight: '86%',
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            {selectedGroup && (() => {
              const dateRangeText = formatRxDateRange(selectedGroup.startDate, selectedGroup.endDate, selectedGroup.createdAt);
              const isActive = isPrescriptionActive(selectedGroup.items[0]?.status, selectedGroup.endDate);
              const dailySchedule = buildDailyDoseSchedule(selectedGroup.items);
              const rxCode = formatPrescriptionCode(selectedGroup.items[0]?.id);
              const allSpeakerOn = selectedGroup.items.every((it) => it.enable_speaker_reminder);

              // Đóng modal xem chi tiết nhóm đơn và mở modal chỉnh sửa thông tin chung của nhóm thuốc đó.
              const handleEditGroup = () => {
                setSelectedGroupKey(null);
                setEditPickerGroupKey(selectedGroup.key);
              };

              // Đóng modal chi tiết và kích hoạt xác nhận xóa toàn bộ danh sách thuốc thuộc nhóm đơn đang chọn.
              const handleDeleteGroup = () => {
                setSelectedGroupKey(null);
                if (onDeletePrescriptionGroup && selectedGroup.items.length > 1) {
                  onDeletePrescriptionGroup(
                    selectedGroup.items.map((m) => m.id),
                    `${selectedGroup.title} (${selectedGroup.items.length} thuốc)`
                  );
                  return;
                }
                onDeletePrescription(selectedGroup.items[0].id, selectedGroup.items[0].medication_name);
              };

              // Đồng loạt bật hoặc tắt nhắc uống thuốc qua loa cho mọi thuốc đang lệch trạng thái trong nhóm đơn.
              const handleToggleGroupSpeaker = () => {
                for (const med of selectedGroup.items) {
                  if (Boolean(med.enable_speaker_reminder) === allSpeakerOn) {
                    handleToggle(med);
                  }
                }
              };

              return (
                <>
                  {/* Header Chi tiết Đơn thuốc + nút Sửa/Xóa/Đóng ở góc trên bên phải */}
                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 8,
                      borderBottomWidth: 1,
                      borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0',
                      paddingBottom: 10,
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 16, fontWeight: '800', color: colors.textPrimary }}>
                        {selectedGroup.title}
                      </Text>
                      <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#64748B', marginTop: 2 }}>
                        Mã đơn: {rxCode}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <TouchableOpacity
                        style={[tabStyles.rxEditBtn, { paddingHorizontal: 8, paddingVertical: 5 }]}
                        onPress={handleEditGroup}
                      >
                        <Ionicons name="create-outline" size={14} color="#0284C7" style={{ marginRight: 3 }} />
                        <Text style={[tabStyles.rxEditBtnText, { fontSize: 11.5 }]}>Sửa</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[tabStyles.rxDeleteBtn, { paddingHorizontal: 8, paddingVertical: 5 }]}
                        onPress={handleDeleteGroup}
                      >
                        <Ionicons name="trash-outline" size={14} color="#EF4444" style={{ marginRight: 3 }} />
                        <Text style={[tabStyles.rxDeleteBtnText, { fontSize: 11.5 }]}>Xóa</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => setSelectedGroupKey(null)}
                        style={{ padding: 4 }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Ionicons name="close" size={20} color="#64748B" />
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
                          backgroundColor: isActive ? (isDarkMode ? '#064E3B' : '#DCFCE7') : (isDarkMode ? '#334155' : '#F1F5F9'),
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 999,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: isActive ? '#047857' : '#64748B' }}>
                          {isActive ? 'Đang dùng' : 'Đã hoàn thành'}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                        {selectedGroup.isFamilyAdded
                          ? `Người nhà tự thêm${selectedGroup.doctorName ? ` · ${selectedGroup.doctorName}` : ''}`
                          : `Bác sĩ kê: ${selectedGroup.doctorName || 'Bác sĩ phụ trách'}`}
                      </Text>
                    </View>

                    {dateRangeText ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4 }}>
                        <Ionicons name="calendar-outline" size={13} color="#0284C7" />
                        <Text style={{ fontSize: 12, fontWeight: '600', color: isDarkMode ? '#CBD5E1' : '#334155' }}>
                          {dateRangeText}
                        </Text>
                      </View>
                    ) : null}

                    {selectedGroup.generalNotes ? (
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#475569', marginBottom: 8, fontStyle: 'italic' }}>
                        Dặn dò bác sĩ: {selectedGroup.generalNotes}
                      </Text>
                    ) : null}

                    <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginTop: 4, marginBottom: 6 }}>
                      Danh sách thuốc ({selectedGroup.items.length} loại)
                    </Text>

                    {selectedGroup.items.map((item, medIdx) => {
                      const sessionCount = item.schedule_times?.length || 1;
                      return (
                        <View
                          key={item.id}
                          style={{
                            paddingTop: medIdx > 0 ? 8 : 0,
                            marginTop: medIdx > 0 ? 8 : 0,
                            borderTopWidth: medIdx > 0 ? 1 : 0,
                            borderTopColor: isDarkMode ? '#334155' : '#F1F5F9',
                          }}
                        >
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingRight: 2 }}>
                            <Text style={[tabStyles.rxMedName, { color: colors.textPrimary, flex: 1, minWidth: 0 }]}>
                              {medIdx + 1}. {item.medication_name}
                            </Text>
                            {item.quantity ? (
                              <View
                                style={{
                                  backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF',
                                  borderColor: '#0284C7',
                                  borderWidth: 0.8,
                                  paddingHorizontal: 7,
                                  paddingVertical: 2,
                                  borderRadius: 6,
                                  flexShrink: 0,
                                  marginRight: 2,
                                }}
                              >
                                <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#0284C7' }}>
                                  Tổng: {item.quantity}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          <Text style={[tabStyles.rxDosage, { color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }]}>
                            Liều dùng: <Text style={{ fontWeight: '700', color: colors.textPrimary }}>{item.dosage}</Text> • {sessionCount} buổi/ngày • {item.frequency || 'Hàng ngày'}
                          </Text>

                          {item.schedule_times && item.schedule_times.length > 0 && (
                            <View style={tabStyles.rxScheduleRow}>
                              {item.schedule_times.map((t, idx) => (
                                <View key={idx} style={tabStyles.timeTag}>
                                  <Ionicons name="alarm-outline" size={11} color="#0284C7" style={{ marginRight: 3 }} />
                                  <Text style={tabStyles.timeTagText}>{formatSessionTimeLabel(t)}</Text>
                                </View>
                              ))}
                            </View>
                          )}

                          {item.instructions ? (
                            <Text style={[tabStyles.rxInstructions, { color: isDarkMode ? '#CBD5E1' : '#334155' }]}>
                              📝 Cách dùng: {item.instructions}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })}

                    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
                      <TouchableOpacity
                        style={[
                          tabStyles.speakerToggleBtn,
                          allSpeakerOn
                            ? { backgroundColor: isDarkMode ? '#064E3B' : '#DCFCE7', borderColor: '#10B981' }
                            : { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9', borderColor: colors.border },
                        ]}
                        onPress={handleToggleGroupSpeaker}
                      >
                        <Ionicons
                          name={allSpeakerOn ? 'volume-high' : 'volume-mute'}
                          size={14}
                          color={allSpeakerOn ? '#10B981' : '#94A3B8'}
                          style={{ marginRight: 4 }}
                        />
                        <Text
                          style={[
                            tabStyles.speakerToggleBtnText,
                            { color: allSpeakerOn ? '#047857' : '#94A3B8' },
                          ]}
                        >
                          {allSpeakerOn ? 'Loa: BẬT' : 'Loa: TẮT'}
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {dailySchedule.length > 0 && (
                      <View
                        style={{
                          marginTop: 10,
                          padding: 10,
                          borderRadius: 10,
                          backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                          borderWidth: 1,
                          borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: colors.textPrimary, marginBottom: 6 }}>
                          Lịch nhắc
                        </Text>
                        {dailySchedule.map((slot) => (
                          <View key={slot.time} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 4 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#0284C7', width: 42 }}>
                              {slot.time}
                            </Text>
                            <Text style={{ fontSize: 11.5, color: isDarkMode ? '#CBD5E1' : '#334155', flex: 1, lineHeight: 16 }}>
                              {slot.summary}
                            </Text>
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

      {/* Modal Chỉnh sửa đơn thuốc: Sửa / Xóa từng thuốc & Thêm thuốc vào đơn */}
      <Modal
        visible={Boolean(editPickerGroup)}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setEditPickerGroupKey(null)}
      >
        <KeyboardSafeView mode="modal" style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'center', padding: 20 }}>
          <View
            style={{
              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
              borderRadius: 16,
              padding: 16,
              maxHeight: '78%',
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15.5, fontWeight: '800', color: colors.textPrimary }}>
                  Chỉnh sửa đơn thuốc
                </Text>
                {editPickerGroup ? (
                  <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                    Đơn {formatPrescriptionCode(editPickerGroup.items[0]?.id)} • {editPickerGroup.items.length} thuốc
                  </Text>
                ) : null}
              </View>
              <TouchableOpacity onPress={() => setEditPickerGroupKey(null)} style={{ padding: 4 }}>
                <Ionicons name="close" size={20} color="#64748B" />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {/* Chỉnh sửa thông tin chung của đơn thuốc */}
              <View
                style={{
                  padding: 10,
                  borderRadius: 10,
                  marginBottom: 10,
                  backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                  borderWidth: 1,
                  borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: colors.textPrimary, marginBottom: 4 }}>
                  Tên đơn / Chẩn đoán (*)
                </Text>
                <TextInput
                  value={editTitle}
                  onChangeText={setEditTitle}
                  placeholder="VD: Viêm mũi họng cấp..."
                  placeholderTextColor="#94A3B8"
                  style={{
                    backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    fontSize: 13,
                    color: colors.textPrimary,
                    marginBottom: 8,
                  }}
                />

                <Text style={{ fontSize: 11.5, fontWeight: '700', color: colors.textPrimary, marginBottom: 4 }}>
                  Dặn dò bác sĩ
                </Text>
                <TextInput
                  value={editNotes}
                  onChangeText={setEditNotes}
                  placeholder="VD: Ăn nhạt, uống nhiều nước..."
                  placeholderTextColor="#94A3B8"
                  style={{
                    backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    fontSize: 13,
                    color: colors.textPrimary,
                    marginBottom: 8,
                  }}
                />

                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: colors.textPrimary, marginBottom: 4 }}>
                      Ngày bắt đầu
                    </Text>
                    <TextInput
                      value={editStartDateText}
                      onChangeText={setEditStartDateText}
                      placeholder="DD/MM/YYYY"
                      placeholderTextColor="#94A3B8"
                      style={{
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 12.5,
                        color: colors.textPrimary,
                      }}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: colors.textPrimary, marginBottom: 4 }}>
                      Ngày kết thúc
                    </Text>
                    <TextInput
                      value={editEndDateText}
                      onChangeText={setEditEndDateText}
                      placeholder="DD/MM/YYYY"
                      placeholderTextColor="#94A3B8"
                      style={{
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 12.5,
                        color: colors.textPrimary,
                      }}
                    />
                  </View>
                </View>

                {onUpdatePrescriptionGroup ? (
                  <TouchableOpacity
                    disabled={isSavingGroupMeta}
                    onPress={handleSaveGroupMeta}
                    style={{
                      marginTop: 10,
                      backgroundColor: '#16A34A',
                      borderRadius: 8,
                      paddingVertical: 8,
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 6,
                    }}
                  >
                    {isSavingGroupMeta && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#FFFFFF' }}>
                      {isSavingGroupMeta ? 'Đang lưu...' : 'Lưu thông tin đơn'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              <Text style={{ fontSize: 11.5, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                Thuốc trong đơn ({editPickerGroup?.items.length || 0})
              </Text>

              {(editPickerGroup?.items || []).map((med, idx) => (
                <View
                  key={med.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: 10,
                    borderRadius: 10,
                    marginBottom: 8,
                    backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    gap: 8,
                  }}
                >
                  <TouchableOpacity
                    style={{ flex: 1, minWidth: 0 }}
                    activeOpacity={0.75}
                    onPress={() => {
                      setEditPickerGroupKey(null);
                      // Mở form chỉnh sửa chi tiết cho từng thuốc khi người dùng bấm trực tiếp vào dòng thuốc trong nhóm.
                      handleEdit(med);
                    }}
                  >
                    <Text style={{ fontSize: 13.5, fontWeight: '700', color: colors.textPrimary }} numberOfLines={1}>
                      {idx + 1}. {med.medication_name}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }} numberOfLines={1}>
                      {med.dosage}{med.quantity ? ` • Tổng: ${med.quantity}` : ''}
                    </Text>
                  </TouchableOpacity>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TouchableOpacity
                      onPress={() => {
                        setEditPickerGroupKey(null);
                        // Mở form chỉnh sửa thông tin thuốc khi người dùng nhấn nút biểu tượng bút trên dòng thuốc.
                        handleEdit(med);
                      }}
                      style={[tabStyles.rxEditBtn, { paddingHorizontal: 8, paddingVertical: 6 }]}
                    >
                      <Ionicons name="create-outline" size={14} color="#0284C7" />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setEditPickerGroupKey(null);
                        onDeletePrescription(med.id, med.medication_name);
                      }}
                      style={[tabStyles.rxDeleteBtn, { paddingHorizontal: 8, paddingVertical: 6 }]}
                    >
                      <Ionicons name="trash-outline" size={14} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              {onOpenCreatePrescription && editPickerGroup ? (
                <TouchableOpacity
                  onPress={() => {
                    const target = editPickerGroup;
                    setEditPickerGroupKey(null);
                    onOpenCreatePrescription({
                      diagnosis: target.title,
                      generalNotes: target.generalNotes,
                      startDate: target.startDate,
                      endDate: target.endDate,
                    });
                  }}
                  style={{
                    flex: 1,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    paddingVertical: 10,
                    borderRadius: 10,
                    backgroundColor: '#0284C7',
                  }}
                >
                  <Ionicons name="add-circle-outline" size={16} color="#FFFFFF" />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Thêm thuốc</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={() => setEditPickerGroupKey(null)}
                style={{
                  flex: 1,
                  paddingVertical: 10,
                  borderRadius: 10,
                  alignItems: 'center',
                  backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#E2E8F0' : '#475569' }}>Đóng</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardSafeView>
      </Modal>
    </View>
  );
};

// =============================================================
// 4. TAB THEO DÕI SINH HIỆU (PatientVitalsTab)
// =============================================================
export interface PatientVitalsTabProps {
  detail?: PatientDetail | null;
  hrHigh?: string;
  hrLow?: string;
  spo2Low?: string;
  isDarkMode: boolean;
  colors: any;
  onOpenThresholdModal: () => void;
  onViewAnalytics: () => void;
}

// Hiển thị ngưỡng cảnh báo nhịp tim, SpO2 và nút mở báo cáo phân tích
export const PatientVitalsTab: React.FC<PatientVitalsTabProps> = ({
  detail: _detail,
  hrHigh,
  hrLow,
  spo2Low,
  isDarkMode,
  colors,
  onOpenThresholdModal,
  onViewAnalytics,
}) => {
  return (
    <View>
      <View style={[tabStyles.sectionBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
        <View style={tabStyles.sectionHeaderRow}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', marginRight: 8 }}>
            <Ionicons name="options" size={17} color="#2563EB" style={{ marginRight: 6 }} />
            <Text style={[tabStyles.sectionTitle, { color: colors.textPrimary }]} numberOfLines={1}>Ngưỡng Cảnh Báo Sinh Hiệu</Text>
          </View>
          <TouchableOpacity style={tabStyles.btnActionSmall} onPress={onOpenThresholdModal}>
            <Ionicons name="create-outline" size={13} color={Colors.primary} style={{ marginRight: 2 }} />
            <Text style={tabStyles.btnActionSmallText}>Cấu hình</Text>
          </TouchableOpacity>
        </View>

        <View style={{ gap: 8 }}>
          <View style={tabStyles.thresholdRow}>
            <Text style={tabStyles.thresholdLabel}>Nhịp tim tối thiểu (Min):</Text>
            <Text style={[tabStyles.thresholdVal, { color: colors.textPrimary }]}>
              {hrLow ? `${hrLow} bpm` : '50 bpm (Chuẩn)'}
            </Text>
          </View>
          <View style={tabStyles.thresholdRow}>
            <Text style={tabStyles.thresholdLabel}>Nhịp tim tối đa (Max):</Text>
            <Text style={[tabStyles.thresholdVal, { color: colors.textPrimary }]}>
              {hrHigh ? `${hrHigh} bpm` : '110 bpm (Chuẩn)'}
            </Text>
          </View>
          <View style={[tabStyles.thresholdRow, { borderBottomWidth: 0 }]}>
            <Text style={tabStyles.thresholdLabel}>Ngưỡng suy hô hấp SpO₂ Min:</Text>
            <Text style={[tabStyles.thresholdVal, { color: '#DC2626' }]}>
              {spo2Low ? `${spo2Low}%` : '93% (Chuẩn)'}
            </Text>
          </View>
        </View>
      </View>

      <TouchableOpacity style={tabStyles.btnOpenAnalytics} onPress={onViewAnalytics} activeOpacity={0.85}>
        <Ionicons name="analytics" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
        <Text style={tabStyles.btnOpenAnalyticsText}>Mở Báo Cáo & Phân Tích Chi Tiết</Text>
      </TouchableOpacity>
    </View>
  );
};

const heroStyles = StyleSheet.create({
  heroCard: { borderRadius: 16, padding: 16, borderWidth: 1, elevation: 2, marginBottom: 14 },
  heroRow: { flexDirection: 'row', alignItems: 'center' },
  avatarBig: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: '#0284C7',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  avatarBigImg: { width: '100%', height: '100%' },
  avatarBigText: { color: '#FFFFFF', fontSize: 20, fontWeight: '800' },
  heroNameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heroName: { fontSize: 16.5, fontWeight: '800', flex: 1, marginRight: 6 },
  badgeAge: { backgroundColor: '#F1F5F9', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
  badgeAgeText: { fontSize: 11, fontWeight: '700', color: '#64748B' },
  heroSub: { fontSize: 11.5, marginTop: 2 },
  heroAddress: { fontSize: 11, marginTop: 2 },
  faceIdPillRow: { flexDirection: 'row', marginTop: 6 },
  faceIdPill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, borderWidth: 1, gap: 4 },
  faceIdPillText: { fontSize: 10, fontWeight: '700' },
  metricsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC33',
    borderRadius: 10,
    paddingVertical: 10,
    marginTop: 12,
  },
  metricItem: { flex: 1, alignItems: 'center' },
  metricVal: { fontSize: 14, fontWeight: '800' },
  metricUnit: { fontSize: 10, fontWeight: '400' },
  metricLabel: { fontSize: 10, color: '#94A3B8', marginTop: 1 },
  metricDivider: { width: 1, height: 24, backgroundColor: '#CBD5E1' },
  heroReportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 8,
    marginTop: 10,
  },
  heroReportBtnText: { fontSize: 12.5, fontWeight: '700', color: '#0284C7' },
});

const tabStyles = StyleSheet.create({
  sectionBox: { borderRadius: 12, padding: 14, borderWidth: 1, marginBottom: 12 },
  sectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  sectionTitle: { fontSize: 13.5, fontWeight: '800' },
  btnActionSmall: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#EFF6FF' },
  btnActionSmallText: { fontSize: 11, fontWeight: '700', color: Colors.primary },
  notesContent: { fontSize: 12.5, lineHeight: 18 },
  nextApptBox: { flexDirection: 'row', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#CBD5E1' },
  nextApptText: { fontSize: 12 },
  conditionRow: { flexDirection: 'row', alignItems: 'center', padding: 10, borderRadius: 8, borderWidth: 1, marginBottom: 6 },
  badgeSeverity: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  conditionName: { fontSize: 13.5, fontWeight: '700' },
  conditionNote: { fontSize: 11.5, marginTop: 2 },
  dietSubCard: { borderRadius: 8, padding: 10, borderWidth: 1 },
  dietSubHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  dietSubTitle: { fontSize: 12, fontWeight: '700' },
  dietSubContent: { fontSize: 11.5, lineHeight: 16 },
  btnPrescribeNew: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563EB',
    paddingVertical: 10,
    borderRadius: 10,
    marginBottom: 12,
  },
  btnPrescribeNewText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  emptyBox: { alignItems: 'center', paddingVertical: 40 },
  rxCard: { borderRadius: 12, padding: 12, borderWidth: 1, marginBottom: 10 },
  rxHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  rxMedName: { fontSize: 14.5, fontWeight: '700' },
  rxDosage: { fontSize: 11.5, marginTop: 2 },
  speakerToggleBtn: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6, borderWidth: 1 },
  speakerToggleBtnText: { fontSize: 10, fontWeight: '700' },
  rxScheduleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  rxScheduleLabel: { fontSize: 11 },
  timeTag: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#EFF6FF', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  timeTagText: { fontSize: 10.5, fontWeight: '700', color: '#0284C7' },
  rxInstructions: { fontSize: 11.5, marginTop: 6, lineHeight: 16 },
  rxActionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#E2E8F066' },
  rxDoctorCredit: { fontSize: 11 },
  rxEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#EFF6FF',
    minHeight: 32,
  },
  rxEditBtnText: { fontSize: 13, color: '#0284C7', fontWeight: '700' },
  rxDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#FEE2E2',
    minHeight: 32,
  },
  rxDeleteBtnText: { fontSize: 13, color: '#EF4444', fontWeight: '700' },
  thresholdRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E2E8F044' },
  thresholdLabel: { fontSize: 12, color: '#64748B' },
  thresholdVal: { fontSize: 12.5, fontWeight: '700' },
  btnOpenAnalytics: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#2563EB', paddingVertical: 12, borderRadius: 10, marginTop: 8 },
  btnOpenAnalyticsText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});

