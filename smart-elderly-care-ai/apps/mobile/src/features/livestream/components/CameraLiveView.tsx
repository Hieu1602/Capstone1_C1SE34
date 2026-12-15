/**
 * TỔNG QUAN FILE: CameraLiveView.tsx
 * - Vai trò: Khung hiển thị luồng video trực tiếp (MJPEG stream) trên cả Web và Mobile, đồng thời xử lý các giao diện trạng thái: cần liên kết thiết bị, đang tải, tạm dừng, chế độ riêng tư và lỗi kết nối.
 * - Ai gọi / Nơi sử dụng: Được dùng trong màn hình xem camera trực tiếp, nhận đối tượng `connection` từ custom hook `useCameraConnection`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Theo dõi trạng thái `connection`:
 *     1. Nếu `connection.needsPairing`: hiện giao diện thông báo thiết bị chưa sẵn sàng, nút thử kết nối lại và ô nhập mã liên kết thủ công (dành cho quản trị viên).
 *     2. Nếu `connection.active`, có `liveUrl`, không tạm dừng (`!paused`), không bật riêng tư và URL chưa bị đánh dấu lỗi (`failed !== uri`):
 *        - Trên Web: render thẻ `<img>` trỏ tới luồng MJPEG.
 *        - Trên Mobile: render `<WebView>` nhúng thẻ `<img>` (đã escape ký tự HTML đặc biệt) và lắng nghe sự kiện lỗi từ trình duyệt nhúng.
 *     3. Các trường hợp còn lại: hiển thị thông báo trạng thái phù hợp kèm nút thoát chế độ riêng tư hoặc kết nối lại.
 *   + Khi luồng hình gặp lỗi (`handleMediaError`), đánh dấu URL lỗi và tự động làm mới kết nối sau 3 giây nếu camera đang active và không bật riêng tư.
 */
import React, { useState, useEffect, useRef } from "react";
import {
    ActivityIndicator,
    Platform,
    TouchableOpacity,
    View,
    StyleProp,
    ViewStyle,
} from "react-native";
import {
    LocalizedText as Text,
    LocalizedTextInput as TextInput,
} from "../../../i18n/LocalizedComponents";
import { WebView } from "react-native-webview";
import { Ionicons } from "@expo/vector-icons";
import { useCameraConnection } from "../hooks/useCameraConnection";
/**
 * Chọn giao diện liên kết, phát luồng MJPEG trực tiếp hoặc thông báo tạm dừng/riêng tư/lỗi.
 * @param props - Kết nối camera và cấu hình hiển thị.
 * @param props.connection - Trạng thái, URL media và thao tác do hook `useCameraConnection` cung cấp.
 * @param props.paused - Tạm tháo luồng video khỏi cây DOM/WebView khi `true` để tiết kiệm băng thông.
 * @param props.style - Style bổ sung cho khung chứa video.
 * @returns Cây giao diện React tương ứng trạng thái kết nối và nền tảng chạy.
 * @remarks Tác động: img/WebView tải media; nút liên kết và thử lại gọi hook, không xử lý audio.
 */
export function CameraLiveView({
    connection,
    paused = false,
    style,
}: {
    /** Kết nối, trạng thái và các action điều khiển do useCameraConnection trả về */
    connection: ReturnType<typeof useCameraConnection>;
    /** Tạm dừng/ngắt luồng hình ảnh khi true */
    paused?: boolean;
    /** Style bổ sung cho khung ngoài */
    style?: StyleProp<ViewStyle>;
}) {
    // Mã liên kết người dùng đang nhập; xóa sau khi liên kết thành công.
    const [code, setCode] = useState("");
    // Cờ bật/tắt ô nhập mã liên kết thủ công dành cho quản trị viên
    const [showPairInput, setShowPairInput] = useState(false);
    // URL media đã lỗi để ngừng thử tải lại cùng ticket trong mỗi render.
    const [failed, setFailed] = useState("");
    // URL phát trực tiếp hiện tại từ hook kết nối
    const uri = connection.liveUrl;
    const webViewRef = useRef<any>(null);
    // Giữ HTML ban đầu ổn định để đổi ticket không remount WebView gây chớp đen.
    const webViewBaseUri = useRef("");
    const canStream =
        !connection.needsPairing &&
        Boolean(connection.active && uri && !paused && connection.privacy !== true && failed !== uri);

    if (!canStream) {
        webViewBaseUri.current = "";
    } else if (!webViewBaseUri.current) {
        webViewBaseUri.current = uri;
    }

    // Cập nhật src ảnh trực tiếp trong WebView khi gia hạn ticket mà không tạo lại WebView.
    useEffect(() => {
        if (
            Platform.OS !== "web" &&
            canStream &&
            uri &&
            webViewBaseUri.current &&
            uri !== webViewBaseUri.current
        ) {
            webViewRef.current?.injectJavaScript(
                `(function(){var i=document.getElementById('cam');if(i){i.src=${JSON.stringify(uri)};}})();true;`,
            );
        }
    }, [canStream, uri]);

    // Xóa trạng thái URL video lỗi mỗi khi kết nối camera hoạt động lại hoặc đổi sang ticket mới.
    useEffect(() => {
        if (connection.active) {
            setFailed("");
        }
    }, [connection.active, uri]);

    /**
     * Đánh dấu URL luồng hiện tại bị lỗi để tránh vòng lặp load lỗi liên tục,
     * đồng thời lên lịch tự động làm mới kết nối sau 3 giây nếu không ở chế độ riêng tư.
     */
    const handleMediaError = () => {
        setFailed(uri);
        if (connection.active && connection.privacy !== true) {
            const timer = setTimeout(() => {
                setFailed("");
                connection.refresh?.();
            }, 3000);
            return () => clearTimeout(timer);
        }
    };
    /**
     * Tạo nút bấm màu cam dùng chung cho thao tác liên kết, thoát riêng tư hoặc kết nối lại.
     * @param label - Nhãn hiển thị trên nút.
     * @param action - Callback được gọi khi người dùng nhấn nút.
     * @returns Nút bấm React Native.
     */
    const button = (label: string, action: () => void) => (
        <TouchableOpacity
            accessibilityRole="button"
            onPress={action}
            style={{ padding: 10, backgroundColor: "#ff7a00", borderRadius: 8 }}
        >
            <Text style={{ color: "#fff" }}>{label}</Text>
        </TouchableOpacity>
    );
    return (
        <View style={[{ flex: 1, backgroundColor: "#000" }, style]}>
            {/* Rẽ nhánh 3 trạng thái hiển thị chính: (1) Cần liên kết -> (2) Đang phát MJPEG -> (3) Thông báo trạng thái / Lỗi */}
            {connection.needsPairing ? (
                // Nhánh 1: Camera chưa liên kết hoặc đang chờ đồng bộ -> hiện nút thử lại & form nhập mã liên kết
                <View
                    style={{
                        flex: 1,
                        justifyContent: "center",
                        alignItems: "center",
                        padding: 20,
                        gap: 10,
                        backgroundColor: "#000",
                    }}
                >
                    <Ionicons name="videocam-outline" size={40} color="#94A3B8" />
                    <Text style={{ color: "#F8FAFC", fontSize: 14, fontWeight: "700", textAlign: "center" }}>
                        Đang kết nối luồng camera...
                    </Text>
                    <Text style={{ color: "#94A3B8", fontSize: 12, textAlign: "center", lineHeight: 18 }}>
                        Thiết bị chưa phản hồi hoặc đang đồng bộ với hệ thống.
                    </Text>

                    {/* Nút gọi refresh() để yêu cầu đồng bộ lại kết nối camera */}
                    <TouchableOpacity
                        accessibilityRole="button"
                        onPress={() => connection.refresh?.()}
                        style={{
                            flexDirection: "row",
                            alignItems: "center",
                            backgroundColor: "#0284C7",
                            paddingHorizontal: 16,
                            paddingVertical: 10,
                            borderRadius: 8,
                            marginTop: 4,
                        }}
                    >
                        <Ionicons name="refresh" size={16} color="#FFF" style={{ marginRight: 6 }} />
                        <Text style={{ color: "#FFF", fontWeight: "700", fontSize: 13 }}>Thử kết nối lại</Text>
                    </TouchableOpacity>

                    {/* Nút đóng/mở ô nhập mã liên kết thủ công dành cho quản trị viên */}
                    <TouchableOpacity
                        onPress={() => setShowPairInput(!showPairInput)}
                        style={{ marginTop: 8 }}
                    >
                        <Text style={{ color: "#64748B", fontSize: 12, textDecorationLine: "underline" }}>
                            {showPairInput ? "Ẩn nhập mã liên kết" : "Liên kết qua mã hệ thống (Dành cho Quản trị)"}
                        </Text>
                    </TouchableOpacity>

                    {/* Ô nhập mã và nút xác nhận liên kết camera */}
                    {showPairInput && (
                        <View style={{ width: "100%", gap: 8, marginTop: 4 }}>
                            <TextInput
                                placeholder="Mã liên kết camera"
                                placeholderTextColor="#94a3b8"
                                value={code}
                                onChangeText={setCode}
                                secureTextEntry
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={{
                                    color: "#fff",
                                    borderWidth: 1,
                                    borderColor: "#64748b",
                                    padding: 8,
                                    borderRadius: 6,
                                }}
                            />
                            {button("Liên kết", () => {
                                void connection.pair(code).then((ok) => {
                                    if (ok) setCode("");
                                });
                            })}
                        </View>
                    )}
                </View>
            ) : connection.active &&
              uri &&
              !paused &&
              connection.privacy !== true &&
              failed !== uri ? (
                // Nhánh 2: Đủ điều kiện phát trực tiếp -> dùng <img> trên Web hoặc <WebView> trên Mobile
                Platform.OS === "web" ? (
                    <img
                        src={uri}
                        alt="Camera trực tiếp"
                        onError={handleMediaError}
                        style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "contain",
                        }}
                    />
                ) : (
                    // Giữ WebView ổn định và cập nhật img.src khi đổi ticket; escape ký tự đặc biệt tránh lỗi HTML.
                    <WebView
                        ref={webViewRef}
                        originWhitelist={["*"]}
                        scrollEnabled={false}
                        mixedContentMode="always"
                        source={{
                            html: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;background:black;height:100%;overflow:hidden}img{width:100%;height:100%;object-fit:contain}</style><img id="cam" src="${webViewBaseUri.current.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" onerror="window.ReactNativeWebView.postMessage('error')">`,
                        }}
                        onMessage={(event) => {
                            if (event.nativeEvent.data === "error")
                                handleMediaError();
                        }}
                        onError={handleMediaError}
                        onHttpError={handleMediaError}
                        style={{ flex: 1, backgroundColor: "#000" }}
                    />
                )
            ) : (
                // Nhánh 3: Camera đang tạm dừng, bật chế độ riêng tư, đang tải hoặc gặp lỗi đường truyền
                <View
                    style={{
                        flex: 1,
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 16,
                        gap: 8,
                    }}
                >
                    {/* Hiển thị thông điệp trạng thái theo thứ tự ưu tiên: Riêng tư -> Tạm dừng -> Lỗi -> Đang tải -> Chưa có hình */}
                    <Text style={{ color: "#fff", textAlign: "center" }}>
                        {connection.privacy === true
                            ? "Camera đang bật chế độ riêng tư"
                            : paused
                              ? "Đã tạm dừng"
                              : connection.error
                                ? connection.error
                                : connection.loading
                                  ? "Đang kết nối luồng camera…"
                                  : "Chưa nhận được hình từ camera"}
                    </Text>
                    {/* Hiện vòng quay tải khi đang kết nối và không bị tạm dừng/lỗi/riêng tư */}
                    {connection.loading &&
                        !paused &&
                        !connection.error &&
                        connection.privacy !== true && (
                            <ActivityIndicator color="#ff7a00" />
                        )}
                    {/* Nút thao tác nhanh: Thoát chế độ riêng tư hoặc Kết nối lại */}
                    {!paused && !connection.loading && connection.privacy === true
                        ? button("Thoát chế độ riêng tư", () => {
                              void connection.togglePrivacy();
                          })
                        : !paused &&
                          !connection.loading &&
                          button("Kết nối lại", () => {
                              setFailed("");
                              connection.refresh();
                          })}
                </View>
            )}
        </View>
    );
}
