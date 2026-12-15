/**
 * Kiểm thử điều phối Talk/Call, quyền truyền mic và đóng audio theo vòng đời màn hình.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const source = ts.transpileModule(
    readFileSync(join(__dirname, "../hooks/useCameraIntercom.ts"), "utf8"),
    {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            esModuleInterop: true,
        },
    },
).outputText;

/**
 * Giả lập React và session audio để kiểm thử hook intercom.
 * @param control - Quyền quản lý camera của người dùng giả.
 * @returns Bộ render, kết nối giả và các session đã tạo.
 */
function harness(control = true, apiOverrides = {}) {
    const audio = { recording: false, stops: 0, sent: [] };
    const slots = [];
    const effects = [];
    const sessions = [];
    let cursor = 0;
    /**
     * So sánh dependencies để giả lập useEffect/useCallback.
     * @param a - Danh sách dependency trước đó.
     * @param b - Danh sách dependency mới.
     * @returns true nếu các dependency không thay đổi.
     */
    const equalDeps = (a, b) => a && b.every((value, i) => value === a[i]);
    const react = {
        useState(initial) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = initial;
            return [
                slots[index],
                (value) => {
                    slots[index] =
                        typeof value === "function"
                            ? value(slots[index])
                            : value;
                },
            ];
        },
        useRef(initial) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = { current: initial };
            return slots[index];
        },
        useCallback(callback, deps) {
            const index = cursor++;
            if (!equalDeps(slots[index]?.deps, deps))
                slots[index] = { callback, deps };
            return slots[index].callback;
        },
        useEffect(effect, deps) {
            const index = cursor++;
            if (!equalDeps(slots[index]?.deps, deps))
                effects.push(() => {
                    slots[index]?.cleanup?.();
                    slots[index] = { deps, cleanup: effect() };
                });
        },
    };
    class Session {
        constructor(options) {
            this.options = options;
            this.closed = false;
            sessions.push(this);
        }
        start() {
            this.options.onState("connecting");
            return Promise.resolve();
        }
        close() {
            this.closed = true;
        }
        setMicEnabled(enabled) {
            this.mic = enabled;
        }
        setSpeakerEnabled(enabled) {
            this.speaker = enabled;
        }
        setSpeakerVolume(volume) {
            this.volume = volume;
        }
        setOnState(cb) {
            this.options.onState = cb;
        }
        isAlive() {
            return !this.closed;
        }
    }
    const recorder = {
        uri: "file:///talk.m4a",
        prepareToRecordAsync: async () => {},
        record: () => {
            audio.recording = true;
        },
        stop: async () => {
            audio.recording = false;
            audio.stops++;
        },
    };
    const clock = { now: 1000 };
    const modules = {
        react,
        "react-native": { Alert: { alert: () => {} }, Platform: { OS: "android" } },
        "expo-audio": {
            RecordingPresets: { HIGH_QUALITY: { android: {} } },
            requestRecordingPermissionsAsync: async () => ({ granted: true }),
            setAudioModeAsync: async () => {},
            useAudioRecorder: () => recorder,
        },
        axios: { isAxiosError: () => false },
        "../../../services/camera": {
            cameraApi: {
                talk: async (form) => void audio.sent.push(form),
                transcribeTalk: async () => ({ data: { text: "Mẹ ơi uống thuốc nhé" } }),
                ...apiOverrides,
            },
        },
        "../services/intercomPlatform": {
            createIntercomPlatform: () => ({}),
            isIntercomSupported: () => true,
        },
        "../services/intercomSession": { IntercomSession: Session },
    };
    const exports = {};
    vm.runInNewContext(source, {
        exports,
        Error,
        FormData,
        Date: { now: () => clock.now },
        setTimeout,
        clearTimeout,
        require: (name) => {
            assert.ok(name in modules, name);
            return modules[name];
        },
    });
    const connection = {
        active: true,
        privacy: false,
        status: {
            id: "camera-1",
            device_id: "TAPO_1",
            connected: true,
            can_control: control,
        },
    };
    /**
     * Chạy lại hook intercom và thực thi các effect được lên lịch.
     * @returns Trạng thái và callback hiện tại của hook.
     */
    const render = () => {
        cursor = 0;
        const value = exports.useCameraIntercom(connection, "camera-1");
        effects.splice(0).forEach((effect) => effect());
        return value;
    };
    render();
    return { render, connection, sessions, audio, clock };
}

test("hold to talk closes the mic before playing, then shows the transcript", async () => {
    let recordingWhilePlaying;
    const h = harness(true, {
        talk: async () => {
            recordingWhilePlaying = h.audio.recording;
        },
    });
    const listen = h.sessions[0];
    await h.render().startTalk();
    assert.equal(listen.closed, true); // mic không thu tiếng camera
    assert.equal(h.audio.recording, true);
    assert.equal(h.render().talkStatus, "Đang nghe bạn nói…");
    h.clock.now += 2000;
    await h.render().endTalk();
    assert.equal(recordingWhilePlaying, false); // loa kêu khi mic đã tắt -> không hú
    assert.equal(h.render().transcript, "Mẹ ơi uống thuốc nhé");
    assert.equal(h.render().talkStatus, "Đã phát ra loa camera");
    assert.equal(h.sessions.length, 2); // tự nghe lại camera
    assert.equal(h.render().mode, "listen");
});

test("early release, short tap and privacy never send a recording", async () => {
    const early = harness();
    const starting = early.render().startTalk();
    await early.render().endTalk();
    await starting;
    assert.equal(early.audio.recording, false);
    assert.equal(early.render().mode, null);

    const tap = harness();
    await tap.render().startTalk();
    tap.clock.now += 100;
    await tap.render().endTalk();
    assert.equal(tap.render().talkStatus, "Hãy giữ nút lâu hơn khi nói.");

    const hidden = harness();
    await hidden.render().startTalk();
    hidden.clock.now += 2000;
    hidden.connection.privacy = true;
    hidden.render();
    await hidden.render().endTalk();
    assert.equal(hidden.audio.stops, 1);

    for (const h of [early, tap, hidden]) assert.equal(h.audio.sent.length, 0);
});

test("speaker failure is shown while the transcript is kept", async () => {
    const h = harness(true, {
        talk: async () => {
            throw new Error("Loa camera bận");
        },
    });
    await h.render().startTalk();
    h.clock.now += 2000;
    await h.render().endTalk();
    assert.equal(h.render().talkStatus, "Loa camera bận");
    assert.equal(h.render().transcript, "Mẹ ơi uống thuốc nhé");
});

test("backgrounding and privacy changes stop active audio", () => {
    for (const change of [
        (c) => {
            c.active = false;
        },
        (c) => {
            c.privacy = true;
        },
    ]) {
        const h = harness();
        h.render().toggleCall();
        const callSession = h.sessions.at(-1);
        callSession.options.onState("connected");
        change(h.connection);
        h.render();
        assert.equal(callSession.closed, true);
        assert.equal(h.render().mode, null);
        assert.equal(h.render().speakerEnabled, false);
    }
});

test("viewer can listen but cannot create a microphone session", () => {
    const h = harness(false);
    const before = h.sessions.length;
    h.render().toggleCall();
    assert.equal(h.sessions.length, before);
    assert.equal(h.render().state, "error");
    h.render().toggleSpeaker();
    const listenSession = h.sessions.at(-1);
    assert.equal(listenSession.options.mode, "listen");
    assert.equal(listenSession.mic, false);
    h.render().toggleSpeaker();
    assert.equal(listenSession.closed, true);
});

test("revoking manage permission closes the transmitting session", () => {
    const h = harness();
    h.render().toggleCall();
    const callSession = h.sessions.at(-1);
    h.connection.status.can_control = false;
    h.render();
    assert.equal(callSession.closed, true);
    assert.equal(h.render().micEnabled, false);
});

test("mic and speaker toggles affect the live call independently", () => {
    const h = harness();
    h.render().toggleCall();
    const callSession = h.sessions.at(-1);
    h.render().toggleMic();
    assert.equal(callSession.mic, false);
    assert.equal(callSession.speaker, true);
    h.render().toggleSpeaker();
    assert.equal(callSession.speaker, false);
    h.render().toggleCall();
    assert.equal(callSession.closed, true);
});

test("listen session is parked muted on blur and adopted immediately on re-focus", () => {
    const h = harness();
    const listenSession = h.sessions[0];
    listenSession.options.onState("connected");
    assert.equal(h.render().state, "connected");
    assert.equal(listenSession.speaker, true);

    h.connection.active = false;
    h.render();
    const blurred = h.render();
    assert.equal(listenSession.closed, false);
    assert.equal(listenSession.speaker, false);
    assert.equal(blurred.state, "idle");

    h.connection.active = true;
    h.render();
    const resumed = h.render();
    assert.equal(h.sessions.length, 1);
    assert.equal(listenSession.speaker, true);
    assert.equal(resumed.state, "connected");
    assert.equal(resumed.mode, "listen");
});
