/**
 * TỔNG QUAN FILE: downloadVideo.ts (apps/mobile/src/features/livestream/services/downloadVideo.ts)
 * - Vai trò: Tiện ích nhỏ mở liên kết tải về hoặc xem đoạn video ghi hình trên trình duyệt mặc định của điện thoại.
 * - Nơi sử dụng: Các màn hình xem lại video lịch sử / video sự cố trong `apps/mobile`.
 * - Cách hoạt động: Gọi `Linking.openURL(url)` của React Native để hệ điều hành tải hoặc phát URL video.
 */
import { Linking } from "react-native";

/**
 * Mở URL video lưu trữ bằng trình duyệt/trình tải mặc định của hệ điều hành trên thiết bị di động.
 *
 * @param url Đường dẫn HTTP(S) trực tiếp tới tệp video cần tải hoặc xem.
 */
export default async function downloadVideo(url: string) {
    await Linking.openURL(url);
}
