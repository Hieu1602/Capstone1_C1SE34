/**
 * ============================================================================
 * TỆP: useAuthStore.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand lưu trữ bền vững (persisted qua AsyncStorage) quản lý
 *   phiên đăng nhập JWT (`accessToken`, `refreshToken`), hồ sơ người dùng,
 *   vai trò hiển thị (`CAREGIVER` / `DOCTOR`), thông tin ngôi nhà (`household_id`,
 *   `has_house`, `assigned_house`) và phân quyền chi tiết (`HousePermissions`).
 * - Ai gọi / Nơi sử dụng:
 *   + `App.tsx` & `navigation/AppNavigator.tsx`: Theo dõi `accessToken`, `viewRole`,
 *     `isHydrated` để chuyển luồng Auth / Người nhà / Bác sĩ.
 *   + `services/api.ts`: Đọc `accessToken` gắn Authorization header, gọi `setTokens()`
 *     khi làm mới token, gọi `logout()` khi refresh token hết hạn.
 *   + `services/websocket.ts`, `services/notificationService.ts`, `services/emergency.ts`:
 *     Kiểm tra `userId`, `viewRole`, `role`, `accessToken`, cập nhật `setProfile`/`setAvatar`.
 *   + Các màn hình `features/auth/*`, `features/devices/*`, `features/health/*`,
 *     `features/house/*`, `features/doctor/*`, `features/alerts/*`: Đọc quyền và thông tin user.
 *   + `store/useVitalStore.ts` & `store/index.ts`: Re-export `useAuthStore` và `AuthStoreState`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Lưu song song cả field camelCase và snake_case để tương thích mọi màn hình cũ/mới.
 *   2. `login()`: Nếu đổi sang tài khoản khác (`userId` mới) -> xóa sạch cache các domain
 *      store (`useDeviceStore`, `usePatientStore`, `useHealthStore`, `useAlertStore`),
 *      tính quyền ban đầu, đồng bộ thông tin nhà vào `useDeviceStore` và bật Foreground Service.
 *   3. `fetchMyPermissions()`: Gọi API lấy quyền trong nhà; chỉ xóa dữ liệu nhà khi server
 *      trả HTTP 404 hoặc `NONE`/`NEW_USER` (lỗi mạng vẫn giữ nguyên cache để chống nhấp nháy).
 *   4. `logout()`: Gọi API đăng xuất -> reset toàn bộ store -> dừng còi/service nền ->
 *      xóa các khóa `AsyncStorage` -> đặt toàn bộ thông tin user về `null`.
 *   5. `safeStorage` + `persistOptions`: Lưu JSON an toàn (lọc bỏ avatar base64 > 5000 ký tự
 *      tránh tràn quota AsyncStorage) và migrate dọn bỏ token giả `'fake-*'`.
 * ============================================================================
 */

// useAuthStore.ts
// Zustand store cho Authentication & User Profile (persisted)

import { create, StateCreator } from 'zustand';
import { persist, createJSONStorage, PersistOptions } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Bộ quyền chi tiết của thành viên trong một căn nhà (Household Permissions).
 */
export interface HousePermissions {
  /** Quyền xem chỉ số sinh hiệu và lịch sử sức khỏe người cao tuổi. */
  can_view_health: boolean;
  /** Quyền xem luồng camera trực tiếp và video bằng chứng. */
  can_view_camera: boolean;
  /** Quyền xác nhận xử lý sự cố khẩn cấp và gọi hỗ trợ. */
  can_handle_emergency: boolean;
  /** Quyền thêm, sửa, xóa camera, vòng đeo tay và nhóm thiết bị IoT. */
  can_manage_devices: boolean;
  /** Quyền chỉnh sửa hồ sơ bệnh án, đơn thuốc hoặc hồ sơ người cao tuổi. */
  can_manage_records: boolean;
  /** Vai trò cụ thể trong nhà: `'OWNER'`, `'MEMBER'`, `'DOCTOR'`, hoặc `'NEW_USER'`. */
  role_in_house: string;
  /** Cờ xác định người dùng hiện tại có phải chủ nhà (Owner) hay không. */
  is_owner: boolean;
}

/**
 * Selector kiểm tra người dùng hiện tại có phải chủ nhà (`owner`) hoặc quản trị viên (`admin`) hay không.
 */
// Selector kiểm tra người dùng hiện tại có phải chủ nhà hoặc admin
export const selectIsOwner = (state: { userRole?: string | null; role?: string | null; permissions?: HousePermissions | null }): boolean => {
  return Boolean(
    state.userRole === 'admin' ||
    state.role === 'admin' ||
    state.userRole === 'owner' ||
    state.role === 'owner' ||
    state.permissions?.is_owner === true ||
    state.permissions?.role_in_house === 'OWNER'
  );
};

/**
 * Selector kiểm tra người dùng hiện tại có được phép xem Camera AI hay không.
 * Chủ nhà/Admin luôn trả về `true`; thành viên khác kiểm tra `permissions.can_view_camera`.
 */
// Selector kiểm tra người dùng hiện tại có quyền xem camera không
export const selectCanViewCamera = (state: { userRole?: string | null; role?: string | null; permissions?: HousePermissions | null }): boolean => {
  if (selectIsOwner(state)) return true;
  return Boolean(state.permissions?.can_view_camera);
};

/**
 * Định nghĩa toàn bộ State và Actions lưu trong `useAuthStore`.
 */
export interface AuthStoreState {
  /** JWT Access Token dùng cho header `Authorization: Bearer ...` của mọi API. */
  accessToken: string | null;
  /** JWT Refresh Token dùng để xin cấp lại `accessToken` khi hết hạn. */
  refreshToken: string | null;
  /** ID người dùng dạng chuỗi (camelCase, dùng rộng rãi ở UI và WebSocket). */
  userId: string | null;
  /** ID người dùng dạng số hoặc chuỗi (snake_case tương thích phản hồi API backend). */
  user_id: number | string | null;
  /** Số điện thoại đăng nhập (camelCase). */
  userPhone: string | null;
  /** Số điện thoại đăng nhập (snake_case). */
  phone_number: string | null;
  /** Họ tên đầy đủ của người dùng (camelCase). */
  userName: string | null;
  /** Họ tên đầy đủ của người dùng (snake_case). */
  full_name: string | null;
  /** Vai trò đã chuẩn hóa phía client (`'user' | 'doctor' | 'admin' | 'owner' | 'member'`). */
  userRole: 'user' | 'doctor' | 'admin' | string | null;
  /** Vai trò gốc trả về từ backend. */
  role: string | null;
  /** Đường dẫn hoặc URL ảnh đại diện (camelCase). */
  avatarUrl: string | null;
  /** Đường dẫn hoặc URL ảnh đại diện (snake_case). */
  avatar_url: string | null;
  /** ID hộ gia đình / căn nhà hiện tại mà tài khoản đang tham gia (null nếu chưa vào nhà). */
  household_id: number | string | null;
  /** Cờ xác nhận tài khoản đã thuộc một căn nhà hay chưa. */
  has_house: boolean | null;
  /** Tên căn nhà đang quản lý/tham gia (ví dụ `'Nhà của tôi'`). */
  assigned_house: string | null;
  /** Cờ cho biết căn nhà đã có thiết bị IoT nào chưa. */
  has_devices: boolean | null;
  /** Tổng số thiết bị IoT thuộc căn nhà. */
  device_count: number;
  /** Chế độ giao diện điều hướng hiện tại: `'CAREGIVER'` (Người nhà) hoặc `'DOCTOR'` (Bác sĩ). */
  viewRole: 'CAREGIVER' | 'DOCTOR';
  /** Cờ báo Zustand đã nạp xong dữ liệu từ AsyncStorage hay chưa (tránh nhấp nháy màn hình Login). */
  isHydrated: boolean;
  /** Cờ khóa hiển thị trạng thái đang chuyển/tải vai trò (không persist xuống ổ đĩa). */
  isRoleLoading: boolean;
  /** Bộ quyền chi tiết trong căn nhà hiện tại. */
  permissions: HousePermissions | null;
  /** Trạng thái đã bật xác thực 2 lớp (2FA) của tài khoản hay chưa. */
  two_factor_enabled: boolean;

  /** Lưu toàn bộ thông tin phiên đăng nhập mới, reset store cũ nếu đổi tài khoản và đồng bộ nhà/service nền. */
  login: (
    access: string,
    refresh: string,
    name: string,
    userId: string | number,
    phone: string,
    role: string,
    householdId?: number | string,
    avatarUrl?: string | null,
    profileExtras?: any
  ) => void;
  /** Cập nhật cặp JWT `accessToken` và `refreshToken` sau khi refresh token thành công. */
  setTokens: (access: string, refresh: string) => void;
  /** Cập nhật nhanh thông tin định danh và vai trò người dùng. */
  setUser: (id: string | number, phone?: string, name?: string, role?: string, householdId?: number | string) => void;
  /** Cập nhật một phần thông tin hồ sơ (họ tên, SĐT, avatar, vai trò, `household_id`). */
  setProfile: (profile: {
    user_id?: number | string;
    full_name?: string;
    phone_number?: string;
    role?: string;
    household_id?: number | string;
    avatar_url?: string | null;
  }) => void;
  /** Cập nhật nhanh ảnh đại diện cho cả `avatarUrl` và `avatar_url`. */
  setAvatar: (url: string | null) => void;
  /** Cập nhật tên người dùng (hỗ trợ cả dạng 1 tham số `(name)` hoặc 2 tham số `(id, name)`). */
  updateUserName: (nameOrId: string, name?: string) => void;
  /** Chuyển trực tiếp chế độ giao diện sang `'CAREGIVER'` hoặc `'DOCTOR'`. */
  setViewRole: (role: 'CAREGIVER' | 'DOCTOR') => void;
  /** Bật/tắt cờ `isRoleLoading` khi đang chuyển đổi vai trò. */
  setIsRoleLoading: (loading: boolean) => void;
  /** Đảo qua lại giữa giao diện `'DOCTOR'` và `'CAREGIVER'`. */
  toggleViewRole: () => void;
  /** Gọi API backend lấy bộ quyền `HousePermissions` mới nhất của tài khoản trong nhà. */
  fetchMyPermissions: (householdId?: number | string) => Promise<HousePermissions>;
  /** Ghi đè thông tin nhà và quyền vừa gia nhập (khi người dùng chấp nhận lời mời hoặc tạo nhà mới). */
  setJoinedHouseData: (
    houseId: string | number,
    houseName: string,
    permissions?: Partial<HousePermissions>
  ) => void;
  /** Xóa dữ liệu nhà và đặt quyền về `'NEW_USER'` khi người dùng rời nhà hoặc bị gỡ khỏi nhà. */
  clearHouseData: () => void;
  /** Cập nhật trạng thái bật/tắt bảo mật 2 lớp (`two_factor_enabled`). */
  setTwoFactorEnabled: (enabled: boolean) => void;
  /** Đăng xuất tài khoản: gọi API, reset toàn bộ stores, tắt service nền và xóa AsyncStorage. */
  logout: () => void;
}

/** Kiểu hàm `set` chuẩn hóa cho `createAuthStore` tương thích Zustand `persist`. */
type AuthSet = (
  partial:
    | AuthStoreState
    | Partial<AuthStoreState>
    | ((state: AuthStoreState) => AuthStoreState | Partial<AuthStoreState>),
  replace?: boolean
) => void;

/**
 * Hàm khởi tạo state mặc định và toàn bộ actions nghiệp vụ xác thực cho `useAuthStore`.
 */
// Khởi tạo state và các action xác thực, quyền, hồ sơ cho store
const createAuthStore: StateCreator<AuthStoreState, [], [['zustand/persist', AuthStoreState]]> = (
  set: AuthSet,
  get
) => ({
  accessToken: null,
  refreshToken: null,
  userId: null,
  user_id: null,
  userPhone: null,
  phone_number: null,
  userName: null,
  full_name: null,
  userRole: null,
  role: null,
  avatarUrl: null,
  avatar_url: null,
  household_id: null,
  has_house: null,
  assigned_house: null,
  has_devices: null,
  device_count: 0,
  viewRole: 'CAREGIVER',
  isHydrated: true,
  isRoleLoading: false,
  permissions: null,
  two_factor_enabled: false,

  /** Bật/tắt cờ `isRoleLoading` khi giao diện đang chuyển chế độ tài khoản. */
  setIsRoleLoading: (loading: boolean) => set({ isRoleLoading: loading }),

  /**
   * Lưu toàn bộ thông tin phiên đăng nhập mới vào store:
   * - Nếu chuyển sang `userId` khác phiên cũ -> xóa sạch dữ liệu các domain store khác.
   * - Tính toán quyền `HousePermissions` mặc định theo vai trò & `profileExtras`.
   * - Đồng bộ thông tin nhà/camera vào `useDeviceStore` và kích hoạt theo dõi nền qua `notificationService`.
   */
  login: (
    access: string,
    refresh: string,
    name: string,
    userId: string | number,
    phone: string,
    role: string,
    householdId?: number | string,
    avatarUrl?: string | null,
    profileExtras?: any
  ) => {
    const normalizedRole = role.toLowerCase();
    const isDoctor = normalizedRole === 'doctor' || normalizedRole.includes('bác sĩ');
    const isAdmin = normalizedRole === 'admin' || normalizedRole.includes('quản trị');
    const isOwner = normalizedRole === 'owner' || profileExtras?.is_owner === true || profileExtras?.role_in_house === 'OWNER';

    // Chỉ reset domain stores khi chuyển đổi giữa 2 tài khoản khác nhau để tối ưu tốc độ và giữ cache
    const currentUserId = get().userId;
    if (currentUserId && String(currentUserId) !== String(userId)) {
      // Reset các store thiết bị, bệnh nhân, sức khỏe và cảnh báo khi đổi tài khoản đăng nhập nhằm tránh rò rỉ dữ liệu cũ
      try {
        require('./useDeviceStore').useDeviceStore.getState().resetDeviceStore?.();
        require('./usePatientStore').usePatientStore.getState().resetPatientStore?.();
        require('./useHealthStore').useHealthStore.getState().resetHealthStore?.();
        require('./useAlertStore').useAlertStore.getState().resetAlertStore?.();
      } catch {}
    }

    const resolvedHouseId = householdId ?? profileExtras?.household_id ?? null;

    // Quyền thành viên: Mặc định khi vào nhà được XEM TẤT CẢ (camera, sinh hiệu, xử lý khẩn cấp)
    // Chỉ không được thêm, sửa, xóa bất cứ gì (can_manage_devices = false, can_manage_records = false)
    const initialPermissions: HousePermissions = {
      can_view_health: profileExtras?.can_view_health !== undefined ? Boolean(profileExtras.can_view_health) : true,
      can_view_camera: profileExtras?.can_view_camera !== undefined ? Boolean(profileExtras.can_view_camera) : true,
      can_handle_emergency: profileExtras?.can_handle_emergency !== undefined ? Boolean(profileExtras.can_handle_emergency) : true,
      can_manage_devices: profileExtras?.can_manage_devices !== undefined && profileExtras?.can_manage_devices !== null
        ? Boolean(profileExtras.can_manage_devices)
        : (isAdmin || isOwner || !resolvedHouseId),
      can_manage_records: profileExtras?.can_manage_records ?? (isAdmin || isDoctor ? true : false),
      role_in_house: isDoctor ? 'DOCTOR' : (isAdmin ? 'OWNER' : (profileExtras?.role_in_house || (resolvedHouseId ? (isOwner ? 'OWNER' : 'MEMBER') : 'NEW_USER'))),
      is_owner: isAdmin || (isOwner && Boolean(resolvedHouseId)),
    };

    const hasHouse = profileExtras?.has_house ?? Boolean(resolvedHouseId);
    const assignedHouse = profileExtras?.assigned_house || (hasHouse ? 'Nhà của tôi' : null);
    const hasDevices = profileExtras?.has_devices ?? false;
    const deviceCount = profileExtras?.device_count ?? 0;

    set({
      accessToken: access,
      refreshToken: refresh,
      userId: String(userId),
      user_id: Number.isNaN(Number(userId)) ? userId : Number(userId),
      userName: name,
      full_name: name,
      userPhone: phone,
      phone_number: phone,
      userRole: isDoctor ? 'doctor' : isAdmin ? 'admin' : isOwner ? 'owner' : 'member',
      role,
      avatarUrl: avatarUrl ?? null,
      avatar_url: avatarUrl ?? null,
      household_id: resolvedHouseId,
      has_house: hasHouse,
      assigned_house: assignedHouse,
      has_devices: hasDevices,
      device_count: deviceCount,
      viewRole: isDoctor ? 'DOCTOR' : 'CAREGIVER',
      permissions: initialPermissions,
      two_factor_enabled: Boolean(profileExtras?.two_factor_enabled),
    });

    if (resolvedHouseId) {
      // Đồng bộ thông tin căn nhà, camera mặc định và tải thiết bị sang DeviceStore ngay khi đăng nhập có household_id
      try {
        const devStore = require('./useDeviceStore').useDeviceStore.getState();
        devStore.setHouseInfo?.({
          id: String(resolvedHouseId),
          name: profileExtras?.assigned_house || 'Nhà của tôi',
          hasHouse: true,
        });
        if (profileExtras?.default_camera_id) {
          devStore.setCameraDefault?.({
            id: String(profileExtras.default_camera_id),
            name: profileExtras.default_camera_name || 'Camera AI',
            isOnline: true,
          });
        }
        devStore.fetchDevicesFromBackend?.().catch(() => {});
      } catch {}
    } else if (profileExtras?.has_house === false) {
      // Xóa sạch dữ liệu thiết bị cũ trong DeviceStore khi tài khoản đăng nhập xác nhận chưa thuộc căn nhà nào
      try {
        const devStore = require('./useDeviceStore').useDeviceStore.getState();
        devStore.resetDeviceStore?.();
      } catch {}
    }

    // Ngắt còi báo động cũ, đồng bộ vai trò bác sĩ/gia đình và khởi động trình theo dõi nền sau đăng nhập
    try {
      const { notificationService } = require('../services/notificationService');
      notificationService.stopEmergencyAlarm?.();
      notificationService.setBackgroundDoctorMode?.(isDoctor);
      const { getCustomServerUrl } = require('../services/api');
      getCustomServerUrl().then((serverUrl: string) => {
        notificationService.startBackgroundMonitor(serverUrl);
      }).catch(() => {});
    } catch {}
  },

  /** Cập nhật cặp JWT access/refresh token mới vào store (thường gọi bởi Axios interceptor). */
  setTokens: (access: string, refresh: string) =>
    set({ accessToken: access, refreshToken: refresh }),

  /** Cập nhật từng phần thông tin định danh, SĐT, tên, vai trò và `household_id` cho người dùng hiện tại. */
  setUser: (id: string | number, phone?: string, name?: string, role?: string, householdId?: number | string) =>
    set((state) => {
      const resolvedRole = role ?? state.role;
      const normalizedRole = resolvedRole?.toLowerCase() ?? '';
      const isDoctor = normalizedRole === 'doctor' || normalizedRole.includes('bác sĩ');
      const isAdmin = normalizedRole === 'admin' || normalizedRole.includes('quản trị');
      return {
        userId: String(id),
        user_id: isNaN(Number(id)) ? id : Number(id),
        userPhone: phone ?? state.userPhone ?? null,
        phone_number: phone ?? state.phone_number ?? null,
        userName: name ?? state.userName ?? null,
        full_name: name ?? state.full_name ?? null,
        userRole: isDoctor ? 'doctor' : isAdmin ? 'admin' : resolvedRole ? 'member' : state.userRole,
        role: resolvedRole ?? null,
        household_id: householdId ?? state.household_id ?? null,
        viewRole: isDoctor ? 'DOCTOR' : isAdmin || resolvedRole ? 'CAREGIVER' : state.viewRole,
      };
    }),

  /** Đồng bộ các trường hồ sơ thay đổi (ví dụ sau khi sửa trang cá nhân hoặc nhận WS `USER_PROFILE_UPDATED`). */
  setProfile: (profile) =>
    set((state) => {
      const nextIsDoctor = profile.role?.toLowerCase() === 'doctor' || profile.role?.includes('Bác sĩ');
      const nextViewRole = nextIsDoctor ? 'DOCTOR' : profile.role ? 'CAREGIVER' : state.viewRole;
      try {
        const { notificationService } = require('../services/notificationService');
        notificationService.setBackgroundDoctorMode?.(nextViewRole === 'DOCTOR');
      } catch {}
      return {
        user_id: profile.user_id !== undefined ? profile.user_id : state.user_id,
        userId: profile.user_id !== undefined ? String(profile.user_id) : state.userId,
        full_name: profile.full_name || state.full_name,
        userName: profile.full_name || state.userName,
        phone_number: profile.phone_number || state.phone_number,
        userPhone: profile.phone_number || state.userPhone,
        avatarUrl: profile.avatar_url !== undefined ? profile.avatar_url : state.avatarUrl,
        avatar_url: profile.avatar_url !== undefined ? profile.avatar_url : state.avatar_url,
        role: profile.role || state.role,
        userRole: nextIsDoctor
          ? 'doctor'
          : profile.role?.toLowerCase() === 'admin'
            ? 'admin'
            : profile.role?.toLowerCase() === 'owner'
              ? 'owner'
              : profile.role?.toLowerCase() === 'member'
                ? 'member'
                : profile.role
                  ? 'member'
                  : state.userRole,
        household_id: profile.household_id !== undefined ? profile.household_id : state.household_id,
        viewRole: nextViewRole,
      };
    }),

  /** Cập nhật URL ảnh đại diện vào cả hai trường `avatarUrl` và `avatar_url`. */
  setAvatar: (url: string | null) =>
    set({ avatarUrl: url, avatar_url: url }),

  /** Cập nhật tên hiển thị (hỗ trợ chữ ký 1 đối số `(name)` hoặc 2 đối số `(userId, name)`). */
  updateUserName: (nameOrId: string, name?: string) => {
    if (name !== undefined) {
      set({ userId: nameOrId, user_id: nameOrId, userName: name, full_name: name });
    } else {
      set({ userName: nameOrId, full_name: nameOrId });
    }
  },

  /** Đặt trực tiếp chế độ hiển thị `'CAREGIVER'` hoặc `'DOCTOR'`. */
  setViewRole: (role: 'CAREGIVER' | 'DOCTOR') => {
    set({ viewRole: role });
    try {
      const { notificationService } = require('../services/notificationService');
      notificationService.setBackgroundDoctorMode?.(role === 'DOCTOR');
    } catch {}
  },

  /** Chuyển đổi qua lại giữa chế độ giao diện `'DOCTOR'` và `'CAREGIVER'`. */
  toggleViewRole: () =>
    set((state) => {
      const nextRole = state.viewRole === 'DOCTOR' ? 'CAREGIVER' : 'DOCTOR';
      try {
        const { notificationService } = require('../services/notificationService');
        notificationService.setBackgroundDoctorMode?.(nextRole === 'DOCTOR');
      } catch {}
      return { viewRole: nextRole };
    }),

  /**
   * Truy vấn quyền thành viên căn nhà từ backend (`householdApi.getMyPermissions`):
   * - Tài khoản `admin` luôn được cấp toàn quyền `OWNER`.
   * - Nếu backend báo `NONE`/`NEW_USER` hoặc HTTP `404` -> hạ quyền về `NEW_USER` và xóa nhà khỏi state.
   * - Nếu gặp lỗi mạng/timeout -> giữ nguyên quyền cache hiện có để tránh mất quyền oan.
   */
  fetchMyPermissions: async (hId?: number | string) => {
    const s = get();
    const isAdmin = s.userRole === 'admin' || s.role === 'admin';
    if (isAdmin) {
      const p: HousePermissions = {
        can_view_health: true,
        can_view_camera: true,
        can_handle_emergency: true,
        can_manage_devices: true,
        can_manage_records: true,
        role_in_house: 'OWNER',
        is_owner: true,
      };
      set({ permissions: p });
      return p;
    }
    // Truy vấn quyền thành viên trong nhà từ API và xử lý lỗi mạng hoặc 404 để giữ cache hoặc hạ quyền
    try {
      const { householdApi } = await import('../services/api');
      const target = hId || s.household_id || 'current';
      const res = await householdApi.getMyPermissions(target);
      if (res.data) {
        if (!res.data.house_id || res.data.role_in_house === 'NONE' || res.data.role_in_house === 'NEW_USER') {
          // Tài khoản đã bị xóa khỏi nhà hoặc chưa thuộc nhà nào
          const independentPerms: HousePermissions = {
            can_view_health: false,
            can_view_camera: false,
            can_handle_emergency: false,
            can_manage_devices: true,
            can_manage_records: false,
            role_in_house: 'NEW_USER',
            is_owner: false,
          };
          set({
            household_id: null,
            has_house: false,
            assigned_house: null,
            permissions: independentPerms,
            has_devices: false,
            device_count: 0,
          });
          return independentPerms;
        }

        const isOwner = res.data.role_in_house === 'OWNER' || res.data.is_owner === true;
        const p: HousePermissions = {
          can_view_health: isOwner ? true : res.data.can_view_health !== false,
          can_view_camera: isOwner ? true : res.data.can_view_camera !== false,
          can_handle_emergency: isOwner ? true : res.data.can_handle_emergency !== false,
          can_manage_devices: isOwner ? true : Boolean(res.data.can_manage_devices),
          can_manage_records: isOwner ? true : Boolean(res.data.can_manage_records),
          role_in_house: res.data.role_in_house || (isOwner ? 'OWNER' : 'MEMBER'),
          is_owner: isOwner,
        };
        set({ permissions: p, has_house: true });
        return p;
      }
    } catch (err: any) {
      const status = err?.response?.status;
      // Chỉ xóa dữ liệu nhà và đặt lại quyền người dùng mới khi backend trả HTTP 404 xác nhận đã bị gỡ
      if (status === 404) {
        // Chỉ khi backend xác nhận HTTP 404 (chưa thuộc nhà nào hoặc vừa bị kick)
        const independentPerms: HousePermissions = {
          can_view_health: false,
          can_view_camera: false,
          can_handle_emergency: false,
          can_manage_devices: true,
          can_manage_records: false,
          role_in_house: 'NEW_USER',
          is_owner: false,
        };
        set({
          household_id: null,
          has_house: false,
          assigned_house: null,
          permissions: independentPerms,
          has_devices: false,
          device_count: 0,
        });
        return independentPerms;
      }
      // Lỗi mạng hoặc timeout: giữ nguyên cache hiện có, không xóa dữ liệu căn nhà
      console.log('[AuthStore] fetchMyPermissions giữ nguyên cache, lỗi mạng:', err?.message || err);
      if (s.permissions) {
        return s.permissions;
      }
    }
    const def: HousePermissions = {
      can_view_health: false,
      can_view_camera: false,
      can_handle_emergency: false,
      can_manage_devices: true,
      can_manage_records: false,
      role_in_house: 'NEW_USER',
      is_owner: false,
    };
    set({ permissions: def, has_house: false, household_id: null, assigned_house: null });
    return def;
  },

  /**
   * Cập nhật nhanh thông tin nhà và bộ quyền ngay sau khi người dùng tạo nhà mới hoặc chấp nhận lời mời vào nhà.
   */
  setJoinedHouseData: (houseId, houseName, permissions) => {
    const isOwner = permissions?.is_owner === true || permissions?.role_in_house === 'OWNER';
    const p: HousePermissions = {
      can_view_health: isOwner ? true : permissions?.can_view_health !== false,
      can_view_camera: isOwner ? true : permissions?.can_view_camera !== false,
      can_handle_emergency: isOwner ? true : permissions?.can_handle_emergency !== false,
      can_manage_devices: isOwner ? true : Boolean(permissions?.can_manage_devices),
      can_manage_records: isOwner ? true : Boolean(permissions?.can_manage_records),
      role_in_house: permissions?.role_in_house || (isOwner ? 'OWNER' : 'MEMBER'),
      is_owner: isOwner,
    };
    set({
      household_id: houseId,
      has_house: true,
      assigned_house: houseName,
      permissions: p,
      role: isOwner ? 'owner' : 'member',
      userRole: isOwner ? 'owner' : 'member',
    });
  },

  /**
   * Xóa thông tin căn nhà hiện tại khỏi `useAuthStore` và reset `usePatientStore`
   * khi tài khoản rời nhà hoặc bị chủ nhà gỡ quyền.
   */
  clearHouseData: () => {
    // Reset dữ liệu bệnh nhân trong PatientStore khi rời hoặc mất quyền truy cập nhà, bỏ qua lỗi nếu store chưa khởi tạo
    try {
      require('./usePatientStore').usePatientStore.getState().resetPatientStore?.();
    } catch {}
    const independentPerms: HousePermissions = {
      can_view_health: false,
      can_view_camera: false,
      can_handle_emergency: false,
      can_manage_devices: true,
      can_manage_records: false,
      role_in_house: 'NEW_USER',
      is_owner: false,
    };
    set({
      household_id: null,
      has_house: false,
      assigned_house: null,
      permissions: independentPerms,
      has_devices: false,
      device_count: 0,
    });
  },

  /** Bật/tắt trạng thái bảo mật 2 lớp (`two_factor_enabled`) trong store. */
  setTwoFactorEnabled: (enabled: boolean) => set({ two_factor_enabled: enabled }),

  /**
   * Đăng xuất hoàn toàn phiên làm việc:
   * 1. Gọi `authApi.logout` lên server (bỏ qua nếu lỗi mạng).
   * 2. Reset toàn bộ các domain store liên quan (`Device`, `Patient`, `Health`, `Alert`).
   * 3. Tắt còi báo động và dừng Android Foreground Service.
   * 4. Xóa 5 khóa lưu trữ bền vững trong `AsyncStorage` và xóa sạch state xác thực trong RAM.
   */
  logout: () => {
    // Gửi yêu cầu đăng xuất lên API kèm tên và vai trò hiện tại, bỏ qua lỗi mạng để không chặn thoát phiên
    try {
      const state = get();
      const uName = state.userName || state.full_name || undefined;
      const uRole = state.userRole || state.role || undefined;
      import('../services/api')
        .then(({ authApi }) => {
          authApi.logout(uName, uRole);
        })
        .catch(() => {});
    } catch {}
    // Dọn sạch toàn bộ store nghiệp vụ, tắt báo động nền và xóa khóa AsyncStorage khi người dùng đăng xuất
    try {
      require('./useDeviceStore').useDeviceStore.getState().resetDeviceStore?.();
      require('./usePatientStore').usePatientStore.getState().resetPatientStore?.();
      require('./useHealthStore').useHealthStore.getState().resetHealthStore?.();
      require('./useAlertStore').useAlertStore.getState().resetAlertStore?.();
      // Dừng còi báo động và trình giám sát nền khi đăng xuất, bỏ qua lỗi service trước khi xóa AsyncStorage
      try {
        const { notificationService } = require('../services/notificationService');
        notificationService.stopEmergencyAlarm?.();
        notificationService.stopBackgroundMonitor?.();
      } catch {}
      AsyncStorage.multiRemove([
        'auth-storage',
        'device-store',
        'patient-store',
        'health-store',
        'alert-store',
      ]).catch(() => {});
    } catch {}
    set({
      accessToken: null,
      refreshToken: null,
      userId: null,
      user_id: null,
      userPhone: null,
      phone_number: null,
      userName: null,
      full_name: null,
      userRole: null,
      role: null,
      avatarUrl: null,
      avatar_url: null,
      household_id: null,
      has_house: null,
      assigned_house: null,
      has_devices: null,
      device_count: 0,
      viewRole: 'CAREGIVER',
      permissions: null,
    });
  },
});

/**
 * Lớp bọc AsyncStorage an toàn: mọi thao tác đọc/ghi/xóa đều bọc try/catch
 * nhằm ngăn crash ứng dụng khi bộ nhớ cục bộ bị đầy (QuotaExceededError trên Web) hoặc lỗi I/O.
 */
const safeStorage = {
  getItem: async (name: string) => {
    // Đọc dữ liệu phiên đăng nhập từ AsyncStorage và trả về null nếu lỗi bộ nhớ để tránh sập lúc khởi động
    try {
      return await AsyncStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: async (name: string, value: string) => {
    // Lưu trạng thái xác thực vào AsyncStorage và bắt lỗi tràn dung lượng quota để không làm gián đoạn phiên dùng
    try {
      await AsyncStorage.setItem(name, value);
    } catch (err) {
      console.warn('[useAuthStore] AsyncStorage setItem warning (quota handled):', err);
    }
  },
  removeItem: async (name: string) => {
    // Xóa khóa lưu trữ phiên trong AsyncStorage khi reset persist và bỏ qua lỗi I/O bộ nhớ cục bộ
    try {
      await AsyncStorage.removeItem(name);
    } catch {}
  },
};

/**
 * Cấu hình middleware `persist` cho `useAuthStore`:
 * - Lưu dưới key `'auth-storage'`.
 * - `partialize`: Không lưu chuỗi ảnh đại diện base64 quá dài (> 5000 ký tự) để tránh vượt giới hạn localStorage/AsyncStorage.
 * - `onRehydrateStorage`: Đánh dấu `isHydrated = true` ngay khi đọc xong dữ liệu từ ổ đĩa.
 * - `migrate`: Vô hiệu hóa các token demo `'fake-*'` còn sót từ phiên bản cũ.
 */
const persistOptions: PersistOptions<AuthStoreState> = {
  name: 'auth-storage',
  storage: createJSONStorage(() => safeStorage),
  version: 1,
  partialize: (state) => {
    const isBigAvatarUrl = Boolean(state.avatarUrl && state.avatarUrl.length > 5000);
    const isBigAvatar_url = Boolean(state.avatar_url && state.avatar_url.length > 5000);
    return {
      ...state,
      avatarUrl: isBigAvatarUrl ? null : state.avatarUrl,
      avatar_url: isBigAvatar_url ? null : state.avatar_url,
      isRoleLoading: false,
      isHydrated: true,
    };
  },
  onRehydrateStorage: () => () => {
    useAuthStore.setState({ isHydrated: true });
  },
  migrate: (persistedState) => {
    const state = persistedState as AuthStoreState;
    if (!state.accessToken?.startsWith('fake-')) {
      return state;
    }
    return {
      ...state,
      accessToken: null,
      refreshToken: null,
      userId: null,
      user_id: null,
      userPhone: null,
      phone_number: null,
      userName: null,
      full_name: null,
      userRole: null,
      role: null,
      avatarUrl: null,
      avatar_url: null,
      household_id: null,
      has_house: null,
      assigned_house: null,
      has_devices: null,
      device_count: 0,
      viewRole: 'CAREGIVER',
    };
  },
};

/**
 * Hook/Store Zustand toàn cục quản lý xác thực và hồ sơ người dùng (có lưu bền vững vào AsyncStorage).
 */
export const useAuthStore = create<AuthStoreState>()(
  persist(createAuthStore, persistOptions)
);

// Đảm bảo cờ `isHydrated` luôn bật `true` nếu middleware persist đã hoàn tất khôi phục đồng bộ trước đó
if (useAuthStore.persist?.hasHydrated?.()) {
  useAuthStore.setState({ isHydrated: true });
}
