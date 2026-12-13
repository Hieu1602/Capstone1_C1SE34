/**
 * TỔNG QUAN FILE: CameraControlIcon.tsx
 * - Vai trò: Vẽ bộ icon nét viền (vector SVG) đồng bộ dùng cho các nút thao tác camera như chụp ảnh, quay phim, micro, loa, xoay camera, cảnh báo và phát lại.
 * - Ai gọi / Nơi sử dụng: Được dùng trong `CameraControlPanel.tsx`, `ControlActionButton.tsx` và các thanh công cụ điều khiển livestream camera.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận vào tên icon (`name`), kích thước (`size`) và màu sắc (`color`).
 *   + Rẽ nhánh theo nền tảng:
 *     - Trên Web (`Platform.OS === "web"`): render trực tiếp các phần tử `<svg>`, `<path>`, `<circle>` thuần HTML để nhẹ và sắc nét.
 *     - Trên iOS/Android: dùng các component `Svg`, `Path`, `Circle` của thư viện `react-native-svg`.
 *   + Nếu `name` không nằm trong danh sách các hình SVG thiết kế riêng, tự động fallback sang thư viện `@expo/vector-icons` (`Ionicons`).
 */
import React from "react";
import { Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Circle, Path } from "react-native-svg";

/** Kiểu tên icon kế thừa toàn bộ danh sách tên hợp lệ của bộ `Ionicons`. */
export type CameraControlIconName = React.ComponentProps<
    typeof Ionicons
>["name"];

/**
 * Props đầu vào cho component `CameraControlIcon`.
 */
interface Props {
    /** Tên thao tác hoặc tên icon dự phòng của Ionicons */
    name: CameraControlIconName;
    /** Kích thước chiều rộng và chiều cao icon (px), mặc định 32 */
    size?: number;
    /** Màu nét vẽ và màu tô của icon */
    color: string;
}

/**
 * Chọn hình SVG tùy biến cho thao tác camera, tự động dùng `Ionicons` khi chưa có hình vẽ riêng.
 * @param props - Tên icon, kích thước và màu nét.
 * @param props.name - Tên thao tác hoặc icon dự phòng.
 * @param props.size - Kích thước hiển thị; mặc định 32.
 * @param props.color - Màu nét và phần tô của icon.
 * @returns Cây giao diện React (SVG web, Svg native hoặc Ionicons).
 */
export default function CameraControlIcon({ name, size = 32, color }: Props) {
    // Nhánh dành riêng cho nền tảng Web: vẽ bằng thẻ SVG HTML thuần để tối ưu DOM
    if (Platform.OS === "web") {
        let webShape: React.ReactNode;
        switch (name) {
            // Biểu tượng máy ảnh (chụp màn hình)
            case "camera":
                webShape = (
                    <>
                        <path d="M3 8h6l2.5-3h9L23 8h6v20H3Z" />
                        <circle cx={16} cy={18} r={7} />
                        <path d="M12 18a4 4 0 0 1 4-4" />
                    </>
                );
                break;
            // Biểu tượng quay video (nút ghi hình tròn có chấm tâm)
            case "videocam":
                webShape = (
                    <>
                        <circle cx={16} cy={16} r={12} />
                        <circle
                            cx={16}
                            cy={16}
                            r={6.5}
                            fill={color}
                            stroke="none"
                        />
                    </>
                );
                break;
            // Biểu tượng micro bật/tắt (thêm nét gạch chéo nếu mic-off)
            case "mic":
            case "mic-off":
                webShape = (
                    <>
                        <path d="M11 6a5 5 0 0 1 10 0v12a5 5 0 0 1-10 0ZM7 13v5a9 9 0 0 0 18 0v-5M16 27v4M11 31h10" />
                        {name === "mic-off" && <path d="M3 3 29 31" />}
                    </>
                );
                break;
            // Biểu tượng loa phát/tắt tiếng
            case "volume-mute":
            case "volume-high-outline":
                webShape = (
                    <>
                        <path d="M3 12h6l9-8v24l-9-8H3Z" />
                        {name === "volume-mute" ? (
                            <path d="m23 12 7 8m0-8-7 8" />
                        ) : (
                            <path d="M22 9a10 10 0 0 1 0 14M26 5a16 16 0 0 1 0 22" />
                        )}
                    </>
                );
                break;
            // Biểu tượng camera xoay (Pan/Tilt)
            case "move":
                webShape = (
                    <>
                        <circle cx={16} cy={9} r={7} />
                        <path d="M16 16v9M8 22l-5 7h26l-5-7" />
                    </>
                );
                break;
            // Biểu tượng chuông báo động / cảnh báo
            case "notifications":
                webShape = (
                    <>
                        <path d="M8 25V15a8 8 0 0 1 16 0v6M6 28h12M11 24V15M16 1v2M5 5l2 2M27 5l-2 2" />
                        <path d="M19 25h10m-4-4 4 4-4 4" />
                    </>
                );
                break;
            // Biểu tượng xem lại video lưu trữ (mũi tên xoay ngược + nút play đỏ)
            case "play-back-circle-outline":
                webShape = (
                    <>
                        <path d="M5 13a12 12 0 1 1 1 12M3 9l2 5 5-2" />
                        <path d="m13 10 9 6-9 6Z" fill="#F15B67" stroke="none" />
                    </>
                );
                break;
            // Các icon không có mẫu SVG riêng sẽ fallback về Ionicons
            default:
                return <Ionicons name={name} size={size} color={color} />;
        }

        // Bọc đường nét vector đã chọn vào thẻ <svg> HTML chuẩn viewBox 32x34
        return (
            <svg
                width={size}
                height={size}
                viewBox="0 0 32 34"
                fill="none"
                stroke={color}
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
            >
                {webShape}
            </svg>
        );
    }

    // Nhánh dành cho Mobile Native (iOS / Android): dùng các thẻ của react-native-svg
    let shape: React.ReactNode;
    switch (name) {
        // Biểu tượng máy ảnh (chụp màn hình)
        case "camera":
            shape = (
                <>
                    <Path d="M3 8h6l2.5-3h9L23 8h6v20H3Z" />
                    <Circle cx={16} cy={18} r={7} />
                    <Path d="M12 18a4 4 0 0 1 4-4" />
                </>
            );
            break;
        // Biểu tượng quay video
        case "videocam":
            shape = (
                <>
                    <Circle cx={16} cy={16} r={12} />
                    <Circle
                        cx={16}
                        cy={16}
                        r={6.5}
                        fill={color}
                        stroke="none"
                    />
                </>
            );
            break;
        // Biểu tượng micro bật hoặc tắt
        case "mic":
        case "mic-off":
            shape = (
                <>
                    <Path d="M11 6a5 5 0 0 1 10 0v12a5 5 0 0 1-10 0ZM7 13v5a9 9 0 0 0 18 0v-5M16 27v4M11 31h10" />
                    {name === "mic-off" && <Path d="M3 3 29 31" />}
                </>
            );
            break;
        // Biểu tượng loa bật hoặc tắt tiếng
        case "volume-mute":
        case "volume-high-outline":
            shape = (
                <>
                    <Path d="M3 12h6l9-8v24l-9-8H3Z" />
                    {name === "volume-mute" ? (
                        <Path d="m23 12 7 8m0-8-7 8" />
                    ) : (
                        <Path d="M22 9a10 10 0 0 1 0 14M26 5a16 16 0 0 1 0 22" />
                    )}
                </>
            );
            break;
        // Biểu tượng xoay camera
        case "move":
            shape = (
                <>
                    <Circle cx={16} cy={9} r={7} />
                    <Path d="M16 16v9M8 22l-5 7h26l-5-7" />
                </>
            );
            break;
        // Biểu tượng chuông thông báo
        case "notifications":
            shape = (
                <>
                    <Path d="M8 25V15a8 8 0 0 1 16 0v6M6 28h12M11 24V15M16 1v2M5 5l2 2M27 5l-2 2" />
                    <Path d="M19 25h10m-4-4 4 4-4 4" />
                </>
            );
            break;
        // Biểu tượng xem lại video lưu trữ
        case "play-back-circle-outline":
            shape = (
                <>
                    <Path d="M5 13a12 12 0 1 1 1 12M3 9l2 5 5-2" />
                    <Path d="m13 10 9 6-9 6Z" fill="#F15B67" stroke="none" />
                </>
            );
            break;
        // Fallback sang Ionicons nếu không khớp tên icon SVG tùy biến nào
        default:
            return <Ionicons name={name} size={size} color={color} />;
    }

    // Render SVG trên iOS/Android
    return (
        <Svg
            width={size}
            height={size}
            viewBox="0 0 32 34"
            fill="none"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            accessible={false}
        >
            {shape}
        </Svg>
    );
}
