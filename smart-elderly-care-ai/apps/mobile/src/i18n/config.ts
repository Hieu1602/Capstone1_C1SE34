/**
 * ============================================================================
 * TỔNG QUAN FILE: config.ts (apps/mobile/src/i18n/config.ts)
 * ============================================================================
 * - Vai trò: Khởi tạo và cấu hình instance `i18next` đa ngôn ngữ Việt (`vi`) / Anh (`en`)
 *   dùng chung cho toàn bộ ứng dụng di động và bản chạy Web.
 * - Ai gọi / Nơi sử dụng:
 *   + `App.tsx` import ngay đầu file (`import "./src/i18n/config"`) để khởi tạo plugin `react-i18next`
 *     trước khi render bất kỳ màn hình nào, và dùng `i18n` để lắng nghe/đổi ngôn ngữ.
 *   + `LocalizedComponents.tsx` dùng `i18n` để kiểm tra ngôn ngữ hiện tại và dịch chuỗi trong `LocalizedAlert`.
 *   + `SettingsScreen.tsx` dùng `i18n` để chuyển đổi ngôn ngữ khi người dùng chọn Tiếng Việt / English.
 * - Luồng dữ liệu / Cách hoạt động:
 *   Khởi tạo `i18n` với ngôn ngữ mặc định `'vi'` (chuỗi tiếng Việt trong code chính là key gốc,
 *   còn từ điển dịch sang tiếng Anh lấy từ `./english`), sau đó đọc bất đồng bộ khóa
 *   `'smartcare-user-language'` từ `AsyncStorage` để tự khôi phục ngôn ngữ đã chọn ở lần mở app trước.
 * ============================================================================
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import english from './english';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Đăng ký bridge react-i18next và khởi tạo cấu hình dịch cho toàn ứng dụng
i18n.use(initReactI18next).init({
  // Khai báo tài nguyên dịch: tiếng Việt dùng nguyên văn trong code nên translation để rỗng, tiếng Anh nạp từ english.ts
  resources: {
    vi: { translation: {} },
    en: { translation: english },
  },
  // Ngôn ngữ khởi động mặc định là Tiếng Việt
  lng: 'vi',
  // Ngôn ngữ dự phòng nếu key dịch không tồn tại ở ngôn ngữ đang chọn
  fallbackLng: 'vi',
  // Tắt dấu phân tách key lồng nhau (dấu ".") vì key chính là câu tiếng Việt đầy đủ có dấu chấm cuối câu
  keySeparator: false,
  // Không escape ký tự HTML vì React Native render text thuần, không dùng innerHTML
  interpolation: { escapeValue: false },
  // Trả về chuỗi key gốc thay vì null nếu khóa bị thiếu giá trị
  returnNull: false,
});

// Tự động khôi phục tùy chọn ngôn ngữ người dùng đã lưu trong AsyncStorage ở phiên trước
AsyncStorage.getItem('smartcare-user-language').then((savedLng) => {
  // Chỉ áp dụng nếu giá trị lưu trữ hợp lệ ('en' hoặc 'vi')
  if (savedLng === 'en' || savedLng === 'vi') {
    void i18n.changeLanguage(savedLng);
  }
}).catch(() => {});

export default i18n;
