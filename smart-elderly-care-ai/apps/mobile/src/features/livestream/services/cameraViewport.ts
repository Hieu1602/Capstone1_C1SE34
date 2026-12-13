/**
 * ============================================================================
 * TỔNG QUAN FILE: cameraViewport.ts (apps/mobile/src/features/livestream/services/cameraViewport.ts)
 * ============================================================================
 * - Vai trò: Tính toán kích thước khung hình ngang (landscape), độ dịch căn giữa cho cơ chế
 *   tự xoay UI 90° dự phòng, kích thước video tỷ lệ chuẩn 16:9 và giới hạn kéo ảnh khi phóng to.
 * - Ai gọi / Nơi sử dụng:
 *   Component `CameraLandscapeView.tsx` gọi `cameraViewport()` mỗi lần kích thước vùng hiển thị
 *   thay đổi hoặc khi ẩn/hiện thanh nút bên phải, và gọi `clampCameraPan()` trong `PanResponder`
 *   khi người dùng kéo soi chi tiết ở chế độ zoom 2×.
 * - Luồng dữ liệu / Cách hoạt động:
 *   Nhận `(width, height, controlsVisible)` -> chuẩn hóa cạnh dài làm chiều rộng ngang (`landscapeWidth`),
 *   cạnh ngắn làm chiều cao (`landscapeHeight`) -> trừ đều lề hai bên cho thanh nút để video luôn nằm giữa ->
 *   tính `videoWidth` và `videoHeight` theo đúng tỷ lệ `16:9` không bị kéo méo.
 * ============================================================================
 */

/**
 * Tính khung ngang, tọa độ căn lề cho chế độ xoay dự phòng và kích thước vùng video 16:9 vừa màn hình.
 *
 * @param width - Chiều rộng vùng an toàn (SafeArea / container) đã đo được theo pixel.
 * @param height - Chiều cao vùng an toàn đã đo được theo pixel.
 * @param controlsVisible - Có đang hiển thị thanh thao tác dọc bên phải (rộng 72px) hay đang thu gọn.
 * @returns Đối tượng mô tả kích thước khung ngang (`width`, `height`), cờ `rotated` (cần xoay UI 90°),
 *          tọa độ căn giữa (`left`, `top`), độ rộng thanh nút (`railWidth`) và kích thước video 16:9 (`videoWidth`, `videoHeight`).
 */
export function cameraViewport(
    width: number,
    height: number,
    controlsVisible: boolean,
) {
    // Nếu màn hình vẫn đang ở chiều dọc (height > width), giao diện cần tự xoay ngang 90 độ bằng CSS transform
    const rotated = height > width;
    // Luôn lấy cạnh lớn hơn làm chiều ngang khung hình (tối thiểu 1px để tránh phép chia bằng 0)
    const landscapeWidth = Math.max(width, height, 1);
    const landscapeHeight = Math.max(Math.min(width, height), 1);
    // Dành 72px cho thanh nút công cụ bên phải khi đang mở, hoặc 0px khi đã ẩn
    const railWidth = controlsVisible ? 72 : 0;
    // Chừa khoảng đối xứng ở cả 2 bên (2 * (railWidth + 28px)) để ảnh vẫn nằm giữa toàn màn hình như camera gốc.
    const availableWidth = Math.max(1, landscapeWidth - 2 * (railWidth + 28));
    // Khống chế chiều rộng video không vượt quá chiều rộng khả dụng lẫn chiều rộng tối đa tương ứng tỷ lệ 16:9 theo chiều cao
    const videoWidth = Math.min(availableWidth, (landscapeHeight * 16) / 9);
    return {
        rotated,
        width: landscapeWidth,
        height: landscapeHeight,
        // Độ lệch left/top giúp tâm khung ngang (sau khi xoay 90 độ nếu rotated=true) khớp tâm màn hình gốc
        left: (width - landscapeWidth) / 2,
        top: (height - landscapeHeight) / 2,
        railWidth,
        videoWidth,
        // Tính lại chiều cao theo đúng tỷ lệ 16:9 từ videoWidth nhằm giữ khung hình không bị kéo giãn
        videoHeight: (videoWidth * 9) / 16,
    };
}

/**
 * Giới hạn khoảng kéo (pan offset) của khung video khi người dùng phóng to để không kéo lố lộ viền đen bên ngoài.
 *
 * @param offset - Độ dịch chuyển theo trục X hoặc Y hiện tại (pixel) mà người dùng đang kéo.
 * @param length - Kích thước cạnh tương ứng (`videoWidth` cho trục X hoặc `videoHeight` cho trục Y).
 * @param zoom - Hệ số phóng to hiện tại (ví dụ: `1` là mặc định, `2` là zoom 2×).
 * @returns Giá trị offset đã kẹp trong khoảng `[-limit, +limit]`. Với `zoom <= 1`, `limit = 0` nên ảnh đứng yên.
 */
export function clampCameraPan(offset: number, length: number, zoom: number) {
    // Khi phóng to theo tâm, phần ảnh dư ra ở mỗi phía đúng bằng length * (zoom - 1) / 2
    const limit = (length * Math.max(0, zoom - 1)) / 2;
    return Math.max(-limit, Math.min(limit, offset));
}
