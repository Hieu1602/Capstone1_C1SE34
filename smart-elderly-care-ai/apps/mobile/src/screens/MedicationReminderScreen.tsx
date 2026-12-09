/**
 * TỔNG QUAN FILE: Điểm re-export tương thích ngược cho màn hình Nhắc uống thuốc (MedicationReminderScreen).
 * - Vai trò: Giữ nguyên đường dẫn import cũ từ `src/screens/MedicationReminderScreen` sau khi tách
 *   mã nguồn màn hình sang thư mục feature-based `src/features/medications/screens/`.
 * - Ai gọi / Nơi sử dụng: Các màn hình hoặc cấu hình điều hướng cũ trỏ vào `src/screens/MedicationReminderScreen`.
 * - Luồng dữ liệu / Cách hoạt động: Import và export default trực tiếp component từ feature medications.
 */
// Điểm re-export màn hình nhắc uống thuốc từ module dashboard
import MedicationReminderScreen from '../features/medications/screens/MedicationReminderScreen';

// Xuất mặc định nguyên bản component để giữ tương thích mọi đường dẫn import cũ
export default MedicationReminderScreen;
