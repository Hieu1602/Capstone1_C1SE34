/**
 * ============================================================================
 * TỔNG QUAN FILE: useCameraVideoMode.ts (apps/mobile/src/features/livestream/hooks/)
 * ============================================================================
 * - Vai trò: Custom hook đọc và thay đổi chế độ hình ảnh ngày/đêm (`day`, `night`, `auto`)
 *   của camera đang được chọn, tự động loại bỏ kết quả trả về muộn khi người dùng chuyển
 *   sang camera khác hoặc rời màn hình.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraViewer.tsx` gọi (`useCameraVideoMode(connection)`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Lấy `id` từ `connection.status?.id` và trạng thái hoạt động `connection.active`.
 *   + Khi có `id` và `active = true`, `useEffect` gọi `cameraApi.videoMode(id)` rồi đặt
 *     lịch đọc lại mỗi 15 giây.
 *   + Sử dụng `generation` (phiên camera), `writing` (đang gửi POST) và `changes`
 *     (phiên bản lệnh đổi) để đảm bảo request GET cũ không ghi đè state vừa được POST cập nhật.
 *   + Hàm `change(next)` gọi qua `connection.run(..., true)` để kiểm tra quyền quản lý
 *     thiết bị trước khi gửi lệnh đổi chế độ lên camera.
 * ============================================================================
 */
import { useEffect, useRef, useState } from "react";
import { cameraApi, VideoMode } from "../../../services/camera";
import { useCameraConnection } from "./useCameraConnection";

/**
 * Đồng bộ chế độ ngày/đêm hiện tại của camera và cung cấp hàm thay đổi chế độ có kiểm tra quyền.
 * @param connection - Đối tượng kết nối camera đang được chọn trên màn hình.
 * @returns Trạng thái `mode` đã xác nhận, thông báo `error`, cờ `pending` và hàm `change(next)`.
 * @remarks Gọi API đọc định kỳ mỗi 15 giây khi đang xem và tự dọn timer khi mất focus.
 */
export function useCameraVideoMode(
    connection: ReturnType<typeof useCameraConnection>,
) {
    // Chế độ ngày/đêm hiện tại đã được camera xác nhận ("day" | "night" | "auto" | null).
    const [mode, setMode] = useState<VideoMode | null>(null);
    // Thông báo lỗi nếu không đọc được chế độ từ dịch vụ camera.
    const [error, setError] = useState("");
    // Cờ đang gửi yêu cầu đổi chế độ để hiện vòng xoay chờ trên sheet tùy chọn.
    const [pending, setPending] = useState(false);
    // ID camera thực tế lấy từ status của kết nối chính.
    const id = connection.status?.id;
    // Bộ đếm thế hệ giúp hủy kết quả muộn của request đọc/ghi khi đổi camera hoặc rời màn hình.
    const generation = useRef(0);
    // Cờ báo đang có lệnh POST đổi chế độ chạy, tránh GET nền ghi đè nhầm.
    const writing = useRef(false);
    // Bộ đếm số lần gọi change(); request GET khởi chạy trước POST không được ghi đè kết quả mới.
    const changes = useRef(0);

    // Reset trạng thái chế độ ngày/đêm khi đổi camera và thiết lập polling cập nhật mỗi 15 giây.
    useEffect(() => {
        const current = ++generation.current;
        let timer: ReturnType<typeof setTimeout>;
        let cancelled = false;
        setMode(null);
        setError("");
        setPending(false);
        if (!id || !connection.active) return;

        // Gọi API đọc chế độ ngày/đêm hiện tại và tránh ghi đè nếu đang có lệnh ghi mới hơn.
        const load = async () => {
            const version = changes.current;
            // Đọc chế độ ngày/đêm từ API camera, báo lỗi khi dịch vụ gián đoạn và hẹn lịch polling kế tiếp.
            try {
                const response = await cameraApi.videoMode(id);
                if (
                    !cancelled &&
                    !writing.current &&
                    version === changes.current
                ) {
                    setMode(response.data.mode);
                    setError("");
                }
            } catch {
                // Chỉ cập nhật thông báo lỗi đọc chế độ ngày/đêm khi hook chưa bị hủy do rời màn hình.
                if (!cancelled)
                    setError(
                        "Không đọc được chế độ ngày/đêm. Kiểm tra dịch vụ camera.",
                    );
            } finally {
                // Chỉ đặt lịch gọi lại đọc chế độ ngày/đêm sau 15 giây nếu phiên theo dõi chưa bị hủy.
                if (!cancelled) timer = setTimeout(load, 15000);
            }
        };
        void load();
        return () => {
            cancelled = true;
            clearTimeout(timer);
            if (generation.current === current) generation.current++;
        };
    }, [id, connection.active]);

    /**
     * Gửi lệnh chuyển đổi chế độ hình ảnh ngày/đêm tới camera (yêu cầu quyền `can_control`).
     * @param next - Chế độ yêu cầu (`"day" | "night" | "auto"`).
     * @returns Promise<boolean> cho biết lệnh đổi có thành công hay không; chỉ cập nhật UI sau khi camera phản hồi.
     */
    const change = async (next: VideoMode) => {
        if (!id || writing.current) return false;
        const current = generation.current;
        changes.current++;
        writing.current = true;
        setPending(true);
        // Gửi lệnh đổi chế độ ngày/đêm qua connection.run và luôn giải phóng cờ writing, pending ở finally.
        try {
            return await connection.run(async () => {
                const response = await cameraApi.setVideoMode(next, id);
                // Chỉ cập nhật chế độ video khi phiên camera hiện tại chưa bị đổi hoặc hủy giữa chừng.
                if (current === generation.current) {
                    setMode(response.data.mode);
                    setError("");
                }
            }, true);
        } finally {
            writing.current = false;
            if (current === generation.current) setPending(false);
        }
    };
    return { mode, error, pending, change };
}
