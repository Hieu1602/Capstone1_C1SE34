/**
 * ============================================================================
 * TỔNG QUAN FILE: downloadVideo.web.ts (apps/mobile/src/features/livestream/services/downloadVideo.web.ts)
 * ============================================================================
 * - Vai trò: Phiên bản dành riêng cho trình duyệt Web của tiện ích tải video/clip lưu trữ.
 *   (Khi build/chạy trên Web, Metro/Webpack tự nạp file `.web.ts` thay cho `downloadVideo.ts` dùng `Linking`).
 * - Ai gọi / Nơi sử dụng: Màn hình `CameraDetailScreen.tsx` gọi khi người dùng nhấn nút tải xuống
 *   bản ghi lưu trữ hoặc video sự cố.
 * - Luồng dữ liệu / Cách hoạt động: Tạo một thẻ HTML `<a>` tạm thời trong DOM gắn URL đích và thuộc tính
 *   `download`, kích hoạt thao tác click giả lập để trình duyệt bắt đầu tải file về máy, sau đó xóa thẻ tạm.
 * ============================================================================
 */

/**
 * Kích hoạt tải tệp video từ URL về máy trên trình duyệt Web bằng thẻ liên kết `<a>` ẩn.
 *
 * @param url - Đường dẫn HTTP(S) trực tiếp tới tệp video cần tải xuống.
 */
export default async function downloadVideo(url: string) {
    // Tạo thẻ neo (<a>) tạm thời để kích hoạt trình quản lý tải xuống của trình duyệt
    const link = document.createElement("a");
    link.href = url;
    // Đặt thuộc tính download rỗng để gợi ý trình duyệt tải tệp thay vì mở phát trực tiếp trên tab mới
    link.download = "";
    // Không gửi HTTP Referer sang domain khác vì lý do bảo mật
    link.rel = "noreferrer";
    // Gắn vào DOM trước khi click để tương thích với Firefox và các trình duyệt chuẩn
    document.body.appendChild(link);
    link.click();
    // Dọn dẹp thẻ <a> tạm khỏi DOM ngay sau khi kích hoạt tải
    link.remove();
}
