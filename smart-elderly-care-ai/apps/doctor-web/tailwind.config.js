/**
 * ============================================================================
 * TỔNG QUAN FILE: tailwind.config.js (apps/doctor-web)
 * ============================================================================
 * - Vai trò: Tệp cấu hình Tailwind CSS trung tâm cho Cổng Y tế Bác sĩ
 *   (`apps/doctor-web`), định nghĩa bảng màu lâm sàng (`clinical`, `medical`,
 *   `health`), bộ font tiếng Việt, bo góc và đổ bóng riêng.
 * - Ai gọi / Nơi sử dụng:
 *   + Plugin `tailwindcss` (cấu hình trong `postcss.config.js`) đọc file này
 *     khi Vite biên dịch CSS cho toàn bộ giao diện React trong `src/`.
 *   + Các trang và component (ví dụ: `LoginPage`, `DashboardPage`, `PatientsPage`,
 *     `DoctorLayout`) sử dụng các class như `bg-clinical-500`, `text-medical-text`,
 *     `text-health-critical`, `shadow-clinical-card`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Quét `index.html` và toàn bộ tệp JS/TS/JSX/TSX trong thư mục `src/` để
 *     chỉ giữ lại các utility class thực sự được dùng (tree-shaking CSS).
 *   + Chế độ tối kích hoạt theo class `.dark` gắn trên thẻ gốc `<html>`
 *     (được khôi phục từ `localStorage` qua khóa `@doctor_theme` trong `src/main.tsx`).
 * ============================================================================
 */
/** @type {import('tailwindcss').Config} */
export default {
  // Phạm vi các file cần quét để Tailwind sinh đúng CSS cho những class thực tế có dùng
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  // Kích hoạt Dark Mode thủ công bằng class `.dark` trên phần tử gốc thay vì chỉ phụ thuộc hệ điều hành
  darkMode: 'class',
  theme: {
    // `extend` giúp bổ sung token thiết kế riêng mà vẫn giữ nguyên toàn bộ bộ màu/size mặc định của Tailwind
    extend: {
      // ---- 1. Hệ thống màu sắc y khoa tùy biến ----
      colors: {
        // Clinical Care Blue: dải xanh dương y tế chủ đạo (đồng bộ với Mobile Doctor App)
        clinical: {
          50: '#EFF6FF',   // Nền xanh siêu nhạt cho badge, tag hoặc highlight hàng bảng
          100: '#DBEAFE',  // Nền hover nhẹ hoặc chip đang chọn
          200: '#BFDBFE',  // Viền xanh nhạt cho khung cảnh báo/lọc
          300: '#93C5FD',  // Đường viền nhấn hoặc thành phần phụ
          400: '#60A5FA',  // Icon / điểm nhấn sáng trên nền tối
          500: '#2563EB',  // Royal/Clinical Blue chủ đạo (nút chính, link active)
          600: '#1D4ED8',  // Xanh đậm hơn dùng cho trạng thái hover và dải gradient
          700: '#1E40AF',  // Xanh sâu cho tiêu đề nổi bật trên nền sáng
          800: '#1E3A8A',  // Xanh rất đậm cho header/sidebar nhấn mạnh
          900: '#172554',  // Xanh thẫm tối đa cho nền tương phản cao
        },
        // Bảng màu nền, khung thẻ và hệ phân cấp chữ y tế nhã nhặn (Light Mode)
        medical: {
          bg: '#F8FAFC',        // Nền trang tổng thể Slate-50 dịu mắt
          card: '#FFFFFF',      // Nền thẻ Card / Panel trắng tinh khiết
          subtle: '#F1F5F9',    // Nền phụ cho ô input, thanh công cụ hoặc khối lồng bên trong
          border: '#E2E8F0',    // Viền mảnh mặc định giữa các thẻ
          borderLight: '#F1F5F9', // Viền siêu nhẹ ngăn cách các hàng dữ liệu
          text: '#0F172A',      // Màu chữ tiêu đề & nội dung chính Slate-900
          textMuted: '#64748B', // Màu chữ phụ, nhãn mô tả Slate-500
          textLight: '#94A3B8', // Màu chữ mờ, placeholder Slate-400
        },
        // Bảng màu ngữ nghĩa trạng thái lâm sàng của bệnh nhân
        health: {
          stable: '#10B981',    // Xanh lá: chỉ số sinh hiệu ổn định, an toàn
          stableBg: '#ECFDF5',  // Nền xanh lá nhạt đi kèm badge ổn định
          warning: '#F59E0B',   // Vàng cam: cần chú ý, theo dõi thêm
          warningBg: '#FEF3C7', // Nền vàng nhạt đi kèm badge cảnh báo
          critical: '#EF4444',  // Đỏ: cảnh báo nguy hiểm khẩn cấp / té ngã / SOS
          criticalBg: '#FEF2F2', // Nền đỏ nhạt đi kèm badge nguy kịch
          info: '#0284C7',      // Xanh dương thông tin / gợi ý lâm sàng
          infoBg: '#F0F9FF',    // Nền xanh dương nhạt cho hộp thông tin
        },
      },
      // ---- 2. Kiểu chữ hỗ trợ dấu tiếng Việt rõ nét (khớp link Google Fonts tại index.html) ----
      fontFamily: {
        // Font cho tiêu đề lớn (h1-h3, tiêu đề thẻ dashboard)
        heading: ['Be Vietnam Pro', 'Plus Jakarta Sans', 'Inter', 'sans-serif'],
        // Font mặc định cho toàn bộ văn bản thân bài và bảng biểu
        sans: ['Be Vietnam Pro', 'Inter', 'Plus Jakarta Sans', 'system-ui', 'sans-serif'],
      },
      // ---- 3. Độ bo góc chuẩn cho thẻ và banner ----
      borderRadius: {
        'xl': '12px',  // Bo góc cho nút bấm, ô nhập liệu và badge
        '2xl': '16px', // Bo góc cho thẻ thông tin (Card) tiêu chuẩn
        '3xl': '20px', // Bo góc lớn cho banner hoặc modal nổi bật
      },
      // ---- 4. Hiệu ứng đổ bóng mềm theo phong cách cổng y tế ----
      boxShadow: {
        // Bóng tĩnh rất nhẹ cho các thẻ thông số bệnh nhân
        'clinical-card': '0 1px 3px 0 rgba(15, 23, 42, 0.04), 0 4px 12px 0 rgba(15, 23, 42, 0.03)',
        // Bóng ánh xanh dương khi di chuột lên thẻ có thể bấm
        'clinical-hover': '0 6px 20px -2px rgba(37, 99, 235, 0.12), 0 2px 6px -1px rgba(15, 23, 42, 0.04)',
        // Bóng nổi cho banner xanh chủ đạo trên trang tổng quan
        'banner-blue': '0 10px 25px -5px rgba(37, 99, 235, 0.3), 0 8px 10px -6px rgba(37, 99, 235, 0.2)',
      },
    },
  },
  // Không sử dụng plugin Tailwind mở rộng bên ngoài
  plugins: [],
}

