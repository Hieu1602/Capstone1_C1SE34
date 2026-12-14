/**
 * TỔNG QUAN FILE: AlertsListScreen.helpers.ts (apps/mobile/src/features/alerts/screens)
 * - Vai trò: Tập hợp các hàm lọc cảnh báo/thông báo theo quyền tài khoản, tách mã bệnh nhân/nhà và xử lý phản hồi lời mời/yêu cầu gia nhập nhà.
 * - Ai gọi / Nơi sử dụng: Màn hình danh sách cảnh báo `AlertsListScreen` (`mobile`).
 * - Luồng dữ liệu: Lọc sự cố từ store theo `device_id` & `user_id` (`filterValidIncidents`, `filterIncidentsByType`) và gọi `householdApi`/`incidentsApi` khi đồng ý hoặc từ chối vào nhà.
 */

import { LocalizedAlert as Alert } from '../../../i18n/LocalizedComponents';
import { incidentsApi, householdApi } from '../../../services/api';
import { useAlertStore } from '../../../store';
import { useAuthStore } from '../../../store/useAuthStore';
import { useDeviceStore } from '../../../store/useDeviceStore';
import { useVitalStore } from '../../../store/useVitalStore';

export type FilterType = 'ALL' | 'CRITICAL' | 'VITAL' | 'MEDICATION' | 'APPOINTMENT';

export const VALID_FILTERS: readonly FilterType[] = [
  'ALL',
  'CRITICAL',
  'MEDICATION',
  'APPOINTMENT',
];

export const APPOINTMENT_ALERT_TYPES = [
  'APPOINTMENT_SCHEDULED',
  'APPOINTMENT_REQUESTED',
  'APPOINTMENT_CONFIRMED',
  'APPOINTMENT_CANCELLED',
  'APPOINTMENT_RESCHEDULED',
  'APPOINTMENT_COMPLETED',
] as const;

const UNASSIGNED_HOUSE_ALERT_TYPES = [
  'HOUSE_MEMBER_ADDED',
  'MEMBER_ADDED',
  'HOUSE_INVITE_PENDING',
  'HOUSE_JOIN_REQUEST',
  'HOUSE_JOIN_APPROVED',
  'HOUSE_JOIN_REJECTED',
] as const;

/** Chuẩn hóa tham số điều hướng `filter` thành giá trị `FilterType` hợp lệ (hoặc `null`). */
export const parseFilterParam = (param: any): FilterType | null =>
  param && VALID_FILTERS.includes(param) ? param : null;

/** Tách giá trị `MEMBER_ID` hoặc `HOUSE_ID` được gắn trong chuỗi `notes` của thông báo. */
export const extractTagId = (
  notes: string | null | undefined,
  tag: 'MEMBER_ID' | 'HOUSE_ID'
): string | null => {
  // Trả về null ngay khi chuỗi ghi chú cảnh báo bị rỗng để tránh lỗi chạy biểu thức chính quy trích xuất ID
  if (!notes) return null;
  const match = notes.match(new RegExp(`${tag}:([0-9a-fA-F-]+)`));
  return match ? match[1] : null;
};

/** Gom toàn bộ tập hợp ID thiết bị IoT (`id` và `device_id` viết thường) thuộc tài khoản và các bệnh nhân. */
export const collectDeviceIds = (iotDevices: any[] | undefined, patientsList: any[] | undefined): Set<string> => {
  const ids = new Set<string>();
  // Chuẩn hóa mã id và device_id của thiết bị IoT về chữ thường rồi thêm vào tập hợp phục vụ lọc cảnh báo
  const addDevice = (d: any) => {
    if (d.id) ids.add(String(d.id).toLowerCase());
    if (d.device_id) ids.add(String(d.device_id).toLowerCase());
  };
  (iotDevices || []).forEach(addDevice);
  (patientsList || []).forEach((p: any) => (p.devices || []).forEach(addDevice));
  return ids;
};

/** Lọc danh sách sự cố hợp lệ theo vai trò tài khoản, trạng thái chưa vào nhà và danh sách thiết bị thuộc quyền. */
export const filterValidIncidents = (
  incidents: any[],
  opts: {
    isOwnerOrAdmin: boolean;
    isUnassignedAccount: boolean;
    currentUid: string;
    myDeviceIds: Set<string>;
  }
) => {
  const { isOwnerOrAdmin, isUnassignedAccount, currentUid, myDeviceIds } = opts;
  return incidents.filter((item) => {
    if (isOwnerOrAdmin && item.alert_type === 'HOUSE_INVITE_PENDING') return false;

    const noteStr =
      typeof item.notes === 'string' ? item.notes : typeof item.note === 'string' ? item.note : '';
    const userMatch = noteStr.match(/USER:([0-9a-fA-F-]+)/);
    if (userMatch && currentUid && userMatch[1].toLowerCase() !== currentUid) return false;

    if (isUnassignedAccount) {
      return (
        (UNASSIGNED_HOUSE_ALERT_TYPES as readonly string[]).includes(item.alert_type) ||
        noteStr.includes('USER:')
      );
    }

    if (myDeviceIds.size > 0 && item.device_id) {
      const itemDev = String(item.device_id).toLowerCase();
      if (itemDev !== 'system' && !myDeviceIds.has(itemDev)) {
        return false;
      }
    }

    return true;
  });
};

/** Đếm số thông báo sự cố hợp lệ chưa đọc cho tài khoản hiện tại (khớp với màn hình Cảnh báo). */
export const countUnreadValidIncidents = (
  incidents: any[] | undefined,
  opts: {
    userId?: string | number | null;
    user_id?: string | number | null;
    userRole?: string | null;
    role?: string | null;
    permissions?: any;
    house?: any;
    iotDevices?: any[];
    patientsList?: any[];
  }
): number => {
  const { userId, user_id, userRole, role, permissions, house, iotDevices, patientsList } = opts;
  const isOwnerOrAdmin =
    userRole === 'admin' ||
    role === 'admin' ||
    userRole === 'owner' ||
    role === 'owner' ||
    permissions?.is_owner === true ||
    permissions?.role_in_house === 'OWNER';
  const hasLinkedHouse = Boolean(
    (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
      (permissions?.role_in_house &&
        permissions?.role_in_house !== 'NEW_USER' &&
        permissions?.role_in_house !== 'NONE')
  );
  const currentUid = String(userId || user_id || '').toLowerCase();
  const myDeviceIds = collectDeviceIds(iotDevices, patientsList);
  const validIncidents = filterValidIncidents(incidents || [], {
    isOwnerOrAdmin,
    isUnassignedAccount: !hasLinkedHouse,
    currentUid,
    myDeviceIds,
  });
  return validIncidents.filter((item) => !item.is_acknowledged).length;
};

/** Lọc tiếp danh sách sự cố theo tab phân loại (`CRITICAL`, `VITAL`, `MEDICATION`, `APPOINTMENT` hoặc `ALL`). */
export const filterIncidentsByType = (validIncidents: any[], filterType: FilterType) =>
  validIncidents.filter((item) => {
    if (filterType === 'CRITICAL') {
      const lvl = (item.alert_level || '').toUpperCase();
      const aType = (item.alert_type || '').toUpperCase();
      return (
        lvl === 'CRITICAL' ||
        lvl === 'EMERGENCY' ||
        aType === 'FALL_DETECTED' ||
        aType === 'ACOUSTIC_DISTRESS' ||
        aType === 'CRITICAL_TRIAD' ||
        aType === 'DEVICE_BATTERY_DEAD' ||
        aType === 'SOS_EMERGENCY' ||
        aType.includes('CRITICAL')
      );
    }
    if (filterType === 'VITAL') {
      return (
        item.alert_type.includes('HEART') ||
        item.alert_type.includes('SPO2') ||
        item.alert_type.includes('TEMP') ||
        item.alert_type.includes('ARRHYTHMIA')
      );
    }
    if (filterType === 'MEDICATION') {
      return ['MEDICATION_REMINDER', 'PRESCRIPTION_CREATED', 'PRESCRIPTION_UPDATED'].includes(item.alert_type);
    }
    if (filterType === 'APPOINTMENT') {
      return (APPOINTMENT_ALERT_TYPES as readonly string[]).includes(item.alert_type);
    }
    return true;
  });

/** Suy luận ID và tên bệnh nhân liên quan tới thông báo lịch khám từ `notes`, nội dung message hoặc danh sách bệnh nhân. */
export const resolveAppointmentPatient = (
  item: any,
  pList: any[],
  patientRecord: any,
  activePatientId: any
) => {
  let pid: any = null;
  let pname: string | null = null;

  if (item.notes?.includes('PATIENT:')) {
    pid = item.notes.split('PATIENT:')[1].split('|')[0].trim();
  }
  if (item.notes?.includes('NAME:')) {
    pname = item.notes.split('NAME:')[1].split('|')[0].trim();
  }
  if (!pname && item.message) {
    const match = item.message.match(/cho\s+([^,]+?)\s+vào\s+/i);
    if (match && match[1]) pname = match[1].trim();
  }

  if (pname && !pid) {
    const found = pList.find(
      (p: any) => (p.name || p.full_name)?.toLowerCase().trim() === pname?.toLowerCase().trim()
    );
    if (found) pid = found.id || found.elderly_id;
  }
  if (pid && !pname) {
    const found = pList.find((p: any) => p.id === pid || p.elderly_id === pid);
    if (found) pname = found.name || found.full_name;
  }

  const fallbackPid =
    patientRecord?.id || activePatientId || pList[0]?.id || pList[0]?.elderly_id || '';
  const finalPid = pid || fallbackPid;
  const finalPname =
    pname ||
    (pid && pList.find((p: any) => p.id === pid || p.elderly_id === pid)?.name) ||
    patientRecord?.name ||
    'Bệnh nhân';

  return { patientId: finalPid, patientName: finalPname };
};

interface HouseResponseContext {
  userName?: string | null;
  applyOptimisticAck: (itemId: string, handler: string, notes?: string) => void;
  fetchNotifications: () => Promise<any>;
  onCloseModal: () => void;
  navigation?: any;
}

/** Thực thi phản hồi `'accept'` / `'reject'` đối với lời mời gia nhập căn nhà, cập nhật store và điều hướng về màn hình chính nếu đồng ý. */
export const executeRespondInvite = async (
  item: any,
  action: 'accept' | 'reject',
  ctx: HouseResponseContext
) => {
  const noteContent = item.notes || item.note || '';
  const memberId = extractTagId(noteContent, 'MEMBER_ID') || item.device_id || item.id;
  const fallbackHouseId = extractTagId(noteContent, 'HOUSE_ID');
  const handler = ctx.userName || 'Người dùng';
  const noteText = action === 'accept' ? 'Đã đồng ý vào nhà' : 'Đã từ chối vào nhà';

  ctx.applyOptimisticAck(item.id, handler, noteText);
  useAlertStore.getState().acknowledgeIncident(item.id, noteText, handler);

  const res = await householdApi.respondHouseInvite(memberId, action);
  ctx.onCloseModal();

  if (action === 'accept') {
    const houseData = res.data?.house;
    const permsData = res.data?.permissions;
    const finalHouseId = houseData?.id || fallbackHouseId;
    const finalHouseName = houseData?.name || 'Nhà của tôi';

    useAuthStore.getState().setJoinedHouseData(finalHouseId, finalHouseName, permsData);
    useDeviceStore.getState().setHouseInfo?.({
      id: String(finalHouseId),
      name: finalHouseName,
      address: houseData?.address || '',
      currentMode: houseData?.current_mode || 'HOME',
      hasHouse: true,
    });

    ctx.navigation?.navigate('Main', { screen: 'Home' });

    Promise.allSettled([
      useDeviceStore.getState().fetchDevicesFromBackend?.(),
      ctx.fetchNotifications(),
    ]).catch(() => {});
  } else {
    ctx.fetchNotifications().catch(() => {});
    Alert.alert('Đã từ chối', 'Bạn đã từ chối lời mời tham gia căn nhà.');
  }
};

/** Thực thi phản hồi của chủ hộ đối với yêu cầu xin gia nhập căn nhà và đồng bộ lại dữ liệu hộ gia đình. */
export const executeRespondJoinRequest = async (
  item: any,
  action: 'accept' | 'reject',
  ctx: HouseResponseContext
) => {
  const memberId = extractTagId(item.notes || item.note, 'MEMBER_ID') || item.device_id || item.id;
  const handler = ctx.userName || 'Chủ hộ';
  const noteText = action === 'accept' ? 'Chủ hộ đã duyệt vào nhà' : 'Chủ hộ đã từ chối vào nhà';

  ctx.applyOptimisticAck(item.id, handler, noteText);
  useAlertStore.getState().acknowledgeIncident(item.id, noteText, handler);

  await householdApi.respondJoinRequest(memberId, action);
  await incidentsApi.acknowledge(item.id, noteText).catch(() => {});
  ctx.onCloseModal();

  if (action === 'accept') {
    await Promise.allSettled([
      useDeviceStore.getState().fetchHouseFromBackend(),
      useDeviceStore.getState().syncAllWithBackend?.(),
      useVitalStore.getState().fetchHouseFromBackend?.(),
      ctx.fetchNotifications(),
    ]);
    Alert.alert('Đã phê duyệt', '✓ Đã đồng ý cho thành viên gia nhập căn nhà!');
  } else {
    await ctx.fetchNotifications();
    Alert.alert('Đã từ chối', 'Đã từ chối yêu cầu tham gia căn nhà.');
  }
};
