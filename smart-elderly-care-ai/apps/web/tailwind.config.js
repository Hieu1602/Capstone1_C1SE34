/**
 * TỔNG QUAN FILE:
 * - Vai trò: Tệp cấu hình thiết kế (Design System) của Tailwind CSS v3 cho ứng dụng Web Admin (SECA).
 * - Ai gọi / Nơi sử dụng: Được plugin PostCSS `tailwindcss` (khai báo trong `postcss.config.js`)
 *   nạp tự động khi Vite biên dịch giao diện Web Admin trong `apps/web`.
 * - Luồng kiểm thử / Cách hoạt động: Quét tất cả tệp HTML và mã nguồn React/TypeScript trong `src`
 *   để loại bỏ CSS thừa (tree-shaking), bật chế độ giao diện tối (Dark Mode) theo class CSS,
 *   và mở rộng bảng màu thương hiệu cam-titan (`brand`, `darkMetal`), font chữ, bo góc, bóng đổ
 *   cùng các hiệu ứng chuyển động (`animation`, `keyframes`) dùng xuyên suốt trong các màn hình Web Admin.
 */

/** @type {import('tailwindcss').Config} */
export default {
  // Danh sách đường dẫn các tệp mã nguồn để Tailwind quét tìm tên class utility đã sử dụng
  content: [
    // Tệp HTML gốc của ứng dụng Vite
    "./index.html",
    // Toàn bộ các tệp JavaScript, TypeScript và React JSX/TSX nằm trong thư mục src và các thư mục con
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  // Kích hoạt chế độ Dark Mode bằng cách gắn class `dark` lên thẻ cha (thường là <html>) thay vì theo cài đặt hệ điều hành
  darkMode: 'class',
  // Cấu hình giao diện tổng thể của Tailwind
  theme: {
    // Mở rộng (giữ nguyên bộ mặc định của Tailwind và bổ sung thêm các token tùy chỉnh của SECA)
    extend: {
      // Bảng màu tùy chỉnh dùng cho các class như `bg-brand-500`, `text-darkMetal-textMain`, `border-enterprise-border`
      colors: {
        // Hệ thống nhận diện màu thương hiệu doanh nghiệp hiện đại ưu tiên sắc Cam (Orange-First)
        // Modern Enterprise Orange-First Brand Identity
        brand: {
          50:  '#FFF0E8', // Cam rất nhạt (nền badge / highlight nhẹ)
          100: '#FFE2D4', // Cam nhạt dùng cho vùng nhấn nhẹ
          200: '#FFC4A8', // Cam pastel
          300: '#FFA175', // Cam sáng trung bình
          400: '#FF824D', // Cam sáng
          500: '#F05A24', // Màu cam chủ đạo đậm và sắc nét hơn (Deeper, Richer Primary Orange)
          600: '#FF7037', // Màu cam khi di chuột (hover) ở chế độ Dark Mode
          700: '#D94814', // Màu cam chủ đạo khi hover ở chế độ Light Mode
          800: '#B8380A', // Màu cam khi nhấn giữ (active)
          900: '#9E3312', // Cam đậm
          950: '#4D1707', // Cam rất đậm dùng cho tương phản nền tối
        },
        // Bảng màu cho chế độ sáng (Light Mode) phong cách doanh nghiệp sạch sẽ
        enterprise: {
          page:     '#F5F6F8', // Màu nền tổng thể toàn trang
          card:     '#FFFFFF', // Màu nền thẻ nội dung trắng tinh
          sidebar:  '#17191D', // Màu nền thanh điều hướng bên trái (tối)
          text:     '#191B20', // Màu chữ chính độ tương phản cao
          muted:    '#737780', // Màu chữ phụ / ghi chú mờ
          border:   '#E7E9ED', // Màu đường viền mỏng phân tách thẻ và bảng
        },
        // Hệ thống màu Dark Mode cao cấp phong cách Kim loại Titan-Than chì dịu mắt kết hợp Cam đậm
        // Premium Soft Titanium-Charcoal Metallic + Rich Orange Dark Mode System
        darkMetal: {
          bg:       '#12151C', // Màu nền tổng thể xám than dịu, không dùng đen tuyền gây mỏi mắt
          sidebar:  '#161922', // Màu nền thanh sidebar ở Dark Mode
          card:     '#1D222D', // Màu nền các thẻ card thông tin
          elevated: '#242936', // Màu nền các khối nổi cao hơn (modal, dropdown, popover)
          hover:    '#2C3342', // Màu nền khi rê chuột qua hàng bảng hoặc mục menu
          silver:   '#8B95A5', // Sắc bạc ánh kim dùng cho icon hoặc viền nhấn
          border:   '#323846', // Màu đường viền kim loại tối
          textMain: '#F1F3F7', // Màu chữ chính sáng rõ trên nền tối
          textSec:  '#9DA5B4', // Màu chữ phụ cấp hai
          textMuted:'#6C7586', // Màu chữ chú thích mờ
          orange:   '#F05A24', // Màu nhấn cam thương hiệu trong Dark Mode
          orangeHover: '#FF7037', // Màu nhấn cam khi hover
          orangeActive: '#D94814', // Màu nhấn cam khi active
        },
        // Bảng màu ngữ nghĩa biểu thị trạng thái hệ thống / cảnh báo y tế
        semantic: {
          success:  '#22C55E', // Xanh lá: trạng thái Online / Bình thường / Đạt chuẩn
          warning:  '#FBBF24', // Vàng hổ phách: cảnh báo mức trung bình / cần chú ý
          danger:   '#EF4444', // Đỏ: cảnh báo nguy hiểm / té ngã / lỗi nghiêm trọng
          info:     '#38BDF8', // Xanh dương nhạt: thông tin tham khảo / chỉ dẫn
        },
      },
      // Bộ font chữ tùy chỉnh hỗ trợ hiển thị chuẩn tiếng Việt có dấu
      fontFamily: {
        // Font dùng cho tiêu đề lớn (`font-heading`)
        heading: ['Plus Jakarta Sans', 'Be Vietnam Pro', 'Inter', 'sans-serif'],
        // Font mặc định toàn trang (`font-sans`)
        sans:    ['Plus Jakarta Sans', 'Inter', 'Be Vietnam Pro', 'system-ui', '-apple-system', 'sans-serif'],
        // Font đơn cách (`font-mono`) dùng cho mã thiết bị, log, thông số kỹ thuật
        mono:    ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      // Kích thước bo góc mở rộng cho thẻ và container
      borderRadius: {
        'xl': '12px',  // Bo góc chuẩn cho nút và thẻ nhỏ
        '2xl': '16px', // Bo góc cho card lớn
        '3xl': '20px', // Bo góc lớn cho modal hoặc panel nổi bật
      },
      // Bóng đổ (box-shadow) riêng cho chế độ sáng và hiệu ứng kim loại/ánh cam ở chế độ tối
      boxShadow: {
        // Bóng đổ cho Light Mode: gọn gàng và tiết chế
        'card-subtle': '0 1px 3px 0 rgba(0, 0, 0, 0.04), 0 4px 12px 0 rgba(0, 0, 0, 0.03)',
        // Bóng đổ khi di chuột vào thẻ ở Light Mode
        'card-hover':  '0 6px 20px -2px rgba(0, 0, 0, 0.08), 0 2px 6px -1px rgba(0, 0, 0, 0.04)',
        // Bóng đổ kim loại tối kèm viền sáng hắt nhẹ bên trong cạnh trên ở Dark Mode
        'dark-metal-card': 'inset 0 1px 0 0 rgba(119, 127, 139, 0.18), inset 0 0 0 1px rgba(255, 255, 255, 0.02), 0 8px 24px rgba(0, 0, 0, 0.45)',
        // Bóng đổ khi hover thẻ kim loại tối kèm quầng sáng cam nhẹ
        'dark-metal-hover': 'inset 0 1px 0 0 rgba(119, 127, 139, 0.35), 0 8px 24px rgba(0, 0, 0, 0.4), 0 0 16px rgba(255, 107, 53, 0.18)',
        // Hiệu ứng phát sáng viền cam cho nút hoặc thẻ đang được kích hoạt
        'dark-orange-glow': '0 0 16px rgba(255, 107, 53, 0.18)',
      },
      // Các class animation (ví dụ `animate-fade-in`, `animate-slide-up`, `animate-metal-shine`)
      animation: {
        // Hiện dần trong 0.2 giây với gia tốc mượt cuối
        'fade-in':       'fadeIn 0.2s ease-out',
        // Trượt nhẹ từ dưới lên trong 0.3 giây theo đường cong cubic-bezier
        'slide-up':      'slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        // Vệt sáng kim loại lướt ngang lặp vô hạn mỗi 3 giây
        'metal-shine':   'metalShine 3s ease-in-out infinite',
      },
      // Định nghĩa các khung hình chuyển động (CSS @keyframes) tương ứng với mục animation ở trên
      keyframes: {
        // Từ trong suốt (opacity 0) sang hiện rõ hoàn toàn (opacity 1)
        fadeIn:  { from: { opacity: '0' }, to: { opacity: '1' } },
        // Từ trong suốt và dịch xuống 8px trượt về vị trí chuẩn (0px)
        slideUp: { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        // Di chuyển vệt sáng ngang từ bên trái (-100%) quét qua phải (+200%)
        metalShine: {
          '0%': { transform: 'translateX(-100%)' },
          '50%, 100%': { transform: 'translateX(200%)' },
        },
      },
    },
  },
  // Danh sách plugin Tailwind mở rộng bổ sung (hiện chưa sử dụng plugin ngoài nào)
  plugins: [],
}
