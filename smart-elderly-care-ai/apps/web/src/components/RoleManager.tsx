/**
 * TỔNG QUAN FILE: RoleManager.tsx (apps/web/src/components)
 * - Vai trò: Điểm re-export tương thích đường dẫn cho phân hệ Quản lý Vai trò & Phân quyền.
 * - Ai gọi / Nơi sử dụng: Các route/tab quản trị trong `apps/web/src/App.tsx`.
 * - Luồng dữ liệu: Chuyển tiếp toàn bộ named exports và export mặc định `RoleManager` từ thư mục `./role-manager`.
 */
export * from './role-manager';
export { RoleManager as default } from './role-manager';
