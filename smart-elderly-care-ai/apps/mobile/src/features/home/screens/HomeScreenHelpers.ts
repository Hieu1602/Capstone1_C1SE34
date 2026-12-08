// Cung cấp thông điệp toast chuyển chế độ, hàm tính quyền thành viên nhà và phân giải thông tin bệnh nhân.
export type ModeToastState = {
  title: string;
  body: string;
  tone: 'home' | 'away' | 'error';
};

export const MODE_TOAST_MESSAGES: Record<'AWAY' | 'HOME' | 'DISARM', { title: string; body: string; tone: 'home' | 'away' }> = {
  AWAY: {
    title: 'Đã bật chế độ Ra ngoài',
    body: 'Camera giám sát 24/7 và hệ thống cảnh báo an ninh đã được kích hoạt ở mức cao nhất.',
    tone: 'away',
  },
  HOME: {
    title: 'Đã bật chế độ Ở nhà',
    body: 'Hệ thống chuyển sang mức giám sát tiêu chuẩn khi có người thân ở nhà, giảm cảnh báo làm phiền nhưng vẫn duy trì theo dõi té ngã & sinh hiệu.',
    tone: 'home',
  },
  DISARM: {
    title: 'Đã tắt báo động',
    body: 'Đã tắt hoàn toàn còi hú và các thông báo báo động.',
    tone: 'home',
  },
};

export interface HousePermissionInputs {
  house: any;
  userRole: any;
  role: any;
  permissions: any;
  has_house: any;
  assigned_house: any;
  household_id: any;
  has_devices: any;
  device_count: any;
  iotDevices: any[];
}

// Tính toán vai trò thành viên và quyền xem camera, sinh hiệu, quản lý thiết bị.
export function computeHousePermissions({
  house,
  userRole,
  role,
  permissions,
  has_house,
  assigned_house,
  household_id,
  has_devices,
  device_count,
  iotDevices,
}: HousePermissionInputs) {
  // Xác định rõ ràng: Tài khoản không thuộc ngôi nhà nào (tài khoản mới hoặc vừa bị kick/rời khỏi nhà)
  const isExplicitlyNoHouse =
    (has_house === false && (house?.hasHouse === false || !house?.id) && !household_id && !assigned_house) ||
    permissions?.role_in_house === 'NEW_USER' ||
    permissions?.role_in_house === 'NONE';

  const hasLinkedHouse =
    !isExplicitlyNoHouse &&
    Boolean(
      (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
        household_id ||
        assigned_house ||
        has_house === true ||
        permissions?.role_in_house === 'OWNER' ||
        permissions?.role_in_house === 'MEMBER' ||
        permissions?.is_owner === true
    );

  const isOwnerOrAdmin =
    !isExplicitlyNoHouse &&
    Boolean(
      userRole === 'admin' ||
        role === 'admin' ||
        userRole === 'owner' ||
        role === 'owner' ||
        permissions?.is_owner === true ||
        permissions?.role_in_house === 'OWNER'
    );

  // Phân biệt 3 loại tài khoản chính xác:
  const isNewAccount = !hasLinkedHouse;
  const isMemberInLinkedHouse = hasLinkedHouse && !isOwnerOrAdmin;
  const isHouseOwner = hasLinkedHouse && isOwnerOrAdmin;

  // Quyền thêm / quản lý thiết bị
  const canManageDevices = isNewAccount || isHouseOwner || Boolean(permissions?.can_manage_devices);

  // Nhận diện thiết bị tức thì
  const hasLinkedDevices =
    (iotDevices || []).length > 0 || has_devices === true || (typeof device_count === 'number' && device_count > 0);
  const isUserEmptyMember =
    isNewAccount || (!hasLinkedDevices && !isHouseOwner && !permissions?.can_manage_devices);

  // Kiểm tra quyền xem camera và chỉ số sinh hiệu của tài khoản thành viên
  const isCameraExplicitlyBlocked = !isOwnerOrAdmin && permissions?.can_view_camera === false;
  const canViewCamera = isOwnerOrAdmin || (!isCameraExplicitlyBlocked && hasLinkedHouse);
  const canViewHealth = isOwnerOrAdmin || (hasLinkedHouse && permissions?.can_view_health !== false);

  return {
    hasLinkedHouse,
    isOwnerOrAdmin,
    isNewAccount,
    isMemberInLinkedHouse,
    canManageDevices,
    isUserEmptyMember,
    isCameraExplicitlyBlocked,
    canViewCamera,
    canViewHealth,
  };
}

// Trích xuất ID và tên bệnh nhân từ thông báo lịch hẹn hoặc danh sách dự phòng.
export function resolveAppointmentPatientInfo(
  pendingAppointmentNotice: any,
  patientsList: any[],
  fallbackPatientsList: any[],
  patientRecord: any,
  activePatientId: any
) {
  const pList = patientsList && patientsList.length > 0 ? patientsList : fallbackPatientsList || [];
  const fallbackId = patientRecord?.id || activePatientId || pList[0]?.id || pList[0]?.elderly_id || '';
  if (!pendingAppointmentNotice) {
    return { id: fallbackId, name: patientRecord?.name || pList[0]?.name || pList[0]?.full_name };
  }

  let pid: any = null;
  let pname: string | null = null;
  if (pendingAppointmentNotice.notes?.includes('PATIENT:')) {
    pid = pendingAppointmentNotice.notes.split('PATIENT:')[1].split('|')[0].trim();
  }
  if (pendingAppointmentNotice.notes?.includes('NAME:')) {
    pname = pendingAppointmentNotice.notes.split('NAME:')[1].split('|')[0].trim();
  }
  if (!pname && pendingAppointmentNotice.message) {
    const match = pendingAppointmentNotice.message.match(/cho\s+([^,]+?)\s+vào\s+/i);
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

  return {
    id: pid || fallbackId,
    name:
      pname ||
      (pid && pList.find((p: any) => p.id === pid || p.elderly_id === pid)?.name) ||
      patientRecord?.name ||
      'Bệnh nhân',
  };
}

// Chuẩn hóa tên camera bằng cách loại bỏ tiền tố Camera bị lặp ở đầu chuỗi.
export function normalizeCameraName(name?: string, fallback = 'Camera an ninh AI') {
  return (name || fallback).replace(/^Camera\s+Camera\s+/i, 'Camera ');
}

// Tạo danh sách cấu hình camera hiển thị từ danh sách thiết bị IoT lọc được.
export function buildEffectiveCameraList(iotDevices: any[], camera: any) {
  const cameraDevices = (iotDevices || []).filter((d) => d.type?.toLowerCase() === 'camera');
  if (cameraDevices.length > 0) {
    return cameraDevices.map((dev) => ({
      ...camera,
      id: dev.id,
      name: normalizeCameraName(dev.name, 'Camera'),
      room: dev.location || 'Phòng giám sát',
      streamUrl: dev.streamUrl,
      isSleep: Boolean(dev.config?.is_sleep ?? camera?.isSleep),
      isAIProtect: Boolean(dev.config?.is_ai_protect ?? camera?.isAIProtect ?? true),
    }));
  }
  if (camera?.id || camera?.streamUrl) {
    return [
      {
        ...camera,
        id: camera.id,
        name: normalizeCameraName(camera.name),
        room: camera.room || 'Phòng khách',
        streamUrl: camera.streamUrl,
      },
    ];
  }
  return [];
}

// Định dạng nhãn nút tắt chuông báo động theo trạng thái và thời gian còn lại.
export function formatSnoozeButtonLabel(alarmSnooze: any, remainingMinutes: number) {
  if (!alarmSnooze?.active) return 'Tắt báo động';
  if (alarmSnooze.until && remainingMinutes > 0) return `Tắt chuông: còn ${remainingMinutes}p`;
  if (alarmSnooze.durationMinutes === 0) return 'Tắt chuông: Vô hạn';
  return 'Tắt chuông: Đang bật';
}

// Tìm lịch uống thuốc chưa dùng sắp đến giờ hoặc quá hạn trong khoảng quy định.
export function findNextDueMedication(medications: any[] | undefined, nowMinutes: number) {
  const dueMeds = (medications || [])
    .filter((m) => {
      if (m.taken) return false;
      const match = /^(\d{1,2}):(\d{2})$/.exec((m.time || '').trim());
      if (!match) return false;
      const medMins = Number(match[1]) * 60 + Number(match[2]);
      const diff = medMins - nowMinutes; // > 0 nghĩa là sắp tới giờ uống
      return diff <= 15 && diff >= -60;
    })
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  return dueMeds[0] || null;
}
