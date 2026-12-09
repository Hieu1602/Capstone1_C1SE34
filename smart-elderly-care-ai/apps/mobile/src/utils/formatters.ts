/**
 * ============================================================================
 * TỔNG QUAN FILE: formatters.ts (apps/mobile/src/utils/)
 * ============================================================================
 * - Vai trò: Thư viện các hàm tiện ích thuần túy (pure functions) dùng để chuẩn hóa
 *   và định dạng dữ liệu thô từ API/CSDL thành chuỗi tiếng Việt dễ đọc trên giao diện.
 * - Ai gọi / Nơi sử dụng:
 *     - `PatientsListScreen.tsx` (dùng `formatGender`).
 *     - `PatientMedicalRecordScreen.tsx`, `SmartbandDetailScreen.tsx`, `MedicationReminderScreen.tsx`,
 *       `VitalsSummaryCard.tsx`, `AppointmentModals.tsx`, `DoctorPatientsComponents.tsx`,
 *       `PatientDetailComponents.tsx`, `DoctorAnalyticsDetailHeader.tsx`,
 *       `AnalyticsPatientSelectionView.tsx`, `features/doctor-patients/types.ts` (dùng `formatGenderVN`).
 * - Luồng dữ liệu:
 *     Dữ liệu giới tính thô từ Backend/Form (có thể viết thường, viết hoa, tiếng Anh/Việt,
 *     hoặc `null`/`undefined`) -> đi qua `formatGender` / `formatGenderVN` -> trả nhãn thống nhất
 *     (`"Nam"`, `"Nữ"`, `"Chưa rõ"`, hoặc giá trị `fallback` do màn hình truyền vào).
 * ============================================================================
 */

/**
 * Chuẩn hóa chuỗi mã giới tính nhiều biến thể sang nhãn tiếng Việt thống nhất (`'Nam'`, `'Nữ'`, hoặc `'Chưa rõ'`).
 * @param gender Chuỗi giới tính thô cần chuẩn hóa (ví dụ: `'male'`, `'M'`, `'nam'`, `'FEMALE'`, `'NU'`, `null`).
 * @returns Nhãn giới tính tiếng Việt đã chuẩn hóa.
 */
export const formatGender = (gender?: string | null): string => {
  // Chuyển giá trị null/undefined thành chuỗi rỗng, cắt khoảng trắng hai đầu và đổi toàn bộ sang chữ hoa để so khớp đồng nhất.
  const g = String(gender || '').trim().toUpperCase();
  // Nhóm các biến thể chỉ giới tính nam (tiếng Anh, tiếng Việt, viết tắt).
  if (g === 'MALE' || g === 'NAM' || g === 'M') return 'Nam';
  // Nhóm các biến thể chỉ giới tính nữ (có dấu, không dấu, tiếng Anh, viết tắt).
  if (g === 'FEMALE' || g === 'NỮ' || g === 'NU' || g === 'F') return 'Nữ';
  // Trả về nhãn mặc định nếu giá trị không khớp bất kỳ biến thể hợp lệ nào.
  return 'Chưa rõ';
};

/**
 * Định dạng giới tính sang tiếng Việt, nhưng cho phép chỉ định chuỗi dự phòng (`fallback`) khi dữ liệu đầu vào bị rỗng.
 * Khác với `formatGender`, hàm này hữu ích khi UI muốn hiển thị `'--'`, `''` (ẩn đi) hoặc `'Nam'` mặc định thay vì `'Chưa rõ'` khi trường bị trống.
 * @param raw Chuỗi giới tính thô từ API hoặc hồ sơ bệnh án.
 * @param fallback Chuỗi trả về khi `raw` rỗng, chỉ chứa khoảng trắng hoặc `null`/`undefined` (mặc định: `'Chưa rõ'`).
 * @returns Chuỗi `fallback` nếu đầu vào rỗng, ngược lại trả kết quả chuẩn hóa từ `formatGender`.
 */
export function formatGenderVN(raw?: string | null, fallback = 'Chưa rõ'): string {
  // Kiểm tra sớm tính rỗng trên chuỗi đã trim trước khi chuyển qua `formatGender`.
  const g = String(raw || '').trim();
  if (!g) return fallback;
  return formatGender(g);
}
