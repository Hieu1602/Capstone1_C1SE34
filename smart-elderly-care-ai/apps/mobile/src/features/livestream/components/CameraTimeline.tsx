/**
 * ============================================================================
 * TỔNG QUAN FILE: CameraTimeline.tsx (apps/mobile/src/features/livestream/components/)
 * ============================================================================
 * - Vai trò: Giao diện xem lại (Playback) lịch sử ghi hình của camera theo trục
 *   thời gian 24 giờ trong ngày, gồm trình phát HLS (`ArchivePlayer`), bộ chọn ngày,
 *   thước thời gian kéo/phóng to thu nhỏ, thanh vùng phủ bản ghi, nút tua ±10s và
 *   nút lưu đoạn video đang chọn vào mục Tải xuống.
 * - Ai gọi / Nơi sử dụng:
 *   + Được `CameraDetailScreen.tsx` render bên trong tab `"Xem lại"` của modal Bản ghi.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1) Khi thay đổi `cameraId` hoặc ngày (`day`), `loadCoverage()` gọi `cameraApi.coverage()`
 *      lấy các khoảng có video và tự động tua đến trước cuối đoạn mới nhất 30 giây.
 *   2) Hàm `seek(value, refresh)` kiểm tra xem thời điểm cần xem đã nằm trong phiên HLS
 *      hiện tại còn hạn hay chưa; nếu chưa thì gọi `cameraApi.hls()` lấy phiên 30 phút
 *      mới, xác định offset bằng `playbackPosition()` và đồng bộ `ArchivePlayer`.
 *   3) Khi người dùng cuộn thanh timeline, debounce tính toán thời điểm đích rồi gọi `seek`;
 *      khi `ArchivePlayer` báo tiến trình `onProgress`, cập nhật `playhead` và cuộn thanh
 *      theo (kèm cơ chế guard 2.5s sau khi tua để tránh thanh bị giật lùi bởi frame cũ).
 *   4) Một `useEffect` đặt hẹn giờ tự làm mới URL HLS trước khi hết hạn 60 giây.
 * ============================================================================
 */
import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
    Modal,
    NativeScrollEvent,
    NativeSyntheticEvent,
    PanResponder,
    Platform,
    ScrollView,
    StyleSheet,
    TouchableOpacity,
    View,
    useWindowDimensions,
} from "react-native";
import { LocalizedAlert, LocalizedText as Text } from "../../../i18n/LocalizedComponents";
import {
    ArchiveCoverage,
    HlsRecording,
    HlsSession,
    cameraApi,
} from "../../../services/camera";
import { useTheme } from "../../../store/useThemeStore";
import {
    DAY_SECONDS,
    localDayWindow,
    secondsFromLocalMidnight,
    timeAtSeconds,
} from "../services/archiveTimeline";
import {
    playbackPosition,
    recordingAtProgress,
} from "../services/archivePlayback";
import { useCameraFullscreen } from "../hooks/useCameraFullscreen";
import { cameraViewport } from "../services/cameraViewport";
import ArchivePlayer from "./ArchivePlayer";

const SPEED_OPTIONS = [1, 1.5, 2, 0.5];

/** Bề rộng (px) đại diện cho 1 giờ trên thanh thời gian theo 7 mức thu phóng (`0.5×` -> `4×`). */
const HOUR_WIDTHS = [50, 75, 100, 150, 225, 300, 400];
/** Khoảng chia vạch (tính bằng phút) tương ứng với từng mức thu phóng trong `HOUR_WIDTHS`. */
const TICK_MINUTES_BY_ZOOM = [60, 60, 60, 30, 15, 10, 5];

interface CachedPlaybackState {
    coverage: ArchiveCoverage[];
    session?: HlsSession;
    selected?: HlsRecording;
    uri: string;
    startAt: number;
    playhead: Date;
    cachedAt: number;
}

const playbackCache = new Map<string, CachedPlaybackState>();
const playbackPrefetchInFlight = new Map<string, Promise<void>>();

const playbackCacheKey = (cameraId: string | undefined, dayStart: string) =>
    `${cameraId || "__default__"}:${dayStart}`;

const hasValidCachedPlayback = (cached?: CachedPlaybackState) =>
    Boolean(
        cached &&
            cached.coverage.length > 0 &&
            cached.uri &&
            cached.session &&
            cached.session.expires_at * 1000 > Date.now() + 60_000,
    );

/**
 * Nạp trước coverage + phiên HLS hôm nay vào cache khi đang ở màn hình chi tiết camera,
 * giúp mở tab Xem lại hiển thị ngay mà không phải chờ tải từ thẻ nhớ SD.
 */
export function prefetchCameraPlayback(cameraId?: string) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const range = localDayWindow(today);
    const key = playbackCacheKey(cameraId, range.start);
    if (
        hasValidCachedPlayback(playbackCache.get(key)) ||
        playbackPrefetchInFlight.has(key) ||
        !cameraApi.coverage ||
        !cameraApi.hls
    ) {
        return;
    }
    const task = cameraApi
        .coverage(range.start, range.end, cameraId)
        .then(async ({ data }) => {
            const latest = data.items[data.items.length - 1];
            if (!latest) return;
    const latestEndMs = new Date(latest.end).getTime();
    const backMs = Date.now() - latestEndMs < 90_000 ? 90_000 : 30_000;
    const target = new Date(
        Math.max(
            new Date(latest.start).getTime(),
            latestEndMs - backMs,
        ),
    );
    const start = new Date(
        Math.max(new Date(range.start).getTime(), target.getTime()),
    );
    const end = new Date(
        Math.min(
            new Date(range.end).getTime(),
            start.getTime() + 10 * 60_000,
        ),
    );
    try {
        const loaded = await cameraApi.hls(
            start.toISOString(),
            end.toISOString(),
            cameraId,
        );
        let pos = playbackPosition(loaded.items, target);
        if (!pos && loaded.items.length > 0) {
            pos = { item: loaded.items[0], seconds: 0 };
        }
        if (!pos) return;
        const actual = recordingAtProgress(loaded.items, pos.seconds)!.time;
        playbackCache.set(key, {
            coverage: data.items,
            session: loaded,
            selected: pos.item,
            uri: loaded.url,
            startAt: pos.seconds,
            playhead: actual,
            cachedAt: Date.now(),
        });
    } catch {
        // Bỏ qua lỗi prefetch nền để không ảnh hưởng luồng chính
    }
        })
        .catch(() => {})
        .finally(() => {
            playbackPrefetchInFlight.delete(key);
        });
    playbackPrefetchInFlight.set(key, task);
}

/**
 * So sánh hai đối tượng `Date` xem có rơi vào cùng một ngày/tháng/năm theo giờ địa phương không.
 * @param a - Mốc thời gian thứ nhất.
 * @param b - Mốc thời gian thứ hai.
 * @returns `true` nếu cùng ngày địa phương.
 */
const sameLocalDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

/**
 * Định dạng đối tượng `Date` thành chuỗi `HH:MM:SS` theo chuẩn 24 giờ.
 * @param value - Thời điểm cần hiển thị.
 * @returns Chuỗi giờ phút giây dạng 2 chữ số.
 */
const formatTime = (value: Date) =>
    value.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    });

/**
 * Component dòng thời gian camera giúp xem lại bản ghi lưu trữ, chọn ngày, tua HLS và tải đoạn video.
 * @param props - Đối tượng props.
 * @param props.cameraId - ID của camera cần tải dữ liệu lịch sử phát lại (tùy chọn).
 * @returns Giao diện gồm khung phát `ArchivePlayer`, bộ chọn ngày, thước timeline 24h và nút điều khiển.
 */
export default function CameraTimeline({ cameraId }: { cameraId?: string }) {
    // Lấy màu theme hiện tại và khởi tạo mốc ngày/giờ ban đầu là thời điểm hiện tại.
    const { colors } = useTheme();
    const initial = new Date();
    const initialDay = new Date(
        initial.getFullYear(),
        initial.getMonth(),
        initial.getDate(),
    );
    const initialRange = localDayWindow(initialDay);
    const initialCached = playbackCache.get(
        playbackCacheKey(cameraId, initialRange.start),
    );
    const initialValid = hasValidCachedPlayback(initialCached);
    // Ngày đang được chọn để xem lại (mốc 00:00:00 địa phương).
    const [day, setDay] = useState(() => initialDay);
    // Mốc thời gian hiện tại của kim chỉ trên trục timeline.
    const [playhead, setPlayhead] = useState(
        initialValid ? initialCached!.playhead : initial,
    );
    // Danh sách các khoảng thời gian có bản ghi trong ngày (dùng vẽ dải màu xanh trên thước).
    const [coverage, setCoverage] = useState<ArchiveCoverage[]>(
        initialValid ? initialCached!.coverage : [],
    );
    // Bản ghi cụ thể đang nằm dưới vị trí kim chỉ (dùng cho nút tải clip).
    const [selected, setSelected] = useState<HlsRecording | undefined>(
        initialValid ? initialCached!.selected : undefined,
    );
    // URL luồng phát HLS/video hiện tại truyền cho ArchivePlayer.
    const [uri, setUri] = useState(initialValid ? initialCached!.uri : "");
    // Vị trí bắt đầu phát (tính bằng giây) bên trong phiên HLS hiện tại.
    const [startAt, setStartAt] = useState(
        initialValid ? initialCached!.startAt : 0,
    );
    // Phiên phát HLS gồm danh sách clip, URL và thời điểm hết hạn token.
    const [session, setSession] = useState<HlsSession | undefined>(
        initialValid ? initialCached!.session : undefined,
    );
    // Số phiên bản tua để báo ArchivePlayer nhảy tới startAt mới mỗi lần seek.
    const [seekVersion, setSeekVersion] = useState(0);
    // Cờ báo người dùng đang kéo thước timeline bằng tay (tạm dừng video trong lúc kéo).
    const [dragging, setDragging] = useState(false);
    // Chiều rộng thực tế của khung nhìn timeline (dùng căn giữa kim playhead).
    const [viewport, setViewport] = useState(0);
    // Chỉ số mức thu phóng hiện tại trong HOUR_WIDTHS (mặc định index 2 -> 100px/giờ = 1×).
    const [zoomIndex, setZoomIndex] = useState(2);
    // Cờ đang tải vùng phủ bản ghi hoặc phiên phát HLS.
    const [busy, setBusy] = useState(!initialValid);
    // Cờ người dùng chủ động bấm tạm dừng trình phát.
    const [userPaused, setUserPaused] = useState(false);
    // Cờ đang gửi yêu cầu lưu/tải xuống đoạn video đang chọn.
    const [downloading, setDownloading] = useState(false);
    // Thông báo lỗi khi không có bản ghi hoặc không tải được video.
    const [error, setError] = useState("");
    const { width: winWidth, height: winHeight } = useWindowDimensions();
    const [modalSize, setModalSize] = useState({ width: winWidth, height: winHeight });
    const fullscreen = useCameraFullscreen(true);
    const [landscapeMuted, setLandscapeMuted] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [landscapeViewport, setLandscapeViewport] = useState(0);
    const [capturingSnap, setCapturingSnap] = useState(false);
    const dragStartOffsetRef = useRef(0);
    const dragCtxRef = useRef({
        day,
        dayWidth: 2400,
        needsRotate: false,
        playhead,
        seek: (_v: Date): Promise<unknown> => Promise.resolve(),
    });
    const landscapePan = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: (_, g) =>
                Math.abs(g.dx) > 2 || Math.abs(g.dy) > 2,
            onPanResponderGrant: () => {
                clearTimeout(scrollSeekTimer.current);
                setDragging(true);
                const ctx = dragCtxRef.current;
                dragStartOffsetRef.current =
                    (secondsFromLocalMidnight(ctx.playhead) / DAY_SECONDS) *
                    ctx.dayWidth;
            },
            onPanResponderMove: (_, gesture) => {
                const ctx = dragCtxRef.current;
                const delta = ctx.needsRotate ? gesture.dy : gesture.dx;
                const nextOffset = Math.max(
                    0,
                    Math.min(ctx.dayWidth - 0.01, dragStartOffsetRef.current - delta),
                );
                const seconds = (nextOffset / ctx.dayWidth) * DAY_SECONDS;
                programmaticScrollAtRef.current = Date.now();
                landscapeTimeline.current?.scrollTo({ x: nextOffset, animated: false });
                timeline.current?.scrollTo({ x: nextOffset, animated: false });
                const now = Date.now();
                if (now - dragUiAtRef.current >= 50) {
                    dragUiAtRef.current = now;
                    setPlayhead(timeAtSeconds(ctx.day, seconds));
                }
            },
            onPanResponderRelease: (_, gesture) => {
                const ctx = dragCtxRef.current;
                const delta = ctx.needsRotate ? gesture.dy : gesture.dx;
                const nextOffset = Math.max(
                    0,
                    Math.min(ctx.dayWidth - 0.01, dragStartOffsetRef.current - delta),
                );
                const target = timeAtSeconds(
                    ctx.day,
                    (nextOffset / ctx.dayWidth) * DAY_SECONDS,
                );
                setDragging(false);
                setPlayhead(target);
                void ctx.seek(target);
            },
            onPanResponderTerminate: (_, gesture) => {
                const ctx = dragCtxRef.current;
                const delta = ctx.needsRotate ? gesture.dy : gesture.dx;
                const nextOffset = Math.max(
                    0,
                    Math.min(ctx.dayWidth - 0.01, dragStartOffsetRef.current - delta),
                );
                const target = timeAtSeconds(
                    ctx.day,
                    (nextOffset / ctx.dayWidth) * DAY_SECONDS,
                );
                setDragging(false);
                setPlayhead(target);
                void ctx.seek(target);
            },
        }),
    ).current;
    // Ref trỏ tới ScrollView ngang của thước thời gian để cuộn lập trình.
    const timeline = useRef<React.ElementRef<typeof ScrollView>>(null);
    const landscapeTimeline = useRef<React.ElementRef<typeof ScrollView>>(null);
    // Bộ đếm chống race condition cho request tải coverage và request tua/nạp HLS.
    const coverageRequest = useRef(0);
    const playbackRequest = useRef(0);
    // Timer debounce thao tác cuộn thước trước khi gọi API seek.
    const scrollSeekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined,
    );
    // Ref giữ giá trị playhead và selected mới nhất cho các callback bất đồng bộ / timer.
    const playheadRef = useRef(playhead);
    playheadRef.current = playhead;
    const selectedRef = useRef(selected);
    selectedRef.current = selected;
    // Các ref chống giật kim playhead ngay sau khi tua do player có thể phát ra vài mốc giây cũ.
    const seekGuardUntilRef = useRef(0);
    const seekTargetSecRef = useRef(0);
    const lastReportedSecRef = useRef<number | null>(null);
    const preSeekSecRef = useRef<number | null>(null);
    // Mốc thời gian lần cuộn lập trình gần nhất để bỏ qua sự kiện onScroll do code tự cuộn.
    const programmaticScrollAtRef = useRef(0);
    // Mốc cập nhật UI đồng hồ gần nhất khi kéo thước (throttle 80ms để mượt hơn).
    const dragUiAtRef = useRef(0);
    // Tính toán kích thước thước kẻ và khoảng thời gian đầu/cuối của ngày đang chọn.
    const hourWidth = HOUR_WIDTHS[zoomIndex];
    const dayWidth = 24 * hourWidth;
    const tickMinutes = TICK_MINUTES_BY_ZOOM[zoomIndex];
    const dayRange = localDayWindow(day);

    // Cuộn thanh dòng thời gian camera đến vị trí tương ứng với mốc thời gian.
    function scrollTo(value: Date, animated = false) {
        programmaticScrollAtRef.current = Date.now();
        const x = (secondsFromLocalMidnight(value) / DAY_SECONDS) * dayWidth;
        timeline.current?.scrollTo({ x, animated });
        landscapeTimeline.current?.scrollTo({ x, animated });
    }

    // Tải dữ liệu vùng phủ bản ghi camera trong khoảng thời gian của ngày đang chọn.
    async function loadCoverage(force = false) {
        const current = ++coverageRequest.current;
        const playbackVersion = playbackRequest.current;
        const key = playbackCacheKey(cameraId, dayRange.start);
        const cached = !force ? playbackCache.get(key) : undefined;
        const canReuse = hasValidCachedPlayback(cached);
        if (canReuse && cached) {
            setCoverage(cached.coverage);
            setSession(cached.session);
            setSelected(cached.selected);
            setUri(cached.uri);
            setStartAt(cached.startAt);
            setPlayhead(cached.playhead);
            setBusy(false);
            setError("");
            scrollTo(cached.playhead);
            // Làm mới danh sách vùng phủ ở nền để cập nhật thêm các đoạn mới quay mà không ngắt phát lại.
            cameraApi
                .coverage(dayRange.start, dayRange.end, cameraId)
                .then(({ data }) => {
                    if (current === coverageRequest.current && data.items.length > 0) {
                        setCoverage(data.items);
                        const prev = playbackCache.get(key);
                        if (prev) {
                            playbackCache.set(key, {
                                ...prev,
                                coverage: data.items,
                                cachedAt: Date.now(),
                            });
                        }
                    }
                })
                .catch(() => {});
            return;
        }
        setCoverage([]);
        setBusy(true);
        setError("");
        // Gọi API lấy danh sách vùng phủ bản ghi theo ngày, tránh race condition và xử lý lỗi tải.
        try {
            const { data } = await cameraApi.coverage(
                dayRange.start,
                dayRange.end,
                cameraId,
            );
            if (current === coverageRequest.current) {
                setCoverage(data.items);
                const latest = data.items[data.items.length - 1];
                // Nếu ngày này có bản ghi và người dùng chưa tua thủ công sang chỗ khác, tự phát 30s cuối của đoạn mới nhất.
                if (latest && playbackRequest.current === playbackVersion) {
                    const target = new Date(
                        Math.max(
                            new Date(latest.start).getTime(),
                            new Date(latest.end).getTime() - 30_000,
                        ),
                    );
                    scrollTo(target);
                    await seek(target, false, data.items);
                }
                // Hiển thị thông báo chưa có bản ghi khi API trả về danh sách vùng phủ rỗng trong ngày.
                if (!latest) setError("Chưa có bản ghi trong ngày này.");
            }
        } catch {
            // Chỉ cập nhật lỗi và tắt loading cho request tải vùng phủ mới nhất, bỏ qua kết quả cũ.
            if (current === coverageRequest.current)
                setError("Không tải được dữ liệu ghi hình. Vui lòng thử lại.");
        } finally {
            if (current === coverageRequest.current) setBusy(false);
        }
    }

    // Tua trình phát video lưu trữ đến mốc thời gian chỉ định trên dòng thời gian.
    async function seek(
        value: Date,
        refresh = false,
        coverageOverride?: ArchiveCoverage[],
    ) {
        const current = ++playbackRequest.current;
        setError("");
        setPlayhead(value);
        let loaded = session;
        const first = loaded?.items[0];
        const last = loaded?.items[loaded.items.length - 1];
        // Kiểm tra mốc value có còn nằm trong phiên HLS đang tải (và URL còn hạn tối thiểu 60s) để tránh gọi API thừa.
        const isCurrentChunk = (
            !refresh &&
            loaded &&
            loaded.expires_at * 1000 > Date.now() + 60_000 &&
            first &&
            last &&
            value.getTime() >= new Date(first.started_at).getTime() &&
            value.getTime() < new Date(last.started_at).getTime() + last.duration * 1000
        );

        // Nạp phiên phát HLS mới nếu ngoài vùng đệm hiện tại, tính vị trí tua và đồng bộ thanh thời gian.
        try {
            if (!isCurrentChunk || !loaded) {
                // Yêu cầu nạp phiên HLS mới kéo dài tối đa 10 phút tính từ mốc thời gian cần xem để tải nhanh hơn.
                setBusy(true);
                const start = new Date(
                    Math.max(
                        new Date(dayRange.start).getTime(),
                        value.getTime(),
                    ),
                );
                const end = new Date(
                    Math.min(
                        new Date(dayRange.end).getTime(),
                        start.getTime() + 10 * 60_000,
                    ),
                );
                loaded = await cameraApi.hls(
                    start.toISOString(),
                    end.toISOString(),
                    cameraId,
                );
            }
            // Quy đổi mốc Date cần xem thành số giây offset tương ứng trong danh sách đoạn video của session.
            let position = playbackPosition(loaded.items, value);
            // Nếu mốc chọn rơi vào khoảng trống giữa các đoạn, lấy ngay đầu đoạn đầu tiên trả về.
            if (!position && loaded.items.length > 0) {
                position = { item: loaded.items[0], seconds: 0 };
            }
            // Ném lỗi thiếu đoạn phát khi không tìm thấy vị trí video hợp lệ trong phiên HLS vừa tải.
            if (!position) throw new Error("missing");
            if (current === playbackRequest.current) {
                // Kích hoạt lớp bảo vệ 2.5s tránh onProgress cũ làm thanh thời gian nhảy giật lùi sau khi tua.
                preSeekSecRef.current = lastReportedSecRef.current;
                seekTargetSecRef.current = position.seconds;
                seekGuardUntilRef.current = Date.now() + 2500;
                setSession(loaded);
                setSelected(position.item);
                setStartAt(position.seconds);
                setSeekVersion(current);
                setUri(loaded.url);
                // Đồng bộ lại vị trí playhead và thanh cuộn theo thời gian thực tế của đoạn phát khớp được.
                const actual = recordingAtProgress(
                    loaded.items,
                    position.seconds,
                )!.time;
                setPlayhead(actual);
                scrollTo(actual);
                playbackCache.set(playbackCacheKey(cameraId, dayRange.start), {
                    coverage: coverageOverride ?? coverage,
                    session: loaded,
                    selected: position.item,
                    uri: loaded.url,
                    startAt: position.seconds,
                    playhead: actual,
                    cachedAt: Date.now(),
                });
                return true;
            }
            return true;
        } catch {
            // Chỉ xóa lựa chọn và báo lỗi tải video cho yêu cầu tua mới nhất để tránh ghi đè UI.
            if (current === playbackRequest.current) {
                setSelected(undefined);
                setUri("");
                setError(
                    "Không tải được video tại thời điểm này. Hãy chọn thời gian khác hoặc thử lại.",
                );
            }
            return false;
        } finally {
            if (current === playbackRequest.current) setBusy(false);
        }
    }

    // Tính toán mốc thời gian đích và tua video khi người dùng cuộn dòng thời gian.
    function seekFromScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
        const seconds = Math.max(
            0,
            Math.min(
                DAY_SECONDS - 0.001,
                (event.nativeEvent.contentOffset.x / dayWidth) * DAY_SECONDS,
            ),
        );
        clearTimeout(scrollSeekTimer.current);
        setDragging(false);
        void seek(timeAtSeconds(day, seconds));
    }

    // Chuyển đổi ngày đang xem trên dòng thời gian camera và đặt lại vị trí phát.
    function changeDay(amount: number) {
        const next = new Date(day);
        next.setDate(next.getDate() + amount);
        const now = new Date();
        // Nếu chuyển về ngày hôm nay thì đặt mốc tạm tại giờ hiện tại; ngày cũ hơn đặt ở 12:00 trưa.
        const target = sameLocalDay(next, now)
            ? now
            : timeAtSeconds(next, 12 * 3600);
        setDay(next);
        setPlayhead(target);
        setSelected(undefined);
        setUri("");
        setSession(undefined);
        playbackRequest.current++;
        clearTimeout(scrollSeekTimer.current);
        setDragging(false);
    }

    // Gửi yêu cầu lưu hoặc tải về đoạn video camera đang được chọn.
    async function downloadSelected() {
        if (!selected || downloading) return;
        setDownloading(true);
        const request = playbackRequest.current;
        // Gọi API lưu đoạn video đang chọn theo UUID hoặc tên tệp và báo lỗi nếu lưu thất bại.
        try {
            // Phân biệt ID dạng UUID (recording_id trên DB) với tên file thô để gửi đúng payload lưu clip.
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selected.id);
            const saveRes = await cameraApi.saveClip?.(
                isUuid
                    ? { recording_id: selected.id, started_at: selected.started_at, duration: selected.duration }
                    : { file_name: selected.id, started_at: selected.started_at, duration: selected.duration },
                cameraId,
            );
            const url = saveRes?.data?.url ?? (await cameraApi.playback?.(selected.id, cameraId, true))?.data?.url;
            if (url && request === playbackRequest.current) {
                LocalizedAlert?.alert?.("Đã lưu", "Đã lưu đoạn video vào mục Download.");
            }
        } catch {
            // Chỉ báo lỗi lưu video và tắt cờ tải xuống nếu yêu cầu vẫn là lượt thao tác mới nhất.
            if (request === playbackRequest.current)
                setError("Không lưu được video. Vui lòng thử lại.");
        } finally {
            if (request === playbackRequest.current) setDownloading(false);
        }
    }

    // Tải dữ liệu bản ghi khi đổi camera hoặc ngày, đồng thời hủy các timer và request cũ khi unmount.
    useEffect(() => {
        void loadCoverage();
        return () => {
            coverageRequest.current++;
            playbackRequest.current++;
            clearTimeout(scrollSeekTimer.current);
        };
    }, [cameraId, day.getTime()]);

    // Cuộn thanh dòng thời gian về đúng vị trí playhead khi kích thước khung, ngày hoặc mức thu phóng thay đổi.
    useEffect(() => {
        if (viewport || landscapeViewport) requestAnimationFrame(() => scrollTo(playhead));
    }, [viewport, landscapeViewport, day.getTime(), zoomIndex]);

    // Đặt timer tự động làm mới phiên phát HLS trước khi URL hết hạn 60 giây để tránh gián đoạn xem.
    useEffect(() => {
        if (!session) return;
        const timer = setTimeout(
            () => {
                void seek(playheadRef.current, true);
            },
            Math.max(0, session.expires_at * 1000 - Date.now() - 60_000),
        );
        return () => clearTimeout(timer);
    }, [session]);

    // Tính mốc 00:00:00 (ms) của ngày đang chọn và nhãn ngày tiếng Việt để hiển thị trên thanh chọn ngày.
    const midnight = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
    ).getTime();
    const dayLabel = day.toLocaleDateString("vi-VN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
    });
    const shortDateLabel = `${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    const vp = cameraViewport(
        modalSize.width || winWidth,
        modalSize.height || winHeight,
        false,
    );
    const needsRotate = vp.rotated;
    const lsWidth = vp.width;
    const lsHeight = vp.height;
    dragCtxRef.current = { day, dayWidth, needsRotate, playhead, seek };

    const handlePlayerProgress = (seconds: number) => {
        if (busy || dragging || !session) return;
        // Bỏ qua sự kiện tiến trình cũ hoặc 0s ngay sau khi tua để thanh timeline không giật lùi.
        if (Date.now() < seekGuardUntilRef.current) {
            const pre = preSeekSecRef.current;
            if (pre !== null && Math.abs(seconds - seekTargetSecRef.current) > 2.5) {
                return;
            }
            seekGuardUntilRef.current = 0;
        }
        lastReportedSecRef.current = seconds;
        const position = recordingAtProgress(session.items, seconds);
        if (!position) return;
        // Cập nhật bản ghi đang chọn nếu player vừa phát nối tiếp sang đoạn tiếp theo.
        if (position.item.id !== selectedRef.current?.id) {
            setSelected(position.item);
        }
        // Chỉ cập nhật UI và cuộn thanh thời gian khi kim lệch >= 800ms để giảm số lần re-render.
        if (Math.abs(position.time.getTime() - playheadRef.current.getTime()) >= 800) {
            setPlayhead(position.time);
            scrollTo(position.time);
        }
    };

    const handlePlayerEnd = () => {
        // Khi phát hết đoạn cuối của phiên HLS 30 phút hiện tại, tự động nạp tiếp đoạn kế tiếp.
        const last = session?.items[session.items.length - 1];
        if (!busy && !dragging && last)
            void seek(new Date(new Date(last.started_at).getTime() + last.duration * 1000));
    };

    const handlePlayerError = () =>
        setError("Video chưa tải được hoặc liên kết đã hết hạn.");

    const cycleSpeed = () =>
        setPlaybackRate(
            (r) => SPEED_OPTIONS[(SPEED_OPTIONS.indexOf(r) + 1) % SPEED_OPTIONS.length],
        );

    const captureLandscapeSnapshot = async () => {
        if (capturingSnap) return;
        setCapturingSnap(true);
        try {
            await cameraApi.saveSnapshot(cameraId);
            LocalizedAlert.alert("Đã chụp ảnh", "Ảnh chụp màn hình đã được lưu.");
        } catch {
            LocalizedAlert.alert("Lỗi", "Không thể chụp ảnh lúc này.");
        } finally {
            setCapturingSnap(false);
        }
    };

    const handleTimelineScrollBeginDrag = () => {
        // Khi người dùng bắt đầu chạm kéo thước, hủy timer tua cũ và tạm dừng phát video.
        clearTimeout(scrollSeekTimer.current);
        setDragging(true);
    };

    const handleTimelineScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        // Bỏ qua sự kiện onScroll ngay sau khi code vừa tự động cuộn để tránh vòng lặp tua ngược.
        if (Date.now() - programmaticScrollAtRef.current < 180) return;
        const offset = event.nativeEvent.contentOffset.x;
        const seconds = Math.max(
            0,
            Math.min(DAY_SECONDS - 0.001, (offset / dayWidth) * DAY_SECONDS),
        );
        if (!dragging) setDragging(true);
        // Giới hạn tần suất cập nhật đồng hồ playhead trên UI mỗi 80ms trong lúc kéo.
        const now = Date.now();
        if (now - dragUiAtRef.current >= 80) {
            dragUiAtRef.current = now;
            setPlayhead(timeAtSeconds(day, seconds));
        }
        // Debounce 220ms sau khi ngừng cuộn mới gọi API seek (hữu ích cả trên Web/wheel scroll).
        clearTimeout(scrollSeekTimer.current);
        scrollSeekTimer.current = setTimeout(() => {
            setDragging(false);
            void seek(timeAtSeconds(day, seconds));
        }, 220);
    };

    const handleTimelineScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        // Khi nhả tay kéo (không quán tính), chờ 150ms phòng onMomentumScrollBegin sẽ chạy tiếp.
        const offset = event.nativeEvent.contentOffset.x;
        scrollSeekTimer.current = setTimeout(() => {
            setDragging(false);
            void seek(timeAtSeconds(day, (offset / dayWidth) * DAY_SECONDS));
        }, 150);
    };

    return (
        <View style={styles.container}>
            {/* Khung trình phát video lưu trữ (ArchivePlayer) hoặc màn hình chờ/chưa có video */}
            {uri && selected && !fullscreen.fullscreen ? (
                <View style={styles.playerWrap}>
                    <ArchivePlayer
                        uri={uri}
                        hls={uri.includes(".m3u8")}
                        startAt={startAt}
                        seekVersion={seekVersion}
                        paused={busy || dragging || userPaused}
                        playbackRate={playbackRate}
                        onFullscreen={fullscreen.open}
                        onProgress={handlePlayerProgress}
                        onEnd={handlePlayerEnd}
                        onError={handlePlayerError}
                    />
                    {Platform.OS !== "web" && (
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Xem toàn màn hình ngang"
                            onPress={fullscreen.open}
                            style={styles.portraitExpandBtn}
                        >
                            <Ionicons name="expand-outline" size={18} color="#FFF" />
                        </TouchableOpacity>
                    )}
                </View>
            ) : (
                <View style={styles.emptyPlayer}>
                    {busy ? (
                        <ActivityIndicator
                            color="#FFF"
                            accessibilityLabel="Đang tải video"
                        />
                    ) : (
                        <Ionicons
                            name="videocam-off-outline"
                            size={44}
                            color="#FFF"
                        />
                    )}
                    <Text style={styles.playerMessage}>
                        {busy ? "Đang tải bản ghi…" : "Không có video để phát"}
                    </Text>
                </View>
            )}

            {/* Thanh điều hướng chuyển ngày (Ngày trước / Nhãn ngày / Ngày sau) và biểu tượng nguồn lưu trữ */}
            <View style={styles.dayPicker}>
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Ngày trước"
                    onPress={() => changeDay(-1)}
                    style={styles.dayButton}
                >
                    <Ionicons
                        name="chevron-back"
                        size={24}
                        color={colors.textPrimary}
                    />
                </TouchableOpacity>
                <Text style={[styles.dayLabel, { color: colors.textPrimary }]}>
                    {dayLabel}
                </Text>
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Ngày sau"
                    disabled={sameLocalDay(day, new Date())}
                    onPress={() => changeDay(1)}
                    style={styles.dayButton}
                >
                    <Ionicons
                        name="chevron-forward"
                        size={24}
                        color={
                            sameLocalDay(day, new Date())
                                ? colors.textMuted
                                : colors.textPrimary
                        }
                    />
                </TouchableOpacity>
                {/* Chỉ báo nguồn lưu trữ (Cloud / Bộ nhớ thiết bị) */}
                <View style={styles.storageToggle}>
                    <View style={styles.toggleItem}>
                        <Ionicons
                            name="cloud-outline"
                            size={18}
                            color="#9E9E9E"
                        />
                    </View>
                    <View style={[styles.toggleItem, styles.toggleActive]}>
                        <Ionicons
                            name="hardware-chip-outline"
                            size={16}
                            color="#FFF"
                        />
                    </View>
                </View>
            </View>

            {/* Khi ngày này có bản ghi: hiện nút zoom, thước timeline 24h và cụm điều khiển phát; ngược lại hiện màn hình trống */}
            {coverage.length > 0 ? (
                <>
                    {/* Thanh điều chỉnh mức thu phóng trục thời gian (thu nhỏ / hệ số × / phóng to) */}
                    <View style={styles.zoomControls}>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Thu nhỏ thanh tua"
                            disabled={zoomIndex === 0}
                            onPress={() =>
                                setZoomIndex((index) => Math.max(0, index - 1))
                            }
                            style={[
                                styles.zoomButton,
                                {
                                    backgroundColor: colors.surface,
                                    opacity: zoomIndex === 0 ? 0.45 : 1,
                                },
                            ]}
                        >
                            <Ionicons
                                name="remove"
                                size={22}
                                color={colors.textPrimary}
                            />
                        </TouchableOpacity>
                        <Text
                            style={[
                                styles.zoomLevel,
                                { color: colors.textSecondary },
                            ]}
                        >
                            {hourWidth / 100}×
                        </Text>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Phóng to thanh tua"
                            disabled={zoomIndex === HOUR_WIDTHS.length - 1}
                            onPress={() =>
                                setZoomIndex((index) =>
                                    Math.min(HOUR_WIDTHS.length - 1, index + 1),
                                )
                            }
                            style={[
                                styles.zoomButton,
                                {
                                    backgroundColor: colors.surface,
                                    opacity:
                                        zoomIndex === HOUR_WIDTHS.length - 1
                                            ? 0.45
                                            : 1,
                                },
                            ]}
                        >
                            <Ionicons
                                name="add"
                                size={22}
                                color={colors.textPrimary}
                            />
                        </TouchableOpacity>
                    </View>
                    {/* Khung thước thời gian 24 giờ cuộn ngang; paddingHorizontal = viewport/2 để 00:00 và 24:00 chạm đúng kim giữa */}
                    <View
                        onLayout={(event) =>
                            setViewport(event.nativeEvent.layout.width)
                        }
                        style={[
                            styles.timelineViewport,
                            { backgroundColor: colors.primaryLight },
                        ]}
                    >
                        <ScrollView
                            ref={timeline}
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            decelerationRate="fast"
                            scrollEventThrottle={16}
                            contentContainerStyle={{
                                paddingHorizontal: viewport / 2,
                            }}
                            onScrollBeginDrag={handleTimelineScrollBeginDrag}
                            onScroll={handleTimelineScroll}
                            onScrollEndDrag={handleTimelineScrollEndDrag}
                            onMomentumScrollBegin={() =>
                                clearTimeout(scrollSeekTimer.current)
                            }
                            onMomentumScrollEnd={seekFromScroll}
                        >
                            {/* Dải thước 24 giờ gồm các vạch chia mốc giờ/phút và các băng màu xanh vùng phủ bản ghi */}
                            <View
                                testID="camera-timeline-content"
                                style={[
                                    styles.timeline,
                                    {
                                        width: dayWidth,
                                        backgroundColor: colors.surface,
                                    },
                                ]}
                            >
                                {/* Sinh các vạch chia theo bước tickMinutes từ 00:00 đến 24:00 */}
                                {Array.from(
                                    {
                                        length: (24 * 60) / tickMinutes + 1,
                                    },
                                    (_, index) => {
                                        const totalMinutes =
                                            index * tickMinutes;
                                        const hour = Math.floor(
                                            totalMinutes / 60,
                                        );
                                        const minute = totalMinutes % 60;
                                        const isHour = minute === 0;
                                        const label =
                                            tickMinutes === 5 && !isHour
                                                ? String(minute).padStart(
                                                      2,
                                                      "0",
                                                  )
                                                : `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
                                        return (
                                            <View
                                                key={totalMinutes}
                                                testID="timeline-tick"
                                                style={[
                                                    styles.hour,
                                                    {
                                                        left:
                                                            (totalMinutes /
                                                                (24 * 60)) *
                                                            dayWidth,
                                                    },
                                                ]}
                                            >
                                                <View
                                                    style={[
                                                        styles.tick,
                                                        isHour &&
                                                            styles.majorTick,
                                                        {
                                                            backgroundColor:
                                                                colors.textSecondary,
                                                        },
                                                    ]}
                                                />
                                                {totalMinutes < 24 * 60 &&
                                                    (tickMinutes !== 60 ||
                                                        isHour) && (
                                                        <Text
                                                            testID="timeline-tick-label"
                                                            style={[
                                                                styles.hourText,
                                                                {
                                                                    color: colors.textSecondary,
                                                                },
                                                            ]}
                                                        >
                                                            {label}
                                                        </Text>
                                                    )}
                                            </View>
                                        );
                                    },
                                )}
                                {/* Vẽ các băng màu xanh nhạt biểu thị khoảng thời gian có dữ liệu ghi hình trong ngày */}
                                {coverage.map((band, index) => {
                                    const start = Math.max(
                                        0,
                                        new Date(band.start).getTime() -
                                            midnight,
                                    );
                                    const end = Math.min(
                                        86_400_000,
                                        new Date(band.end).getTime() - midnight,
                                    );
                                    return (
                                        <View
                                            key={`${band.start}-${index}`}
                                            style={[
                                                styles.coverage,
                                                {
                                                    backgroundColor: "#B3E5FC",
                                                    left:
                                                        (start / 86_400_000) *
                                                        dayWidth,
                                                    width: Math.max(
                                                        2,
                                                        ((end - start) /
                                                            86_400_000) *
                                                            dayWidth,
                                                    ),
                                                },
                                            ]}
                                        />
                                    );
                                })}
                            </View>
                        </ScrollView>
                        {/* Kim chỉ thời gian hiện tại (playhead) cố định giữa khung kèm bong bóng giờ HH:MM:SS */}
                        <View pointerEvents="none" style={styles.playhead}>
                            <View style={styles.timeBubble}>
                                <Text style={styles.timeBubbleText}>{formatTime(playhead)}</Text>
                            </View>
                            <View style={styles.playheadTip} />
                            <View style={styles.playheadLine} />
                            <View
                                style={[
                                    styles.playheadTip,
                                    styles.playheadTipBottom,
                                ]}
                            />
                        </View>
                    </View>

                    {/* Hàng nút điều khiển phát: Lùi 10 giây, Phát/Tạm dừng, Đồng hồ thời gian và Tới 10 giây */}
                    <View style={styles.controls}>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Lùi 10 giây"
                            style={[
                                styles.seekButton,
                                { backgroundColor: colors.surface },
                            ]}
                            onPress={() => {
                                const value = new Date(
                                    playhead.getTime() - 10_000,
                                );
                                scrollTo(value, true);
                                void seek(value);
                            }}
                        >
                            <Ionicons
                                name="play-back-outline"
                                size={25}
                                color={colors.textPrimary}
                            />
                            <Text style={{ color: colors.textPrimary }}>
                                10s
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={userPaused ? "Phát video" : "Tạm dừng video"}
                            style={[
                                styles.playPauseButton,
                                { backgroundColor: colors.surface },
                            ]}
                            onPress={() => setUserPaused((prev) => !prev)}
                        >
                            <Ionicons
                                name={userPaused ? "play" : "pause"}
                                size={24}
                                color={colors.primary}
                            />
                        </TouchableOpacity>
                        <View
                            style={[
                                styles.clock,
                                { backgroundColor: colors.surface },
                            ]}
                        >
                            <Text
                                style={[
                                    styles.clockText,
                                    { color: colors.textPrimary },
                                ]}
                            >
                                {formatTime(playhead)}
                            </Text>
                        </View>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Tới 10 giây"
                            style={[
                                styles.seekButton,
                                { backgroundColor: colors.surface },
                            ]}
                            onPress={() => {
                                const value = new Date(
                                    playhead.getTime() + 10_000,
                                );
                                scrollTo(value, true);
                                void seek(value);
                            }}
                        >
                            <Text style={{ color: colors.textPrimary }}>
                                10s
                            </Text>
                            <Ionicons
                                name="play-forward-outline"
                                size={25}
                                color={colors.textPrimary}
                            />
                        </TouchableOpacity>
                    </View>
                </>
            ) : (
                /* Trạng thái trống khi đã tải xong nhưng ngày này không có bản ghi nào */
                !busy && (
                    <View style={styles.emptyArchive}>
                        <View style={styles.emptyIcon}>
                            <Ionicons
                                name="cloud-offline-outline"
                                size={64}
                                color="#54718A"
                            />
                        </View>
                        <Text
                            style={[
                                styles.emptyTitle,
                                { color: colors.textPrimary },
                            ]}
                        >
                            Chưa tải được bản ghi
                        </Text>
                        <Text
                            style={[
                                styles.emptyText,
                                { color: colors.textSecondary },
                            ]}
                        >
                            {error || "Chọn ngày khác để tìm video đã lưu."}
                        </Text>
                        <TouchableOpacity
                            accessibilityRole="button"
                            onPress={() => {
                                void loadCoverage(true);
                            }}
                            style={styles.retryButton}
                        >
                            <Text
                                style={[
                                    styles.retryText,
                                    { color: colors.primary },
                                ]}
                            >
                                Tải lại bản ghi
                            </Text>
                        </TouchableOpacity>
                    </View>
                )
            )}
            {/* Nút lưu đoạn video đang chọn vào thư mục Download trên Cloud/mục Tải xuống */}
            {selected && (
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Tải xuống đoạn video đang chọn"
                    disabled={downloading}
                    style={[
                        styles.downloadButton,
                        { backgroundColor: colors.primary, opacity: downloading ? 0.7 : 1 },
                    ]}
                    onPress={() => {
                        void downloadSelected();
                    }}
                >
                    {downloading ? (
                        <ActivityIndicator size="small" color="#FFF" />
                    ) : (
                        <Ionicons
                            name="download-outline"
                            size={20}
                            color="#FFF"
                        />
                    )}
                    <Text style={styles.downloadButtonText}>
                        {downloading ? "Đang chuẩn bị video…" : "Tải xuống đoạn video đang chọn"}
                    </Text>
                </TouchableOpacity>
            )}
            {/* Vòng xoay chờ khi đang nạp phiên HLS mới trong lúc đã có trình phát hiển thị */}
            {busy && !!uri && (
                <ActivityIndicator accessibilityLabel="Đang tải video" />
            )}
            {/* Thông báo lỗi phát video (ví dụ hết hạn link) kèm nút Thử lại khi ngày đã có bản ghi */}
            {!!error && coverage.length > 0 && (
                <Text
                    accessibilityRole="alert"
                    style={{ color: "#D32F2F", textAlign: "center" }}
                >
                    {error}
                </Text>
            )}
            {!!error && coverage.length > 0 && (
                <TouchableOpacity
                    accessibilityRole="button"
                    style={styles.retryButton}
                    onPress={() => {
                        void seek(playhead, true);
                    }}
                >
                    <Text style={[styles.retryText, { color: colors.primary }]}>
                        Thử lại
                    </Text>
                </TouchableOpacity>
            )}
            {/* Giao diện Playback toàn màn hình ngang tùy chỉnh */}
            {fullscreen.fullscreen && (
                <Modal
                    visible
                    presentationStyle="fullScreen"
                    supportedOrientations={[
                        "portrait",
                        "landscape",
                        "landscape-left",
                        "landscape-right",
                    ]}
                    animationType="fade"
                    statusBarTranslucent
                    onRequestClose={fullscreen.close}
                >
                    <View
                        style={styles.lsRoot}
                        onLayout={({ nativeEvent: { layout } }) =>
                            setModalSize({
                                width: layout.width,
                                height: layout.height,
                            })
                        }
                    >
                        <View
                            style={[
                                styles.lsStage,
                                {
                                    position: "absolute",
                                    width: lsWidth,
                                    height: lsHeight,
                                    left: vp.left,
                                    top: vp.top,
                                    transform: [
                                        { rotate: needsRotate ? "90deg" : "0deg" },
                                    ],
                                },
                            ]}
                        >
                        {uri && selected ? (
                            <View style={[styles.lsVideoBox, { width: lsWidth, height: lsHeight }]}>
                                <ArchivePlayer
                                    uri={uri}
                                    hls={uri.includes(".m3u8")}
                                    startAt={startAt}
                                    seekVersion={seekVersion}
                                    paused={busy || dragging || userPaused}
                                    controls={false}
                                    fill
                                    muted={landscapeMuted}
                                    playbackRate={playbackRate}
                                    onProgress={handlePlayerProgress}
                                    onEnd={handlePlayerEnd}
                                    onError={handlePlayerError}
                                />
                            </View>
                        ) : (
                            <View style={styles.lsVideoBox} />
                        )}
                        {/* Nút quay lại góc trên bên trái */}
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="Thoát toàn màn hình"
                            onPress={fullscreen.close}
                            style={styles.lsBackBtn}
                        >
                            <Ionicons name="chevron-back" size={26} color="#FFF" />
                        </TouchableOpacity>
                        {/* Thanh công cụ nổi bên phải: Chụp ảnh & Tải xuống đoạn đang chọn */}
                        <View style={styles.lsSidePill}>
                            <TouchableOpacity
                                accessibilityRole="button"
                                accessibilityLabel="Chụp ảnh"
                                onPress={() => void captureLandscapeSnapshot()}
                                disabled={capturingSnap}
                                style={styles.lsPillBtn}
                            >
                                {capturingSnap ? (
                                    <ActivityIndicator size="small" color="#FFF" />
                                ) : (
                                    <Ionicons name="camera" size={22} color="#FFF" />
                                )}
                            </TouchableOpacity>
                            <TouchableOpacity
                                accessibilityRole="button"
                                accessibilityLabel="Tải xuống đoạn video"
                                onPress={() => void downloadSelected()}
                                disabled={!selected || downloading}
                                style={styles.lsPillBtn}
                            >
                                {downloading ? (
                                    <ActivityIndicator size="small" color="#FFF" />
                                ) : (
                                    <Ionicons name="videocam" size={22} color="#FFF" />
                                )}
                            </TouchableOpacity>
                        </View>
                        {/* Cụm điều khiển & thước thời gian phía dưới */}
                        <View style={styles.lsBottomWrap}>
                            <View style={styles.lsControlRow}>
                                <View style={styles.lsControlGroup}>
                                    <TouchableOpacity
                                        accessibilityRole="button"
                                        accessibilityLabel={userPaused ? "Phát video" : "Tạm dừng video"}
                                        onPress={() => setUserPaused((p) => !p)}
                                        style={styles.lsIconBtn}
                                    >
                                        <Ionicons
                                            name={userPaused ? "play" : "pause"}
                                            size={22}
                                            color="#FFF"
                                        />
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        accessibilityRole="button"
                                        accessibilityLabel={landscapeMuted ? "Bật âm thanh" : "Tắt âm thanh"}
                                        onPress={() => setLandscapeMuted((m) => !m)}
                                        style={styles.lsIconBtn}
                                    >
                                        <Ionicons
                                            name={landscapeMuted ? "volume-mute" : "volume-high"}
                                            size={22}
                                            color="#FFF"
                                        />
                                    </TouchableOpacity>
                                </View>
                                <View style={styles.lsTimePillWrap}>
                                    <View style={styles.lsTimePill}>
                                        <Text style={styles.lsTimePillText}>
                                            {formatTime(playhead)}
                                        </Text>
                                    </View>
                                    <View style={styles.lsTimeCaret} />
                                </View>
                                <View style={styles.lsControlGroup}>
                                    <Text style={styles.lsDateText}>{shortDateLabel}</Text>
                                    <TouchableOpacity
                                        accessibilityRole="button"
                                        accessibilityLabel="Đổi tốc độ phát"
                                        onPress={cycleSpeed}
                                        style={styles.lsSpeedBtn}
                                    >
                                        <Text style={styles.lsSpeedText}>
                                            {playbackRate === 1 ? "Tốc độ" : `${playbackRate}×`}
                                        </Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                            <View
                                {...landscapePan.panHandlers}
                                onLayout={(e) => setLandscapeViewport(e.nativeEvent.layout.width)}
                                style={styles.lsTimelineViewport}
                            >
                                <ScrollView
                                    ref={landscapeTimeline}
                                    horizontal
                                    scrollEnabled={false}
                                    showsHorizontalScrollIndicator={false}
                                    contentContainerStyle={{
                                        paddingHorizontal: landscapeViewport / 2,
                                    }}
                                >
                                    <View style={[styles.lsTimeline, { width: dayWidth }]}>
                                        <View style={styles.lsTickRow}>
                                            {Array.from(
                                                { length: 25 },
                                                (_, hour) => (
                                                    <Text
                                                        key={hour}
                                                        style={[
                                                            styles.lsHourText,
                                                            {
                                                                left:
                                                                    (hour / 24) * dayWidth -
                                                                    16,
                                                            },
                                                        ]}
                                                    >
                                                        {`${String(hour).padStart(2, "0")}:00`}
                                                    </Text>
                                                ),
                                            )}
                                        </View>
                                        <View style={styles.lsBandRow}>
                                            {coverage.map((band, index) => {
                                                const start = Math.max(
                                                    0,
                                                    new Date(band.start).getTime() - midnight,
                                                );
                                                const end = Math.min(
                                                    86_400_000,
                                                    new Date(band.end).getTime() - midnight,
                                                );
                                                return (
                                                    <View
                                                        key={`ls-${band.start}-${index}`}
                                                        style={[
                                                            styles.lsCoverage,
                                                            {
                                                                left: (start / 86_400_000) * dayWidth,
                                                                width: Math.max(
                                                                    2,
                                                                    ((end - start) / 86_400_000) *
                                                                        dayWidth,
                                                                ),
                                                            },
                                                        ]}
                                                    />
                                                );
                                            })}
                                        </View>
                                    </View>
                                </ScrollView>
                                <View pointerEvents="none" style={styles.lsPlayhead}>
                                    <View style={styles.lsPlayheadTip} />
                                    <View style={styles.lsPlayheadLine} />
                                </View>
                            </View>
                        </View>
                        </View>
                    </View>
                </Modal>
            )}
        </View>
    );
}

// Bảng style cho trình phát lưu trữ, bộ chọn ngày, thước thời gian 24h, kim playhead, nút tua và nút tải clip.
const styles = StyleSheet.create({
    container: { gap: 12 },
    dayPicker: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        paddingVertical: 8,
    },
    dayButton: {
        width: 44,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
    },
    dayLabel: { fontSize: 18, fontWeight: "500" },
    storageToggle: {
        marginLeft: "auto",
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: "#E0E0E0",
        borderRadius: 20,
        padding: 3,
        gap: 2,
    },
    toggleItem: {
        width: 32,
        height: 28,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    toggleActive: {
        backgroundColor: "#0288D1",
    },
    timeBubble: {
        position: "absolute",
        top: -34,
        backgroundColor: "#FFFFFF",
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: "#E0E0E0",
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.15,
        shadowRadius: 2,
        elevation: 2,
    },
    timeBubbleText: {
        fontSize: 12,
        fontWeight: "700",
        color: "#1C2738",
        fontVariant: ["tabular-nums"],
    },
    zoomControls: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 6,
        paddingHorizontal: 12,
    },
    zoomButton: {
        width: 40,
        height: 40,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
    },
    zoomLevel: {
        minWidth: 44,
        textAlign: "center",
        fontSize: 14,
        fontWeight: "600",
        fontVariant: ["tabular-nums"],
    },
    emptyPlayer: {
        width: "100%",
        aspectRatio: 16 / 9,
        backgroundColor: "#000",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
    },
    playerMessage: { color: "#CCC", fontSize: 16 },
    emptyArchive: {
        alignItems: "center",
        paddingHorizontal: 24,
        paddingVertical: 36,
        gap: 16,
    },
    emptyIcon: { backgroundColor: "#F3F7FA", padding: 26, borderRadius: 24 },
    emptyTitle: { fontSize: 18, fontWeight: "600" },
    emptyText: { fontSize: 15, textAlign: "center", lineHeight: 23 },
    retryButton: { padding: 12, minHeight: 48 },
    retryText: { fontSize: 17, fontWeight: "600" },
    timelineViewport: { height: 112, overflow: "hidden" },
    timeline: { height: 112, position: "relative" },
    hour: { position: "absolute", top: 0 },
    tick: { width: 1, height: 7 },
    majorTick: { height: 12 },
    hourText: { marginTop: 3, marginLeft: 6, fontSize: 13 },
    coverage: { position: "absolute", top: 43, height: 69 },
    playhead: {
        position: "absolute",
        left: "50%",
        top: 0,
        bottom: 0,
        width: 2,
        marginLeft: -1,
        alignItems: "center",
    },
    playheadLine: { width: 2, flex: 1, backgroundColor: "#1C2738" },
    playheadTip: {
        width: 0,
        height: 0,
        borderLeftWidth: 6,
        borderRightWidth: 6,
        borderTopWidth: 8,
        borderLeftColor: "transparent",
        borderRightColor: "transparent",
        borderTopColor: "#1C2738",
    },
    playheadTipBottom: { transform: [{ rotate: "180deg" }] },
    controls: {
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "center",
        gap: 12,
    },
    playPauseButton: {
        width: 50,
        height: 50,
        borderRadius: 25,
        alignItems: "center",
        justifyContent: "center",
    },
    downloadButton: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        marginHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 25,
        minHeight: 48,
    },
    downloadButtonText: {
        color: "#FFF",
        fontSize: 16,
        fontWeight: "600",
    },
    seekButton: {
        minWidth: 76,
        height: 50,
        borderRadius: 25,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
    },
    clock: {
        paddingHorizontal: 18,
        height: 50,
        borderRadius: 25,
        justifyContent: "center",
    },
    clockText: {
        fontSize: 24,
        fontWeight: "700",
        fontVariant: ["tabular-nums"],
    },
    playerWrap: {
        position: "relative",
        width: "100%",
    },
    portraitExpandBtn: {
        position: "absolute",
        right: 10,
        bottom: 10,
        width: 34,
        height: 34,
        borderRadius: 17,
        backgroundColor: "rgba(0,0,0,0.55)",
        alignItems: "center",
        justifyContent: "center",
    },
    lsRoot: {
        flex: 1,
        backgroundColor: "#000",
    },
    lsStage: {
        backgroundColor: "#000",
    },
    lsVideoBox: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: "100%",
        height: "100%",
        justifyContent: "center",
        backgroundColor: "#000",
    },
    lsBackBtn: {
        position: "absolute",
        top: 16,
        left: 16,
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgba(0,0,0,0.35)",
    },
    lsSidePill: {
        position: "absolute",
        right: 16,
        top: "50%",
        marginTop: -56,
        backgroundColor: "rgba(28,28,30,0.78)",
        borderRadius: 26,
        paddingVertical: 10,
        paddingHorizontal: 10,
        gap: 18,
        alignItems: "center",
    },
    lsPillBtn: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    lsBottomWrap: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(0,0,0,0.45)",
    },
    lsControlRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: 4,
    },
    lsControlGroup: {
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
    },
    lsIconBtn: {
        padding: 4,
    },
    lsTimePillWrap: {
        alignItems: "center",
    },
    lsTimePill: {
        backgroundColor: "rgba(38,38,40,0.88)",
        borderRadius: 16,
        paddingHorizontal: 14,
        paddingVertical: 5,
    },
    lsTimePillText: {
        color: "#FFF",
        fontSize: 13,
        fontWeight: "600",
        fontVariant: ["tabular-nums"],
    },
    lsTimeCaret: {
        width: 0,
        height: 0,
        borderLeftWidth: 5,
        borderRightWidth: 5,
        borderTopWidth: 5,
        borderLeftColor: "transparent",
        borderRightColor: "transparent",
        borderTopColor: "rgba(38,38,40,0.88)",
    },
    lsDateText: {
        color: "#FFF",
        fontSize: 13,
        fontWeight: "500",
        fontVariant: ["tabular-nums"],
    },
    lsSpeedBtn: {
        paddingHorizontal: 8,
        paddingVertical: 4,
    },
    lsSpeedText: {
        color: "#FFF",
        fontSize: 13,
        fontWeight: "500",
    },
    lsTimelineViewport: {
        height: 60,
        justifyContent: "center",
    },
    lsTimeline: {
        height: 60,
    },
    lsTickRow: {
        height: 18,
        position: "relative",
        justifyContent: "center",
    },
    lsHourText: {
        position: "absolute",
        color: "rgba(255,255,255,0.65)",
        fontSize: 10,
        fontVariant: ["tabular-nums"],
        width: 34,
        textAlign: "center",
    },
    lsBandRow: {
        height: 42,
        backgroundColor: "#3A3F45",
        position: "relative",
    },
    lsCoverage: {
        position: "absolute",
        top: 0,
        bottom: 0,
        backgroundColor: "#E3F2FD",
    },
    lsPlayhead: {
        position: "absolute",
        left: "50%",
        top: 14,
        bottom: 0,
        marginLeft: -1,
        alignItems: "center",
    },
    lsPlayheadTip: {
        width: 0,
        height: 0,
        borderLeftWidth: 4,
        borderRightWidth: 4,
        borderTopWidth: 5,
        borderLeftColor: "transparent",
        borderRightColor: "transparent",
        borderTopColor: "#FFF",
    },
    lsPlayheadLine: {
        flex: 1,
        width: 2,
        backgroundColor: "#FFF",
    },
});
