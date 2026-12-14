/**
 * TỔNG QUAN FILE: Entry point chính của ứng dụng di động Smart Elderly Care AI (React Native / Expo).
 * - Vai trò: Điểm khởi chạy gốc được đăng ký qua registerRootComponent(App), chịu trách nhiệm thiết lập
 *   môi trường runtime (Web/Native), bảo vệ DOM cho React 19 trên Web, đồng bộ phiên/ngôn ngữ và render cây điều hướng.
 * - Ai gọi / Nơi sử dụng: Expo runtime / Metro bundler tại gốc apps/mobile.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Trên Web: chuyển hướng NativeAlert.alert & window.alert sang LocalizedAlert, lọc log không nghiêm trọng
 *      và vá Node.prototype.removeChild để tránh crash khi unmount Portal/Modal.
 *   2. Trong <App />: khóa hướng màn hình dọc trên thiết bị di động, khởi tạo FCM/thông báo cục bộ,
 *      chạy background monitor với URL server hiện tại, nạp Google Fonts/CSS trên Web, và đồng bộ
 *      preferred_language + EscalationStore khi accessToken thay đổi.
 *   3. Render AppNavigator cùng hai modal toàn cục InAppAlertModal và CriticalEscalationModal.
 */
// App.tsx
// Entry point React Native – Smart Elderly Care AI Mobile App

import "react-native-gesture-handler";
import React, { useEffect } from "react";
import { StatusBar, LogBox, Platform, Alert as NativeAlert } from "react-native";
import { registerRootComponent } from "expo";
import * as ScreenOrientation from "expo-screen-orientation";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import "./src/i18n/config";
import AppNavigator from "./src/navigation/AppNavigator";
import { InAppAlertModal } from "./src/components/InAppAlertModal";
import { CriticalEscalationModal } from "./src/components/CriticalEscalationModal";
import { useEscalationStore } from "./src/store/useEscalationStore";
import { LocalizedAlert } from "./src/i18n/LocalizedComponents";
import { fcmService } from "./src/services/fcm";
import api, { getCustomServerUrl } from "./src/services/api";
import { notificationService } from "./src/services/notificationService";
import { useAuthStore } from "./src/store/useAuthStore";
import i18n from "./src/i18n/config";

// Chuyển hướng toàn bộ Alert.alert và window.alert sang In-App Mobile Modal (không hiện pop-up trình duyệt "localhost says")
// Chỉ kích hoạt trên Web nhằm giữ giao diện thông báo thống nhất như app native
if (Platform.OS === "web") {
    NativeAlert.alert = (...args: any[]) => {
        (LocalizedAlert.alert as any)(...args);
    };
    // Kiểm tra tồn tại đối tượng window trước khi ghi đè window.alert sang modal thông báo trong ứng dụng.
    if (typeof window !== "undefined") {
        window.alert = (msg?: any) => {
            (LocalizedAlert.alert as any)("Thông báo", String(msg ?? ""));
        };
    }
}

// Bỏ qua các cảnh báo tương thích style không nghiêm trọng trên nền tảng Web để console sạch sẽ khi phát triển
LogBox.ignoreLogs([
    '"shadow*" style props are deprecated',
    '"textShadow*" style props are deprecated',
    "props.pointerEvents is deprecated",
]);

if (Platform.OS === "web") {
    // Ngăn chặn lỗi không đồng bộ DOM giữa React 19 và react-native-web khi unmount Portal / Modal / Style tag
    // Nếu child đã bị gỡ khỏi parent trước đó, trả về child thay vì để trình duyệt ném NotFoundError
    if (typeof Node !== "undefined" && Node.prototype) {
        const originalRemoveChild = Node.prototype.removeChild;
        Node.prototype.removeChild = function <T extends Node>(child: T): T {
            // Bắt lỗi NotFoundError khi React 19 và react-native-web gỡ node DOM không còn là con trực tiếp.
            try {
                return originalRemoveChild.call(this, child) as T;
            } catch (err: any) {
                if (err?.name === "NotFoundError" || String(err?.message || "").includes("not a child")) {
                    return child;
                }
                throw err;
            }
        };
    }

    // Lọc bỏ các log cảnh báo deprecation và DOM không nghiêm trọng của react-native-web trên trình duyệt.
    const isIgnoredWebLog = (...args: unknown[]) => {
        const fullMsg = args
            .map((a) => {
                if (typeof a === "string") return a;
                if (a instanceof Error) return `${a.message} ${a.stack || ""}`;
                // Bắt lỗi tuần tự hóa đối tượng log có tham chiếu vòng bằng JSON.stringify, fallback sang String.
                try {
                    return JSON.stringify(a);
                } catch {
                    return String(a);
                }
            })
            .join(" ");

        return (
            fullMsg.includes("Warning:") ||
            fullMsg.includes("style props are deprecated") ||
            fullMsg.includes("pointerEvents is deprecated") ||
            fullMsg.includes("does not recognize the") ||
            fullMsg.includes("Unknown event handler property") ||
            fullMsg.includes("Invalid DOM property") ||
            fullMsg.includes("Failed prop type") ||
            fullMsg.includes("Failed to execute 'removeChild'") ||
            fullMsg.includes("removeChild") ||
            fullMsg.includes("createRoot") ||
            fullMsg.includes("defaultProps")
        );
    };

    // Lưu hàm console.warn gốc trước khi bọc bộ lọc isIgnoredWebLog cho môi trường Web
    const originalWarn = console.warn;
    console.warn = (...args: any[]) => {
        if (isIgnoredWebLog(...args)) {
            return;
        }
        originalWarn(...args);
    };

    // Lưu hàm console.error gốc để lọc bớt các cảnh báo giả/không gây lỗi thật trên Web
    const originalError = console.error;
    console.error = (...args: any[]) => {
        if (isIgnoredWebLog(...args)) {
            return;
        }
        originalError(...args);
    };
}

/**
 * Component gốc của ứng dụng di động Smart Elderly Care AI.
 * Khởi tạo hướng màn hình, dịch vụ push/thông báo cục bộ, kiểu chữ Web, đồng bộ ngôn ngữ người dùng
 * theo accessToken và gắn cây điều hướng cùng các modal cảnh báo toàn cục.
 */
export default function App() {
    const accessToken = useAuthStore((state: any) => state.accessToken);

    // Khóa hướng màn hình dọc mặc định trên thiết bị di động ngay khi ứng dụng khởi chạy.
    useEffect(() => {
        // Giữ giao diện dọc mặc định; trình xem camera tạm khóa ngang khi toàn màn hình.
        if (Platform.OS !== "web") {
            void ScreenOrientation.lockAsync(
                ScreenOrientation.OrientationLock.PORTRAIT_UP,
            ).catch(() => {});
        }
    }, []);

    // Khởi tạo dịch vụ thông báo đẩy FCM và dịch vụ theo dõi nền khi ứng dụng mở.
    useEffect(() => {
        // Khởi tạo FCM push notifications & Android Background Service khi app khởi động
        fcmService.initialize();
        // Khởi tạo kênh thông báo cục bộ trước khi kiểm tra URL máy chủ tùy chỉnh cho service nền.
        notificationService.init();
        getCustomServerUrl().then((url) => {
            if (url) {
                notificationService.startBackgroundMonitor(url);
            }
        }).catch(() => {});

        return () => {
            fcmService.cleanup();
        };
    }, []);

    // Nạp Google Fonts hỗ trợ đầy đủ dấu tiếng Việt khi ứng dụng chạy trên nền tảng web.
    useEffect(() => {
        if (Platform.OS !== "web" || typeof document === "undefined")
            return undefined;

        // Load Google Fonts (Inter, Be Vietnam Pro & Plus Jakarta Sans) for full Vietnamese diacritics support
        const fontLinkId = "smartcare-vietnamese-google-fonts";
        if (!document.getElementById(fontLinkId)) {
            const link = document.createElement("link");
            link.id = fontLinkId;
            link.rel = "stylesheet";
            link.href =
                "https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700;800;900&family=Inter:wght@400;500;600;700;800;900&family=Plus+Jakarta+Sans:wght@500;600;700;800;900&display=swap";
            document.head.appendChild(link);
        }

        // ID thẻ <style> dùng để chèn Google Fonts và quy tắc typography tiếng Việt trên bản Web
        const styleId = "smartcare-web-typography-fix";
        if (document.getElementById(styleId)) return undefined;

        const style = document.createElement("style");
        style.id = styleId;
        style.textContent = `
      body {
        font-family: 'Inter', 'Be Vietnam Pro', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: optimizeLegibility;
      }

      input, textarea, select, button {
        font-family: 'Inter', 'Be Vietnam Pro', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      }

      input:focus,
      input:focus-visible,
      textarea:focus,
      textarea:focus-visible {
        outline: none !important;
        box-shadow: none !important;
      }

      input[type="password"]::-ms-reveal,
      input[type="password"]::-ms-clear {
        display: none;
      }
    `;
        document.head.appendChild(style);

        return () => {
            style.remove();
        };
    }, []);

    // Đặt lại ngôn ngữ tiếng Việt khi chưa đăng nhập và đồng bộ FCM token sau khi có accessToken.
    useEffect(() => {
        if (!accessToken) {
            void i18n.changeLanguage("vi");
            return undefined;
        }

        // Tự động đồng bộ FCM push token và vai trò bác sĩ/gia đình lên máy chủ & service nền khi đăng nhập
        fcmService.syncTokenOnLogin().catch(() => {});
        useEscalationStore.getState().loadSettings().catch(() => {});
        getCustomServerUrl().then((url) => {
            if (url) {
                notificationService.startBackgroundMonitor(url);
            }
        }).catch(() => {});

        let isActive = true;
        api.get("/users/me")
            .then(({ data }) => {
                const language = data.preferred_language === "en" ? "en" : "vi";
                if (isActive) void i18n.changeLanguage(language);
            })
            .catch(() => {});

        return () => {
            isActive = false;
        };
    }, [accessToken]);

    // Bọc toàn ứng dụng trong GestureHandlerRootView để hỗ trợ thao tác vuốt/kéo của React Navigation và bottom sheet
    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
            <SafeAreaProvider>
                <StatusBar barStyle="light-content"  />
                <AppNavigator />
                <InAppAlertModal />
                <CriticalEscalationModal />
            </SafeAreaProvider>
        </GestureHandlerRootView>
    );
}

registerRootComponent(App);
