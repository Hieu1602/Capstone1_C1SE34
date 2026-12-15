"""Kiểm thử xử lý cảnh báo MQTT đa worker tránh mất broadcast WebSocket khi đụng IntegrityError."""
import asyncio
import json
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from sqlalchemy.exc import IntegrityError

from app.api.websockets.vitals_ws import alert_clients
from app.services.mqtt.mqtt_handlers import create_mqtt_handlers
from app.services.redis import redis_service


class _SessionCtx:
    """Async context manager giả lập AsyncSessionFactory()."""

    def __init__(self, session):
        self._session = session

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, exc_type, exc, tb):
        return False


class MqttHandlersMultiWorkerTests(unittest.IsolatedAsyncioTestCase):
    """Kiểm chứng worker tạo mới vs worker gặp IntegrityError đồng thời."""

    async def _run_handle_alert(self, payload: dict):
        loop = asyncio.get_running_loop()
        captured = []

        def _capture(coro, _loop):
            captured.append(coro)
            return MagicMock()

        with patch("app.services.mqtt.mqtt_handlers.asyncio.run_coroutine_threadsafe", side_effect=_capture):
            _, handle_alert = create_mqtt_handlers(loop)
            handle_alert(payload)

        self.assertEqual(len(captured), 1)
        await captured[0]

    def _make_incident(self, event_id, device_id):
        return SimpleNamespace(
            id=event_id,
            device_id=device_id,
            house_id=None,
            alert_type="FALL_DETECTED",
            alert_level="CRITICAL",
            message="🚨 CẢNH BÁO TÉ NGÃ: Phát hiện té ngã!",
            notes=json.dumps({"patient_name": "Nguyễn Văn A"}),
            video_clip_url="/recordings/test.mp4",
            thumbnail_url="/recordings/test.jpg",
            created_at=datetime.now(timezone.utc),
        )

    async def test_primary_worker_commits_triggers_side_effects_and_broadcasts_ws(self):
        event_id = uuid4()
        device_id = uuid4()
        incident = self._make_incident(event_id, device_id)
        payload = {
            "id": str(event_id),
            "device_id": str(device_id),
            "alert_type": "FALL_DETECTED",
            "alert_level": "CRITICAL",
            "patient_name": "Nguyễn Văn A",
            "notes": json.dumps({"fusion": {"watch": {"abnormal": True}, "watch_device_id": str(uuid4())}}),
        }

        session = MagicMock()
        session.execute = AsyncMock()
        session.commit = AsyncMock()
        session.rollback = AsyncMock()
        session.get = AsyncMock(return_value=None)
        ws_client = MagicMock()
        ws_client.send_text = AsyncMock()

        old_clients = list(alert_clients)
        alert_clients.clear()
        alert_clients.append(ws_client)
        try:
            with (
                patch("app.core.database.AsyncSessionFactory", return_value=_SessionCtx(session)),
                patch("app.crud.crud_vital.crud_vital.resolve_device_uuid", new=AsyncMock(return_value=device_id)),
                patch("app.services.vitals.fall_watch_fusion.fuse_fall_with_watch", new=AsyncMock(return_value=True)),
                patch("app.crud.crud_incident.crud_incident.get", new=AsyncMock(return_value=None)),
                patch("app.crud.crud_incident.crud_incident.create_from_edge", new=AsyncMock(return_value=incident)),
                patch.object(redis_service, "invalidate_incidents_cache", new=AsyncMock()) as mock_inval,
                patch("app.api.rest.endpoints.camera.camera.extra_sources", return_value={}),
                patch("app.api.rest.endpoints.camera.camera.forward", new=AsyncMock()) as mock_siren,
                patch("app.services.escalation_service.get_fall_escalation_delay", return_value=45),
                patch("app.services.escalation_service.schedule_auto_escalation") as mock_esc,
                patch("app.api.websockets.vitals_ws.manager.broadcast_to_device", new=AsyncMock()) as mock_dev_ws,
            ):
                await self._run_handle_alert(payload)

            session.commit.assert_awaited_once()
            mock_inval.assert_awaited_once()
            mock_siren.assert_awaited_once_with("/alarm", {"trigger": True}, camera_id=None)
            mock_esc.assert_called_once_with(event_id, 45)
            mock_dev_ws.assert_awaited_once()
            ws_client.send_text.assert_awaited_once()
            sent = json.loads(ws_client.send_text.call_args.args[0])
            self.assertEqual(sent["type"], "ALERT_NEW")
            self.assertEqual(sent["alert_type"], "FALL_DETECTED")
        finally:
            alert_clients.clear()
            alert_clients.extend(old_clients)

    async def test_losing_worker_integrity_error_still_broadcasts_ws_without_duplicate_side_effects(self):
        event_id = uuid4()
        device_id = uuid4()
        incident = self._make_incident(event_id, device_id)
        payload = {
            "id": str(event_id),
            "device_id": str(device_id),
            "alert_type": "FALL_DETECTED",
            "alert_level": "CRITICAL",
            "patient_name": "Nguyễn Văn A",
            "notes": json.dumps({"fusion": {"watch": {"abnormal": True}}}),
        }

        session = MagicMock()
        session.execute = AsyncMock()
        session.commit = AsyncMock(side_effect=IntegrityError("dup", {}, Exception("pk_incidents")))
        session.rollback = AsyncMock()
        session.get = AsyncMock(return_value=None)
        ws_client = MagicMock()
        ws_client.send_text = AsyncMock()

        old_clients = list(alert_clients)
        alert_clients.clear()
        alert_clients.append(ws_client)
        try:
            with (
                patch("app.core.database.AsyncSessionFactory", return_value=_SessionCtx(session)),
                patch("app.crud.crud_vital.crud_vital.resolve_device_uuid", new=AsyncMock(return_value=device_id)),
                patch("app.services.vitals.fall_watch_fusion.fuse_fall_with_watch", new=AsyncMock(return_value=True)),
                patch("app.crud.crud_incident.crud_incident.get", new=AsyncMock(return_value=incident)),
                patch("app.crud.crud_incident.crud_incident.create_from_edge", new=AsyncMock(return_value=incident)),
                patch.object(redis_service, "invalidate_incidents_cache", new=AsyncMock()) as mock_inval,
                patch("app.api.rest.endpoints.camera.camera.extra_sources", return_value={}),
                patch("app.api.rest.endpoints.camera.camera.forward", new=AsyncMock()) as mock_siren,
                patch("app.services.escalation_service.get_fall_escalation_delay", return_value=45),
                patch("app.services.escalation_service.schedule_auto_escalation") as mock_esc,
                patch("app.api.websockets.vitals_ws.manager.broadcast_to_device", new=AsyncMock()) as mock_dev_ws,
                patch("app.services.notification.fcm_service.FCMService") as mock_fcm,
            ):
                await self._run_handle_alert(payload)

            session.rollback.assert_awaited_once()
            mock_inval.assert_not_awaited()
            mock_siren.assert_not_awaited()
            mock_esc.assert_not_called()
            mock_fcm.assert_not_called()
            mock_dev_ws.assert_awaited_once()
            ws_client.send_text.assert_awaited_once()
            sent = json.loads(ws_client.send_text.call_args.args[0])
            self.assertEqual(sent["type"], "ALERT_NEW")
            self.assertEqual(sent["data"]["id"], str(event_id))
        finally:
            alert_clients.clear()
            alert_clients.extend(old_clients)


if __name__ == "__main__":
    unittest.main()
