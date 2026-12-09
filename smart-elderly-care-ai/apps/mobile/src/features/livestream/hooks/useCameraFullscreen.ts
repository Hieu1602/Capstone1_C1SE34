/**
 * ============================================================================
 * TỔNG QUAN FILE: useCameraFullscreen.ts (apps/mobile/src/features/livestream/hooks/)
 * ============================================================================
 * - Vai trò: Custom hook quản lý trạng thái xem camera toàn màn hình (`fullscreen`),
 *   tự động khóa xoay ngang (`LANDSCAPE`) khi mở và khôi phục hướng màn hình ban đầu khi đóng.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraViewer.tsx` gọi (`useCameraFullscreen(connection.active)`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận cờ `active` (màn hình đang focus & ở foreground). Nếu `active = false`,
 *     tự động thoát toàn màn hình và xóa cờ `requested`.
 *   + Hàm `open()` bật state `fullscreen = true`; riêng trên nền tảng Web, gọi ngay
 *     `document.documentElement.requestFullscreen()` trong chính handler nhấn để giữ
 *     ngữ cảnh user gesture theo quy định của trình duyệt.
 *   + `useEffect([fullscreen])` dùng hàng đợi `orientationQueue` để tuần tự hóa các
 *     lệnh khóa ngang (`ScreenOrientation.lockAsync`) và khôi phục hướng cũ (`previous`),
 *     tránh lỗi tranh chấp khi người dùng mở rồi đóng liên tiếp. Trên Web lắng nghe thêm
 *     sự kiện `fullscreenchange` để đồng bộ khi người dùng nhấn phím ESC.
 * ============================================================================
 */
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import * as ScreenOrientation from "expo-screen-orientation";

/**
 * Điều khiển chế độ toàn màn hình và khóa xoay ngang cho khung xem camera.
 * @param active - Cho biết màn hình camera hiện có đang focus và hoạt động ở foreground hay không.
 * @returns Đối tượng gồm state `fullscreen` và hai hàm điều khiển `open`, `close`.
 */
export function useCameraFullscreen(active: boolean) {
    // Trạng thái đang mở Modal toàn màn hình hay không.
    const [fullscreen, setFullscreen] = useState(false);
    // Cờ theo dõi ý định mở toàn màn hình hiện tại (giúp hủy request Web trả về muộn).
    const requested = useRef(false);
    // Ghi nhận trình duyệt Web đã thực sự vào chế độ Fullscreen API hay chưa.
    const browserEntered = useRef(false);
    // Promise đại diện cho yêu cầu requestFullscreen gần nhất trên Web.
    const browserRequest = useRef<Promise<void>>(Promise.resolve());
    // Hàng đợi Promise tuần tự hóa thao tác khóa/khôi phục hướng xoay khi người dùng mở rồi đóng liên tiếp.
    const orientationQueue = useRef<Promise<void>>(Promise.resolve());

    // Tự động thoát toàn màn hình và xóa cờ yêu cầu khi màn hình camera ngừng hoạt động.
    useEffect(() => {
        if (!active) {
            requested.current = false;
            setFullscreen(false);
        }
    }, [active]);

    // Khóa màn hình xoay ngang khi vào toàn màn hình và tuần tự khôi phục hướng cũ khi thoát.
    useEffect(() => {
        if (!fullscreen) return;
        let disposed = false;
        let previous = ScreenOrientation.OrientationLock.PORTRAIT_UP;
        // Nối cleanup sau tác vụ khóa để tránh request khóa ngang hoàn tất sau khi đã thoát.
        const rotation = orientationQueue.current
            .catch(() => {})
            .then(async () => {
                // Trên Web phải đợi trình duyệt vào fullscreen xong mới gọi lockAsync; trên mobile lưu hướng cũ rồi khóa ngang.
                if (Platform.OS === "web") {
                    await browserRequest.current;
                    if (
                        !disposed &&
                        requested.current &&
                        document.fullscreenElement
                    ) {
                        await ScreenOrientation.lockAsync(
                            ScreenOrientation.OrientationLock.LANDSCAPE,
                        );
                    }
                    return;
                }
                previous = await ScreenOrientation.getOrientationLockAsync();
                if (!disposed)
                    await ScreenOrientation.lockAsync(
                        ScreenOrientation.OrientationLock.LANDSCAPE,
                    );
            });
        orientationQueue.current = rotation;
        void rotation.catch(() => {});

        // Đồng bộ state thoát toàn màn hình khi người dùng nhấn ESC thoát fullscreen trên trình duyệt Web.
        const onExit = () => {
            if (document.fullscreenElement) browserEntered.current = true;
            else if (browserEntered.current) {
                requested.current = false;
                setFullscreen(false);
            }
        };
        if (Platform.OS === "web")
            document.addEventListener("fullscreenchange", onExit);

        return () => {
            disposed = true;
            // Khi đóng toàn màn hình hoặc unmount: hủy listener trên Web, mở khóa/thoát fullscreen; trên mobile khôi phục hướng trước đó.
            if (Platform.OS === "web") {
                document.removeEventListener("fullscreenchange", onExit);
                // Không để request fullscreen trả về muộn mở lại trình duyệt sau khi modal đóng.
                void browserRequest.current.then(async () => {
                    if (requested.current) return;
                    await rotation.catch(() => {});
                    if (browserEntered.current) {
                        await ScreenOrientation.unlockAsync().catch(() => {});
                    }
                    if (
                        document.fullscreenElement === document.documentElement
                    ) {
                        await document.exitFullscreen().catch(() => {});
                    }
                    browserEntered.current = false;
                });
            } else {
                orientationQueue.current = rotation
                    .catch(() => {})
                    .then(() => ScreenOrientation.lockAsync(previous))
                    .catch(() => {});
            }
        };
    }, [fullscreen]);

    /**
     * Mở chế độ toàn màn hình; trên Web gọi ngay Fullscreen API trong sự kiện nhấn để giữ user gesture.
     */
    const open = () => {
        if (!active || requested.current) return;
        requested.current = true;
        setFullscreen(true);
        if (
            Platform.OS === "web" &&
            document.documentElement.requestFullscreen
        ) {
            // Trình duyệt không hỗ trợ vẫn xem được bằng modal phủ viewport.
            browserRequest.current = document.documentElement
                .requestFullscreen()
                .then(() => {
                    browserEntered.current = true;
                    // Nếu người dùng đã đóng modal trước khi Promise fullscreen hoàn tất thì thoát fullscreen ngay.
                    if (
                        !requested.current &&
                        document.fullscreenElement === document.documentElement
                    ) {
                        return document.exitFullscreen();
                    }
                })
                .catch(() => {});
        }
    };

    /**
     * Đóng chế độ toàn màn hình; cleanup của useEffect sẽ tuần tự khôi phục hướng xoay và thoát fullscreen trình duyệt.
     */
    const close = () => {
        requested.current = false;
        setFullscreen(false);
    };

    // Cleanup cờ requested khi component bị tháo hoàn toàn trong lúc toàn màn hình vẫn đang mở.
    useEffect(
        () => () => {
            requested.current = false;
        },
        [],
    );
    return { fullscreen, open, close };
}
