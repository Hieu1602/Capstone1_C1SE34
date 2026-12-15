/**
 * ============================================================================
 * TỔNG QUAN FILE: intercomSession.ts (apps/mobile/src/features/livestream/services/intercomSession.ts)
 * ============================================================================
 * - Vai trò: Bộ điều phối (state machine) quản lý vòng đời trọn vẹn của một phiên âm thanh WebRTC
 *   giữa ứng dụng và camera giám sát (bao gồm nghe 1 chiều và đàm thoại 2 chiều).
 * - Ai gọi / Nơi sử dụng:
 *   + Custom hook `useCameraIntercom.ts` tạo `new IntercomSession(...)`, gọi `start()`,
 *     `setMicEnabled()`, `setSpeakerEnabled()`, `setSpeakerVolume()` và `close()`.
 *   + `intercomPlatform.ts` (Native) và `intercomPlatform.web.ts` (Web) triển khai interface `IntercomPlatform`
 *     để cung cấp peer/microphone/loa phù hợp từng nền tảng.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `start()`: Chuyển state sang `"connecting"`, đặt timeout 30s; nếu `mode === "talk"` thì xin mic
 *      (nhưng tạm tắt track cho tới khi kết nối hoàn tất).
 *   2. Tạo peer WebRTC, lắng nghe trạng thái kết nối (`connectionstatechange`, `iceconnectionstatechange`)
 *      và luồng tiếng từ camera (`track`).
 *   3. Đăng ký transceiver nhận (`recvonly`) trước transceiver gửi (`sendonly`) để tương thích go2rtc/Tapo,
 *      tạo SDP offer, gom ICE candidate (`gatherIce`), trao đổi SDP qua `exchange()` và gắn SDP answer.
 *   4. Khi peer chuyển sang `"connected"`, bật mic theo ý định UI (`micEnabled`), phát `"connected"` và đặt
 *      giới hạn tự ngắt cuộc gọi sau 5 phút (`300000ms`) tránh giữ micro vô thời hạn.
 *   5. `close()` / `fail()`: Hủy request HTTP qua `AbortController`, xóa mọi timer, dừng track mic/loa và đóng peer.
 * ============================================================================
 */

/** Chế độ phiên âm thanh: `"listen"` (chỉ nghe camera) hoặc `"talk"` (nghe + nói 2 chiều). */
export type IntercomMode = "listen" | "talk";

/** Trạng thái kết nối WebRTC hiện tại của phiên âm thanh dùng để đồng bộ giao diện. */
export type IntercomState = "idle" | "connecting" | "connected" | "error";

/**
 * Giao diện trừu tượng hóa phần cứng âm thanh và WebRTC theo từng nền tảng (Native vs Web),
 * giúp `IntercomSession` dùng chung một logic signaling cho cả Mobile và Trình duyệt.
 */
export interface IntercomPlatform {
    /** Tạo một `RTCPeerConnection` mới để trao đổi SDP/ICE với server camera. */
    createPeer: () => RTCPeerConnection;
    /** Xin quyền và trả về luồng âm thanh thu từ microphone của thiết bị. */
    getMicrophone: () => Promise<MediaStream>;
    /** Phát track âm thanh nhận từ camera (tạo thẻ `<audio>` trên Web hoặc route ra loa ngoài trên Native). */
    playRemote: (track: MediaStreamTrack) => void;
    /** Tắt hoặc bật tiếng phát lại ở tầng nền tảng (`true` = tắt tiếng). */
    mutePlayback: (muted: boolean) => void;
    /** Tùy chọn chỉnh âm lượng phát lại chuẩn hóa `0..1` (hiện chủ yếu dùng cho `<audio>` trên Web). */
    setPlaybackVolume?: (volume: number) => void;
    /** Dừng phát audio và giải phóng/khôi phục cấu hình âm thanh nền tảng khi đóng phiên. */
    closePlayback: () => void;
}

/** Cấu hình đầu vào truyền vào hàm khởi tạo `IntercomSession`. */
interface Options {
    /** Chế độ mở phiên (`"listen"` hoặc `"talk"`). */
    mode: IntercomMode;
    /** Adapter nền tảng Native hoặc Web. */
    platform: IntercomPlatform;
    /** Hàm callback gửi SDP Offer lên backend/go2rtc và trả về SDP Answer (có gắn `AbortSignal` để hủy). */
    exchange: (sdp: string, signal: AbortSignal) => Promise<string>;
    /** Hàm callback thông báo khi trạng thái kết nối thay đổi hoặc phát sinh lỗi. */
    onState: (state: IntercomState, error?: unknown) => void;
}

/**
 * Một phiên âm thanh WebRTC độc lập, sở hữu trọn vẹn peer, microphone stream, các timer và request signaling đang chạy.
 */
export class IntercomSession {
    // Kết nối WebRTC duy nhất của phiên.
    private peer: RTCPeerConnection | null = null;
    // Local stream cần dừng khi nhả nút hoặc đóng cuộc gọi.
    private microphone: MediaStream | null = null;
    // Các track nhận từ camera để tắt/bật loa và dọn khi đóng.
    private remoteTracks: MediaStreamTrack[] = [];
    // Hủy request SDP và bước chờ gom ICE khi phiên bị đóng.
    private abort = new AbortController();
    // Chỉ khi peer kết nối mới cho phép truyền mic.
    private connected = false;
    // Ngăn start() chạy lặp khi còn chờ quyền mic.
    private started = false;
    // Cờ dọn tài nguyên một lần và bỏ kết quả bất đồng bộ trả về muộn.
    private closed = false;
    // Yêu cầu truyền mic, được giữ cả trong lúc đang kết nối.
    private micEnabled = false;
    // Yêu cầu nghe audio, áp dụng cả cho track nhận sau này.
    private speakerEnabled = true;
    // Âm lượng phát lại (0..1), áp dụng cho track nhận và adapter.
    private speakerVolume = 1;
    // Giới hạn thời gian thiết lập kết nối audio.
    private timeout: ReturnType<typeof setTimeout> | undefined;
    // Giới hạn thời lượng cuộc gọi sau khi đã kết nối.
    private lifetime: ReturnType<typeof setTimeout> | undefined;

    /**
     * Lưu cấu hình một phiên audio chưa khởi động.
     * @param options - Chế độ nghe/nói, adapter nền tảng, hàm trao đổi SDP và callback trạng thái.
     * @returns Đối tượng session mới; chưa mở mic hay tạo kết nối cho đến khi gọi `start()`.
     */
    constructor(private options: Options) {}

    /** Cập nhật callback trạng thái khi phiên được tái sử dụng sau khi điều hướng. */
    setOnState(onState: Options["onState"]) {
        this.options.onState = onState;
    }

    /** True nếu phiên WebRTC chưa bị đóng. */
    isAlive() {
        return !this.closed;
    }

    /**
     * Xin quyền mic nếu ở chế độ nói, tạo peer WebRTC và thương lượng SDP/ICE với camera.
     *
     * @returns Promise hoàn tất bước signaling; sự kiện chuyển sang `"connected"` sẽ kích hoạt qua listener của peer.
     * @remarks Tác động: Đăng ký listener/timer, gọi HTTP signaling; nếu có lỗi sẽ tự dọn phiên và báo qua `onState("error", err)`.
     */
    async start() {
        // Chặn gọi start() trùng lặp hoặc gọi sau khi phiên đã bị đóng
        if (this.closed || this.started) return;
        this.started = true;
        this.options.onState("connecting");
        // Đặt giới hạn 30 giây cho toàn bộ quá trình thiết lập kết nối; quá hạn sẽ báo lỗi cổng WebRTC 8555
        this.timeout = setTimeout(
            () =>
                this.fail(
                    new Error(
                        "Kết nối âm thanh quá thời gian. Kiểm tra cổng WebRTC 8555.",
                    ),
                ),
            30000,
        );
        // Thiết lập luồng mic, ICE, SDP với camera và gọi fail để dọn phiên nếu đàm thoại lỗi
        try {
            const platform = this.options.platform;
            // Chỉ xin quyền microphone khi phiên cần truyền tiếng nói 2 chiều ("talk")
            if (this.options.mode === "talk") {
                const stream = await platform.getMicrophone();
                // Nếu người dùng đóng phiên trong lúc đang hiện hộp thoại xin quyền mic -> dừng track ngay lập tức
                if (this.closed) {
                    stream.getTracks().forEach((track) => track.stop());
                    return;
                }
                this.microphone = stream;
                // Tạm tắt thu mic cho đến khi WebRTC peer chuyển sang trạng thái connected
                stream.getAudioTracks().forEach((track) => {
                    track.enabled = false;
                });
            }
            // Kiểm tra lại cờ đóng trước khi tạo peer mới
            if (this.closed) return;
            // Kết nối WebRTC duy nhất của phiên.
            const peer = platform.createPeer();
            this.peer = peer;
            /**
             * Đánh dấu phiên đàm thoại đã kết nối thành công, áp dụng trạng thái mic đang chờ
             * và đặt bộ đếm tự ngắt sau 5 phút (300.000ms) để tránh chiếm dụng mic/kênh camera vô thời hạn.
             */
            const markConnected = () => {
                if (this.closed || this.connected) return;
                this.connected = true;
                clearTimeout(this.timeout);
                this.setMicEnabled(this.micEnabled);
                this.options.onState("connected");
                // Giới hạn một cuộc gọi để không giữ microphone vô thời hạn.
                this.lifetime = setTimeout(
                    () =>
                        this.fail(
                            new Error(
                                "Cuộc đàm thoại đã đạt giới hạn 5 phút.",
                            ),
                        ),
                    300000,
                );
            };

            // Lắng nghe thay đổi trạng thái chung của peer (chuẩn WebRTC mới)
            peer.addEventListener("connectionstatechange", () => {
                if (this.closed) return;
                if (peer.connectionState === "connected") {
                    markConnected();
                } else if (
                    ["failed", "disconnected", "closed"].includes(
                        peer.connectionState,
                    )
                ) {
                    this.fail(new Error("Kết nối âm thanh đã bị ngắt."));
                }
            });

            // Lắng nghe thêm trạng thái ICE (một số bản react-native-webrtc chỉ bắn sự kiện này thay cho connectionstatechange)
            peer.addEventListener("iceconnectionstatechange", () => {
                if (this.closed) return;
                if (
                    peer.iceConnectionState === "connected" ||
                    peer.iceConnectionState === "completed"
                ) {
                    markConnected();
                } else if (
                    ["failed", "disconnected", "closed"].includes(
                        peer.iceConnectionState,
                    )
                ) {
                    this.fail(new Error("Kết nối âm thanh đã bị ngắt."));
                }
            });
            // Khi nhận được remote audio track từ camera -> áp dụng trạng thái loa/âm lượng hiện tại và kích hoạt phát
            peer.addEventListener("track", (event) => {
                if (this.closed) {
                    event.track.stop();
                    return;
                }
                this.remoteTracks.push(event.track);
                event.track.enabled = this.speakerEnabled;
                // Áp dụng âm lượng qua phương thức nội bộ _setVolume nếu react-native-webrtc hỗ trợ
                (event.track as { _setVolume?: (v: number) => void })._setVolume?.(this.speakerVolume);
                platform.playRemote(event.track);
                platform.mutePlayback(!this.speakerEnabled);
                platform.setPlaybackVolume?.(this.speakerVolume);
            });
            // Mở transceiver nhận (preview) trước để go2rtc dành kết nối Tapo thứ hai cho backchannel gửi mic.
            peer.addTransceiver("audio", { direction: "recvonly" });
            this.microphone
                ?.getAudioTracks()
                .forEach((track) =>
                    peer.addTransceiver(track, { direction: "sendonly" }),
                );
            // Tạo SDP Offer cục bộ và gắn làm LocalDescription
            await peer.setLocalDescription(await peer.createOffer());
            if (this.closed) return;
            // Chờ gom các địa chỉ mạng (ICE candidate) để nhúng thẳng vào SDP gửi qua 1 HTTP request duy nhất
            await this.gatherIce(peer);
            if (this.closed) return;
            // Gửi SDP Offer lên backend/go2rtc và nhận về SDP Answer từ camera
            const answer = await this.options.exchange(
                peer.localDescription!.sdp,
                this.abort.signal,
            );
            if (this.closed) return;
            await peer.setRemoteDescription({ type: "answer", sdp: answer });
            // Không báo thành công nếu camera từ chối kênh gửi microphone (phải có section m=audio hợp lệ với recvonly/sendrecv).
            if (
                this.options.mode === "talk" &&
                !answer
                    .split(/(?=^m=)/m)
                    .some(
                        (section) =>
                            /^m=audio [1-9]\d* /.test(section) &&
                            /^a=(recvonly|sendrecv)\r?$/m.test(section),
                    )
            ) {
                throw new Error(
                    "Camera không chấp nhận kênh đàm thoại. Kiểm tra firmware và tài khoản Tapo cloud.",
                );
            }
        } catch (error) {
            // Chỉ báo lỗi nếu phiên chưa bị chủ động đóng bởi người dùng
            if (!this.closed) this.fail(error);
        }
    }

    /**
     * Ghi nhận ý định truyền mic của người dùng và chỉ bật track khi peer đã kết nối thành công.
     *
     * @param enabled - `true` để cho phép truyền local audio track từ mic lên camera.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Thay trạng thái `enabled` của các track mic; không tự xin quyền mic mới.
     */
    setMicEnabled(enabled: boolean) {
        this.micEnabled = enabled;
        this.microphone?.getAudioTracks().forEach((track) => {
            // Chỉ mở mic thực tế khi UI muốn bật, peer đã kết nối và phiên chưa đóng
            track.enabled = enabled && this.connected && !this.closed;
        });
    }

    /**
     * Áp dụng yêu cầu bật/tắt nghe âm thanh camera cho các remote track và adapter phát âm.
     *
     * @param enabled - `true` để nghe tiếng từ camera, `false` để tắt tiếng.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Cập nhật `track.enabled` cho toàn bộ remote track và gọi `mutePlayback`.
     */
    setSpeakerEnabled(enabled: boolean) {
        this.speakerEnabled = enabled;
        this.remoteTracks.forEach((track) => {
            track.enabled = enabled && !this.closed;
        });
        this.options.platform.mutePlayback(!enabled);
    }

    /**
     * Điều chỉnh âm lượng phát lại (0..1) cho toàn bộ remote track và adapter nền tảng.
     *
     * @param volume - Mức âm lượng chuẩn hóa từ `0` đến `1` (tự động kẹp biên nếu vượt quá).
     */
    setSpeakerVolume(volume: number) {
        const clamped = Math.max(0, Math.min(1, volume));
        this.speakerVolume = clamped;
        this.remoteTracks.forEach((track) => {
            (track as { _setVolume?: (v: number) => void })._setVolume?.(clamped);
        });
        this.options.platform.setPlaybackVolume?.(clamped);
    }

    /**
     * Đóng phiên an toàn đúng một lần và giải phóng toàn bộ tài nguyên WebRTC/audio.
     *
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Hủy request SDP đang bay, xóa timer, dừng track mic/remote, đóng peer và đóng loa; không gọi `onState("error")`.
     */
    close() {
        if (this.closed) return;
        this.closed = true;
        this.abort.abort();
        clearTimeout(this.timeout);
        clearTimeout(this.lifetime);
        this.microphone?.getTracks().forEach((track) => track.stop());
        this.remoteTracks.forEach((track) => track.stop());
        this.peer?.close();
        this.options.platform.closePlayback();
    }

    /**
     * Dọn phiên khi gặp sự cố rồi thông báo nguyên nhân lỗi ra ngoài cho hook.
     *
     * @param error - Đối tượng lỗi kết nối, timeout hoặc signaling.
     * @returns Không có giá trị trả về.
     * @remarks Tác động: Gọi `close()` giải phóng tài nguyên rồi kích hoạt `onState("error", error)`.
     */
    private fail(error: unknown) {
        this.close();
        this.options.onState("error", error);
    }

    /**
     * Chờ gom đủ ICE candidate để nhúng vào SDP Offer, giúp gửi toàn bộ bằng một HTTP request duy nhất (không dùng trickle ICE).
     *
     * @param peer - Kết nối `RTCPeerConnection` đang ở trạng thái thu thập ICE candidate.
     * @returns Promise hoàn tất khi ICE xong hoặc đủ candidate ổn định; bị reject nếu phiên bị hủy hoặc quá 10 giây.
     * @remarks Tác động: Đăng ký listener và timer tạm trên peer, tự động tháo gỡ sạch sẽ khi xong.
     */
    private gatherIce(peer: RTCPeerConnection): Promise<void> {
        // Trả về ngay nếu ICE đã thu thập xong trước khi đăng ký listener
        if (peer.iceGatheringState === "complete") return Promise.resolve();
        return new Promise((resolve, reject) => {
            // Timer ngắn 800ms sau khi có candidate đầu tiên để không bị kẹt chờ interface mạng chậm/ảo
            let settleTimer: ReturnType<typeof setTimeout> | undefined;
            /**
             * Kết thúc bước gom ICE và dọn toàn bộ timer, listener trên peer và tín hiệu abort.
             * @param error - Truyền Error nếu muốn reject Promise; bỏ trống để resolve thành công.
             */
            const finish = (error?: Error) => {
                clearTimeout(timer);
                clearTimeout(settleTimer);
                peer.removeEventListener("icegatheringstatechange", changed);
                peer.removeEventListener("icecandidate", onCandidate);
                this.abort.signal.removeEventListener("abort", cancelled);
                if (error) reject(error);
                else resolve();
            };
            /**
             * Kiểm tra sự kiện thay đổi trạng thái ICE và hoàn tất ngay khi đạt `"complete"`.
             */
            const changed = () => {
                if (peer.iceGatheringState === "complete") finish();
            };
            /**
             * Xử lý từng ICE candidate sinh ra: nếu `candidate` rỗng nghĩa là đã hết danh sách;
             * nếu có candidate đầu tiên thì đặt mốc chờ tối đa 800ms để chốt SDP sớm.
             */
            const onCandidate = (event: Event & { candidate?: unknown }) => {
                if (!event.candidate) {
                    finish();
                    return;
                }
                if (!settleTimer) {
                    settleTimer = setTimeout(() => finish(), 150);
                }
            };
            /**
             * Chuyển tín hiệu hủy phiên (`AbortSignal`) thành lỗi để ngắt bước gom ICE ngay lập tức.
             */
            const cancelled = () =>
                finish(new Error("Đã hủy kết nối âm thanh."));
            // Giới hạn tối đa 10 giây cho việc thu thập ICE candidate
            const timer = setTimeout(
                () =>
                    finish(new Error("Không lấy được địa chỉ kết nối WebRTC.")),
                10000,
            );
            peer.addEventListener("icegatheringstatechange", changed);
            peer.addEventListener("icecandidate", onCandidate);
            this.abort.signal.addEventListener("abort", cancelled, {
                once: true,
            });
            // Kiểm tra ngay lúc đăng ký phòng trường hợp abort hoặc complete xảy ra đồng thời
            if (this.abort.signal.aborted) cancelled();
            else changed();
        });
    }
}
