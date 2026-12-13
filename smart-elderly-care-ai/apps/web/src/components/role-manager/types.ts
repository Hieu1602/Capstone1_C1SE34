/**
 * TỔNG QUAN FILE: types.ts (apps/web/src/components/role-manager/types.ts)
 * - Vai trò: Định nghĩa toàn bộ các kiểu dữ liệu TypeScript (`interface` / `type`) phục vụ module Quản lý Vai trò (RBAC).
 * - Nơi sử dụng: Các component và file hằng số trong `components/role-manager/` (Web Admin `apps/web`).
 * - Nội dung chính: Kiểu vai trò (`SystemRole`), định nghĩa từng quyền (`PermissionDefinition`), nhóm quyền (`PermissionCategory`),
 *   mẫu màu (`RoleColorSwatch`), props màn hình (`RoleManagerProps`) và chế độ hiển thị (`RoleViewMode`, `RoleDetailTab`).
 */
import React from 'react';
import { User, UserRole } from '../../types';

/** Mô tả một vai trò trong trình quản lý phân quyền (tên, màu, nhóm quyền và cờ hệ thống). */
export interface SystemRole {
  /** ID duy nhất của vai trò. */
  id: string;
  /** Tên hiển thị của vai trò. */
  name: string;
  /** Mã màu hex dùng để tô badge vai trò trên giao diện. */
  color: string;
  /** `true` nếu là vai trò mặc định của hệ thống (không cho xóa). */
  is_system: boolean;
  /** Nhóm vai trò gốc ở tầng Backend (`admin`, `doctor`, `owner`, `member`, `elderly`,...). */
  target_role: UserRole;
  /** Mô tả ngắn phạm vi trách nhiệm của vai trò. */
  description: string;
  /** Danh sách mã quyền (ví dụ: `camera.view`, `vitals.thresholds`) được cấp cho vai trò này. */
  permissions: string[];
  /** Tùy chọn hiển thị tách nhóm riêng trong danh sách thành viên. */
  hoist?: boolean;
  /** Cho phép gắn thẻ nhắc tên vai trò trong thông báo. */
  mentionable?: boolean;
}

/** Mô tả chi tiết một quyền hạn đơn lẻ trong hệ thống RBAC. */
export interface PermissionDefinition {
  /** Mã định danh quyền (dùng đối chiếu khi kiểm tra phân quyền). */
  id: string;
  /** Tên quyền hiển thị cho quản trị viên. */
  name: string;
  /** Giải thích chi tiết tác dụng của quyền. */
  description: string;
}

/** Nhóm danh mục gom nhiều quyền hạn cùng phân hệ (Camera, Sinh hiệu, SOS,...). */
export interface PermissionCategory {
  /** ID nhóm quyền. */
  id: string;
  /** Tên tiêu đề nhóm quyền. */
  title: string;
  /** Component icon minh họa cho nhóm quyền. */
  icon: React.ElementType;
  /** Class màu chữ Tailwind cho icon nhóm. */
  color: string;
  /** Danh sách các quyền thành phần thuộc nhóm này. */
  permissions: PermissionDefinition[];
}

/** Mẫu màu đặt sẵn khi admin chọn màu đại diện cho vai trò. */
export interface RoleColorSwatch {
  /** Tên màu hiển thị trong bộ chọn màu. */
  name: string;
  /** Mã màu hex tương ứng. */
  hex: string;
}

/** Props đầu vào cho component quản lý vai trò RoleManager. */
export interface RoleManagerProps {
  /** Danh sách toàn bộ tài khoản người dùng để đếm và gán thành viên theo vai trò. */
  users: User[];
  /** Callback quay lại màn hình danh sách tài khoản (tùy chọn). */
  onBackToAccounts?: () => void;
  /** Callback hiển thị thông báo kết quả thành công/lỗi cho người dùng. */
  onNotice?: (type: 'success' | 'error', message: string) => void;
}

/** Chế độ hiển thị màn hình RoleManager: danh sách, xem chi tiết hoặc chỉnh sửa. */
export type RoleViewMode = 'list' | 'detail' | 'edit';
/** Các tab con trong màn hình chi tiết một vai trò: hiển thị, quyền hạn hoặc thành viên. */
export type RoleDetailTab = 'display' | 'permissions' | 'members';

