/**
 * ============================================================================
 * TỔNG QUAN FILE: LocalizedComponents.tsx (apps/mobile/src/i18n/LocalizedComponents.tsx)
 * ============================================================================
 * - Vai trò: Cung cấp bộ component bọc chuẩn (`LocalizedText`, `LocalizedTextInput`, `LocalizedAlert`)
 *   thay thế cho `Text`, `TextInput` và `Alert` mặc định của React Native nhằm:
 *   1) Tự động dịch toàn bộ văn bản hiển thị, placeholder, accessibilityLabel và thông báo
 *      từ tiếng Việt gốc sang tiếng Anh (khi người dùng chuyển ngôn ngữ sang `en`).
 *   2) Tự động co giãn cỡ chữ & chiều cao dòng theo thiết lập `fontScale` (hỗ trợ người cao tuổi).
 *   3) Điều hướng mọi hộp thoại `Alert` về In-App Alert Modal thống nhất trên cả Mobile và Web.
 * - Ai gọi / Nơi sử dụng:
 *   Được import rộng rãi tại hầu hết các màn hình & component trong `apps/mobile/src`
 *   (thường alias thành `Text`, `TextInput`, `Alert`) và tại `App.tsx` để ghi đè `NativeAlert.alert` trên Web.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + `scaleTextStyle()` làm phẳng mảng style, nhân `fontSize`/`lineHeight` theo `fontScale` từ `useThemeStore`
 *     và bổ sung font web hỗ trợ đầy đủ dấu tiếng Việt.
 *   + `localizeString()` kiểm tra `i18n.language`: nếu là `'vi'` sẽ trả thẳng chuỗi gốc không qua regex;
 *     nếu là `'en'` sẽ tra từ điển `t()`, nếu chưa khớp trực tiếp thì xử lý dấu `:` cuối câu hoặc
 *     ráp mẫu câu động (chứa số lượng, tên thiết bị, ngày tháng, chỉ số BMI/SpO2, mã mời...) qua RegExp.
 *   + `localizeChildren()` duyệt đệ quy qua chuỗi và mảng React children để dịch từng đoạn chữ tĩnh.
 * ============================================================================
 */
import React from 'react';
import {
  Alert as NativeAlert,
  Text as NativeText,
  TextInput as NativeTextInput,
  StyleSheet,
  Platform,
} from 'react-native';
import type { TextInputProps, TextProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import i18n from './config';
import { translateVitalAlert } from './vitalAlerts';
import { useThemeStore } from '../store/useThemeStore';

/**
 * Điều chỉnh kích thước chữ (`fontSize`), chiều cao dòng (`lineHeight`) theo tỷ lệ `fontScale`
 * và gán `fontFamily` mặc định hỗ trợ tiếng Việt khi chạy trên trình duyệt Web.
 *
 * @param style - Style gốc truyền vào component (có thể là object, mảng lồng nhau hoặc undefined).
 * @param fontScale - Hệ số phóng đại cỡ chữ lấy từ `useThemeStore` (mặc định là `1`).
 * @returns Style đã làm phẳng và tính toán lại kích thước chữ/dòng, hoặc giữ nguyên nếu không cần đổi.
 */
function scaleTextStyle(style: TextProps['style'], fontScale: number) {
  // Nếu component không truyền style riêng: chỉ gán font chuẩn trên Web, trên Mobile giữ nguyên
  if (!style) {
    if (Platform.OS === 'web') {
      return { fontFamily: "'Inter', 'Be Vietnam Pro', 'Plus Jakarta Sans', -apple-system, sans-serif" };
    }
    return style;
  }

  // Gộp mảng style (vd: [styles.title, isDark && { color }]) thành 1 object phẳng để đọc được fontSize/lineHeight
  const flattened = StyleSheet.flatten(style);
  if (!flattened || typeof flattened !== 'object') return style;

  const nextItem = { ...flattened } as Record<string, any>;

  // Chỉ co giãn khi style có khai báo fontSize dạng số
  if (typeof nextItem.fontSize === 'number') {
    if (fontScale !== 1) {
      nextItem.fontSize = Math.round(nextItem.fontSize * fontScale);
    }
    // Đồng bộ lại lineHeight và đảm bảo tối thiểu 1.35x fontSize để không bị cắt mất dấu mũ/dấu nặng tiếng Việt
    if (typeof nextItem.lineHeight === 'number') {
      if (fontScale !== 1) {
        nextItem.lineHeight = Math.round(nextItem.lineHeight * fontScale);
      }
      if (nextItem.lineHeight < nextItem.fontSize * 1.3) {
        nextItem.lineHeight = Math.round(nextItem.fontSize * 1.35);
      }
    }
  }

  // Trên Web, bổ sung font sans-serif hiện đại nếu style chưa chỉ định fontFamily riêng
  if (Platform.OS === 'web' && !nextItem.fontFamily) {
    nextItem.fontFamily = "'Inter', 'Be Vietnam Pro', 'Plus Jakarta Sans', -apple-system, sans-serif";
  }

  return nextItem;
}

/**
 * Dịch một chuỗi văn bản tiếng Việt sang ngôn ngữ đang chọn (`en`), bảo toàn khoảng trắng đầu/cuối.
 * Nếu đang dùng tiếng Việt (`vi`) thì trả về nguyên văn lập tức.
 *
 * @param value - Chuỗi văn bản cần dịch (có thể là chuỗi tĩnh hoặc chuỗi đã ghép biến động).
 * @param translate - Hàm dịch `t(key, options)` của `i18next`.
 * @returns Chuỗi đã được dịch sang tiếng Anh (nếu khớp từ điển hoặc mẫu RegExp động) hoặc nguyên bản tiếng Việt.
 */
function localizeString(value: string, translate: (key: string, options?: any) => string): string {
  const trimmed = value.trim();
  if (!trimmed) return value;

  // Khi đang ở chế độ Tiếng Việt, giữ nguyên text gốc trong code mà không chạy regex/fallback tiếng Anh
  const currentLang = i18n.language || 'vi';
  if (currentLang.startsWith('vi')) {
    return value;
  }

  // Gộp nhiều khoảng trắng liên tiếp thành 1 dấu cách để tăng tỷ lệ khớp key trong từ điển english.ts
  const normalized = trimmed.replace(/\s+/g, ' ');
  const translated = translate(normalized, { defaultValue: normalized });

  // 1. Khớp trực tiếp 1-1 với một key trong từ điển i18n -> thay thế phần nội dung (giữ khoảng trắng hai đầu)
  if (translated !== normalized) {
    return value.replace(trimmed, translated);
  }

  // 2. Xử lý chuỗi kết thúc bằng dấu hai chấm ":" (ví dụ: "Loại Nguồn:", "Kiểu kết nối:", "Chi tiết:")
  if (normalized.endsWith(':')) {
    const withoutColon = normalized.slice(0, -1).trim();
    const trWithoutColon = translate(withoutColon, { defaultValue: withoutColon });
    if (trWithoutColon !== withoutColon) {
      return value.replace(trimmed, `${trWithoutColon}:`);
    }
  }

  // 3. Các mẫu câu động ở Trang chủ, Thiết bị, Lời mời và Cảnh báo
  // Mẫu tiền tố động: "Người đeo: <tên>"
  const wearerMatch = normalized.match(/^Người đeo:\s*(.+)$/i);
  if (wearerMatch) {
    const wearerLabel = translate('Người đeo', { defaultValue: 'Wearer' });
    const wearerVal = wearerMatch[1].trim() === 'Chưa cập nhật'
      ? translate('Chưa cập nhật', { defaultValue: 'Not updated' })
      : wearerMatch[1].trim();
    return value.replace(trimmed, `${wearerLabel}: ${wearerVal}`);
  }

  // Mẫu thông báo xác nhận lời mời vào nhà: "<tên> đã xác nhận đồng ý tham gia căn nhà \"<tên nhà>\"!"
  const inviteMatch = normalized.match(/^(.+?)\s+đã xác nhận đồng ý tham gia căn nhà\s*"(.*?)"!?$/i);
  if (inviteMatch) {
    return value.replace(
      trimmed,
      `${inviteMatch[1]} confirmed joining house "${inviteMatch[2]}"!`,
    );
  }

  // Mẫu thẻ lọc có emoji: "💊 Uống thuốc" hoặc "💊 Uống thuốc (<số lượng>)"
  const medMatch = normalized.match(/^💊\s*Uống thuốc(?:\s*\((.+)\))?$/i);
  if (medMatch) {
    const medText = translate('Uống thuốc', { defaultValue: 'Medication' });
    const innerStatus = medMatch[1]?.trim();
    if (innerStatus && innerStatus !== 'Xong') {
      return value.replace(trimmed, `💊 ${medText} (${innerStatus})`);
    }
    return value.replace(trimmed, `💊 ${medText}`);
  }

  // Mẫu thẻ lọc emoji: "🚨 Nguy kịch"
  if (/^🚨\s*Nguy kịch$/i.test(normalized)) {
    return value.replace(trimmed, `🚨 ${translate('Nguy kịch', { defaultValue: 'Critical' })}`);
  }

  // Mẫu thẻ lọc emoji: "🗓️ Lịch khám"
  if (/^🗓️\s*Lịch khám$/i.test(normalized)) {
    return value.replace(trimmed, `🗓️ ${translate('Lịch khám', { defaultValue: 'Appointments' })}`);
  }

  // Mẫu tiền tố động: "Thiết bị: <id>"
  const devMatch = normalized.match(/^Thiết bị:\s*(.+)$/i);
  if (devMatch) {
    return value.replace(trimmed, `${translate('Thiết bị', { defaultValue: 'Device' })}: ${devMatch[1]}`);
  }

  // Mẫu tiền tố cảnh báo: "CẢNH BÁO: <nội dung>" (đệ quy dịch tiếp phần nội dung bên trong)
  const alertMatch = normalized.match(/^CẢNH BÁO:\s*(.+)$/i);
  if (alertMatch) {
    const warningLabel = translate('CẢNH BÁO', { defaultValue: 'WARNING' });
    const innerMsg = alertMatch[1].trim();
    const translatedInner = localizeString(innerMsg, translate);
    return value.replace(trimmed, `${warningLabel}: ${translatedInner}`);
  }

  // 4. Các mẫu câu động trong Trung tâm Bảo mật (Security Center)
  const improveMatch = normalized.match(/^Cải thiện ngay\s*\((.+)\)$/i);
  if (improveMatch) {
    return value.replace(trimmed, `Improve now (${improveMatch[1]})`);
  }

  const countSettingsMatch = normalized.match(/^(\d+)\s+thiết lập$/i);
  if (countSettingsMatch) {
    return value.replace(trimmed, `${countSettingsMatch[1]} settings`);
  }

  const countQuestionsMatch = normalized.match(/^(\d+)\s+câu hỏi$/i);
  if (countQuestionsMatch) {
    return value.replace(trimmed, `${countQuestionsMatch[1]} questions`);
  }

  const countSessionsMatch = normalized.match(/^(\d+)\s+phiên gần đây$/i);
  if (countSessionsMatch) {
    return value.replace(trimmed, `${countSessionsMatch[1]} recent sessions`);
  }

  const countTrustedMatch = normalized.match(/^(\d+)\s+thiết bị tin cậy$/i);
  if (countTrustedMatch) {
    return value.replace(trimmed, `${countTrustedMatch[1]} trusted device(s)`);
  }

  if (/^Android\s*[·•]\s*Hiện tại$/i.test(normalized)) {
    return value.replace(trimmed, 'Android · Current');
  }

  // 5. Các mẫu thông tin ứng dụng, hotline hỗ trợ, buổi uống thuốc và từng bước hướng dẫn
  const versionMatch = normalized.match(/^(.+?)\s*[•·]\s*Phiên bản\s*(.+)$/i);
  if (versionMatch) {
    return value.replace(trimmed, `${versionMatch[1]} • Version ${versionMatch[2]}`);
  }

  const callMatch = normalized.match(/^Gọi ngay:\s*(.+)$/i);
  if (callMatch) {
    return value.replace(trimmed, `Call now: ${callMatch[1]}`);
  }

  const callSimpleMatch = normalized.match(/^(?:📞\s*)?Gọi\s+([+\d\s.-]+)$/i);
  if (callSimpleMatch) {
    return value.replace(trimmed, `Call ${callSimpleMatch[1].trim()}`);
  }

  const hotlineConnectMatch = normalized.match(
    /^Kết nối trực tiếp tổng đài hỗ trợ kết nối camera, vòng tay, hub AI qua số\s+([+\d\s.-]+)\??$/i,
  );
  if (hotlineConnectMatch) {
    return value.replace(
      trimmed,
      `Connect directly to the support hotline for camera, band, and AI Hub via ${hotlineConnectMatch[1].trim()}?`,
    );
  }

  const sessionCountMatch = normalized.match(/^(Sáng|Trưa|Chiều|Tối)\s*\(([^)]+)\)$/i);
  if (sessionCountMatch) {
    const map: Record<string, string> = {
      'sáng': 'Morning',
      'trưa': 'Noon',
      'chiều': 'Afternoon',
      'tối': 'Evening',
    };
    const labelEn = map[sessionCountMatch[1].toLowerCase()] || sessionCountMatch[1];
    return value.replace(trimmed, `${labelEn} (${sessionCountMatch[2]})`);
  }

  const stepMatch = normalized.match(/^Bước\s*(\d+(?:\/\d+)?[A-Za-z]?):\s*(.+)$/i);
  if (stepMatch) {
    const innerStep = stepMatch[2].trim();
    const trStep = translate(innerStep, { defaultValue: innerStep });
    return value.replace(trimmed, `Step ${stepMatch[1]}: ${trStep}`);
  }

  // 6. Các mẫu câu động trong Hồ sơ Bệnh án & Dòng thời gian Sinh hiệu (Vitals)
  const birthGenderMatch = normalized.match(/^Năm sinh:\s*(\d+)\s*\((.+?)\)\s*[•·]\s*Giới tính:\s*(.+)$/i);
  if (birthGenderMatch) {
    const gender = translate(birthGenderMatch[3].trim(), { defaultValue: birthGenderMatch[3].trim() });
    const ageText = birthGenderMatch[2].trim().replace(/(\d+)\s+tuổi/i, '$1 yrs');
    return value.replace(trimmed, `Birth year: ${birthGenderMatch[1]} (${ageText}) • Gender: ${gender}`);
  }

  const bmiMatch = normalized.match(/^BMI:\s*([\d.]+)\s*\((.+)\)$/i);
  if (bmiMatch) {
    const rawCat = bmiMatch[2].trim();
    const cat = translate(rawCat, { defaultValue: rawCat });
    return value.replace(trimmed, `BMI: ${bmiMatch[1]} (${cat})`);
  }

  const facilityMatch = normalized.match(/^Cơ sở:\s*(.+)$/i);
  if (facilityMatch) {
    return value.replace(trimmed, `Facility: ${facilityMatch[1].trim()}`);
  }

  const followupMatch = normalized.match(/^Lịch tái khám:\s*(.+)$/i);
  if (followupMatch) {
    const rawVal = followupMatch[1].trim();
    const val = translate(rawVal, { defaultValue: rawVal });
    return value.replace(trimmed, `Follow-up: ${val}`);
  }

  const todayPillMatch = normalized.match(/^Hôm nay\s*\((.+)\)$/i);
  if (todayPillMatch) {
    return value.replace(trimmed, `Today (${todayPillMatch[1]})`);
  }

  const yesterdayPillMatch = normalized.match(/^Hôm qua\s*\((.+)\)$/i);
  if (yesterdayPillMatch) {
    return value.replace(trimmed, `Yesterday (${yesterdayPillMatch[1]})`);
  }

  const daysAgoPillMatch = normalized.match(/^(\d+)\s+ngày trước\s*\((.+)\)$/i);
  if (daysAgoPillMatch) {
    return value.replace(trimmed, `${daysAgoPillMatch[1]} days ago (${daysAgoPillMatch[2]})`);
  }

  const dateSummaryMatch = normalized.match(/^Tổng kết ngày\s*(.+)$/i);
  if (dateSummaryMatch) {
    return value.replace(trimmed, `Summary for ${dateSummaryMatch[1]}`);
  }

  const pointsCountMatch = normalized.match(/^(\d+)\s+mốc đo ghi nhận$/i);
  if (pointsCountMatch) {
    return value.replace(trimmed, `${pointsCountMatch[1]} recorded reading(s)`);
  }

  // 7. Các mẫu quản lý Căn nhà & Lời mời thành viên
  const membersRoomMatch = normalized.match(/^Thành viên:\s*(\d+)\s*[•·]\s*Quản lý phòng(?:\s*&\s*sơ đồ)?$/i);
  if (membersRoomMatch) {
    const suffix = normalized.includes('sơ đồ') ? 'Room & layout management' : 'Room management';
    return value.replace(trimmed, `Members: ${membersRoomMatch[1]} • ${suffix}`);
  }

  // 8. Các mẫu thẻ tóm tắt Sinh hiệu, biểu đồ nhịp tim và thông báo không có dữ liệu theo ngày
  const vitalsTitleMatch = normalized.match(/^Sinh hiệu\s*[•·]\s*(.+)$/i);
  if (vitalsTitleMatch) {
    return value.replace(trimmed, `Vitals • ${vitalsTitleMatch[1]}`);
  }

  const ageOnlyMatch = normalized.match(/^([•·]\s*)?(\d+)\s+tuổi$/i);
  if (ageOnlyMatch) {
    return value.replace(trimmed, `${ageOnlyMatch[1] || ''}${ageOnlyMatch[2]} yrs`);
  }

  const healthHeaderSubMatch = normalized.match(/^Chỉ số sinh tồn\s*&\s*Bệnh án\s*[•·]\s*(\d+)\s*tuổi$/i);
  if (healthHeaderSubMatch) {
    return value.replace(trimmed, `Vitals & Medical Record • ${healthHeaderSubMatch[1]} yrs`);
  }

  const noDataDayBannerMatch = normalized.match(/^Ngày\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+chưa ghi nhận mốc đo nào trong cơ sở dữ liệu\.?$/i);
  if (noDataDayBannerMatch) {
    return value.replace(trimmed, `No measurements recorded in the database for ${noDataDayBannerMatch[1]}.`);
  }

  const noDataDayParenMatch = normalized.match(/^Chưa có dữ liệu đo cho ngày này\s*\(([^)]+)\)\.?$/i);
  if (noDataDayParenMatch) {
    return value.replace(trimmed, `No measurement data for this day (${noDataDayParenMatch[1]}).`);
  }

  const noRecordsTimelineMatch = normalized.match(
    /^Không tìm thấy bản ghi nhịp tim\s*&\s*sinh hiệu nào trong cơ sở dữ liệu cho ngày\s+(\d{1,2}\/\d{1,2}\/\d{4})\.\s*Vui lòng chọn ngày khác trên lịch để tua xem\.?$/i,
  );
  if (noRecordsTimelineMatch) {
    return value.replace(
      trimmed,
      `No heart rate or vital sign records found in the database for ${noRecordsTimelineMatch[1]}. Please select another date on the calendar.`,
    );
  }

  const nowTimeMatch = normalized.match(/^Hiện tại\s+(\d{1,2}:\d{2})$/i);
  if (nowTimeMatch) {
    return value.replace(trimmed, `Now ${nowTimeMatch[1]}`);
  }

  const daysAgoShortMatch = normalized.match(/^(\d+)\s+ngày trước$/i);
  if (daysAgoShortMatch) {
    return value.replace(trimmed, `${daysAgoShortMatch[1]} days ago`);
  }

  const hrFluctuationDateMatch = normalized.match(/^Dao động nhịp tim ngày\s+(\d{1,2}\/\d{1,2}\/\d{4})$/i);
  if (hrFluctuationDateMatch) {
    return value.replace(trimmed, `Heart rate fluctuation on ${hrFluctuationDateMatch[1]}`);
  }

  // 9. Các mẫu số kênh Camera và thiết bị vòng tay Smartband
  const camChannelsMatch = normalized.match(/^(.+?)\s*[•·]\s*(\d+)\s+Kênh Camera$/i);
  if (camChannelsMatch) {
    return value.replace(trimmed, `${camChannelsMatch[1]} • ${camChannelsMatch[2]} Camera Channels`);
  }

  const camChannelOnlyMatch = normalized.match(/^(\d+)\s+Kênh Camera$/i);
  if (camChannelOnlyMatch) {
    return value.replace(trimmed, `${camChannelOnlyMatch[1]} Camera Channels`);
  }

  const deviceBulletMatch = normalized.match(/^([•·]\s*)?Đồng hồ thông minh Smartband$/i);
  if (deviceBulletMatch) {
    return value.replace(trimmed, `${deviceBulletMatch[1] || ''}Smartband Watch`);
  }

  const noBandMatch = normalized.match(/^([•·]\s*)?Chưa gán vòng tay$/i);
  if (noBandMatch) {
    return value.replace(trimmed, `${noBandMatch[1] || ''}No band assigned`);
  }

  // 10. Các mẫu thông báo cảnh báo té ngã / nhịp tim cao từ backend và mẫu chia sẻ mã mời
  const fallCamMatch = normalized.match(/^Phát hiện sự cố té ngã khẩn cấp tại (.+?)!$/i);
  if (fallCamMatch) {
    return value.replace(trimmed, `Emergency fall detected at ${fallCamMatch[1]}!`);
  }

  const vitalAlert = translateVitalAlert(normalized);
  if (vitalAlert) {
    return value.replace(trimmed, vitalAlert);
  }

  // Câu nhịp tim kiểu cũ còn lưu trong lịch sử cảnh báo
  const highHrMatch = normalized.match(/^Nhịp tim đo được từ (.+?) tăng cao \((\d+\s*bpm)\)!?(.*)$/i);
  if (highHrMatch) {
    const devLabel = highHrMatch[1].trim() === 'Đồng hồ thông minh Smartband' ? 'Smartband Watch' : highHrMatch[1].trim();
    return value.replace(trimmed, `High heart rate measured from ${devLabel} (${highHrMatch[2]})!`);
  }

  const inviteExpireMatch = normalized.match(/^(?:⏱️\s*)?Mã có hiệu lực trong (\d+) phút \(còn (\d+) phút\)$/i);
  if (inviteExpireMatch) {
    const prefix = normalized.startsWith('⏱️') ? '⏱️ ' : '';
    return value.replace(
      trimmed,
      `${prefix}Code valid for ${inviteExpireMatch[1]} minutes (${inviteExpireMatch[2]} min left)`,
    );
  }

  const shareInviteMsgMatch = normalized.match(
    /^Chào bạn!\s*Bạn nhận được lời mời tham gia "(.*?)" với vai trò (Quản trị viên|Thành viên)\.\s*Mã mời:\s*([A-Z0-9-]+)\s*\(hiệu lực trong (\d+) phút\)\.\s*Tải app Smart Elderly Care AI để kết nối!$/i,
  );
  if (shareInviteMsgMatch) {
    const roleEn = shareInviteMsgMatch[2].toLowerCase().includes('quản trị') ? 'Admin' : 'Member';
    return value.replace(
      trimmed,
      `Hello! You have been invited to join "${shareInviteMsgMatch[1]}" as ${roleEn}. Invite code: ${shareInviteMsgMatch[3]} (valid for ${shareInviteMsgMatch[4]} minutes). Download the Smart Elderly Care AI app to connect!`,
    );
  }

  const historyCountMatch = normalized.match(/^Tiền sử bệnh nền\s*\((.+)\)$/i);
  if (historyCountMatch) {
    return value.replace(trimmed, `Medical history (${historyCountMatch[1]})`);
  }

  const membersCountMatch = normalized.match(/^(\d+)\s+người$/i);
  if (membersCountMatch) {
    return value.replace(trimmed, `${membersCountMatch[1]} members`);
  }

  // 11. Chuẩn hóa ký tự chỉ số dưới Unicode `SpO₂` -> `SpO2` để khớp key trong từ điển tiếng Anh
  if (normalized.includes('SpO₂')) {
    const asciiSpO2 = normalized.replace(/SpO₂/g, 'SpO2');
    const trAscii = translate(asciiSpO2, { defaultValue: asciiSpO2 });
    if (trAscii !== asciiSpO2) {
      return value.replace(trimmed, trAscii);
    }
  }

  // Không khớp key/regex nào -> giữ nguyên chuỗi ban đầu
  return value;
}

/**
 * Duyệt đệ quy qua cây `children` của React:
 * - Nếu là chuỗi (`string`): gọi `localizeString` để dịch.
 * - Nếu là mảng hỗn hợp (ví dụ: chữ xen kẽ biến số/JSX): map đệ quy từng phần tử.
 * - Các kiểu khác (số, ReactElement lồng bên trong...): trả về nguyên vẹn.
 */
function localizeChildren(
  children: React.ReactNode,
  translate: (key: string, options?: any) => string,
): React.ReactNode {
  if (typeof children === 'string') return localizeString(children, translate);
  if (Array.isArray(children)) return children.map((child) => localizeChildren(child, translate));
  return children;
}

/**
 * Component `LocalizedText`: Thay thế cho `<Text>` của React Native.
 * Tự động dịch nội dung `children` và `accessibilityLabel`, đồng thời phóng đại cỡ chữ theo `fontScale`.
 */
export const LocalizedText = React.forwardRef<any, TextProps>(function LocalizedText(
  { children, accessibilityLabel, style, ...props },
  ref,
) {
  // Đăng ký hook useTranslation để component tự re-render ngay khi đổi ngôn ngữ trong i18n
  const { t } = useTranslation();
  // Đọc tỷ lệ cỡ chữ người dùng đã cấu hình (Chữ chuẩn / Lớn / Rất lớn)
  const fontScale = useThemeStore((state) => state.fontScale);

  return (
    <NativeText
      {...props}
      ref={ref}
      style={scaleTextStyle(style, fontScale)}
      accessibilityLabel={typeof accessibilityLabel === 'string' ? localizeString(accessibilityLabel, t) : accessibilityLabel}
    >
      {localizeChildren(children, t)}
    </NativeText>
  );
});

/**
 * Component `LocalizedTextInput`: Thay thế cho `<TextInput>` của React Native.
 * Tự động dịch `placeholder` và `accessibilityLabel`, đồng thời áp dụng `fontScale` cho chữ nhập vào.
 */
export const LocalizedTextInput = React.forwardRef<any, TextInputProps>(function LocalizedTextInput(
  { placeholder, accessibilityLabel, style, ...props },
  ref,
) {
  const { t } = useTranslation();
  const fontScale = useThemeStore((state) => state.fontScale);

  return (
    <NativeTextInput
      {...props}
      ref={ref}
      style={scaleTextStyle(style as TextProps['style'], fontScale)}
      placeholder={typeof placeholder === 'string' ? localizeString(placeholder, t) : placeholder}
      accessibilityLabel={typeof accessibilityLabel === 'string' ? localizeString(accessibilityLabel, t) : accessibilityLabel}
    />
  );
});

import { useInAppAlertStore, AlertButton } from '../store/useInAppAlertStore';

/**
 * Đối tượng `LocalizedAlert`: Cung cấp API `.alert(title, message, buttons)` tương tự `Alert.alert` của React Native,
 * nhưng tự động dịch tiêu đề, nội dung, nhãn nút bấm và mở Modal thông báo đồng bộ trong App (`useInAppAlertStore`).
 */
export const LocalizedAlert = {
  /**
   * Hiển thị hộp thoại thông báo trong ứng dụng đã được bản địa hóa theo ngôn ngữ hiện tại.
   *
   * @param args - Tham số chuẩn của `Alert.alert(title, message?, buttons?)`.
   */
  alert: (...args: Parameters<typeof NativeAlert.alert>) => {
    const [title, message, buttons, options] = args;
    // Dùng i18n.t trực tiếp vì LocalizedAlert có thể được gọi ngoài vòng đời React component (trong callback/service)
    const translate = i18n.t.bind(i18n);
    const localizedTitle = typeof title === 'string' ? localizeString(title, translate) : (title || '');
    const localizedMessage = typeof message === 'string' ? localizeString(message, translate) : (message || '');
    const defaultBtnText = localizeString('Đồng ý', translate);
    const localizedButtons: AlertButton[] = (buttons && buttons.length > 0 ? buttons : [{ text: defaultBtnText }]).map(
      (button) => ({
        text: typeof button.text === 'string' ? localizeString(button.text, translate) : (button.text ?? defaultBtnText),
        onPress: button.onPress,
        style: (button.style as any) || 'default',
      }),
    );

    // Luôn ưu tiên hiển thị Modal trong App chuẩn Mobile (kể cả trên Web và Mobile)
    useInAppAlertStore.getState().showAlert(
      String(localizedTitle),
      String(localizedMessage),
      localizedButtons,
      undefined,
      { cancelable: options?.cancelable },
    );
  },
};
