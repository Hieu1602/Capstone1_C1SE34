"""
aws_backup_service.py – Sao lưu CSDL PostgreSQL lên AWS S3 (AES-256) và lập lịch sao lưu tự động.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import logging
import os
from typing import Any, Dict, List, Optional

import boto3
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings

logger = logging.getLogger(__name__)

BACKUP_TABLES = (
    "users",
    "houses",
    "house_members",
    "elderly_profiles",
    "devices",
    "device_configs",
    "appointments",
    "security_policies",
    "audit_logs",
)

SCHEDULE_REDIS_KEY = "seca:infra:auto_backup_schedule"


# Lấy tên bucket AWS S3 lưu bản sao lưu theo thứ tự ưu tiên biến môi trường rồi cấu hình mặc định.
def _s3_bucket() -> str:
    return (
        os.getenv("BACKUP_S3_BUCKET")
        or os.getenv("VIDEO_S3_BUCKET")
        or settings.AWS_S3_BUCKET_INCIDENTS
        or "elderly-care-incidents-c1se34"
    )


# Xác định vùng AWS S3 lưu trữ bản sao lưu từ biến môi trường hoặc cấu hình mặc định ap-southeast-2.
def _s3_region() -> str:
    return os.getenv("VIDEO_S3_REGION") or settings.AWS_REGION or "ap-southeast-2"


# Khởi tạo boto3 S3 client theo vùng đã cấu hình và gắn khóa truy cập AWS nếu có.
def _s3_client():
    kwargs: Dict[str, Any] = {"region_name": _s3_region()}
    access_key = os.getenv("AWS_ACCESS_KEY_ID") or settings.AWS_ACCESS_KEY_ID
    secret_key = os.getenv("AWS_SECRET_ACCESS_KEY") or settings.AWS_SECRET_ACCESS_KEY
    if access_key and secret_key:
        kwargs["aws_access_key_id"] = access_key
        kwargs["aws_secret_access_key"] = secret_key
    return boto3.client("s3", **kwargs)


class AWSBackupService:
    """Quản lý sao lưu thủ công và tự động lên AWS S3."""

    # Khởi tạo cấu hình bật tắt, chu kỳ sao lưu tự động giới hạn 1-168 giờ và trạng thái tác vụ nền.
    def __init__(self) -> None:
        self.enabled: bool = os.getenv("AUTO_BACKUP_ENABLED", "true").lower() in ("1", "true", "yes")
        self.interval_hours: int = max(1, min(168, int(os.getenv("AUTO_BACKUP_INTERVAL_HOURS", "24"))))
        self.last_run_at: Optional[datetime] = None
        self._task: Optional[asyncio.Task] = None
        self._running: bool = False

    # Trả về cấu hình lịch sao lưu hiện tại, thông tin bucket S3 và thời điểm chạy lần kế tiếp.
    def get_schedule(self) -> Dict[str, Any]:
        next_run = (
            (self.last_run_at + timedelta(hours=self.interval_hours)).strftime("%Y-%m-%d %H:%M:%S")
            if (self.enabled and self.last_run_at)
            else None
        )
        return {
            "enabled": self.enabled,
            "interval_hours": self.interval_hours,
            "bucket": _s3_bucket(),
            "region": _s3_region(),
            "last_run_at": self.last_run_at.strftime("%Y-%m-%d %H:%M:%S") if self.last_run_at else None,
            "next_run_at": next_run,
        }

    # Nạp lại cấu hình bật tắt, chu kỳ và lần chạy cuối của lịch sao lưu từ Redis khi khởi động.
    async def load_schedule_from_redis(self) -> None:
        # Đọc JSON lịch sao lưu từ Redis để khôi phục cấu hình, chỉ ghi debug log nếu Redis lỗi hoặc chưa có.
        try:
            from app.services.redis.redis_service import redis_service
            r = await redis_service._client()
            raw = await r.get(SCHEDULE_REDIS_KEY)
            if raw:
                data = json.loads(raw)
                if "enabled" in data:
                    self.enabled = bool(data["enabled"])
                if "interval_hours" in data:
                    self.interval_hours = max(1, min(168, int(data["interval_hours"])))
                if data.get("last_run_iso"):
                    self.last_run_at = datetime.fromisoformat(data["last_run_iso"])
        except Exception as exc:
            logger.debug("[AWSBackup] Không đọc được lịch từ Redis: %s", exc)

    # Cập nhật trạng thái bật tắt hoặc chu kỳ sao lưu trong giới hạn 1-168 giờ rồi lưu xuống Redis.
    async def update_schedule(self, enabled: Optional[bool] = None, interval_hours: Optional[int] = None) -> Dict[str, Any]:
        if enabled is not None:
            self.enabled = bool(enabled)
        if interval_hours is not None:
            self.interval_hours = max(1, min(168, int(interval_hours)))
        await self._persist_schedule()
        return self.get_schedule()

    # Lưu JSON trạng thái bật tắt, chu kỳ và thời gian chạy cuối của lịch sao lưu vào Redis.
    async def _persist_schedule(self) -> None:
        # Ghi JSON cấu hình lịch sao lưu và mốc chạy cuối vào Redis, chỉ ghi debug log nếu kết nối lỗi.
        try:
            from app.services.redis.redis_service import redis_service
            r = await redis_service._client()
            payload = {
                "enabled": self.enabled,
                "interval_hours": self.interval_hours,
                "last_run_iso": self.last_run_at.isoformat() if self.last_run_at else None,
            }
            await r.set(SCHEDULE_REDIS_KEY, json.dumps(payload))
        except Exception as exc:
            logger.debug("[AWSBackup] Không lưu được lịch vào Redis: %s", exc)

    # Truy vấn tối đa 5000 dòng mỗi bảng cốt lõi, đóng gói JSON nén gzip kèm thống kê số bản ghi.
    async def _export_snapshot_bytes(self, db: AsyncSession) -> tuple[bytes, Dict[str, int]]:
        tables_data: Dict[str, Any] = {}
        counts: Dict[str, int] = {}
        for table in BACKUP_TABLES:
            # Truy vấn tối đa 5000 bản ghi từng bảng khi xuất snapshot, bỏ qua và đặt rỗng nếu bảng không tồn tại hoặc lỗi.
            try:
                res = await db.execute(text(f"SELECT * FROM {table} LIMIT 5000;"))
                rows = [dict(r._mapping) for r in res.fetchall()]
                tables_data[table] = rows
                counts[table] = len(rows)
            except Exception as exc:
                logger.warning("[AWSBackup] Bỏ qua bảng %s: %s", table, exc)
                tables_data[table] = []
                counts[table] = 0

        snapshot = {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "tables": tables_data,
            "counts": counts,
        }
        raw_json = json.dumps(snapshot, default=str, ensure_ascii=False).encode("utf-8")
        return gzip.compress(raw_json), counts

    # Xuất snapshot CSDL nén gzip, tính SHA-256, tải lên S3 mã hóa AES-256 và ghi nhận nhật ký kiểm toán.
    async def create_and_upload_backup(
        self,
        db: AsyncSession,
        backup_type: str = "Manual On-Demand Snapshot",
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc)
        now_str = now.strftime("%Y%m%d_%H%M%S")
        backup_id = f"backup_{now_str}"
        s3_key = f"backups/{backup_id}.json.gz"
        bucket = _s3_bucket()

        gz_bytes, counts = await self._export_snapshot_bytes(db)
        checksum = hashlib.sha256(gz_bytes).hexdigest()
        size_mb = round(max(len(gz_bytes) / (1024 * 1024), 0.01), 2)

        # Đẩy luồng byte gzip của bản sao lưu lên AWS S3 kèm mã hóa AES-256 và metadata checksum SHA-256.
        def _upload() -> None:
            client = _s3_client()
            client.put_object(
                Bucket=bucket,
                Key=s3_key,
                Body=gz_bytes,
                ContentType="application/gzip",
                ServerSideEncryption="AES256",
                Metadata={
                    "backup-id": backup_id,
                    "backup-type": backup_type,
                    "checksum-sha256": checksum,
                },
            )

        await asyncio.to_thread(_upload)
        self.last_run_at = now
        await self._persist_schedule()

        item = {
            "id": backup_id,
            "created_at": now.astimezone().strftime("%Y-%m-%d %H:%M:%S"),
            "size_mb": size_mb,
            "type": backup_type,
            "storage": f"AWS S3 ({bucket})",
            "s3_key": s3_key,
            "status": "COMPLETED",
            "checksum": f"sha256:{checksum[:16]}",
            "tables_count": len(counts),
        }

        # Ghi nhật ký audit_logs cho thao tác sao lưu S3, bỏ qua nếu lỗi ghi DB để không làm hỏng kết quả backup.
        try:
            await db.execute(
                text("""
                    INSERT INTO audit_logs (event, user_name, ip_address, severity, details)
                    VALUES ('SAO LƯU DỮ LIỆU AWS S3', 'Admin (Hạ tầng)', '127.0.0.1', 'low', :d)
                """),
                {"d": f"[{backup_type}] Đã tải [{backup_id}] lên s3://{bucket}/{s3_key} ({size_mb} MB)."},
            )
            await db.commit()
        except Exception:
            pass

        return item

    # Liệt kê và sắp xếp các tệp sao lưu json.gz mới nhất từ thư mục backups trên AWS S3.
    async def list_backups(self, limit: int = 20) -> List[Dict[str, Any]]:
        bucket = _s3_bucket()

        # Gọi S3 list_objects_v2 lọc tệp .json.gz theo thời gian sửa đổi giảm dần rồi chuẩn hóa danh sách trả về.
        def _list() -> List[Dict[str, Any]]:
            client = _s3_client()
            resp = client.list_objects_v2(Bucket=bucket, Prefix="backups/")
            objs = resp.get("Contents", []) or []
            objs.sort(key=lambda o: o.get("LastModified") or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
            out: List[Dict[str, Any]] = []
            for obj in objs[:limit]:
                key = str(obj.get("Key", ""))
                if not key.endswith(".json.gz"):
                    continue
                b_id = key.split("/")[-1].replace(".json.gz", "")
                lm = obj.get("LastModified")
                size_b = int(obj.get("Size") or 0)
                out.append({
                    "id": b_id,
                    "created_at": lm.astimezone().strftime("%Y-%m-%d %H:%M:%S") if lm else "",
                    "size_mb": round(max(size_b / (1024 * 1024), 0.01), 2),
                    "type": "AWS S3 Snapshot",
                    "storage": f"AWS S3 ({bucket})",
                    "s3_key": key,
                    "status": "COMPLETED",
                })
            return out

        # Thực thi tác vụ liệt kê S3 trên thread riêng, ghi cảnh báo và trả mảng rỗng nếu gọi AWS thất bại.
        try:
            return await asyncio.to_thread(_list)
        except Exception as exc:
            logger.warning("[AWSBackup] Không liệt kê được S3 backups: %s", exc)
            return []

    # Khởi chạy tác vụ nền lập lịch sao lưu tự động nếu dịch vụ chưa ở trạng thái đang chạy.
    def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._scheduler_loop())
        logger.info("[AWSBackup] Auto-backup scheduler started (enabled=%s, interval=%dh).", self.enabled, self.interval_hours)

    # Dừng vòng lặp lập lịch sao lưu tự động, hủy tác vụ asyncio đang chạy và chờ dọn dẹp sạch.
    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            # Chờ tác vụ sao lưu nền hủy hoàn tất khi dừng dịch vụ và bỏ qua ngoại lệ CancelledError phát sinh.
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    # Nạp lịch từ Redis và lặp kiểm tra mỗi phút để tự động sao lưu CSDL lên S3 khi đến hạn.
    async def _scheduler_loop(self) -> None:
        await self.load_schedule_from_redis()
        while self._running:
            # Kiểm tra điều kiện đến hạn để chạy sao lưu tự động, bắt ngoại lệ ghi cảnh báo tránh chết vòng lặp nền.
            try:
                if self.enabled:
                    now = datetime.now(timezone.utc)
                    due = (
                        self.last_run_at is None
                        or (now - self.last_run_at) >= timedelta(hours=self.interval_hours)
                    )
                    if due:
                        from app.core.database import AsyncSessionFactory
                        async with AsyncSessionFactory() as db:
                            await self.create_and_upload_backup(db, backup_type="Scheduled Auto Backup")
            except Exception as exc:
                logger.warning("[AWSBackup] Lỗi chu kỳ sao lưu tự động: %s", exc)
            await asyncio.sleep(60)


aws_backup_service = AWSBackupService()
