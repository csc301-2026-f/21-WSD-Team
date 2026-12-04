# SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
# SPDX-License-Identifier: GPL-3.0-only
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional


class SQLiteHistoryRepository:
    _COLUMN_MIGRATIONS = {
        "devices": (
            ("mount_points", "TEXT"),
        ),
        "file_activity": (
            ("read_average_gap", "REAL"),
            ("write_average_gap", "REAL"),
        ),
        "file_move_records": (
            (
                "action",
                "TEXT NOT NULL DEFAULT 'move' CHECK (action IN ('move', 'copy'))",
            ),
        ),
    }

    def __init__(self, db_path: str = "wsd.db"):
        self.db_path = db_path
        self._init_db()

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_db(self) -> None:
        schema_path = Path(__file__).parent / "schema.sql"
        with self._get_connection() as conn:
            if schema_path.exists():
                with open(schema_path, "r", encoding="utf-8") as f:
                    conn.executescript(f.read())
            for table, columns in self._COLUMN_MIGRATIONS.items():
                existing = {
                    row["name"]
                    for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
                }
                if not existing:
                    continue
                for column_name, column_def in columns:
                    if column_name not in existing:
                        conn.execute(
                            f"ALTER TABLE {table} ADD COLUMN {column_name} {column_def}"
                        )
            conn.commit()

    # For Shengrong (Core): Ingests discovered storage devices
    def upsert_devices(self, devices: List[Dict[str, Any]]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            cursor = conn.cursor()
            for dev in devices:
                mount_points_str = json.dumps(dev.get("mount_points", []))
                cursor.execute(
                    """
                    INSERT INTO devices (
                        device_id, host_id, display_name, media_type,
                        capacity_bytes, free_bytes, mount_points, is_available, last_seen_utc
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(device_id) DO UPDATE SET
                        display_name = excluded.display_name,
                        media_type = excluded.media_type,
                        capacity_bytes = excluded.capacity_bytes,
                        free_bytes = excluded.free_bytes,
                        mount_points = excluded.mount_points,
                        is_available = excluded.is_available,
                        last_seen_utc = excluded.last_seen_utc
                    """,
                    (
                        dev["device_id"],
                        dev.get("host_id", "default_host"),
                        dev.get("display_name"),
                        dev.get("media_type", "unknown"),
                        dev.get("capacity_bytes"),
                        dev.get("free_bytes"),
                        mount_points_str,
                        1 if dev.get("is_available", True) else 0,
                        now,
                    ),
                )
            conn.commit()

    # For Shengrong (Core): Ingests periodic physical device I/O telemetry
    def ingest_device_metrics(self, samples: List[Dict[str, Any]]) -> None:
        if not samples:
            return
        records = [
            (
                s["device_id"],
                s.get("host_id", "default_host"),
                s["timestamp_utc"],
                s.get("sample_window_seconds", 1.0),
                s.get("read_bytes_per_sec"),
                s.get("write_bytes_per_sec"),
                s.get("read_iops"),
                s.get("write_iops"),
                s.get("avg_read_latency_ms"),
                s.get("avg_write_latency_ms"),
                s.get("source", "os_agent"),
            )
            for s in samples
        ]
        with self._get_connection() as conn:
            conn.cursor().executemany(
                """
                INSERT INTO device_metrics (
                    device_id, host_id, timestamp_utc, sample_window_seconds,
                    read_bytes_per_sec, write_bytes_per_sec, read_iops, write_iops,
                    avg_read_latency_ms, avg_write_latency_ms, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                records,
            )
            conn.commit()

    # For Shengrong (Core): Ingests per-process I/O telemetry with stable composite IDs
    def ingest_process_metrics(self, samples: List[Dict[str, Any]]) -> None:
        if not samples:
            return
        records = []
        for s in samples:
            pid = s["pid"]
            start_time = s.get("start_time_utc", "")
            process_instance_id = s.get("process_instance_id") or f"{pid}_{start_time}"
            records.append((
                process_instance_id,
                s.get("host_id", "default_host"),
                pid,
                start_time,
                s.get("process_name"),
                s["timestamp_utc"],
                s.get("sample_window_seconds", 1.0),
                s.get("read_bytes_per_sec"),
                s.get("write_bytes_per_sec"),
                s.get("attributed_device_id"),
            ))
        with self._get_connection() as conn:
            conn.cursor().executemany(
                """
                INSERT INTO process_metrics (
                    process_instance_id, host_id, pid, start_time_utc,
                    process_name, timestamp_utc, sample_window_seconds,
                    read_bytes_per_sec, write_bytes_per_sec, attributed_device_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                records,
            )
            conn.commit()
    
    # For Shengrong (Core): Ingests file-level activity telemetry ---
    def ingest_file_activity(self, samples: List[Dict[str, Any]]) -> None:
        if not samples:
            return
        records = [
            (
                s.get("host_id", "default_host"),
                s.get("file_id"),
                s.get("path"),
                s.get("device_id"),
                s["window_start_utc"],
                s["window_end_utc"],
                s.get("read_bytes"),
                s.get("write_bytes"),
                s.get("read_ops"),
                s.get("write_ops"),
                s.get("file_size_bytes"),
                s.get("read_average_gap"),
                s.get("write_average_gap"),
                s.get("source", "os_agent"),
            )
            for s in samples
        ]
        with self._get_connection() as conn:
            conn.cursor().executemany(
                """
                INSERT INTO file_activity (
                    host_id, file_id, path, device_id,
                    window_start_utc, window_end_utc,
                    read_bytes, write_bytes, read_ops, write_ops,
                    file_size_bytes, read_average_gap, write_average_gap, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                records,
            )
            conn.commit()

    # For John & Jesslyn (Algorithm) & Shengrong (HTTP-01f): Device historical range and aggregation
    def query_device_history(
        self,
        device_ids: List[str],
        start_utc: str,
        end_utc: str,
        bucket_seconds: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        if not device_ids:
            return []

        placeholders = ",".join("?" for _ in device_ids)
        params: List[Any] = list(device_ids) + [start_utc, end_utc]

        with self._get_connection() as conn:
            cursor = conn.cursor()
            if not bucket_seconds or bucket_seconds <= 0:
                # Raw records
                query = f"""
                    SELECT device_id, timestamp_utc, read_bytes_per_sec, write_bytes_per_sec,
                           read_iops, write_iops, avg_read_latency_ms, avg_write_latency_ms
                    FROM device_metrics
                    WHERE device_id IN ({placeholders})
                      AND timestamp_utc BETWEEN ? AND ?
                    ORDER BY timestamp_utc ASC
                """
                cursor.execute(query, params)
                return [dict(row) for row in cursor.fetchall()]

            # Aggregated by bucket window
            # strftime('%s', timestamp_utc) turns ISO timestamps into epoch seconds in SQLite
            query = f"""
                SELECT 
                    device_id,
                    strftime('%Y-%m-%dT%H:%M:%SZ', (strftime('%s', timestamp_utc) / ?) * ?, 'unixepoch') AS timestamp_utc,
                    COUNT(*) as sample_count,
                    AVG(read_bytes_per_sec) as avg_read_bytes_per_sec,
                    AVG(write_bytes_per_sec) as avg_write_bytes_per_sec,
                    AVG(read_iops) as avg_read_iops,
                    AVG(write_iops) as avg_write_iops,
                    AVG(avg_read_latency_ms) as avg_read_latency_ms,
                    AVG(avg_write_latency_ms) as avg_write_latency_ms
                FROM device_metrics
                WHERE device_id IN ({placeholders})
                  AND timestamp_utc BETWEEN ? AND ?
                GROUP BY device_id, (strftime('%s', timestamp_utc) / ?)
                ORDER BY timestamp_utc ASC
            """
            agg_params = [bucket_seconds, bucket_seconds] + params + [bucket_seconds]
            cursor.execute(query, agg_params)
            return [dict(row) for row in cursor.fetchall()]

    # For Shengrong (HTTP-01m) & Danny (UI): Historical I/O for specific app instances (US-02)
    def query_process_history(
        self,
        process_instance_ids: List[str],
        start_utc: str,
        end_utc: str,
        bucket_seconds: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        if not process_instance_ids:
            return []

        placeholders = ",".join("?" for _ in process_instance_ids)
        params: List[Any] = list(process_instance_ids) + [start_utc, end_utc]

        with self._get_connection() as conn:
            cursor = conn.cursor()
            if not bucket_seconds or bucket_seconds <= 0:
                query = f"""
                    SELECT process_instance_id, pid, process_name, timestamp_utc, 
                    sample_window_seconds, read_bytes_per_sec, write_bytes_per_sec, 
                    attributed_device_id
                    FROM process_metrics
                    WHERE process_instance_id IN ({placeholders})
                    AND timestamp_utc BETWEEN ? AND ?
                    ORDER BY timestamp_utc ASC
                """
                cursor.execute(query, params)
                return [dict(row) for row in cursor.fetchall()]
            # Aggregated by bucket window
            query = f"""
                SELECT 
                    process_instance_id,
                    pid,
                    process_name,
                    strftime('%Y-%m-%dT%H:%M:%SZ', (strftime('%s', timestamp_utc) / ?) * ?, 'unixepoch') AS timestamp_utc,
                    COUNT(*) as sample_count,
                    AVG(read_bytes_per_sec) as avg_read_bytes_per_sec,
                    AVG(write_bytes_per_sec) as avg_write_bytes_per_sec,
                    attributed_device_id
                FROM process_metrics
                WHERE process_instance_id IN ({placeholders})
                  AND timestamp_utc BETWEEN ? AND ?
                GROUP BY process_instance_id, (strftime('%s', timestamp_utc) / ?)
                ORDER BY timestamp_utc ASC
            """
            agg_params = [bucket_seconds, bucket_seconds] + params + [bucket_seconds]
            cursor.execute(query, agg_params)
            return [dict(row) for row in cursor.fetchall()]

    # For John & Jesslyn (Algorithm) & Mohan (UI/Search): File heat & filepath history
    def query_file_heat(
        self,
        start_utc: str,
        end_utc: str,
        limit: int = 100,
        device_ids: Optional[List[str]] = None,
        path: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        conditions = ["window_end_utc >= ?", "window_start_utc <= ?"]
        params: List[Any] = [start_utc, end_utc]

        if device_ids:
            placeholders = ",".join("?" for _ in device_ids)
            conditions.append(f"device_id IN ({placeholders})")
            params.extend(device_ids)

        if path:
            conditions.append("path = ?")
            params.append(path)

        where_clause = " AND ".join(conditions)
        params.append(limit)

        query = f"""
            SELECT
                COALESCE(path, file_id) AS file_key,
                MAX(file_id) AS file_id,
                MAX(path) AS path,
                MAX(device_id) AS device_id,
                MIN(window_start_utc) AS first_seen_utc,
                MAX(window_end_utc) AS last_seen_utc,
                COUNT(*) AS sample_count,
                COALESCE(SUM(read_bytes), 0) AS total_read_bytes,
                COALESCE(SUM(write_bytes), 0) AS total_write_bytes,
                COALESCE(SUM(read_ops), 0) AS total_read_ops,
                COALESCE(SUM(write_ops), 0) AS total_write_ops,
                (COALESCE(SUM(read_bytes), 0) + COALESCE(SUM(write_bytes), 0)) AS total_bytes,
                MAX(file_size_bytes) AS file_size_bytes,
                AVG(read_average_gap) AS avg_read_average_gap,
                AVG(write_average_gap) AS avg_write_average_gap
            FROM file_activity
            WHERE {where_clause}
            GROUP BY COALESCE(path, file_id)
            ORDER BY total_bytes DESC
            LIMIT ?
        """

        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]

    # For Shengrong (Core) & Algo: Query non-overlapping 60s FileActivity windows
    def query_file_activity_windows(
        self,
        start_utc: str,
        end_utc: str,
        path: Optional[str] = None,
        device_ids: Optional[List[str]] = None,
        limit: int = 5000,
    ) -> List[Dict[str, Any]]:
        conditions = ["window_end_utc >= ?", "window_start_utc <= ?"]
        params: List[Any] = [start_utc, end_utc]

        if path:
            conditions.append("path = ?")
            params.append(path)

        if device_ids:
            placeholders = ",".join("?" for _ in device_ids)
            conditions.append(f"device_id IN ({placeholders})")
            params.extend(device_ids)

        where_clause = " AND ".join(conditions)
        params.append(limit)

        query = f"""
            SELECT
                host_id, file_id, path, device_id,
                window_start_utc, window_end_utc,
                read_bytes, write_bytes, read_ops, write_ops,
                file_size_bytes, read_average_gap, write_average_gap, source
            FROM file_activity
            WHERE {where_clause}
            ORDER BY window_start_utc DESC
            LIMIT ?
        """
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]
    
    # For Core & UI: Save or update a watched file/folder subscription
    def upsert_file_subscription(self, sub: Dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            conn.cursor().execute(
                """
                INSERT INTO file_subscriptions (
                    subscription_id, host_id, path, target_type,
                    status, created_at_utc, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    target_type = excluded.target_type,
                    status = excluded.status,
                    updated_at_utc = excluded.updated_at_utc
                """,
                (
                    sub.get("subscription_id") or sub["path"],
                    sub.get("host_id", "default_host"),
                    sub["path"],
                    sub["target_type"],  # 'file' or 'folder'
                    sub.get("status", "active"),
                    sub.get("created_at_utc", now),
                    now,
                ),
            )
            conn.commit()

    # For Core: Retrieve active subscriptions on app startup/reboot to resume monitoring
    def list_file_subscriptions(
        self, status: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            if status:
                cursor.execute(
                    "SELECT * FROM file_subscriptions WHERE status = ? ORDER BY created_at_utc ASC",
                    (status,),
                )
            else:
                cursor.execute(
                    "SELECT * FROM file_subscriptions ORDER BY created_at_utc ASC"
                )
            return [dict(row) for row in cursor.fetchall()]

    # For Core & Algo: Save or update a file move/copy record and its execution result
    def save_file_move_record(self, record: Dict[str, Any]) -> None:
        raw_action = record.get("action")
        if raw_action is not None and raw_action not in ("move", "copy"):
            raise ValueError(
                f"Invalid file move action {raw_action!r}; expected 'move' or 'copy'"
            )
        action_for_insert = raw_action if raw_action is not None else "move"

        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            conn.cursor().execute(
                """
                INSERT INTO file_move_records (
                    move_id, recommendation_id, host_id, file_id, action,
                    source_path, target_path, source_device_id, target_device_id,
                    bytes_total, bytes_moved, status, error_message,
                    started_at_utc, completed_at_utc, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(move_id) DO UPDATE SET
                    action = COALESCE(?, file_move_records.action),
                    bytes_moved = excluded.bytes_moved,
                    status = excluded.status,
                    error_message = excluded.error_message,
                    started_at_utc = COALESCE(excluded.started_at_utc, file_move_records.started_at_utc),
                    completed_at_utc = excluded.completed_at_utc,
                    updated_at_utc = excluded.updated_at_utc
                """,
                (
                    record["move_id"],
                    record.get("recommendation_id"),
                    record.get("host_id", "default_host"),
                    record.get("file_id"),
                    action_for_insert,
                    record["source_path"],
                    record["target_path"],
                    record.get("source_device_id"),
                    record.get("target_device_id"),
                    record.get("bytes_total"),
                    record.get("bytes_moved", 0),
                    record.get("status", "pending"),
                    record.get("error_message"),
                    record.get("started_at_utc"),
                    record.get("completed_at_utc"),
                    now,
                    raw_action,
                ),
            )
            conn.commit()

    # For Core: Fetch unfinished approved/in-progress file moves/copies on startup to resume
    def get_incomplete_file_moves(self) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT * FROM file_move_records
                WHERE status IN ('approved', 'in_progress')
                ORDER BY updated_at_utc ASC
                """
            )
            return [dict(row) for row in cursor.fetchall()]

    # For Core & UI: List historical file move/copy records and outcomes
    def list_file_move_records(
        self,
        status: Optional[str] = None,
        limit: int = 100,
        action: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        conditions = []
        params: List[Any] = []
        if status:
            conditions.append("status = ?")
            params.append(status)
        if action:
            conditions.append("action = ?")
            params.append(action)

        where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        params.append(limit)

        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute(
                f"""
                SELECT * FROM file_move_records
                {where_clause}
                ORDER BY updated_at_utc DESC
                LIMIT ?
                """,
                params,
            )
            return [dict(row) for row in cursor.fetchall()]

    #SETTINGS & RECOMMENDATIONS

    # For Shengrong (HTTP-01i) & Danny (UI): Persist user preferences & auto-mode flags, this was for US-06
    # but I chose to get it done anyway since it's part of the repo 
    def save_settings(self, settings: Dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            cursor = conn.cursor()
            for key, val in settings.items():
                val_str = json.dumps(val) if not isinstance(val, str) else val
                cursor.execute(
                    """
                    INSERT INTO app_settings (key, value, updated_at_utc)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value = excluded.value,
                        updated_at_utc = excluded.updated_at_utc
                    """,
                    (key, val_str, now),
                )
            conn.commit()

    # For Shengrong (HTTP-01i) & John/Jesslyn (ALGO): Retrieve current active settings
    def get_settings(self) -> Dict[str, Any]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT key, value FROM app_settings")
            result = {}
            for row in cursor.fetchall():
                try:
                    result[row["key"]] = json.loads(row["value"])
                except (json.JSONDecodeError, TypeError):
                    result[row["key"]] = row["value"]
            return result

    # For John & Jesslyn (Algorithm): Store generated recommendations (replacing prior batch per mode)
    def save_recommendations(self, items: List[Dict[str, Any]]) -> None:
        if not items:
            return
        by_mode_ids: Dict[str, List[str]] = {}
        records = []
        for r in items:
            by_mode_ids.setdefault(r["mode"], []).append(r["recommendation_id"])
            records.append((
                r["recommendation_id"],
                r["mode"],
                r["action"],
                r.get("file_id"),
                r.get("source_device_id"),
                r.get("target_device_id"),
                r["reason"],
                r["created_at_utc"],
                1 if r.get("requires_approval", True) else 0,
                json.dumps(r.get("estimated_benefit")),
                json.dumps(r.get("constraints", [])),
            ))
        with self._get_connection() as conn:
            cursor = conn.cursor()
            for mode, rec_ids in by_mode_ids.items():
                unique_ids = list(dict.fromkeys(rec_ids))
                placeholders = ",".join("?" for _ in unique_ids)
                cursor.execute(
                    f"DELETE FROM recommendations WHERE mode = ? AND recommendation_id NOT IN ({placeholders})",
                    [mode, *unique_ids],
                )
            cursor.executemany(
                """
                INSERT INTO recommendations (
                    recommendation_id, mode, action, file_id, source_device_id,
                    target_device_id, reason, created_at_utc, requires_approval,
                    estimated_benefit, constraints
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(recommendation_id) DO UPDATE SET
                    mode = excluded.mode,
                    action = excluded.action,
                    reason = excluded.reason,
                    created_at_utc = excluded.created_at_utc,
                    requires_approval = excluded.requires_approval,
                    estimated_benefit = excluded.estimated_benefit,
                    constraints = excluded.constraints
                """,
                records,
            )
            conn.commit()

    # For Shengrong (HTTP-01g) & Danny (UI): Surface recommendations to the user
    def list_recommendations(self, mode: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            if mode:
                cursor.execute("SELECT * FROM recommendations WHERE mode = ? ORDER BY created_at_utc DESC", (mode,))
            else:
                cursor.execute("SELECT * FROM recommendations ORDER BY created_at_utc DESC")

            rows = cursor.fetchall()
            output = []
            for row in rows:
                item = dict(row)
                item["requires_approval"] = bool(item["requires_approval"])
                if item.get("estimated_benefit"):
                    item["estimated_benefit"] = json.loads(item["estimated_benefit"])
                if item.get("constraints"):
                    item["constraints"] = json.loads(item["constraints"])
                output.append(item)
            return output