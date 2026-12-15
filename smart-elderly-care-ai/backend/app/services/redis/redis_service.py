"""
TỔNG QUAN FILE: redis_service.py (services/redis)
- Vai trò: Dịch vụ trung tâm giao tiếp Redis cho bộ nhớ đệm siêu tốc (<1ms), theo dõi trạng thái online thiết bị (TTL heartbeat), hàng đợi cảnh báo gần nhất, quản lý phiên JWT và cache danh sách.
- Ai gọi / Nơi sử dụng: WebSocket `vitals_ws.py`, `crud_incident.py`, `crud/doctor/*`, `deps.py` và các endpoint dashboard.
- Luồng dữ liệu: Đọc/ghi JSON với TTL lên Redis thông qua `get_redis()` -> tự cập nhật set thiết bị online (`devices:online_set`) -> cache/invalidate danh sách sự cố và bệnh nhân.
"""

import json
import logging
import time
from typing import Any, Dict, List, Optional

from redis.asyncio import Redis

from app.core.database import get_redis

logger = logging.getLogger(__name__)


class RedisService:
    """
    Lớp dịch vụ trung tâm tương tác với Redis cho toàn bộ Backend.
    Tất cả các hàm đều là bất đồng bộ (async/await) để đạt hiệu năng tối đa.
    """

    def __init__(self):
        """Thiết lập các hằng số TTL cho cache sinh hiệu (24h), heartbeat online (60s) và số cảnh báo lưu RAM tối đa (50)."""
        # Thời gian sống mặc định (TTL) tính bằng giây
        self.TTL_VITALS_CACHE = 86400       # 24 giờ cho bản tin sinh hiệu mới nhất
        self.TTL_DEVICE_HEARTBEAT = 60      # 60 giây (quá thời gian này coi như thiết bị offline)
        self.MAX_RECENT_ALERTS = 50        # Giữ tối đa 50 cảnh báo gần nhất trong RAM

    async def _client(self) -> Redis:
        """Lấy Redis connection instance từ connection pool chung."""
        return await get_redis()

    # ==========================================================================
    # 1. QUẢN LÝ CHỈ SỐ SINH HIỆU TỨC THỜI (LATEST VITALS CACHE)
    # ==========================================================================

    async def set_latest_vitals(self, device_id: str, data: Dict[str, Any]) -> bool:
        """Lưu bản tin sinh hiệu mới nhất của `device_id` vào Redis (kèm timestamp) và làm mới trạng thái online.

        Tham số:
            device_id: Mã định danh thiết bị (key lưu ở `device:{device_id}:vitals`).
            data: Dict chỉ số nhịp tim, SpO2, nhiệt độ, cảnh báo...
        Trả về:
            `True` nếu ghi Redis thành công, `False` nếu gặp lỗi kết nối.
        """
        # Bắt lỗi kết nối hoặc ghi Redis khi lưu chỉ số sinh hiệu mới nhất và cập nhật heartbeat, trả False để không sập luồng.
        try:
            r = await self._client()
            key = f"device:{device_id}:vitals"
            
            # Bổ sung thời gian cập nhật vào payload
            payload = dict(data)
            payload["cached_at"] = time.time()
            payload["cached_at_iso"] = time.strftime("%Y-%m-%d %H:%M:%S")

            # Chuyển thành JSON string và lưu vào Redis kèm hạn sử dụng (TTL)
            json_str = json.dumps(payload, ensure_ascii=False)
            await r.set(key, json_str, ex=self.TTL_VITALS_CACHE)

            # Đồng thời cập nhật trạng thái thiết bị là ONLINE
            await self.set_device_heartbeat(device_id)

            logger.debug("[Redis] Đã cache vitals cho device=%s", device_id)
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi set_latest_vitals (device=%s): %s", device_id, exc)
            return False

    async def get_latest_vitals(self, device_id: str) -> Optional[Dict[str, Any]]:
        """
        Lấy nhanh chỉ số sinh hiệu mới nhất từ Redis Cache.
        Độ trễ trung bình < 1ms, không chạm vào đĩa cứng của TimescaleDB.
        
        Returns:
            Dict dữ liệu nếu tìm thấy trong cache, hoặc None nếu cache miss.
        """
        # Bắt lỗi đọc hoặc giải mã JSON từ Redis khi lấy sinh hiệu mới nhất, trả None để hệ thống fallback về cơ sở dữ liệu.
        try:
            r = await self._client()
            key = f"device:{device_id}:vitals"
            cached = await r.get(key)
            if cached:
                return json.loads(cached)
            return None
        except Exception as exc:
            logger.error("[Redis] Lỗi khi get_latest_vitals (device=%s): %s", device_id, exc)
            return None

    # ==========================================================================
    # 2. THEO DÕI TRẠNG THÁI ONLINE / OFFLINE (HEARTBEAT & LIVENESS)
    # ==========================================================================

    async def set_device_heartbeat(self, device_id: str) -> bool:
        """
        Ghi nhận nhịp tim thiết bị (Heartbeat).
        Mỗi khi nhận tín hiệu từ Edge Hub, gia hạn thêm TTL 60 giây.
        """
        # Bắt lỗi Redis khi ghi trạng thái ONLINE kèm TTL 60 giây và cập nhật tập thiết bị đang hoạt động.
        try:
            r = await self._client()
            status_key = f"device:{device_id}:status"
            
            # Ghi nhận trạng thái ONLINE có thời hạn 60s
            await r.set(status_key, "ONLINE", ex=self.TTL_DEVICE_HEARTBEAT)

            # Đưa device_id vào tập hợp danh sách các thiết bị đang online
            await r.sadd("devices:online_set", device_id)

            # Ghi lại mốc thời gian nhận heartbeat cuối cùng
            await r.hset("devices:last_seen", device_id, time.strftime("%Y-%m-%d %H:%M:%S"))
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi set_device_heartbeat (device=%s): %s", device_id, exc)
            return False

    async def is_device_online(self, device_id: str) -> bool:
        """
        Kiểm tra xem thiết bị hiện tại có đang hoạt động (Online) hay không.
        Nếu key hết hạn (TTL = 0) nghĩa là thiết bị đã ngắt kết nối.
        """
        # Bắt lỗi Redis khi kiểm tra khóa trạng thái thiết bị, trả False coi như thiết bị ngoại tuyến nếu mất kết nối.
        try:
            r = await self._client()
            status_key = f"device:{device_id}:status"
            val = await r.get(status_key)
            return val == "ONLINE"
        except Exception as exc:
            logger.error("[Redis] Lỗi khi is_device_online (device=%s): %s", device_id, exc)
            return False

    async def get_online_devices(self) -> List[str]:
        """
        Lấy danh sách tất cả các device_id đang thực sự Online.
        Hàm sẽ tự động dọn dẹp các thiết bị đã hết hạn khỏi set.
        """
        # Bắt lỗi Redis khi duyệt tập thiết bị online và dọn thiết bị hết TTL, trả danh sách rỗng nếu Redis gặp sự cố.
        try:
            r = await self._client()
            all_devices = await r.smembers("devices:online_set")
            active_devices = []

            for dev in all_devices:
                dev_id: str = dev.decode("utf-8") if isinstance(dev, bytes) else dev
                # Kiểm tra xem key status còn sống không
                if await self.is_device_online(dev_id):
                    active_devices.append(dev_id)
                else:
                    # Nếu key đã mất, dọn sạch khỏi set
                    await r.srem("devices:online_set", dev_id)

            return active_devices
        except Exception as exc:
            logger.error("[Redis] Lỗi khi get_online_devices: %s", exc)
            return []

    # ==========================================================================
    # 3. HÀNG ĐỢI SỰ CỐ & CẢNH BÁO KHẨN CẤP (RECENT ALERTS)
    # ==========================================================================

    async def push_recent_alert(self, alert_data: Dict[str, Any]) -> bool:
        """
        Đẩy một cảnh báo mới (té ngã, nhịp tim nguy hiểm...) vào đầu danh sách Redis.
        Giới hạn danh sách tối đa MAX_RECENT_ALERTS phần tử để tránh tràn RAM.
        
        Key lưu trữ:
            alerts:recent (List kiểu Redis)
        """
        # Bắt lỗi Redis khi đẩy cảnh báo khẩn cấp mới vào đầu danh sách giới hạn 50 mục để tránh gián đoạn luồng cảnh báo.
        try:
            r = await self._client()
            key = "alerts:recent"
            
            payload = dict(alert_data)
            if "timestamp" not in payload:
                payload["timestamp"] = time.time()
                payload["time_str"] = time.strftime("%Y-%m-%d %H:%M:%S")

            json_str = json.dumps(payload, ensure_ascii=False)
            
            # LPUSH: Đẩy vào đầu danh sách (mới nhất nằm trên cùng)
            await r.lpush(key, json_str)

            # LTRIM: Chỉ giữ lại 50 tin mới nhất (cắt bỏ tin cũ từ index 50 trở đi)
            await r.ltrim(key, 0, self.MAX_RECENT_ALERTS - 1)

            logger.info("[Redis] Đã lưu cảnh báo khẩn cấp vào Redis list: %s", payload.get("alert_type"))
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi push_recent_alert: %s", exc)
            return False

    async def get_recent_alerts(self, limit: int = 10) -> List[Dict[str, Any]]:
        """
        Lấy danh sách các sự cố khẩn cấp gần nhất từ Redis RAM.
        
        Args:
            limit: Số lượng bản ghi cần lấy (mặc định 10, tối đa 50)
        """
        # Bắt lỗi Redis khi truy xuất danh sách cảnh báo khẩn cấp gần nhất, trả mảng rỗng thay vì ném ngoại lệ ra API.
        try:
            r = await self._client()
            key = "alerts:recent"
            # LRANGE: Lấy từ index 0 đến limit - 1
            raw_list = await r.lrange(key, 0, min(limit, self.MAX_RECENT_ALERTS) - 1)
            
            results = []
            for item in raw_list:
                # Bỏ qua phần tử cảnh báo JSON bị hỏng trong Redis list để không làm mất toàn bộ các cảnh báo hợp lệ còn lại.
                try:
                    results.append(json.loads(item))
                except Exception:
                    continue
            return results
        except Exception as exc:
            logger.error("[Redis] Lỗi khi get_recent_alerts: %s", exc)
            return []

    # ==========================================================================
    # 4. TRUYỀN TIN PUB/SUB (PUBLISH / SUBSCRIBE)
    # ==========================================================================

    async def publish_vital_update(self, device_id: str, data: Dict[str, Any]) -> int:
        """
        Phát bản tin sinh hiệu tới kênh Pub/Sub.
        Tất cả các worker Backend đang lắng nghe kênh này sẽ nhận được data.
        
        Channel: channel:vitals:{device_id}
        """
        # Bắt lỗi Redis Pub/Sub khi phát bản tin cập nhật sinh hiệu theo thiết bị, trả về 0 người nhận nếu thất bại.
        try:
            r = await self._client()
            channel = f"channel:vitals:{device_id}"
            message = json.dumps(data, ensure_ascii=False)
            receivers_count = await r.publish(channel, message)
            return receivers_count
        except Exception as exc:
            logger.error("[Redis] Lỗi khi publish_vital_update: %s", exc)
            return 0

    # ==========================================================================
    # 5. THỐNG KÊ HỆ THỐNG (METRICS & SYSTEM STATS)
    # ==========================================================================

    async def get_system_stats(self) -> Dict[str, Any]:
        """
        Lấy thông tin chẩn đoán kỹ thuật từ Redis Server:
        - Số lượng keys đang lưu
        - Dung lượng RAM đang chiếm dụng
        - Uptime và số kết nối
        """
        # Bắt lỗi Redis khi thu thập thông số bộ nhớ, kết nối và tỷ lệ hit cache, trả trạng thái error thay vì sập endpoint.
        try:
            r = await self._client()
            info = await r.info()
            dbsize = await r.dbsize()
            online_devs = await self.get_online_devices()
            hits = int(info.get("keyspace_hits", 0) or 0)
            misses = int(info.get("keyspace_misses", 0) or 0)
            total_ops = hits + misses
            hit_rate = round((hits / total_ops) * 100, 1) if total_ops > 0 else 0.0

            return {
                "status": "connected",
                "total_keys": dbsize,
                "used_memory_human": info.get("used_memory_human", "N/A"),
                "connected_clients": info.get("connected_clients", 0),
                "uptime_in_days": info.get("uptime_in_days", 0),
                "redis_version": info.get("redis_version", "N/A"),
                "online_devices_count": len(online_devs),
                "online_devices": online_devs,
                "hit_rate": hit_rate,
            }
        except Exception as exc:
            logger.error("[Redis] Lỗi khi get_system_stats: %s", exc)
            return {"status": "error", "detail": str(exc)}

    # ==========================================================================
    # 6. QUẢN LÝ PHIÊN HOẠT ĐỘNG (ACTIVE SESSIONS & REVOCATION)
    # ==========================================================================

    async def record_session(self, session_id: str, session_data: Dict[str, Any]) -> bool:
        """Lưu phiên làm việc người dùng vào Redis (TTL 24 giờ)."""
        # Bắt lỗi Redis khi lưu thông tin phiên đăng nhập với TTL 24 giờ và ghi nhận vào tập phiên đang hoạt động.
        try:
            r = await self._client()
            key = f"session:{session_id}"
            await r.set(key, json.dumps(session_data, ensure_ascii=False), ex=86400)
            await r.sadd("sessions:active_set", session_id)
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi record_session: %s", exc)
            return False

    async def get_active_sessions(self) -> List[Dict[str, Any]]:
        """Lấy danh sách các phiên làm việc đang hoạt động."""
        # Bắt lỗi Redis khi lấy toàn bộ phiên đăng nhập đang hoạt động, trả danh sách rỗng nếu truy vấn thất bại.
        try:
            r = await self._client()
            session_ids = await r.smembers("sessions:active_set")
            results = []
            for s_id in session_ids:
                key = f"session:{s_id}"
                raw = await r.get(key)
                if raw:
                    # Bỏ qua bản ghi phiên đăng nhập có JSON lỗi khi đọc danh sách phiên hoạt động từ Redis để tránh gián đoạn vòng lặp.
                    try:
                        results.append(json.loads(raw))
                    except Exception:
                        pass
                else:
                    await r.srem("sessions:active_set", s_id)
            return results
        except Exception as exc:
            logger.error("[Redis] Lỗi khi get_active_sessions: %s", exc)
            return []

    async def revoke_session(self, session_id: str) -> bool:
        """Thu hồi / Đăng xuất cưỡng bức phiên làm việc."""
        # Bắt lỗi Redis khi xóa phiên làm việc hiện tại và đánh dấu phiên bị thu hồi để ép đăng xuất người dùng.
        try:
            r = await self._client()
            key = f"session:{session_id}"
            await r.delete(key)
            await r.srem("sessions:active_set", session_id)
            await r.set(f"session:revoked:{session_id}", "revoked", ex=86400)
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi revoke_session: %s", exc)
            return False

    async def is_session_revoked(self, session_id: str) -> bool:
        """Kiểm tra xem phiên làm việc có bị thu hồi hay không."""
        # Bắt lỗi Redis khi kiểm tra phiên có nằm trong danh sách thu hồi không, mặc định trả False nếu Redis lỗi.
        try:
            r = await self._client()
            val = await r.get(f"session:revoked:{session_id}")
            return val is not None
        except Exception:
            return False

    async def flush_all_cache(self) -> bool:
        """Xóa toàn bộ cache tạm Redis phục vụ bảo trì."""
        # Bắt lỗi Redis khi xóa sạch toàn bộ cache tạm phục vụ bảo trì, ghi log lỗi và trả False nếu thất bại.
        try:
            r = await self._client()
            await r.flushdb()
            logger.info("[Redis] Đã flushdb thành công!")
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi khi flushdb: %s", exc)
            return False

    async def _delete_by_pattern(self, pattern: str) -> int:
        """Xoá an toàn các key theo mẫu (pattern) sử dụng cursor scan để tránh block Redis."""
        # Bắt lỗi Redis khi dùng SCAN xóa dần các khóa cache theo pattern để tránh treo server, trả 0 nếu gặp sự cố.
        try:
            r = await self._client()
            cursor = 0
            total = 0
            while True:
                cursor, keys = await r.scan(cursor=cursor, match=pattern, count=100)
                if keys:
                    total += await r.delete(*keys)
                if cursor == 0:
                    break
            return total
        except Exception as exc:
            logger.error("[Redis] Lỗi khi xoá theo pattern %s: %s", pattern, exc)
            return 0

    # ==========================================================================
    # 7. BỘ NHỚ ĐỆM DANH SÁCH THÔNG BÁO & CẢNH BÁO (INCIDENTS / NOTIFICATIONS)
    # ==========================================================================

    async def get_cached_incidents(self, cache_key: str) -> Optional[List[Dict[str, Any]]]:
        """Lấy danh sách thông báo đã cache từ Redis (độ trễ < 1ms)."""
        # Bắt lỗi đọc hoặc parse JSON cache danh sách sự cố từ Redis, trả None để luồng chính truy vấn lại từ cơ sở dữ liệu.
        try:
            r = await self._client()
            val = await r.get(cache_key)
            if val:
                return json.loads(val)
            return None
        except Exception as exc:
            logger.debug("[Redis] Lỗi get_cached_incidents (%s): %s", cache_key, exc)
            return None

    async def set_cached_incidents(self, cache_key: str, data: List[Dict[str, Any]], ttl: int = 180) -> bool:
        """Lưu danh sách thông báo vào Redis cache với TTL (mặc định 180 giây)."""
        # Bắt lỗi serialize hoặc ghi danh sách sự cố vào Redis cache kèm TTL, log lỗi và bỏ qua để không chặn API.
        try:
            r = await self._client()
            json_str = json.dumps(data, ensure_ascii=False)
            await r.set(cache_key, json_str, ex=ttl)
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi set_cached_incidents (%s): %s", cache_key, exc)
            return False

    async def invalidate_incidents_cache(self) -> int:
        """Xoá sạch toàn bộ cache danh sách thông báo khi có thông báo mới hoặc cập nhật trạng thái."""
        deleted = await self._delete_by_pattern("cache:incidents:*")
        logger.info("[Redis] Đã xoá %d keys cache incidents", deleted)
        return deleted

    # ==========================================================================
    # 8. BỘ NHỚ ĐỆM DANH SÁCH BỆNH NHÂN (DOCTOR ASSIGNED PATIENTS & PATIENTS LIST)
    # ==========================================================================

    async def get_cached_doctor_patients(self, doctor_id: str) -> Optional[List[Dict[str, Any]]]:
        """Lấy danh sách bệnh nhân phụ trách của Bác sĩ từ Redis (độ trễ < 1ms)."""
        # Bắt lỗi Redis khi đọc cache danh sách bệnh nhân của bác sĩ, trả None để tự động fallback truy vấn cơ sở dữ liệu.
        try:
            r = await self._client()
            val = await r.get(f"cache:doctor:{doctor_id}:patients")
            if val:
                return json.loads(val)
            return None
        except Exception as exc:
            logger.debug("[Redis] Lỗi get_cached_doctor_patients (%s): %s", doctor_id, exc)
            return None

    async def set_cached_doctor_patients(self, doctor_id: str, data: List[Dict[str, Any]], ttl: int = 180) -> bool:
        """Lưu danh sách bệnh nhân phụ trách của Bác sĩ vào Redis."""
        # Bắt lỗi Redis khi lưu cache danh sách bệnh nhân phụ trách của bác sĩ, log cảnh báo và trả False nếu ghi thất bại.
        try:
            r = await self._client()
            json_str = json.dumps(data, ensure_ascii=False)
            await r.set(f"cache:doctor:{doctor_id}:patients", json_str, ex=ttl)
            return True
        except Exception as exc:
            logger.error("[Redis] Lỗi set_cached_doctor_patients (%s): %s", doctor_id, exc)
            return False

    async def invalidate_doctor_patients(self, doctor_id: Optional[str] = None) -> int:
        """Xoá cache bệnh nhân của bác sĩ khi có cập nhật bệnh án/đơn thuốc/phân quyền."""
        if doctor_id:
            # Bắt lỗi xóa khóa cache bệnh nhân của một bác sĩ cụ thể trên Redis, trả về 0 nếu kết nối thất bại.
            try:
                r = await self._client()
                return await r.delete(f"cache:doctor:{doctor_id}:patients")
            except Exception:
                return 0
        else:
            return await self._delete_by_pattern("cache:doctor:*:patients")

    async def get_cached_patients_list(self, cache_key: str) -> Optional[List[Dict[str, Any]]]:
        """Lấy danh sách bệnh nhân tổng quan từ Redis."""
        # Bắt lỗi đọc hoặc giải mã JSON cache danh sách bệnh nhân tổng quan từ Redis, trả None để lấy lại từ DB.
        try:
            r = await self._client()
            val = await r.get(cache_key)
            if val:
                return json.loads(val)
            return None
        except Exception:
            return None

    async def set_cached_patients_list(self, cache_key: str, data: List[Dict[str, Any]], ttl: int = 180) -> bool:
        """Lưu danh sách bệnh nhân tổng quan vào Redis."""
        # Bắt lỗi ghi cache danh sách bệnh nhân tổng quan vào Redis, trả False âm thầm để không ảnh hưởng phản hồi API.
        try:
            r = await self._client()
            json_str = json.dumps(data, ensure_ascii=False)
            await r.set(cache_key, json_str, ex=ttl)
            return True
        except Exception:
            return False

    async def invalidate_patients_list(self) -> int:
        """Xoá cache danh sách bệnh nhân tổng quan."""
        return await self._delete_by_pattern("cache:patients:list:*")

    # ==========================================================================
    # 9. SENSOR MATRIX & ATOMIC MULTI-WORKER FUSION LOCKS
    # ==========================================================================

    async def acquire_fusion_lock(self, lock_key: str, ttl: int = 15) -> bool:
        """Lấy khóa nguyên tử Redis (SET NX EX) tránh nhiều worker xử lý trùng cùng sự kiện fusion."""
        try:
            r = await self._client()
            return bool(await r.set(lock_key, "1", ex=ttl, nx=True))
        except Exception:
            return True  # Fallback cho phép xử lý nếu Redis tạm mất kết nối

    async def set_json_key(self, key: str, value: Dict[str, Any], ttl: int) -> bool:
        """Lưu JSON kèm TTL phục vụ sensor_health, pending_fall, recent_impact và steps_delta."""
        try:
            r = await self._client()
            await r.set(key, json.dumps(value, ensure_ascii=False), ex=ttl)
            return True
        except Exception as exc:
            logger.debug("[Redis] Lỗi set_json_key (%s): %s", key, exc)
            return False

    async def get_json_key(self, key: str) -> Optional[Dict[str, Any]]:
        """Đọc JSON từ key Redis, trả None nếu hết hạn hoặc lỗi."""
        try:
            r = await self._client()
            raw = await r.get(key)
            return json.loads(raw) if raw else None
        except Exception:
            return None

    async def count_attempt(self, name: str, window_sec: int) -> int:
        """Đếm số lần thử trong cửa sổ thời gian; trả 0 nếu Redis lỗi để không khóa nhầm người dùng."""
        try:
            r = await self._client()
            key = f"attempts:{name}"
            count = int(await r.incr(key))
            if count == 1:
                await r.expire(key, window_sec)
            return count
        except Exception:
            return 0

    async def delete_key(self, key: str) -> None:
        """Xóa nhanh một key Redis sau khi đã ghép fusion thành công."""
        try:
            r = await self._client()
            await r.delete(key)
        except Exception:
            pass

    async def track_sensor_house(self, house_id: str) -> None:
        """Ghi nhận house_id có camera/mic đang giám sát trạng thái ON/OFFLINE."""
        try:
            r = await self._client()
            await r.sadd("secai:monitored_houses", house_id)
        except Exception:
            pass

    async def get_monitored_houses(self) -> List[str]:
        """Trả về tập house_id có cảm biến camera/mic đã đăng ký giám sát."""
        try:
            r = await self._client()
            return [h.decode("utf-8") if isinstance(h, bytes) else str(h) for h in await r.smembers("secai:monitored_houses")]
        except Exception:
            return []


# Khởi tạo singleton instance sử dụng xuyên suốt ứng dụng
redis_service = RedisService()

