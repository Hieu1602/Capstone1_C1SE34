"""
TỔNG QUAN FILE: test_camera_proxy.py

- Vai trò:
  Kiểm thử phân quyền, proxy điều khiển, cấp ticket phát media và giao tiếp WebRTC intercom (nghe/nói)
  cho camera giám sát mà không cần camera vật lý hay cơ sở dữ liệu thật.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Module mục tiêu: `app.api.rest.endpoints.camera.camera` (router proxy, hàm `access`, `authenticated`, `client`, `intercom_client`).
  + Mock sử dụng: FastAPI `dependency_overrides`, `httpx.ASGITransport` và `httpx.MockTransport`
    giả lập server camera phía sau (upstream) & dịch vụ go2rtc intercom, `AsyncMock`/`Mock` cho DB/permissions,
    `patch.dict('os.environ')` giả lập `CAMERA_EXTRA_SOURCES`, `CAMERA_DEVICE_ID`, `CAMERA_PAIRING_CODE`.

- Các nhóm test case chính:
  1. Ticket & Media Proxy: giới hạn `quality` và `resource` trong JWT ticket (401/422/400), kiểm tra lại quyền
     khi phát media (403), proxy ảnh snapshot `no-store` và hỗ trợ `HEAD`/`Range` (206) cho clip MP4.
  2. Điều khiển & Đa nguồn camera: chặn người chỉ xem điều khiển PTZ/privacy/recordings/video-mode (403),
     chọn đúng upstream cho `CAMERA_EXTRA_SOURCES`, ẩn camera không có quyền ở `/sources`, chặn fallback (404).
  3. Ghép nối & Token: từ chối mã ghép nối sai (403), thiết bị đã có chủ (409), ghép mới tạo vào nhà mặc định (201),
     từ chối token demo giả (401).
  4. Intercom WebRTC: người chỉ xem được phép nghe (`listen`/`recvonly`) nhưng bị chặn nói (403), chặn mở mic
     hoặc video ở chế độ nghe (403/400), chặn khi bật chế độ riêng tư (409), và che giấu thông tin mật khẩu khi upstream lỗi (502).
"""
import asyncio
import time
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException
from jose import jwt

from app.api.rest.endpoints.camera import camera
from app.core.config import settings


# Bộ kiểm thử bất đồng bộ cho các endpoint proxy, ticket và intercom của camera.
class CameraProxyTests(unittest.IsolatedAsyncioTestCase):
    """Bộ kiểm thử bất đồng bộ cho các endpoint proxy, cấp ticket media, ghép nối và intercom camera."""

    # Kiểm tra ticket media gắn chặt tham số chất lượng và từ chối chất lượng sai.
    async def test_quality_is_scoped_in_media_ticket(self):
        """Kiểm thử ticket media khóa chặt `quality=720p`, từ chối sửa sang `1080p` (401) và `4k` (422)."""
        response = await self.http.post('/camera/ticket', json={'resource': 'live.mjpg', 'quality': '720p'})
        self.assertEqual(response.status_code, 200)
        path = response.json()['path']
        self.assertIn('&quality=720p', path)
        # Sửa query quality trên URL khác với claim trong JWT ticket -> 401
        self.assertEqual((await self.http.get(path.replace('quality=720p', 'quality=1080p'))).status_code, 401)
        # Giá trị quality không nằm trong danh sách cho phép -> Pydantic 422
        self.assertEqual((await self.http.post('/camera/ticket', json={'resource': 'live.mjpg', 'quality': '4k'})).status_code, 422)

    # Kiểm tra đổi chế độ video yêu cầu quyền quản lý thiết bị và mode hợp lệ.
    async def test_video_mode_requires_manage_and_valid_mode(self):
        """Kiểm thử `POST /camera/video-mode` chặn 403 khi thiếu `can_manage_devices` và 422 nếu mode sai."""
        self.assertEqual((await self.http.post('/camera/video-mode', json={'mode': 'night'})).status_code, 403)
        self.permissions['can_manage_devices'] = True
        with patch.object(camera, 'forward', new=AsyncMock(return_value={'mode': 'night'})) as forward:
            response = await self.http.post('/camera/video-mode', json={'mode': 'night'})
            self.assertEqual(response.json(), {'mode': 'night'})
            forward.assert_awaited_once_with('/video-mode', {'mode': 'night'})
            self.assertEqual((await self.http.post('/camera/video-mode', json={'mode': 'invalid'})).status_code, 422)

    # Kiểm tra nguồn camera phụ sử dụng đúng upstream URL và tham số camera_id riêng.
    async def test_extra_source_uses_its_own_upstream(self):
        """Kiểm thử cấu hình `CAMERA_EXTRA_SOURCES` định tuyến đúng upstream và ẩn mật khẩu."""
        source_id = str(self.device.id)
        config = {source_id: {'url': 'http://second-camera:8090', 'username': 'viewer', 'password': 'private'}}
        with patch.dict('os.environ', {'CAMERA_EXTRA_SOURCES': json.dumps(config)}):
            with patch.object(camera, 'forward', new=AsyncMock(return_value={'mode': 'day'})) as forward:
                response = await self.http.get('/camera/video-mode', params={'camera_id': source_id})
                self.assertEqual(response.json(), {'mode': 'day'})
                forward.assert_awaited_once_with('/video-mode', None, camera_id=source_id)
            upstream = camera.client(source_id)
            self.assertEqual(str(upstream.base_url), 'http://second-camera:8090')
            await upstream.aclose()
            # Nguồn phụ chưa cấu hình intercom URL thì gọi intercom_client phải báo HTTPException
            with self.assertRaises(HTTPException):
                camera.intercom_client(source_id)

    # Kiểm tra endpoint danh sách nguồn ẩn các camera không có quyền truy cập.
    async def test_sources_hide_cameras_without_house_permission(self):
        """Kiểm thử `GET /camera/sources` lọc bỏ camera bị 403 và không làm lộ password cấu hình."""
        self.app.dependency_overrides[camera.authenticated] = lambda: self.user
        allowed, denied = str(uuid4()), str(uuid4())
        config = {denied: {'url': 'http://second-camera:8090', 'username': 'viewer', 'password': 'private'}}
        # Hàm giả lập kiểm tra quyền camera ném HTTP 403 cho camera bị từ chối nhằm xác minh endpoint sources ẩn nguồn trái phép.
        async def access(user, db, camera_id=None):
            """Giả lập ném HTTP 403 với `camera_id == denied` và cho phép các nguồn hợp lệ khác."""
            # Kiểm tra camera_id trùng camera bị từ chối quyền để ném HTTP 403 giúp xác nhận danh sách nguồn không lộ camera.
            if camera_id == denied:
                raise HTTPException(403, 'denied')
            return self.device, self.permissions
        with patch.dict('os.environ', {'CAMERA_DEVICE_ID': allowed, 'CAMERA_EXTRA_SOURCES': json.dumps(config)}), patch.object(camera, 'access', side_effect=access):
            result = await self.http.get('/camera/sources')
            self.assertEqual(result.json(), [{'id': str(self.device.id), 'name': self.device.name}])
            self.assertNotIn('private', result.text)

    # Kiểm tra ticket media camera phụ chuyển tiếp đúng upstream và chất lượng.
    async def test_extra_media_ticket_uses_selected_house_and_upstream(self):
        """Kiểm thử ticket media cho camera phụ định tuyến qua `MockTransport` tới đúng host `second-camera`."""
        source_id = str(self.device.id)
        config = {source_id: {'url': 'http://second-camera:8090', 'username': 'viewer', 'password': 'private'}}
        # MockTransport xác minh request đi đúng host second-camera và tham số quality 720p rồi trả khung hình JPEG giả lập.
        def upstream(request):
            """Giả lập phản hồi ảnh JPEG từ upstream camera phụ sau khi xác nhận host và `quality`."""
            self.assertEqual(request.url.host, 'second-camera')
            self.assertEqual(request.url.params['quality'], '720p')
            return httpx.Response(200, content=b'frame', headers={'content-type': 'image/jpeg'})
        # Hàm giả lập trả về httpx.AsyncClient gắn MockTransport kiểm tra camera_id khớp nguồn phụ được chọn khi phát media qua ticket.
        def client(camera_id):
            """Kiểm tra `camera_id` khớp nguồn phụ trước khi trả `AsyncClient` dùng `MockTransport`."""
            self.assertEqual(camera_id, source_id)
            return httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://second-camera:8090')
        with patch.dict('os.environ', {'CAMERA_EXTRA_SOURCES': json.dumps(config)}):
            ticket = await self.http.post('/camera/ticket', json={'resource': 'live.mjpg', 'quality': '720p'})
            with patch.object(camera.crud_user, 'get', new=AsyncMock(return_value=self.user)), patch.object(camera, 'access', new=AsyncMock(return_value=(self.device, self.permissions))) as access, patch.object(camera, 'client', side_effect=client):
                response = await self.http.get(ticket.json()['path'])
                self.assertEqual(response.content, b'frame')
                access.assert_awaited_once_with(self.user, None, camera_id=source_id)

    # Kiểm tra camera_id không tồn tại trả lỗi 404 thay vì dùng camera mặc định.
    async def test_unknown_source_cannot_fall_back_to_default(self):
        """Kiểm thử truyền `camera_id` không tồn tại ném 404 ngay, không fallback sang camera mặc định."""
        db = SimpleNamespace(get=AsyncMock())
        with patch.dict('os.environ', {'CAMERA_EXTRA_SOURCES': '{}', 'CAMERA_DEVICE_ID': str(uuid4())}):
            with self.assertRaises(HTTPException) as caught:
                await camera.access(self.user, db, camera_id=str(uuid4()))
            self.assertEqual(caught.exception.status_code, 404)
            db.get.assert_not_awaited()

    # Khởi tạo ứng dụng FastAPI test, user mẫu, thiết bị camera và client HTTP giả lập.
    async def asyncSetUp(self):
        """Thiết lập FastAPI test app, user đang hoạt động, thiết bị camera và quyền xem mặc định."""
        self.app = FastAPI()
        self.app.include_router(camera.router, prefix="/camera")
        self.user = SimpleNamespace(id=uuid4(), is_active=True)
        self.device = SimpleNamespace(id=uuid4(), device_id="TAPO_SERIAL", house_id=uuid4(), name="C200C", device_type="CAMERA", is_online=True)
        self.permissions = {"can_view_camera": True, "can_manage_devices": False}
        self.app.dependency_overrides[camera.viewer] = lambda: (self.user, (self.device, self.permissions))
        self.app.dependency_overrides[camera.get_db] = lambda: None
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")

    # Đóng HTTP client bất đồng bộ sau mỗi ca kiểm thử của CameraProxyTests.
    async def asyncTearDown(self):
        """Đóng HTTP client sau mỗi ca kiểm thử."""
        await self.http.aclose()

    # Kiểm tra tài khoản chỉ xem bị từ chối với mã 403 khi điều khiển camera.
    async def test_viewer_cannot_control(self):
        """Kiểm thử người dùng chỉ có quyền xem bị chặn 403 với các lệnh PTZ, privacy và recordings."""
        for path, body in (("ptz", {"x": 10}), ("privacy", {"enabled": True}), ("recordings", {"seconds": 30})):
            response = await self.http.post('/camera/' + path, json=body)
            self.assertEqual(response.status_code, 403)

    # Kiểm tra metadata camera trả về đầy đủ cả mã device_id lẫn id thiết bị.
    async def test_metadata_contains_both_device_identifiers(self):
        """Kiểm thử `GET /camera` trả về đủ cả `device_id` phần cứng lẫn UUID `id` trong CSDL."""
        with patch.object(camera, 'forward', new=AsyncMock(return_value={'connected': True})):
            response = await self.http.get('/camera')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['device_id'], 'TAPO_SERIAL')
            self.assertEqual(response.json()['id'], str(self.device.id))

    # Kiểm tra quyền quản lý gửi lệnh PTZ hợp lệ và từ chối tham số sai.
    async def test_control_and_validation(self):
        """Kiểm thử user có `can_manage_devices=True` gửi lệnh PTZ hợp lệ (200) và chặn giá trị ngoài biên (422)."""
        self.permissions['can_manage_devices'] = True
        with patch.object(camera, 'forward', new=AsyncMock(return_value={"result": {"ok": True}})) as forward:
            response = await self.http.post('/camera/ptz', json={"x": 10, "y": -10})
            self.assertEqual(response.status_code, 200)
            forward.assert_awaited_once_with('/ptz', {"x": 10, "y": -10})
            # Các giá trị vượt biên (31), kiểu boolean (True) hay chuỗi ("10") đều phải bị Pydantic chặn 422
            for value in (31, True, "10"):
                self.assertEqual((await self.http.post('/camera/ptz', json={"x": value})).status_code, 422)

    # Kiểm tra ticket media giới hạn tài nguyên, từ chối token hết hạn và URL lạ.
    async def test_ticket_scope_and_expiry(self):
        """Kiểm thử phạm vi tài nguyên trên ticket: đổi path -> 401, ticket hết hạn -> 401, URL ngoài -> 400."""
        response = await self.http.post('/camera/ticket', json={"resource": "snapshot.jpg"})
        path = response.json()['path']
        token = path.split('ticket=')[1]
        # Dùng ticket của snapshot.jpg để xin live.mjpg -> 401
        self.assertEqual((await self.http.get('/camera/media/live.mjpg', params={'ticket': token})).status_code, 401)
        expired = jwt.encode({'sub': str(self.user.id), 'resource': 'snapshot.jpg', 'type': 'camera_media', 'exp': int(time.time())-10}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
        self.assertEqual((await self.http.get('/camera/media/snapshot.jpg', params={'ticket': expired})).status_code, 401)
        # Chặn SSRF nếu resource là URL http nội bộ
        self.assertEqual((await self.http.post('/camera/ticket', json={'resource': 'http://internal/secret'})).status_code, 400)

    # Kiểm tra hàm access trả về lỗi 403 khi người dùng không có quyền xem camera.
    async def test_cross_house_denied(self):
        """Kiểm thử `camera.access` ném 403 khi `can_view_camera=False` (người thuộc nhà khác)."""
        db = SimpleNamespace(get=AsyncMock(side_effect=[self.device, SimpleNamespace(id=self.device.house_id)]))
        with patch.dict('os.environ', {'CAMERA_DEVICE_ID': str(self.device.id)}), patch.object(camera.crud_house, 'get_user_permissions', new=AsyncMock(return_value={'can_view_camera': False})):
            with self.assertRaises(HTTPException) as caught:
                await camera.access(self.user, db)
            self.assertEqual(caught.exception.status_code, 403)

    # Kiểm tra endpoint media xác thực lại quyền và trả về 403 nếu bị thu hồi.
    async def test_media_rechecks_permissions(self):
        """Kiểm thử ngay cả khi ticket còn hạn, nếu quyền vừa bị thu hồi thì proxy media vẫn trả 403."""
        response = await self.http.post('/camera/ticket', json={'resource': 'snapshot.jpg'})
        with patch.object(camera.crud_user, 'get', new=AsyncMock(return_value=self.user)), patch.object(camera, 'access', new=AsyncMock(side_effect=HTTPException(403, 'revoked'))):
            self.assertEqual((await self.http.get(response.json()['path'])).status_code, 403)

    # Kiểm tra proxy ảnh snapshot trả về đúng dữ liệu JPEG và header cache no-store.
    async def test_snapshot_proxy(self):
        """Kiểm thử proxy ảnh `snapshot.jpg` chuyển tiếp dữ liệu JPEG từ upstream kèm `no-store`."""
        response = await self.http.post('/camera/ticket', json={'resource': 'snapshot.jpg'})
        # MockTransport xác minh proxy snapshot gọi đúng đường dẫn /snapshot.jpg và trả về dữ liệu ảnh JPEG mẫu.
        def upstream(request):
            """Giả lập upstream camera trả về ảnh JPEG khi nhận đúng đường dẫn `/snapshot.jpg`."""
            self.assertEqual(request.url.path, '/snapshot.jpg')
            return httpx.Response(200, content=b'jpeg-test', headers={'content-type': 'image/jpeg'})
        with patch.object(camera.crud_user, 'get', new=AsyncMock(return_value=self.user)), patch.object(camera, 'access', new=AsyncMock(return_value=(self.device, self.permissions))), patch.object(camera, 'client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://camera')):
            result = await self.http.get(response.json()['path'])
            self.assertEqual(result.content, b'jpeg-test')
            self.assertEqual(result.headers['cache-control'], 'no-store')

    # Kiểm tra proxy video ghi hình hỗ trợ HEAD và chuyển tiếp header Range.
    async def test_recording_head_and_range_headers_are_forwarded(self):
        """Kiểm thử proxy file ghi hình hỗ trợ `HEAD` (`Accept-Ranges: bytes`) và `GET Range` (206 Partial Content)."""
        response = await self.http.post('/camera/ticket', json={'resource': 'recordings/clip.mp4'})
        # MockTransport kiểm tra yêu cầu Range bytes=0-3 trên clip MP4 để trả mã 206 Partial Content hoặc toàn bộ 200.
        def upstream(request):
            """Giả lập upstream video hỗ trợ header `Range` (trả 206) hoặc tải đầy đủ (trả 200)."""
            self.assertEqual(request.url.path, '/recordings/clip.mp4')
            if request.headers.get('range') == 'bytes=0-3':
                return httpx.Response(206, content=b'0123', headers={
                    'content-type': 'video/mp4',
                    'content-range': 'bytes 0-3/10',
                    'content-length': '4',
                })
            return httpx.Response(200, content=b'0123456789', headers={
                'content-type': 'video/mp4',
                'content-length': '10',
            })
        with patch.object(camera.crud_user, 'get', new=AsyncMock(return_value=self.user)), patch.object(camera, 'access', new=AsyncMock(return_value=(self.device, self.permissions))), patch.object(camera, 'client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://camera')):
            head_res = await self.http.head(response.json()['path'])
            self.assertEqual(head_res.status_code, 200)
            self.assertEqual(head_res.headers['accept-ranges'], 'bytes')
            self.assertEqual(head_res.headers['content-length'], '10')
            self.assertEqual(head_res.content, b'')
            range_res = await self.http.get(response.json()['path'], headers={'Range': 'bytes=0-3'})
            self.assertEqual(range_res.status_code, 206)
            self.assertEqual(range_res.headers['content-range'], 'bytes 0-3/10')
            self.assertEqual(range_res.content, b'0123')

    # Kiểm tra ghép nối từ chối sai mã 403 và thiết bị đã sở hữu 409.
    async def test_pairing_code_and_existing_owner(self):
        """Kiểm thử `POST /camera/pair` trả 403 nếu sai mã ghép nối và 409 nếu camera đã thuộc nhà khác."""
        self.app.dependency_overrides[camera.authenticated] = lambda: self.user
        db = SimpleNamespace(get=AsyncMock(return_value=self.device))
        self.app.dependency_overrides[camera.get_db] = lambda: db
        no_kit = patch.object(camera.device_kits, 'find_kit', new=AsyncMock(return_value=None))
        with no_kit, patch.dict('os.environ', {'CAMERA_PAIRING_CODE': 'a' * 32, 'CAMERA_DEVICE_ID': str(self.device.id)}):
            self.assertEqual((await self.http.post('/camera/pair', json={'code': 'b' * 32})).status_code, 403)
            self.assertEqual((await self.http.post('/camera/pair', json={'code': 'a' * 32})).status_code, 409)
            # Camera thuộc bộ thiết bị chưa có chủ: không cho ghép lẻ, phải quét mã vạch.
            db.get.return_value = None
            camera.device_kits.find_kit.return_value = SimpleNamespace()
            self.assertEqual((await self.http.post('/camera/pair', json={'code': 'a' * 32})).status_code, 409)

    # Kiểm tra ghép nối thành công tạo mới thiết bị vào nhà mặc định của chủ.
    async def test_pairing_creates_device_in_owner_house(self):
        """Kiểm thử ghép nối camera mới thành công (201) sẽ tự gắn `owner_id` và `house_id` mặc định."""
        self.app.dependency_overrides[camera.authenticated] = lambda: self.user
        from unittest.mock import Mock
        db = SimpleNamespace(get=AsyncMock(return_value=None), add=Mock(), commit=AsyncMock())
        self.app.dependency_overrides[camera.get_db] = lambda: db
        house = SimpleNamespace(id=uuid4(), owner_id=self.user.id)
        with patch.dict('os.environ', {'CAMERA_PAIRING_CODE': 'a' * 32, 'CAMERA_DEVICE_ID': str(self.device.id)}), patch.object(camera.crud_house, 'get_or_create_default_house', new=AsyncMock(return_value=house)), patch.object(camera.device_kits, 'find_kit', new=AsyncMock(return_value=None)):
            response = await self.http.post('/camera/pair', json={'code': 'a' * 32})
            self.assertEqual(response.status_code, 201)
            self.assertEqual(db.add.call_args.args[0].owner_id, self.user.id)
            self.assertEqual(db.add.call_args.args[0].house_id, house.id)

    # Kiểm tra hàm authenticated từ chối token demo giả bằng ngoại lệ HTTP 401.
    async def test_demo_token_rejected(self):
        """Kiểm thử hàm `camera.authenticated` không cho phép dùng token giả dạng `fake-jwt-token-demo` (401)."""
        with self.assertRaises(HTTPException) as caught:
            await camera.authenticated('fake-jwt-token-demo', self.user)
        self.assertEqual(caught.exception.status_code, 401)

    # Tạo payload SDP mẫu cho yêu cầu kết nối âm thanh WebRTC intercom theo chế độ.
    def audio_offer(self, mode="talk", direction="sendonly"):
        """Helper tạo payload WebRTC SDP offer âm thanh mẫu theo chế độ (`talk`/`listen`) và hướng media."""
        return {"camera_id": str(self.device.id), "mode": mode,
                "sdp": f"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 8\r\na={direction}\r\n"}

    # Kiểm tra người chỉ xem bị chặn nói 403 nhưng vẫn nghe intercom thành công.
    async def test_intercom_viewer_can_listen_but_cannot_talk(self):
        """Kiểm thử viewer bị chặn khi gửi offer `talk` (403) nhưng nghe `listen` thành công và lọc trường thừa."""
        self.assertEqual((await self.http.post('/camera/intercom/offer', json=self.audio_offer())).status_code, 403)
        offer = self.audio_offer("listen", "recvonly")
        # MockTransport xác nhận lời gọi WebRTC intercom tới /api/webrtc mang tham số tapo_intercom và kèm trường bí mật để kiểm tra lọc.
        def upstream(request):
            """Giả lập go2rtc `/api/webrtc` trả SDP answer kèm trường `secret` để kiểm tra bộ lọc output."""
            self.assertEqual(request.url.path, '/api/webrtc')
            self.assertEqual(request.url.params['src'], 'tapo_intercom')
            return httpx.Response(200, json={"type": "answer", "sdp": "v=0\r\nm=audio 9 RTP/SAVPF 8\r\na=sendonly\r\n", "secret": "not-returned"})
        with patch.object(camera, 'forward', new=AsyncMock(return_value={"result": {"enabled": "off"}})), patch.object(camera, 'intercom_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://audio')):
            response = await self.http.post('/camera/intercom/offer', json=offer)
            self.assertEqual(response.status_code, 200)
            # Đảm bảo API chỉ trả về đúng {"type", "sdp"}, không lộ trường "secret" của upstream
            self.assertEqual(set(response.json()), {"type", "sdp"})

    # Kiểm tra người có quyền quản lý thiết bị gửi offer nói intercom thành công.
    async def test_intercom_owner_can_talk(self):
        """Kiểm thử người dùng có quyền quản lý (`can_manage_devices=True`) gửi offer nói `talk` thành công (200)."""
        self.permissions['can_manage_devices'] = True
        # Giả lập chế độ riêng tư đang tắt và go2rtc trả lời WebRTC answer hợp lệ
        with patch.object(camera, 'forward', new=AsyncMock(return_value={"result": {"enabled": "off"}})), patch.object(camera, 'intercom_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, json={"type": "answer", "sdp": "v=0\r\nm=audio 9 RTP/SAVPF 8\r\na=recvonly\r\n"})), base_url='http://audio')):
            self.assertEqual((await self.http.post('/camera/intercom/offer', json=self.audio_offer())).status_code, 200)

    # Kiểm tra intercom chặn khi bật chế độ riêng tư 409 hoặc sai camera_id 404.
    async def test_intercom_privacy_and_wrong_camera(self):
        """Kiểm thử intercom từ chối khi camera đang bật privacy mode (409) hoặc sai `camera_id` (404)."""
        self.permissions['can_manage_devices'] = True
        offer = self.audio_offer()
        with patch.object(camera, 'forward', new=AsyncMock(return_value={"result": {"enabled": "on"}})), patch.object(camera, 'intercom_client') as upstream:
            self.assertEqual((await self.http.post('/camera/intercom/offer', json=offer)).status_code, 409)
            offer['camera_id'] = str(uuid4())
            self.assertEqual((await self.http.post('/camera/intercom/offer', json=offer)).status_code, 404)
            upstream.assert_not_called()

    # Kiểm tra chế độ nghe intercom từ chối SDP chứa micro gửi lên hoặc kênh video.
    async def test_intercom_rejects_video_and_microphone_in_listen_mode(self):
        """Kiểm thử chế độ `listen` chặn mọi SDP đòi gửi âm thanh (`sendonly`/`sendrecv` -> 403) hoặc video (400)."""
        for direction in ('sendonly', 'sendrecv'):
            offer = self.audio_offer('listen', direction)
            self.assertEqual((await self.http.post('/camera/intercom/offer', json=offer)).status_code, 403)
        offer = self.audio_offer('listen', 'recvonly')
        offer['sdp'] += 'a=sendrecv\r\n'
        self.assertEqual((await self.http.post('/camera/intercom/offer', json=offer)).status_code, 403)
        # Chèn dòng m=video vào SDP -> sai định dạng media cho phép -> 400
        offer['sdp'] = offer['sdp'].replace('m=audio', 'm=video')
        self.assertEqual((await self.http.post('/camera/intercom/offer', json=offer)).status_code, 400)

    # Kiểm tra lỗi upstream intercom trả mã 502 và không lộ thông tin xác thực.
    async def test_intercom_upstream_errors_do_not_expose_credentials(self):
        """Kiểm thử lỗi 500 từ upstream được chuyển thành 502 Bad Gateway và che giấu URL/mật khẩu camera."""
        offer = self.audio_offer('listen', 'recvonly')
        # Giả lập upstream trả lỗi 500 chứa thông tin nhạy cảm 'tapo://secret@camera'
        with patch.object(camera, 'forward', new=AsyncMock(return_value={"result": {"enabled": "off"}})), patch.object(camera, 'intercom_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(500, text='tapo://secret@camera')), base_url='http://audio')):
            response = await self.http.post('/camera/intercom/offer', json=offer)
            self.assertEqual(response.status_code, 502)
            self.assertNotIn('secret', response.text)

    async def test_speaker_errors_hide_internal_urls_and_report_clean_status(self):
        """Kiểm thử lỗi 502 từ loa upstream được trích xuất gọn, không lộ URL nội bộ hay credentials."""
        self.permissions['can_manage_devices'] = True
        req = httpx.Request('POST', 'http://host.docker.internal:8090/speaker/play')
        resp = httpx.Response(502, json={'error': 'Camera Tapo (192.168.1.8) từ chối xác thực tapo://secret@192.168.1.8'}, request=req)
        status_err = httpx.HTTPStatusError('502 Bad Gateway', request=req, response=resp)

        with patch('app.services.camera_speaker.speak_to_camera', new=AsyncMock(side_effect=status_err)):
            r1 = await self.http.post('/camera/speaker/speak', json={'text': 'Đến giờ uống thuốc'})
            self.assertEqual(r1.status_code, 502)
            self.assertNotIn('host.docker.internal', r1.text)
            self.assertNotIn('secret', r1.text)
            self.assertIn('Camera Tapo', r1.text)

        conn_err = httpx.ConnectError('connection refused', request=req)
        with patch('app.services.camera_speaker.speak_to_camera', new=AsyncMock(side_effect=conn_err)):
            r2 = await self.http.post('/camera/speaker/speak', json={'text': 'Đến giờ uống thuốc'})
            self.assertEqual(r2.status_code, 503)
            self.assertNotIn('host.docker.internal', r2.text)

    async def test_hold_to_talk_filters_noise_and_requires_permission(self):
        """Nhấn giữ để nói: chỉ người có quyền; âm phát ra loa phải đã lọc ù/rít và là MP3."""
        import io, math, struct, wave
        rate, buf = 16000, io.BytesIO()
        with wave.open(buf, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
            # 2 giây chỉ có ù 60Hz và rít 6kHz, không có giọng nói.
            w.writeframes(b''.join(struct.pack('<h', int(6000 * (math.sin(2 * math.pi * 60 * i / rate) + math.sin(2 * math.pi * 6000 * i / rate)))) for i in range(rate * 2)))
        files = {'file': ('talk.wav', buf.getvalue(), 'audio/wav')}
        play = AsyncMock(return_value={'ok': True})
        with patch('app.services.camera_speaker.speak_to_camera', new=play):
            self.assertEqual((await self.http.post('/camera/speaker/talk', files=files)).status_code, 403)
            self.permissions['can_manage_devices'] = True
            self.assertEqual((await self.http.post('/camera/speaker/talk', files=files)).status_code, 200)
            bad = {'file': ('x.m4a', b'#EXTM3U\nhttp://127.0.0.1/secret', 'audio/mp4')}
            self.assertEqual((await self.http.post('/camera/speaker/talk', files=bad)).status_code, 422)
        play.assert_awaited_once()
        mp3 = play.await_args.kwargs['voice_mp3']
        proc = await asyncio.create_subprocess_exec('ffmpeg', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', 'pipe:1', stdin=-1, stdout=-1)
        pcm, _ = await proc.communicate(mp3)
        tail = [abs(v) for (v,) in struct.iter_unpack('<h', pcm[len(pcm) // 2:])]
        self.assertLess(max(tail), 200)  # đầu vào đỉnh ~12000

    async def test_talk_transcript_comes_from_camera_service(self):
        """Văn bản lấy từ dịch vụ camera; dịch vụ lỗi thì báo 503 gọn."""
        self.permissions['can_manage_devices'] = True
        files = {'file': ('talk.m4a', b'audio', 'audio/mp4')}
        for upstream, code in ((httpx.Response(200, json={'text': 'Mẹ ơi'}), 200), (httpx.Response(503), 503)):
            sent = []
            fake = httpx.AsyncClient(transport=httpx.MockTransport(lambda req, r=upstream, log=sent: log.append(req) or r), base_url='http://cam')
            with patch.object(camera, 'client', return_value=fake):
                response = await self.http.post('/camera/speaker/transcribe', files=files)
            self.assertEqual(response.status_code, code)
            if code == 200:
                self.assertEqual(response.json(), {'text': 'Mẹ ơi'})
                self.assertEqual(sent[0].headers['content-type'], 'audio/mp4')  # middleware camera chỉ nhận loại này

    async def test_intercom_listen_heals_stale_ip_via_live_status(self):
        """Kiểm thử chế độ listen tự cập nhật IP RTSP live từ /status khi IP trong DB bị cũ."""
        offer = self.audio_offer('listen', 'recvonly')
        self.device.config = SimpleNamespace(
            has_two_way_audio=True,
            stream_url='rtsp://admin123:admin123@192.168.10.51:554/stream1',
            extra_settings={},
        )
        seen_urls = []
        webrtc_calls = {'n': 0}

        def audio_handler(request: httpx.Request) -> httpx.Response:
            seen_urls.append(str(request.url))
            if request.url.path == '/api/webrtc':
                webrtc_calls['n'] += 1
                if webrtc_calls['n'] == 1:
                    return httpx.Response(500, text='dial tcp 192.168.10.51:554: i/o timeout')
                return httpx.Response(200, json={'type': 'answer', 'sdp': 'v=0\r\n'})
            return httpx.Response(200, json={'ok': True})

        def cam_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={'host': '192.168.1.6'})

        with patch.object(camera, 'forward', new=AsyncMock(return_value={'result': {'enabled': 'off'}})), \
             patch.object(camera, 'intercom_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(audio_handler), base_url='http://audio')), \
             patch.object(camera, 'client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(cam_handler), base_url='http://cam')):
            res = await self.http.post('/camera/intercom/offer', json=offer)
            self.assertEqual(res.status_code, 200)
            self.assertTrue(any('192.168.1.6' in u for u in seen_urls))


if __name__ == '__main__':
    unittest.main()
