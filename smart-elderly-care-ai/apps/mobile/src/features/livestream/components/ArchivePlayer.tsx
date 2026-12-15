/**
 * TỔNG QUAN FILE: ArchivePlayer.tsx
 * - Vai trò: Component phát lại video lưu trữ (Playback / Incident Clips) hỗ trợ đa nền tảng Web, Expo Go và Native Build.
 * - Ai gọi / Nơi sử dụng: Được dùng trong màn hình xem lại video lịch sử / sự cố té ngã (những màn hình cần phát MP4 hoặc HLS).
 *   (Lưu ý: Trên nền tảng Web, bundler tự động ưu tiên file `ArchivePlayer.web.tsx` thay cho file này).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Kiểm tra môi trường chạy (`Platform.OS`, `isExpoGo`) để chọn 1 trong 3 bộ phát:
 *     1. Web: thẻ `<video>` HTML5 trực tiếp.
 *     2. Expo Go (không có native module `react-native-video`): `WebView` nhúng HTML player (`WEBVIEW_PLAYER_HTML`) giao tiếp 2 chiều qua `injectJavaScript` và `postMessage`.
 *     3. Native Dev/Production Build: thư viện `react-native-video` được nạp động qua `require`.
 *   + Cho phép tua mượt (`startAt`, `seekVersion`), chuyển URL không giật lag và tiết lưu sự kiện `onProgress` mỗi 250ms.
 */
import React, { useEffect, useMemo, useRef } from "react";
import { Platform, View } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as ScreenOrientation from "expo-screen-orientation";
import { WebView } from "react-native-webview";

// Biến giữ module react-native-video (chỉ có ở bản build native, null nếu chạy Web hoặc Expo Go)
let Video: any = null;
// Kiểm tra ứng dụng đang chạy trong Expo Go (StoreClient) hay bản build độc lập
const isExpoGo =
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
    (Constants as any).appOwnership === "expo";

// Chỉ nạp động react-native-video khi chạy trên thiết bị thật với bản build native (không phải Web hay Expo Go)
if (Platform.OS !== "web" && !isExpoGo) {
    // Nạp động thư viện react-native-video khi chạy bản native, bỏ qua lỗi nếu module chưa cài đặt.
    try {
        Video = require("react-native-video").default;
    } catch {}
}

/**
 * Tài liệu HTML5 nhúng vào WebView làm trình phát video dự phòng cho Expo Go.
 * Tích hợp hàm `window.__syncPlayer` để nhận lệnh từ React Native và gửi ngược lại
 * các sự kiện `progress`, `ended`, `error` thông qua `ReactNativeWebView.postMessage`.
 */
const WEBVIEW_PLAYER_HTML = `<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { background: #000; display: flex; align-items: center; justify-content: center; height: 100vh; overflow: hidden; }
        video { width: 100%; height: 100%; object-fit: contain; }
    </style>
</head>
<body>
    <video id="v" playsinline webkit-playsinline muted controls preload="auto"></video>
    <script>
        var v = document.getElementById('v');
        var lastTimeSent = 0;
        var currentUri = '';
        var desiredPaused = false;
        var pendingSeek = null;
        var lastSeekVersion = -1;

        // Phát video an toàn, tự động tắt tiếng nếu trình duyệt chặn autoplay có âm thanh
        function safePlay() {
            if (desiredPaused) return;
            var p = v.play();
            if (p && p.catch) {
                p.catch(function() {
                    v.muted = true;
                    v.play().catch(function(){});
                });
            }
        }

        // Khởi tạo hàm đồng bộ trạng thái (URI, mốc tua, tạm dừng) được gọi từ React Native qua injectJavaScript
        window.__syncPlayer = function(state) {
            desiredPaused = !!state.paused;
            var uriChanged = state.uri && currentUri !== state.uri;
            if (uriChanged) {
                currentUri = state.uri;
                pendingSeek = state.startAt > 0 ? state.startAt : null;
                lastSeekVersion = state.seekVersion;
                v.src = state.uri;
                v.load();
            } else if (state.seekVersion !== lastSeekVersion || Math.abs((v.currentTime || 0) - state.startAt) > 0.5) {
                lastSeekVersion = state.seekVersion;
                if (v.readyState >= 1) {
                    try { v.currentTime = state.startAt; } catch(e) {}
                    pendingSeek = null;
                } else {
                    pendingSeek = state.startAt;
                }
            }
            if (desiredPaused) {
                v.pause();
            } else {
                safePlay();
            }
        };

        // Lắng nghe các sự kiện HTML5 video để tua khi sẵn sàng và báo tiến trình/lỗi về React Native
        v.addEventListener('loadedmetadata', function() {
            if (pendingSeek !== null && Math.abs((v.currentTime || 0) - pendingSeek) > 0.35) {
                try { v.currentTime = pendingSeek; } catch(e) {}
            }
            pendingSeek = null;
            safePlay();
        });
        v.addEventListener('seeked', function() {
            pendingSeek = null;
            safePlay();
        });
        v.addEventListener('canplay', function() {
            if (v.paused && !desiredPaused) safePlay();
        });
        v.addEventListener('timeupdate', function() {
            if (v.seeking) return;
            if (pendingSeek !== null && Math.abs((v.currentTime || 0) - pendingSeek) > 1.5) return;
            var now = Date.now();
            if (now - lastTimeSent >= 250) {
                lastTimeSent = now;
                if (window.ReactNativeWebView) {
                    window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'progress', currentTime: v.currentTime }));
                }
            }
        });
        v.addEventListener('ended', function() {
            if (window.ReactNativeWebView) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ended' }));
            }
        });
        v.addEventListener('error', function() {
            if (window.ReactNativeWebView) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'error' }));
            }
        });
        function notifyFs(isFs) {
            if (window.ReactNativeWebView) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'fullscreen', value: !!isFs }));
            }
        }
        document.addEventListener('fullscreenchange', function() { notifyFs(!!document.fullscreenElement); });
        document.addEventListener('webkitfullscreenchange', function() { notifyFs(!!document.webkitFullscreenElement); });
        v.addEventListener('webkitbeginfullscreen', function() { notifyFs(true); });
        v.addEventListener('webkitendfullscreen', function() { notifyFs(false); });
    </script>
</body>
</html>`;

/**
 * Props đầu vào của trình phát video lưu trữ `ArchivePlayer`.
 * Dùng chung cho cả bản native (`ArchivePlayer.tsx`) và bản web (`ArchivePlayer.web.tsx`).
 */
export interface ArchivePlayerProps {
    /** Đường dẫn URL của đoạn video hoặc playlist HLS (.m3u8) cần phát */
    uri: string;
    /** Mốc thời gian bắt đầu hoặc cần tua tới (tính bằng giây, mặc định 0) */
    startAt?: number;
    /** Callback được gọi khi video phát hết đến cuối */
    onEnd: () => void;
    /** Callback được gọi khi trình phát gặp lỗi tải hoặc giải mã video */
    onError: () => void;
    /** Callback cập nhật thời gian đang phát (tính bằng giây, tiết lưu mỗi ~250ms) */
    onProgress?: (seconds: number) => void;
    /** Trạng thái tạm dừng video (true = dừng, false = phát) */
    paused?: boolean;
    /** Cờ báo hiệu nguồn video là luồng HLS (.m3u8) */
    hls?: boolean;
    /** Bộ đếm phiên tua tăng lên để ép tua lại ngay cả khi `startAt` trùng giá trị cũ */
    seekVersion?: number;
    /** Hiển thị thanh điều khiển mặc định của trình phát (mặc định true). */
    controls?: boolean;
    /** Tắt tiếng phát lại (mặc định false). */
    muted?: boolean;
    /** Tốc độ phát lại (0.5, 1, 1.5, 2...). */
    playbackRate?: number;
    /** Callback mở giao diện xem lại toàn màn hình tùy chỉnh. */
    onFullscreen?: () => void;
    /** Lấp đầy khung cha (dùng cho chế độ toàn màn hình ngang). */
    fill?: boolean;
}

/**
 * Component phát lại video lưu trữ đa nền tảng, hỗ trợ luồng HLS, tua theo mốc thời gian
 * và tự động chọn trình phát phù hợp (HTML5 video / WebView / react-native-video).
 */
export default function ArchivePlayer({
    uri,
    startAt = 0,
    onEnd,
    onError,
    onProgress,
    paused = false,
    hls = false,
    seekVersion = 0,
    controls = true,
    muted = false,
    playbackRate = 1,
    fill = false,
}: ArchivePlayerProps) {
    // Ref trỏ tới instance react-native-video (nếu chạy native build)
    const player = useRef<any>(null);
    // Ref trỏ tới WebView (dùng khi chạy trên Expo Go)
    const webViewRef = useRef<any>(null);
    // Ref trỏ tới thẻ <video> HTML5 (nếu render trực tiếp nhánh web)
    const htmlVideoRef = useRef<HTMLVideoElement | null>(null);
    // Mốc thời gian (ms) lần cuối gửi sự kiện onProgress để giới hạn tần suất (throttle 250ms)
    const lastProgressTime = useRef(0);
    // Lưu giá trị mới nhất của startAt và paused để các callback sự kiện luôn đọc được đúng trạng thái
    const latestStartAt = useRef(startAt);
    const latestPaused = useRef(paused);
    // URI đã nạp metadata thành công nhằm tránh tua trước khi video tải xong metadata
    const loadedUri = useRef("");
    latestStartAt.current = startAt;
    latestPaused.current = paused;
    // Cờ theo dõi trạng thái toàn màn hình của react-native-video để xoay ngang và khôi phục dọc đúng lúc.
    const isNativeFullscreen = useRef(false);
    useEffect(() => {
        return () => {
            if (isNativeFullscreen.current) {
                isNativeFullscreen.current = false;
                void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
            }
        };
    }, []);
    // Ghi nhớ object `source` cho react-native-video, chỉ tạo lại khi uri hoặc cờ hls thay đổi
    const source = useMemo(() => ({ uri, ...(hls ? { type: "m3u8" } : {}) }), [uri, hls]);

    // Tiêm JavaScript đồng bộ URL, mốc tua và trạng thái tạm dừng vào trình phát trong WebView.
    const syncWebView = () => {
        if (!webViewRef.current) return;
        const payload = JSON.stringify({ uri, startAt, seekVersion, paused });
        webViewRef.current.injectJavaScript(`window.__syncPlayer && window.__syncPlayer(${payload}); true;`);
    };

    // Chuyển luồng mượt mà khi URL video thay đổi (không reload WebView/component)
    useEffect(() => {
        if (Platform.OS === "web" && htmlVideoRef.current) {
            const v = htmlVideoRef.current;
            if (v.src !== uri) {
                loadedUri.current = "";
                v.src = uri;
                v.load();
                if (!paused) {
                    v.play().catch(() => {
                        v.muted = true;
                        v.play().catch(() => {});
                    });
                }
            }
        } else if (webViewRef.current) {
            syncWebView();
        }
    }, [uri]);

    // Xử lý tua mượt (seek) mà không re-mount player
    useEffect(() => {
        if (Platform.OS === "web" && htmlVideoRef.current) {
            const v = htmlVideoRef.current;
            if (v.readyState >= 1 && loadedUri.current === uri && Math.abs(v.currentTime - startAt) > 0.35) {
                // Gán mốc thời gian tua video trên web, bỏ qua lỗi nếu trình duyệt chưa sẵn sàng seek.
                try { v.currentTime = startAt; } catch {}
            }
            if (!paused) {
                v.play().catch(() => {
                    v.muted = true;
                    v.play().catch(() => {});
                });
            }
        } else if (webViewRef.current) {
            syncWebView();
        } else if (player.current && loadedUri.current === uri) {
            player.current?.seek?.(startAt);
        }
    }, [startAt, seekVersion]);

    // Bật/tắt tạm dừng
    useEffect(() => {
        if (Platform.OS === "web" && htmlVideoRef.current) {
            const v = htmlVideoRef.current;
            if (paused) {
                v.pause();
            } else {
                v.play().catch(() => {
                    v.muted = true;
                    v.play().catch(() => {});
                });
            }
        } else if (webViewRef.current) {
            syncWebView();
        }
    }, [paused]);

    // Nhánh 1: Nền tảng Web -> render trực tiếp thẻ <video> HTML5 trong khung tỷ lệ 16:9
    if (Platform.OS === "web") {
        return (
            // Khung video tỷ lệ 16:9 bo góc nền đen
            <View style={{ width: "100%", aspectRatio: 16 / 9, backgroundColor: "black", borderRadius: 12, overflow: "hidden" }}>
                <video
                    ref={(el: any) => {
                        htmlVideoRef.current = el;
                    }}
                    src={uri}
                    controls
                    playsInline
                    preload="auto"
                    autoPlay={!paused}
                    style={{ width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#000" } as any}
                    onLoadedMetadata={(e: any) => {
                        loadedUri.current = uri;
                        const target = latestStartAt.current;
                        if (target > 0 && Math.abs(e.target.currentTime - target) > 0.35) {
                            // Tua video HTML về đúng mốc startAt khi vừa nạp metadata, tự fallback muted nếu bị chặn autoplay.
                            try { e.target.currentTime = target; } catch {}
                        }
                        if (!latestPaused.current) {
                            e.target.play().catch(() => {
                                e.target.muted = true;
                                e.target.play().catch(() => {});
                            });
                        }
                    }}
                    onSeeked={(e: any) => {
                        if (!latestPaused.current) {
                            e.target.play().catch(() => {
                                e.target.muted = true;
                                e.target.play().catch(() => {});
                            });
                        }
                    }}
                    onCanPlay={(e: any) => {
                        if (!latestPaused.current && e.target.paused) {
                            e.target.play().catch(() => {
                                e.target.muted = true;
                                e.target.play().catch(() => {});
                            });
                        }
                    }}
                    onTimeUpdate={(e: any) => {
                        const now = Date.now();
                        if (now - lastProgressTime.current >= 250) {
                            lastProgressTime.current = now;
                            onProgress?.(e.target.currentTime);
                        }
                    }}
                    onEnded={onEnd}
                    onError={onError}
                />
            </View>
        );
    }

    // Nhánh 2: Chạy trên Expo Go (không có native Video) -> dùng WebView phát HTML5 video
    if (!Video) {
        return (
            // Khung bọc WebView tỷ lệ 16:9
            <View style={{ width: "100%", aspectRatio: 16 / 9, backgroundColor: "black", borderRadius: 12, overflow: "hidden" }}>
                <WebView
                    ref={webViewRef}
                    originWhitelist={['*']}
                    source={{ html: WEBVIEW_PLAYER_HTML }}
                    onLoadEnd={syncWebView}
                    onMessage={(event) => {
                        // Parse thông điệp JSON tiến trình, kết thúc hoặc lỗi từ WebView, bỏ qua gói tin sai định dạng.
                        try {
                            const data = JSON.parse(event.nativeEvent.data);
                            if (data.type === 'progress') onProgress?.(data.currentTime);
                            else if (data.type === 'ended') onEnd();
                            else if (data.type === 'error') onError();
                            else if (data.type === 'fullscreen') {
                                isNativeFullscreen.current = !!data.value;
                                void ScreenOrientation.lockAsync(
                                    data.value
                                        ? ScreenOrientation.OrientationLock.LANDSCAPE
                                        : ScreenOrientation.OrientationLock.PORTRAIT_UP,
                                ).catch(() => {});
                            }
                        } catch {}
                    }}
                    style={{ width: "100%", height: "100%", backgroundColor: "#000" }}
                    allowsInlineMediaPlayback
                    mediaPlaybackRequiresUserAction={false}
                    scrollEnabled={false}
                />
            </View>
        );
    }

    // Nhánh 3: Bản build native (APK/IPA/Dev Client) -> dùng trực tiếp react-native-video cho hiệu năng tối ưu
    return (
        <Video
            ref={player}
            source={source}
            controls={controls}
            paused={paused}
            muted={muted}
            rate={playbackRate}
            resizeMode="contain"
            fullscreenAutorotate
            fullscreenOrientation="landscape"
            automaticallyWaitsToMinimizeStalling
            bufferConfig={{ minBufferMs: 1500, maxBufferMs: 15000, bufferForPlaybackMs: 250, bufferForPlaybackAfterRebufferMs: 500 }}
            onEnd={onEnd}
            onError={onError}
            onLoadStart={() => {
                lastProgressTime.current = 0;
                loadedUri.current = "";
            }}
            onLoad={() => {
                loadedUri.current = uri;
                if (latestStartAt.current > 0) {
                    player.current?.seek?.(latestStartAt.current);
                }
            }}
            onFullscreenPlayerWillPresent={() => {
                isNativeFullscreen.current = true;
                void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
            }}
            onFullscreenPlayerWillDismiss={() => {
                if (isNativeFullscreen.current) {
                    isNativeFullscreen.current = false;
                    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
                }
            }}
            onProgress={({ currentTime }: any) => {
                const now = Date.now();
                if (now - lastProgressTime.current >= 250) {
                    lastProgressTime.current = now;
                    onProgress?.(currentTime);
                }
            }}
            style={fill ? { width: "100%", height: "100%", backgroundColor: "black" } : { width: "100%", aspectRatio: 16 / 9, backgroundColor: "black" }}
        />
    );
}
