/**
 * ============================================================================
 * TỔNG QUAN FILE: colors.ts (apps/mobile/src/theme/)
 * ============================================================================
 * - Vai trò: Hệ thống Design Tokens trung tâm quy định Bảng màu (`Colors`) và
 *   Độ nổi khối / Đổ bóng đa nền tảng (`Shadows`) cho toàn bộ ứng dụng Mobile SECA
 *   (Light Theme theo phong cách Smart Home Imou Protect kết hợp điểm nhấn cam).
 * - Ai gọi / Nơi sử dụng:
 *     - Được import trực tiếp tại ~89 tệp giao diện, modal, component và `.styles.ts`
 *       trong `apps/mobile/src` (ví dụ: `AlertsListScreen.tsx`, `IncidentDetailScreen.tsx`,
 *       `AlertDetailModal.tsx`, `LoginFormSection.tsx`, `ProfileUserCard.tsx`, v.v.).
 * - Luồng dữ liệu / Lưu ý cho người mới:
 *     - File chỉ xuất ra các hằng số tĩnh (không chứa state).
 *     - Riêng `Shadows` sử dụng `Platform.select(...)` của React Native để tự động
 *       chọn CSS `boxShadow` khi chạy trên Web và dùng `shadowColor`/`shadowOffset`/
 *       `elevation` khi chạy trên iOS/Android.
 * ============================================================================
 */

import { Platform } from 'react-native';

/**
 * Bảng màu chuẩn toàn app (Light Theme).
 * Chia theo nhóm ngữ nghĩa: Nền, Chữ, Điểm nhấn thương hiệu, AI, Trạng thái cảnh báo và Video Player.
 */
export const Colors = {
  // ---- Nền & Container (Backgrounds & Surfaces) ----
  background: '#F6F8FA',         // Nền chính toàn màn hình (xám nhạt dịu mắt)
  surface: '#FFFFFF',            // Nền thẻ Card / Modal trắng sáng
  surfaceSubtle: '#F1F5F9',      // Nền phụ cho ô input, badge hoặc vùng ngăn nhẹ
  border: '#E2E8F0',             // Viền ngăn cách mỏng mặc định
  borderDark: '#CBD5E1',         // Viền đậm hơn khi cần nhấn mạnh khung hoặc trạng thái focus

  // ---- Chữ & Typography (Text Hierarchy) ----
  textPrimary: '#0F172A',        // Chữ tiêu đề & nội dung chính (đen xanh slate đậm, độ tương phản cao)
  textSecondary: '#64748B',      // Chữ phụ đề, nhãn mô tả, metadata
  textMuted: '#94A3B8',          // Chữ mờ, placeholder hoặc thông tin ít quan trọng
  textWhite: '#FFFFFF',          // Chữ trắng đặt trên nền màu đậm hoặc nút chính

  // ---- Màu nhận diện & Điểm nhấn thương hiệu (Brand & Accent) ----
  primary: '#FF7A00',            // Cam Imou đặc trưng (nút hành động chính, tab active, điểm nhấn)
  primaryLight: '#FFF7ED',       // Nền cam rất nhạt dùng cho chip/icon container
  primaryDark: '#EA580C',        // Cam đậm khi nhấn (pressed) hoặc viền nổi

  // ---- Màu AI & Công nghệ (AI / Smart Monitoring) ----
  aiBlue: '#0284C7',             // Xanh dương AI chủ đạo (thông số thông minh, trợ lý ảo)
  aiCyan: '#06B6D4',             // Xanh lơ công nghệ (điểm nhấn đồ thị / badge AI)
  aiGradientStart: '#38BDF8',    // Màu bắt đầu dải chuyển sắc (gradient) AI
  aiGradientEnd: '#2563EB',      // Màu kết thúc dải chuyển sắc AI

  // ---- Trạng thái hệ thống & Pill chế độ ngôi nhà (Semantic Status) ----
  success: '#10B981',            // Xanh lá: Thiết bị Online / Chỉ số bình thường / Đã an toàn
  warning: '#F59E0B',            // Vàng cam: Cảnh báo mức trung bình / Cần chú ý
  danger: '#EF4444',             // Đỏ rực: Nguy hiểm khẩn cấp (Té ngã / SOS 115 / Sinh hiệu nguy kịch)
  awayPillBg: '#E6F9F5',         // Nền nhãn trạng thái chế độ "Ra ngoài / Xa" (Away)
  awayPillText: '#0D9488',       // Chữ nhãn trạng thái "Xa"
  homePillBg: '#EFF6FF',         // Nền nhãn trạng thái chế độ "Tại nhà" (Home)
  homePillText: '#2563EB',       // Chữ nhãn trạng thái "Tại nhà"
  privacyPillBg: '#FFFBEB',      // Nền nhãn trạng thái chế độ "Riêng tư" (Privacy - che mắt camera)
  privacyPillText: '#D97706',    // Chữ nhãn trạng thái "Riêng tư"

  // ---- Trình phát Camera & Thanh điều khiển (Dark overlay bar) ----
  playerBg: '#090D16',           // Nền tối sâu của khung phát video camera trực tiếp
  playerControlBar: 'rgba(15, 23, 42, 0.95)', // Thanh điều khiển bán trong suốt đè lên video
  playerText: '#F8FAFC',         // Chữ trắng sáng trên nền tối của trình phát video
};

/**
 * Bộ preset đổ bóng đa nền tảng (`Web` dùng CSS `boxShadow`, `iOS` dùng `shadow*`, `Android` dùng `elevation`).
 * Ép kiểu `as any` ở cuối mỗi `Platform.select` để spread trực tiếp vào `StyleSheet.create({...})` không bị lỗi type.
 */
export const Shadows = {
  /** Bóng nhẹ lan rộng cho các khối chứa lớn hoặc thanh điều hướng nổi. */
  soft: Platform.select({
    web: { boxShadow: '0px 4px 12px rgba(100, 116, 139, 0.08)' },
    default: {
      shadowColor: '#64748B',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.08,
      shadowRadius: 12,
      elevation: 3,
    },
  }) as any,
  /** Bóng chuẩn cho các thẻ Card thông tin (Card sinh hiệu, bệnh nhân, sự cố). */
  card: Platform.select({
    web: { boxShadow: '0px 6px 16px rgba(15, 23, 42, 0.06)' },
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.06,
      shadowRadius: 16,
      elevation: 4,
    },
  }) as any,
  /** Hiệu ứng phát sáng xanh AI (`glow`) cho nút trợ lý AI hoặc phần tử cần nổi bật cao. */
  glow: Platform.select({
    web: { boxShadow: '0px 4px 10px rgba(56, 189, 248, 0.35)' },
    default: {
      shadowColor: '#38BDF8',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.35,
      shadowRadius: 10,
      elevation: 8,
    },
  }) as any,
  /** Bóng cỡ nhỏ (`sm`) cho nút bấm phụ, chip hoặc thẻ gọn. */
  sm: Platform.select({
    web: { boxShadow: '0px 2px 6px rgba(100, 116, 139, 0.06)' },
    default: {
      shadowColor: '#64748B',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.06,
      shadowRadius: 6,
      elevation: 2,
    },
  }) as any,
  /** Bóng cỡ vừa (`md`) cho nút nổi trung bình hoặc thẻ tương tác. */
  md: Platform.select({
    web: { boxShadow: '0px 4px 10px rgba(15, 23, 42, 0.08)' },
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.08,
      shadowRadius: 10,
      elevation: 4,
    },
  }) as any,
  /** Bóng cỡ lớn (`lg`) cho Modal, Bottom Sheet hoặc nút hành động khẩn cấp nổi bật nhất. */
  lg: Platform.select({
    web: { boxShadow: '0px 8px 20px rgba(15, 23, 42, 0.12)' },
    default: {
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.12,
      shadowRadius: 20,
      elevation: 8,
    },
  }) as any,
};
