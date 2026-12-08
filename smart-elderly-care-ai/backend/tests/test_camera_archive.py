"""Kiểm thử tích hợp cho API lưu trữ, phát lại, tải xuống và liên kết sự cố video camera."""

import json
import os
import unittest
from datetime import datetime, timezone, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI

from app.api.rest.endpoints.camera import camera_archive as archive
from app.crud.crud_incident import CRUDIncident
from app.models.camera_recording import CameraRecording


# Bộ test bất đồng bộ cho các endpoint lưu trữ và truy xuất recording camera trên S3.
class ArchiveTests(unittest.IsolatedAsyncioTestCase):
    # Khởi tạo FastAPI test app, mock DB, thiết bị camera mẫu và token xác thực ingest.
    async def asyncSetUp(self):
        self.device = SimpleNamespace(id=uuid4(), device_type="CAMERA", house_id=uuid4())
        self.db = SimpleNamespace(get=AsyncMock(return_value=self.device), execute=AsyncMock(), commit=AsyncMock())
        app = FastAPI()
        app.include_router(archive.router, prefix="/archive")
        app.dependency_overrides[archive.viewer] = lambda: (None, (self.device, {}))
        app.dependency_overrides[archive.get_db] = lambda: self.db
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.body = {"id": str(uuid4()), "device_id": str(self.device.id), "kind": "segment",
                     "started_at": datetime.now(timezone.utc).isoformat(), "duration": 2,
                     "size_bytes": 123, "incident_id": None}
        self.body["object_key"] = f"cameras/{self.device.id}/{self.body['id']}.mp4"
        self.token = "x" * 32
        self.env = patch.dict(os.environ, {"VIDEO_INGEST_TOKENS": json.dumps({str(self.device.id): self.token})})
        self.env.start()
        self.headers = {"Authorization": f"Bearer {self.token}"}

    # Dọn dẹp patch biến môi trường và đóng HTTP client sau mỗi test.
    async def asyncTearDown(self):
        self.env.stop()
        await self.http.aclose()

    # Kiểm tra endpoint ingest từ chối yêu cầu thiếu hoặc sai token riêng của camera.
    async def test_ingest_requires_camera_scoped_credential(self):
        response = await self.http.post("/archive", json=self.body)
        self.assertEqual(response.status_code, 401)
        self.db.get.assert_not_called()
        with patch.dict(os.environ, {"VIDEO_INGEST_TOKENS": json.dumps({str(uuid4()): self.token})}):
            self.assertEqual((await self.http.post("/archive", json=self.body, headers=self.headers)).status_code, 401)

    # Kiểm tra từ chối object_key của camera khác, thời lượng không hợp lệ hoặc thiếu múi giờ.
    async def test_ingest_rejects_foreign_keys_and_invalid_duration(self):
        for changes in ({"object_key": "other-camera/private.mp4"}, {"duration": 3}, {"duration": 0}, {"started_at": "2026-10-27T10:00:00"}):
            response = await self.http.post("/archive", json={**self.body, **changes}, headers=self.headers)
            self.assertEqual(response.status_code, 422)

    # Kiểm tra xác minh metadata file MP4 trên S3 và commit bản ghi vào CSDL.
    async def test_ingest_verifies_object_and_acknowledges_commit(self):
        self.db.get.side_effect = [self.device, None]
        self.db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: self.body["id"])
        client = MagicMock()
        client.head_object.return_value = {"ContentLength": 123, "ContentType": "video/mp4"}
        with patch.object(archive.video_storage, "client", return_value=client):
            response = await self.http.post("/archive", json=self.body, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.db.commit.assert_awaited_once()

    # Kiểm tra chấp nhận phân đoạn HLS (.ts) với Content-Type video/mp2t.
    async def test_ingest_accepts_hls_transport_stream_with_matching_content_type(self):
        self.body["object_key"] = self.body["object_key"].replace(".mp4", ".ts")
        self.db.get.side_effect = [self.device, None]
        self.db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: self.body["id"])
        client = MagicMock()
        client.head_object.return_value = {"ContentLength": 123, "ContentType": "video/mp2t"}
        with patch.object(archive.video_storage, "client", return_value=client):
            response = await self.http.post("/archive", json=self.body, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.db.commit.assert_awaited_once()

    # Kiểm tra tính idempotent khi gửi trùng metadata và trả về 409 nếu bị thay đổi kích thước.
    async def test_duplicate_metadata_is_idempotent_but_cannot_be_changed(self):
        recording = SimpleNamespace(**archive.RecordingMetadata(**self.body).model_dump())
        self.db.get.side_effect = [self.device, recording, self.device, recording]
        with patch.object(archive.video_storage, "client") as client:
            self.assertEqual((await self.http.post("/archive", json=self.body, headers=self.headers)).status_code, 200)
            self.assertEqual((await self.http.post("/archive", json={**self.body, "size_bytes": 100}, headers=self.headers)).status_code, 409)
            client.assert_not_called()
        self.db.commit.assert_not_awaited()

    # Kiểm tra chặn phát lại recording thuộc camera khác trước khi tạo presigned URL.
    async def test_playback_rejects_other_camera_before_signing(self):
        self.db.get.return_value = SimpleNamespace(device_id=uuid4())
        with patch.object(archive.video_storage, "client") as client:
            response = await self.http.get(f"/archive/{uuid4()}/playback")
            self.assertEqual(response.status_code, 404)
            client.assert_not_called()

    # Kiểm tra tạo presigned URL ngắn hạn (300s) với header no-store cho playback.
    async def test_playback_uses_saved_key_and_short_lived_url(self):
        self.db.get.return_value = SimpleNamespace(device_id=self.device.id, object_key=self.body["object_key"])
        client = MagicMock()
        client.generate_presigned_url.return_value = "https://s3.example/private"
        with patch.object(archive.video_storage, "client", return_value=client):
            response = await self.http.get(f"/archive/{self.body['id']}/playback")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(client.generate_presigned_url.call_args.kwargs["ExpiresIn"], 300)
        self.assertNotIn("ResponseContentDisposition", client.generate_presigned_url.call_args.kwargs["Params"])

    # Kiểm tra tạo presigned URL đính kèm file tải về và kiểm tra phạm vi sở hữu camera.
    async def test_download_signs_attachment_and_checks_camera_scope(self):
        client = MagicMock()
        client.generate_presigned_url.return_value = "https://s3.example/download"
        with patch.object(archive.video_storage, "client", return_value=client):
            for kind, suffix in (("segment", ".mp4"), ("snapshot", ".jpg")):
                self.db.get.return_value = SimpleNamespace(device_id=self.device.id, object_key=self.body["object_key"], kind=kind)
                response = await self.http.get(f"/archive/{self.body['id']}/playback", params={"download": True})
                self.assertEqual(response.status_code, 200)
                params = client.generate_presigned_url.call_args.kwargs["Params"]
                self.assertEqual(params["Key"], self.body["object_key"])
                self.assertEqual(params["ResponseContentDisposition"], f'attachment; filename="{self.body["id"]}{suffix}"')
            client.reset_mock()
            self.db.get.return_value = SimpleNamespace(device_id=uuid4())
            response = await self.http.get(f"/archive/{self.body['id']}/playback", params={"download": True})
            self.assertEqual(response.status_code, 404)
            client.generate_presigned_url.assert_not_called()

    # Kiểm tra phân trang keyset timeline theo phạm vi camera và báo lỗi 400 nếu after_id không hợp lệ.
    async def test_timeline_keyset_and_camera_scope(self):
        row = CameraRecording(**archive.RecordingMetadata(**self.body).model_dump())
        self.db.execute.return_value = SimpleNamespace(scalars=lambda: [row, row])
        start = datetime.now(timezone.utc) - timedelta(hours=1)
        params = {"start": start.isoformat(), "end": (start + timedelta(hours=1)).isoformat(), "limit": 1}
        response = await self.http.get("/archive", params=params)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["next"]["after_id"], self.body["id"])
        query = self.db.execute.call_args.args[0].compile()
        self.assertIn(self.device.id, query.params.values())
        self.assertEqual((await self.http.get("/archive", params={**params, "after_id": str(uuid4())})).status_code, 400)

    # Kiểm tra gộp các đoạn ghi hình liền kề trong vùng phủ sóng và giữ nguyên khoảng trống lớn.
    async def test_coverage_merges_nearby_segments_and_keeps_gaps(self):
        start = datetime.now(timezone.utc).replace(microsecond=0)
        rows = [(start, 2), (start + timedelta(seconds=4), 2), (start + timedelta(seconds=20), 2)]
        self.db.execute.return_value = SimpleNamespace(all=lambda: rows)
        response = await self.http.get("/archive/coverage", params={
            "start": start.isoformat(), "end": (start + timedelta(hours=1)).isoformat(),
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["items"]), 2)
        self.assertEqual(datetime.fromisoformat(response.json()["items"][0]["end"]), start + timedelta(seconds=6))

    # Kiểm tra CRUDIncident.create_from_edge loại bỏ trường tạm và giữ nguyên ID sự cố từ edge.
    async def test_edge_incident_strips_transport_fields_and_preserves_identity(self):
        crud = CRUDIncident()
        crud.get = AsyncMock(return_value=None)
        crud.create = AsyncMock()
        self.db.execute.return_value = SimpleNamespace(all=lambda: [])
        event_id = str(uuid4())
        await crud.create_from_edge(self.db, {"id": event_id, "device_id": self.device.id,
            "alert_type": "FALL_DETECTED", "alert_level": "HIGH", "message": "Fall",
            "sources": ["camera"], "timestamp": 123, "clip_path": "/tmp/clip.mp4", "snapshots": []})
        payload = crud.create.call_args.args[1]
        self.assertEqual(str(payload["id"]), event_id)
        self.assertEqual(json.loads(payload["sources"]), ["camera"])
        self.assertNotIn("clip_path", payload)

    # Kiểm tra cảnh báo từ edge tự động liên kết với clip/snapshot đã được ingest trước đó.
    async def test_edge_alert_links_media_ingested_before_it(self):
        crud = CRUDIncident()
        crud.get = AsyncMock(return_value=None)
        crud.create = AsyncMock()
        clip_id, snap_id = uuid4(), uuid4()
        self.db.execute.return_value = SimpleNamespace(all=lambda: [(clip_id, "incident"), (snap_id, "snapshot")])
        await crud.create_from_edge(self.db, {"id": str(uuid4()), "device_id": self.device.id, "alert_type": "FALL_DETECTED",
            "video_clip_url": "/recordings/x.mp4", "thumbnail_url": "/recordings/x.jpg"})
        payload = crud.create.call_args.args[1]
        self.assertEqual(payload["video_clip_url"], f"/api/v1/camera/archive/{clip_id}/playback")
        self.assertEqual(payload["thumbnail_url"], f"/api/v1/camera/archive/{snap_id}/playback")

    # Kiểm tra khi ingest clip và snapshot sự cố thì cập nhật URL playback thay thế placeholder cục bộ.
    async def test_ingest_updates_incident_media_over_local_placeholder(self):
        incident_id = str(uuid4())
        incident = SimpleNamespace(video_clip_url="/recordings/old.mp4", thumbnail_url="/recordings/old.jpg")
        self.db.get.side_effect = [self.device, None, incident, self.device, None, incident]
        self.db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: uuid4())
        client = MagicMock()
        with patch.object(archive.video_storage, "client", return_value=client):
            clip_id = str(uuid4())
            client.head_object.return_value = {"ContentLength": 123, "ContentType": "video/mp4"}
            res1 = await self.http.post("/archive", headers=self.headers, json={
                **self.body, "id": clip_id, "kind": "incident", "duration": 5.0,
                "incident_id": incident_id, "object_key": f"incidents/{self.device.id}/{clip_id}.mp4",
            })
            self.assertEqual(res1.status_code, 200)
            self.assertEqual(incident.video_clip_url, f"/api/v1/camera/archive/{clip_id}/playback")

            snap_id = str(uuid4())
            client.head_object.return_value = {"ContentLength": 123, "ContentType": "image/jpeg"}
            res2 = await self.http.post("/archive", headers=self.headers, json={
                **self.body, "id": snap_id, "kind": "snapshot", "duration": 0,
                "incident_id": incident_id, "object_key": f"incidents/{self.device.id}/{snap_id}.jpg",
            })
            self.assertEqual(res2.status_code, 200)
            self.assertEqual(incident.thumbnail_url, f"/api/v1/camera/archive/{snap_id}/playback")

    # Kiểm tra lưu snapshot và clip thủ công từ edge lên S3 và tạo bản ghi tương ứng.
    async def test_save_manual_snapshot_and_clip_to_s3(self):
        added = []
        self.db.add = lambda row: added.append(row)
        client = MagicMock()
        client.generate_presigned_url.return_value = "https://s3.example/signed"
        with patch.object(archive, "_fetch_edge_bytes", new=AsyncMock(return_value=b"\xff\xd8\xff\xe0jpeg")), \
             patch.object(archive.video_storage, "client", return_value=client):
            res_snap = await self.http.post("/archive/snapshot")
        self.assertEqual(res_snap.status_code, 201)
        self.assertEqual(res_snap.json()["kind"], "manual_snapshot")
        self.assertEqual(added[-1].kind, "manual_snapshot")
        self.assertTrue(added[-1].object_key.startswith(f"manual/{self.device.id}/"))
        client.put_object.assert_called_once()

        with patch.object(archive, "_fetch_edge_bytes", new=AsyncMock(return_value=b"mp4-bytes")), \
             patch.object(archive.video_storage, "client", return_value=client):
            res_clip = await self.http.post("/archive/clip", json={"file_name": "SD_c_1700000000_60s.mp4", "duration": 60})
        self.assertEqual(res_clip.status_code, 201)
        self.assertEqual(res_clip.json()["kind"], "manual_clip")
        self.assertEqual(added[-1].kind, "manual_clip")
        self.assertTrue(added[-1].object_key.startswith(f"manual/{self.device.id}/"))
