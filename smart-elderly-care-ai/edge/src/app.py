"""
TỔNG QUAN FILE: app.py (edge/src)
- Vai trò: Lớp điều phối trung tâm (`EdgeApp`) của Edge Gateway trên Orange Pi 5 / mini-PC.
- Ai gọi / Nơi sử dụng: Khởi tạo và chạy từ `edge/src/main.py`.
- Luồng dữ liệu: Khởi tạo 3 driver (`CameraDriver`, `ThermalAMG8833Driver`, `BLEBandDriver`), 2 model AI (`PoseDetector`, `SoundClassifier`), bộ hợp nhất (`DecisionMatrix`, `VideoRingBuffer`) và 4 dịch vụ (`MQTTClient`, `LocalSpeaker`, `RTSPStreamer`, `AlertDispatcher`) -> chạy các vòng lặp `asyncio` song song.
"""

import asyncio
import logging
import time
from pathlib import Path

from src.ai.audio.sound_classifier import AudioAlertEvent, SoundClassifier
from src.ai.vision.pose_detector import PoseDetector, PoseResult
from src.drivers.ble_band import BLEBandDriver, VitalReading
from src.drivers.camera import CameraDriver
from src.drivers.thermal_amg8833 import ThermalAMG8833Driver
from src.fusion.decision_matrix import DecisionMatrix, SensorSignals
from src.fusion.ring_buffer import VideoRingBuffer
from src.services.alert_dispatcher import AlertDispatcher
from src.services.local_speaker import LocalSpeaker
from src.services.local_stream import RTSPStreamer
from src.services.mqtt_client import MQTTClient

logger = logging.getLogger("EdgeApp")


class EdgeApp:
    """
    Orchestrator trung tâm của Edge Gateway trên Orange Pi 5.

    Áp dụng Dependency Injection: tất cả dependencies được khởi tạo
    tại đây và truyền vào nhau, không có global state.

    Pipeline:
        1. Khởi tạo drivers (Camera, BLE, Thermal)
        2. Khởi tạo AI models (PoseDetector, SoundClassifier)
        3. Khởi tạo Fusion engine (DecisionMatrix, RingBuffer)
        4. Khởi tạo Services (MQTT, Speaker, RTSP, AlertDispatcher)
        5. Chạy vòng lặp inference song song (asyncio)
        6. Graceful shutdown khi nhận tín hiệu dừng

    Usage:
        app = EdgeApp(config)
        await app.start()
    """

    def __init__(self, config: dict) -> None:
        """Khởi tạo cấu hình ứng dụng edge, các driver cảm biến, model AI, bộ fusion và service MQTT/RTSP/loa."""
        self.config = config
        self._shutdown_event = asyncio.Event()
        self._signals = SensorSignals()
        self._last_motion_time: float = time.time()
        self._last_audio_alert_at: float = 0.0

        # ---- Drivers ----
        self.camera   = CameraDriver(config["camera"])
        self.thermal  = ThermalAMG8833Driver(config["thermal"])
        self.ble_band = BLEBandDriver(config["ble"])

        # ---- AI Models ----
        self.pose_detector    = PoseDetector(config["ai"]["vision"])
        self.sound_classifier = SoundClassifier(config["ai"]["audio"])

        # ---- Fusion ----
        fusion_cfg = {**config["fusion"], "thresholds": config["thresholds"]}
        self.decision_matrix = DecisionMatrix(fusion_cfg)
        self.ring_buffer = VideoRingBuffer(
            duration_sec=config["fusion"]["ring_buffer_duration_sec"],
            fps=config["camera"]["fps"],
        )

        # ---- Services ----
        self.mqtt_client = MQTTClient(config["mqtt"])
        self.speaker     = LocalSpeaker(config["speaker"])
        self.rtsp_stream = RTSPStreamer({
            **config["streaming"],
            "fps": config["camera"]["fps"],
        })
        # AlertDispatcher điều phối alert thay vì để trong EdgeGateway
        self.alert_dispatcher = AlertDispatcher(
            mqtt_client=self.mqtt_client,
            speaker=self.speaker,
            ring_buffer=self.ring_buffer,
            camera=self.camera,
        )

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    async def start(self) -> None:
        """Khởi động toàn bộ Edge Gateway."""
        logger.info("=== Edge Gateway đang khởi động ===")

        self.camera.start()
        self.thermal.initialize()
        self.pose_detector.load_model()
        self.sound_classifier.load_model()
        self.mqtt_client.connect()

        if self.config["streaming"]["enabled"]:
            res = self.config["camera"]["resolution"]
            self.rtsp_stream.start(res["width"], res["height"])

        await asyncio.gather(
            self._vision_loop(),
            self._thermal_loop(),
            self._ble_loop(),
            self._heartbeat_loop(),
            self.sound_classifier.start(self._on_audio_alert),
            self.speaker.run_scheduled_reminders(
                self.config["speaker"].get("reminder_schedule", [])
            ),
        )

    async def stop(self) -> None:
        """Tắt toàn bộ Edge Gateway sạch sẽ."""
        logger.info("=== Edge Gateway đang dừng ===")
        self._shutdown_event.set()
        self.sound_classifier.stop()
        await asyncio.to_thread(self.camera.stop)
        self.mqtt_client.disconnect()
        self.rtsp_stream.stop()
        self.pose_detector.release()
        await self.ble_band.disconnect()
        self.thermal.close()
        logger.info("=== Edge Gateway đã dừng ===")

    # ------------------------------------------------------------------
    # Sensor Loops
    # ------------------------------------------------------------------

    async def _vision_loop(self) -> None:
        """Vòng lặp chính: Đọc frame → Inference → Decision."""
        logger.info("[Vision] Loop bắt đầu.")
        fps = self.config["camera"]["fps"]
        interval = 1.0 / fps

        while not self._shutdown_event.is_set():
            frame = self.camera.get_latest_frame()
            if frame is None:
                await asyncio.sleep(interval)
                continue

            self.ring_buffer.push(frame)

            result = await asyncio.get_event_loop().run_in_executor(
                None, self.pose_detector.detect, frame
            )

            if self.config["streaming"]["enabled"]:
                stream_frame = (
                    result.anonymized_frame
                    if result.anonymized_frame is not None
                    else frame
                )
                self.rtsp_stream.push_frame(stream_frame)

            # Cập nhật sensor signals
            self._signals.fall_detected_camera       = result.is_fall_detected
            self._signals.immobility_detected_camera = result.is_immobile_detected
            self._signals.fall_confidence            = result.confidence
            self._signals.person_count               = result.person_count

            if result.person_count > 0:
                self._last_motion_time = time.time()
                self._signals.last_motion_time = self._last_motion_time

            # Publish telemetry MQTT
            telemetry_data = self._build_telemetry(result)
            self.mqtt_client.publish_telemetry(telemetry_data)

            # Đánh giá Decision Matrix và phát cảnh báo nếu cần
            await self._evaluate_and_alert()
            await asyncio.sleep(interval)

    async def _thermal_loop(self) -> None:
        """Vòng lặp đọc cảm biến nhiệt AMG8833."""
        interval = self.config["thermal"]["poll_interval_sec"]
        while not self._shutdown_event.is_set():
            _, max_temp = self.thermal.read_thermal_grid()
            if max_temp is not None:
                self._signals.max_skin_temp = max_temp
                self.mqtt_client.publish_telemetry({"skin_temp_max": max_temp})
            await asyncio.sleep(interval)

    async def _ble_loop(self) -> None:
        """Vòng lặp đồng bộ liên tục Nhịp tim & SpO2 qua Mi Fitness Cloud (Đồng hồ -> Điện thoại -> Mini PC mỗi 5-10s)."""
        if not self.config["ble"]["enabled"]:
            return

        # Giới hạn tối thiểu 5.0s cho Cloud Sync để tránh spam API Xiaomi Cloud khi BLE cục bộ chạy 1-2s.
        interval = max(5.0, float(self.config["ble"].get("cloud_poll_interval_sec", 5.0)))
        logger.info("[BLE Cloud Sync] Bắt đầu quét dữ liệu đồng hồ mỗi %.1f giây...", interval)

        # Cập nhật chỉ số nhịp tim, SpO2 vào tín hiệu hợp nhất nội bộ và đẩy telemetry lên MQTT broker
        def on_vital(reading: VitalReading) -> None:
            self._signals.heart_rate = reading.heart_rate
            self._signals.spo2       = reading.spo2
            self.mqtt_client.publish_telemetry({
                "heart_rate": reading.heart_rate,
                "spo2":       reading.spo2,
            })

        from scripts.stream_xiaomi_band7 import fetch_xiaomi_cloud_vitals

        while not self._shutdown_event.is_set():
            # Bọc lời gọi đồng bộ Mi Fitness Cloud trong thread riêng và bắt lỗi mạng tránh treo vòng lặp BLE
            try:
                cloud_vitals = await asyncio.to_thread(fetch_xiaomi_cloud_vitals)
                if cloud_vitals.get("latest_hr"):
                    on_vital(
                        VitalReading(
                            heart_rate=cloud_vitals["latest_hr"],
                            spo2=cloud_vitals.get("latest_spo2") or 98,
                            timestamp=float(cloud_vitals.get("latest_time") or time.time()),
                        )
                    )
            except Exception as exc:
                logger.warning("[BLE Cloud Sync] Lỗi đồng bộ: %s", exc)
            await asyncio.sleep(interval)

    async def _heartbeat_loop(self) -> None:
        """Gửi heartbeat lên cloud mỗi 60 giây."""
        while not self._shutdown_event.is_set():
            self.mqtt_client.publish_heartbeat()
            await asyncio.sleep(60)

    # ------------------------------------------------------------------
    # Alert Evaluation
    # ------------------------------------------------------------------

    async def _on_audio_alert(self, event: AudioAlertEvent) -> None:
        """Cập nhật tín hiệu âm thanh khẩn cấp vào SensorSignals để hợp nhất với Camera AI."""
        self._signals.emergency_sound_detected = True
        self._signals.audio_class = event.class_name
        self._signals.audio_confidence = float(event.confidence)
        self._last_audio_alert_at = time.time()
        await self._evaluate_and_alert()

    async def _evaluate_and_alert(self) -> None:
        """Gọi DecisionMatrix; nếu có alert thì delegate sang AlertDispatcher."""
        # Hết hạn tín hiệu âm thanh sau 10s để tránh dính trạng thái khẩn cấp cũ ở các chu kỳ sau
        if self._signals.emergency_sound_detected and (time.time() - self._last_audio_alert_at) > 10.0:
            self._signals.emergency_sound_detected = False
            self._signals.audio_class = None
            self._signals.audio_confidence = 0.0
        decision = self.decision_matrix.evaluate(self._signals)
        if decision is None:
            return
        await self.alert_dispatcher.dispatch(decision)

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    def _build_telemetry(self, result: PoseResult) -> dict:
        """Xây dựng dict telemetry từ kết quả PoseDetector."""
        data: dict = {
            "person_count":      result.person_count,
            "fall_detected":     result.is_fall_detected,
            "immobile_detected": result.is_immobile_detected,
            "confidence":        round(result.confidence, 2),
        }
        if result.tracks:
            primary = result.tracks[0]
            state_val = getattr(primary.posture_state, "value", str(primary.posture_state))
            data["primary_activity"] = state_val
            data["adl_stats"] = {
                "activity":             state_val,
                "sitting_duration_sec": round(primary.adl_stats.sitting_duration_sec, 1),
                "standing_duration_sec": round(primary.adl_stats.standing_duration_sec, 1),
                "lying_duration_sec":   round(primary.adl_stats.lying_duration_sec, 1),
                "drinking_count":       primary.adl_stats.drinking_count,
                "sedentary_warning":    primary.adl_stats.sedentary_warning,
            }
            data["tracks"] = [
                {
                    "track_id":             t.track_id,
                    "state":                getattr(t.posture_state, "value", str(t.posture_state)),
                    "activity_duration_sec": round(time.time() - t.state_enter_time, 1),
                    "sedentary_warning":    t.adl_stats.sedentary_warning,
                }
                for t in result.tracks
            ]
        return data
