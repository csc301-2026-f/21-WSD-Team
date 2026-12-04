import gc
import pytest
from backend.db.repository import SQLiteHistoryRepository


@pytest.fixture
def repo(tmp_path):
    # Each test gets its own temporary folder (cleaned up by pytest), so no
    # test_wsd.db / -wal / -shm files are left in the repo, and nothing has to
    # be deleted while SQLite still holds the file open (fails on Windows).
    repository = SQLiteHistoryRepository(db_path=str(tmp_path / "test_wsd.db"))
    yield repository
    gc.collect()


DEVICE = {"device_id": "nvme0n1", "display_name": "Main SSD", "media_type": "ssd"}

DEVICE_SAMPLE = {
    "device_id": "nvme0n1",
    "timestamp_utc": "2026-10-08T20:00:10Z",
    "sample_window_seconds": 1.0,
    "read_bytes_per_sec": 50_000_000.0,
    "write_bytes_per_sec": 10_000_000.0,
    "read_iops": 1200.0,
    "write_iops": 300.0,
    "avg_read_latency_ms": 0.45,
    "avg_write_latency_ms": 0.80,
    "source": "os_agent",
}

PROCESS_SAMPLE = {
    "pid": 1420,
    "start_time_utc": "2026-10-08T20:00:00Z",
    "process_name": "blender",
    "timestamp_utc": "2026-10-08T20:00:10Z",
    "read_bytes_per_sec": 1_000_000.0,
    "write_bytes_per_sec": 2_000_000.0,
    "attributed_device_id": "nvme0n1",
}

PROC_ID = "1420_2026-10-08T20:00:00Z"

RECOMMENDATION = {
    "recommendation_id": "rec_100",
    "mode": "raid0",
    "action": "move",
    "reason": "high_io",
    "created_at_utc": "2026-10-08T20:00:00Z",
    "requires_approval": True,
    "estimated_benefit": {"iops_boost": 20},
    "constraints": [],
}

# upsert_devices

def test_upsert_devices_inserts_new_device(repo):
    repo.upsert_devices([DEVICE])
    # Verify the device is reachable by ingesting a metric and querying it
    repo.ingest_device_metrics([DEVICE_SAMPLE])
    res = repo.query_device_history(
        device_ids=["nvme0n1"],
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
    )
    assert len(res) == 1

def test_upsert_devices_updates_on_conflict(repo):
    repo.upsert_devices([{**DEVICE, "display_name": "Old Name", "media_type": "hdd"}])
    repo.upsert_devices([{**DEVICE, "display_name": "New Name", "media_type": "ssd"}])
    # Metric query still works (device_id is stable) — the upsert didn't duplicate
    repo.ingest_device_metrics([DEVICE_SAMPLE])
    res = repo.query_device_history(
        device_ids=["nvme0n1"],
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
    )
    assert len(res) == 1  # still exactly one metric row, not duplicated

def test_upsert_devices_empty_list_is_noop(repo):
    repo.upsert_devices([])  # must not raise


# ingest_device_metrics / query_device_history

def test_empty_query_returns_empty_list(repo):
    results = repo.query_device_history(
        device_ids=["sda1"],
        start_utc="2026-10-08T00:00:00Z",
        end_utc="2026-10-08T01:00:00Z",
    )
    assert results == []

def test_query_device_history_no_device_ids_returns_empty(repo):
    repo.upsert_devices([DEVICE])
    repo.ingest_device_metrics([DEVICE_SAMPLE])
    assert repo.query_device_history([], "2026-10-08T00:00:00Z", "2026-10-08T23:59:59Z") == []

def test_ingest_and_query_device_metrics(repo):
    repo.upsert_devices([DEVICE])
    repo.ingest_device_metrics([DEVICE_SAMPLE])

    res = repo.query_device_history(
        device_ids=["nvme0n1"],
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
    )
    assert len(res) == 1
    assert res[0]["device_id"] == "nvme0n1"
    assert res[0]["read_iops"] == 1200.0

def test_ingest_device_metrics_empty_list_is_noop(repo):
    repo.ingest_device_metrics([])  # must not raise or insert anything
    assert repo.query_device_history(
        ["nvme0n1"], "2026-10-08T00:00:00Z", "2026-10-08T23:59:59Z"
    ) == []

def test_query_device_history_out_of_range_returns_empty(repo):
    repo.upsert_devices([DEVICE])
    repo.ingest_device_metrics([DEVICE_SAMPLE])  # timestamp: 20:00:10Z
    res = repo.query_device_history(
        device_ids=["nvme0n1"],
        start_utc="2026-10-08T21:00:00Z",  # after the sample
        end_utc="2026-10-08T22:00:00Z",
    )
    assert res == []

def test_query_device_history_bucketed(repo):
    repo.upsert_devices([DEVICE])
    sample_a = {**DEVICE_SAMPLE, "timestamp_utc": "2026-10-08T20:00:10Z",
                "read_iops": 1000.0, "write_iops": 200.0}
    sample_b = {**DEVICE_SAMPLE, "timestamp_utc": "2026-10-08T20:00:40Z",
                "read_iops": 2000.0, "write_iops": 400.0}
    repo.ingest_device_metrics([sample_a, sample_b])

    bucketed = repo.query_device_history(
        device_ids=["nvme0n1"],
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
        bucket_seconds=60,
    )
    assert len(bucketed) == 1
    assert bucketed[0]["sample_count"] == 2
    assert bucketed[0]["avg_read_iops"] == 1500.0
    assert bucketed[0]["avg_write_iops"] == 300.0
    assert bucketed[0]["timestamp_utc"].endswith("Z")



# ingest_process_metrics / query_process_history

def test_process_history_raw_and_bucketed(repo):
    samples = [
        PROCESS_SAMPLE,
        {**PROCESS_SAMPLE, "timestamp_utc": "2026-10-08T20:00:20Z",
         "read_bytes_per_sec": 3_000_000.0, "write_bytes_per_sec": 4_000_000.0},
    ]
    repo.ingest_process_metrics(samples)

    # Raw query
    raw = repo.query_process_history(
        [PROC_ID], "2026-10-08T20:00:00Z", "2026-10-08T20:01:00Z"
    )
    assert len(raw) == 2

    # Bucketed query
    bucketed = repo.query_process_history(
        [PROC_ID], "2026-10-08T20:00:00Z", "2026-10-08T20:01:00Z", bucket_seconds=60
    )
    assert len(bucketed) == 1
    assert bucketed[0]["sample_count"] == 2
    assert bucketed[0]["avg_read_bytes_per_sec"] == 2_000_000.0
    assert bucketed[0]["avg_write_bytes_per_sec"] == 3_000_000.0
    assert bucketed[0]["timestamp_utc"] == "2026-10-08T20:00:00Z"
    assert bucketed[0]["timestamp_utc"].endswith("Z")

def test_query_process_history_no_ids_returns_empty(repo):
    repo.ingest_process_metrics([PROCESS_SAMPLE])
    assert repo.query_process_history(
        [], "2026-10-08T20:00:00Z", "2026-10-08T20:01:00Z"
    ) == []

def test_query_process_history_out_of_range_returns_empty(repo):
    repo.ingest_process_metrics([PROCESS_SAMPLE])  # timestamp: 20:00:10Z
    res = repo.query_process_history(
        [PROC_ID], "2026-10-08T21:00:00Z", "2026-10-08T22:00:00Z"
    )
    assert res == []

def test_process_instance_id_built_from_pid_and_start_time(repo):
    # When no explicit process_instance_id is given the repo builds it as
    # "{pid}_{start_time_utc}" — verify the composite key round-trips correctly.
    repo.ingest_process_metrics([PROCESS_SAMPLE])
    rows = repo.query_process_history(
        [PROC_ID], "2026-10-08T20:00:00Z", "2026-10-08T20:01:00Z"
    )
    assert len(rows) == 1
    assert rows[0]["process_instance_id"] == PROC_ID
    assert rows[0]["pid"] == 1420
    assert rows[0]["process_name"] == "blender"


# ingest_file_activity / query_file_heat

def test_ingest_file_activity_empty_list_is_noop(repo):
    # Must not raise or insert anything when given an empty list
    repo.ingest_file_activity([])
    assert repo.query_file_heat(
        start_utc="2026-10-08T00:00:00Z", end_utc="2026-10-08T01:00:00Z"
    ) == []

def test_query_file_heat_empty_when_no_records(repo):
    result = repo.query_file_heat(
        start_utc="2026-10-08T00:00:00Z",
        end_utc="2026-10-08T23:59:59Z",
        limit=50,
        device_ids=["nvme0n1"],
    )
    assert result == []

def test_ingest_and_query_file_heat(repo):
    samples = [
        {
            "host_id": "host_1",
            "file_id": "f_001",
            "path": "/var/log/syslog",
            "device_id": "nvme0n1",
            "window_start_utc": "2026-10-08T20:00:00Z",
            "window_end_utc": "2026-10-08T20:00:10Z",
            "read_bytes": 1000,
            "write_bytes": 5000,
            "read_ops": 2,
            "write_ops": 10,
            "file_size_bytes": 204800,
            "read_average_gap": 0.0,
            "write_average_gap": 512.5,
            "source": "os_agent",
        },
        {
            "host_id": "host_1",
            "file_id": "f_001",
            "path": "/var/log/syslog",
            "device_id": "nvme0n1",
            "window_start_utc": "2026-10-08T20:00:10Z",
            "window_end_utc": "2026-10-08T20:00:20Z",
            "read_bytes": 2000,
            "write_bytes": 3000,
            "read_ops": 4,
            "write_ops": 6,
            "file_size_bytes": 207800,
            "read_average_gap": 1024.0,
            "write_average_gap": 0.0,
            "source": "os_agent",
        },
        {
            "host_id": "host_1",
            "file_id": "f_002",
            "path": "/home/user/video.mp4",
            "device_id": "sda1",
            "window_start_utc": "2026-10-08T20:00:00Z",
            "window_end_utc": "2026-10-08T20:00:20Z",
            "read_bytes": 50000,
            "write_bytes": 0,
            "read_ops": 50,
            "write_ops": 0,
            "file_size_bytes": 104857600,
            "read_average_gap": None,
            "write_average_gap": None,
            "source": "os_agent",
        },
    ]
    repo.ingest_file_activity(samples)

    # 1. General heat query (ordered by total_bytes DESC -> video.mp4 first)
    all_heat = repo.query_file_heat(
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
    )
    assert len(all_heat) == 2
    assert all_heat[0]["path"] == "/home/user/video.mp4"
    assert all_heat[0]["total_bytes"] == 50000

    # 2. Path filter (Mohan's requirement: searchable by absolute filepath)
    syslog_heat = repo.query_file_heat(
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
        path="/var/log/syslog",
    )
    assert len(syslog_heat) == 1
    assert syslog_heat[0]["total_read_bytes"] == 3000
    assert syslog_heat[0]["total_write_bytes"] == 8000
    assert syslog_heat[0]["total_bytes"] == 11000
    assert syslog_heat[0]["sample_count"] == 2
    assert syslog_heat[0]["total_read_ops"] == 6
    assert syslog_heat[0]["total_write_ops"] == 16
    assert syslog_heat[0]["avg_read_average_gap"] == 512.0
    assert syslog_heat[0]["avg_write_average_gap"] == 256.25


def test_query_file_activity_windows_with_gaps(repo):
    samples = [
        {
            "host_id": "host_1",
            "file_id": "f_100",
            "path": "/data/seq.bin",
            "device_id": "nvme0n1",
            "window_start_utc": "2026-10-08T20:00:00Z",
            "window_end_utc": "2026-10-08T20:01:00Z",
            "read_bytes": 1048576,
            "write_bytes": 0,
            "read_ops": 16,
            "write_ops": 0,
            "file_size_bytes": 10485760,
            "read_average_gap": 0.0,
            "write_average_gap": None,
            "source": "os_agent",
        },
        {
            "host_id": "host_1",
            "file_id": "f_101",
            "path": "/data/random.bin",
            "device_id": "nvme0n1",
            "window_start_utc": "2026-10-08T20:00:00Z",
            "window_end_utc": "2026-10-08T20:01:00Z",
            "read_bytes": 524288,
            "write_bytes": 262144,
            "read_ops": 128,
            "write_ops": 64,
            "file_size_bytes": 20971520,
            "read_average_gap": 65536.5,
            "write_average_gap": 32768.25,
            "source": "os_agent",
        },
    ]
    repo.ingest_file_activity(samples)

    windows = repo.query_file_activity_windows(
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:01:00Z",
        device_ids=["nvme0n1"],
    )
    assert len(windows) == 2

    seq_window = next(w for w in windows if w["file_id"] == "f_100")
    assert seq_window["read_average_gap"] == 0.0
    assert seq_window["write_average_gap"] is None

    rand_window = next(w for w in windows if w["file_id"] == "f_101")
    assert rand_window["read_average_gap"] == 65536.5
    assert rand_window["write_average_gap"] == 32768.25


def test_query_file_activity_windows_returns_latest_desc_with_limit(repo):
    # Ingest 3 windows ordered across time; with limit=2, query must return the latest 2 (DESC)
    samples = [
        {
            "host_id": "host_1",
            "file_id": f"f_{i}",
            "path": f"/data/file_{i}.bin",
            "device_id": "nvme0n1",
            "window_start_utc": f"2026-10-08T20:0{i}:00Z",
            "window_end_utc": f"2026-10-08T20:0{i}:59Z",
            "read_bytes": 1000 * i,
            "write_bytes": 0,
            "read_ops": i,
            "write_ops": 0,
            "file_size_bytes": 10000,
            "source": "os_agent",
        }
        for i in range(1, 4)
    ]
    repo.ingest_file_activity(samples)

    windows = repo.query_file_activity_windows(
        start_utc="2026-10-08T20:00:00Z",
        end_utc="2026-10-08T20:10:00Z",
        limit=2,
    )
    assert len(windows) == 2
    # Most recent first
    assert windows[0]["file_id"] == "f_3"
    assert windows[1]["file_id"] == "f_2"


# save_settings / get_settings

def test_settings_roundtrip(repo):
    repo.save_settings({"theme": "dark", "auto_mode": True, "threshold": 0.75})
    settings = repo.get_settings()
    assert settings["theme"] == "dark"
    assert settings["auto_mode"] is True
    assert settings["threshold"] == 0.75

def test_settings_upsert_overwrites_existing_key(repo):
    repo.save_settings({"mode": "manual"})
    repo.save_settings({"mode": "auto"})
    assert repo.get_settings()["mode"] == "auto"

def test_get_settings_returns_empty_dict_when_nothing_saved(repo):
    assert repo.get_settings() == {}

def test_settings_preserves_json_types(repo):
    # Lists and nested dicts must survive a round-trip through JSON serialization
    repo.save_settings({"devices": ["sda", "nvme0n1"], "limits": {"iops": 500}})
    s = repo.get_settings()
    assert s["devices"] == ["sda", "nvme0n1"]
    assert s["limits"] == {"iops": 500}

# save_recommendations / list_recommendations

def test_recommendation_upsert_updates_fields(repo):
    repo.save_recommendations([RECOMMENDATION])

    updated = {**RECOMMENDATION, "requires_approval": False, "reason": "user_override"}
    repo.save_recommendations([updated])

    stored = repo.list_recommendations(mode="raid0")
    assert len(stored) == 1
    assert stored[0]["requires_approval"] is False
    assert stored[0]["reason"] == "user_override"

def test_list_recommendations_no_filter_returns_all(repo):
    rec_a = {**RECOMMENDATION, "recommendation_id": "rec_a", "mode": "raid0"}
    rec_b = {**RECOMMENDATION, "recommendation_id": "rec_b", "mode": "ssd_caching",
             "action": "cache"}
    repo.save_recommendations([rec_a, rec_b])
    all_recs = repo.list_recommendations()
    assert len(all_recs) == 2

def test_list_recommendations_mode_filter_isolates_correctly(repo):
    rec_a = {**RECOMMENDATION, "recommendation_id": "rec_a", "mode": "raid0"}
    rec_b = {**RECOMMENDATION, "recommendation_id": "rec_b", "mode": "ssd_caching",
             "action": "cache"}
    repo.save_recommendations([rec_a, rec_b])

    raid_recs = repo.list_recommendations(mode="raid0")
    assert len(raid_recs) == 1
    assert raid_recs[0]["mode"] == "raid0"

    ssd_recs = repo.list_recommendations(mode="ssd_caching")
    assert len(ssd_recs) == 1
    assert ssd_recs[0]["mode"] == "ssd_caching"

def test_list_recommendations_deserializes_json_fields(repo):
    repo.save_recommendations([RECOMMENDATION])
    stored = repo.list_recommendations()[0]
    # estimated_benefit and constraints must come back as Python objects, not raw JSON strings
    assert isinstance(stored["estimated_benefit"], dict)
    assert stored["estimated_benefit"]["iops_boost"] == 20
    assert isinstance(stored["constraints"], list)

def test_list_recommendations_requires_approval_is_bool(repo):
    repo.save_recommendations([RECOMMENDATION])  # requires_approval=True
    stored = repo.list_recommendations()[0]
    assert stored["requires_approval"] is True
    assert isinstance(stored["requires_approval"], bool)

def test_save_recommendations_empty_list_is_noop(repo):
    repo.save_recommendations([])  # must not raise
    assert repo.list_recommendations() == []

def test_save_recommendations_replaces_previous_batch_per_mode(repo):
    first_raid = {
        **RECOMMENDATION,
        "recommendation_id": "raid0-ts1",
        "mode": "raid0",
        "created_at_utc": "2026-10-08T20:00:00Z",
    }
    second_raid = {
        **RECOMMENDATION,
        "recommendation_id": "raid0-ts2",
        "mode": "raid0",
        "created_at_utc": "2026-10-08T20:05:00Z",
    }
    ssd_rec = {
        **RECOMMENDATION,
        "recommendation_id": "ssd-ts1",
        "mode": "ssd_caching",
        "action": "cache",
        "created_at_utc": "2026-10-08T20:00:00Z",
    }

    repo.save_recommendations([first_raid, ssd_rec])
    # Refreshing raid0 with a new timestamped ID replaces old raid0 rows
    # while leaving ssd_caching rows untouched.
    repo.save_recommendations([second_raid])

    raid_recs = repo.list_recommendations(mode="raid0")
    ssd_recs = repo.list_recommendations(mode="ssd_caching")
    assert [r["recommendation_id"] for r in raid_recs] == ["raid0-ts2"]
    assert [r["recommendation_id"] for r in ssd_recs] == ["ssd-ts1"]


# file_subscriptions / file_move_records (File migration & resume)

def test_file_subscription_lifecycle(repo):
    sub = {
        "subscription_id": "sub_1",
        "path": "/data/hot_dir",
        "target_type": "folder",
        "status": "active",
    }
    repo.upsert_file_subscription(sub)
    active = repo.list_file_subscriptions(status="active")
    assert len(active) == 1
    assert active[0]["path"] == "/data/hot_dir"
    assert active[0]["target_type"] == "folder"

    # Upsert on conflict (same path, updated status)
    repo.upsert_file_subscription({**sub, "status": "paused"})
    all_subs = repo.list_file_subscriptions()
    assert len(all_subs) == 1
    assert all_subs[0]["status"] == "paused"
    assert repo.list_file_subscriptions(status="active") == []


def test_file_move_record_lifecycle_and_resume(repo):
    move = {
        "move_id": "move_1",
        "source_path": "/mnt/hdd/large.dat",
        "target_path": "/mnt/ssd/large.dat",
        "bytes_total": 104857600,
        "bytes_moved": 0,
        "status": "approved",
    }
    repo.save_file_move_record(move)

    # Incomplete moves for resume
    incomplete = repo.get_incomplete_file_moves()
    assert len(incomplete) == 1
    assert incomplete[0]["move_id"] == "move_1"
    assert incomplete[0]["status"] == "approved"

    # Update progress to in_progress
    repo.save_file_move_record({
        **move,
        "bytes_moved": 52428800,
        "status": "in_progress",
        "started_at_utc": "2026-10-08T21:00:00Z",
    })
    incomplete = repo.get_incomplete_file_moves()
    assert len(incomplete) == 1
    assert incomplete[0]["bytes_moved"] == 52428800
    assert incomplete[0]["status"] == "in_progress"

    # Complete the move
    repo.save_file_move_record({
        **move,
        "bytes_moved": 104857600,
        "status": "completed",
        "completed_at_utc": "2026-10-08T21:05:00Z",
    })
    assert repo.get_incomplete_file_moves() == []
    completed = repo.list_file_move_records(status="completed")
    assert len(completed) == 1
    assert completed[0]["bytes_moved"] == 104857600
    assert completed[0]["action"] == "move"


def test_file_move_record_action_copy_and_validation(repo):
    copy_rec = {
        "move_id": "copy_1",
        "action": "copy",
        "source_path": "/hdd/model.bin",
        "target_path": "/ssd/model.bin",
        "bytes_total": 2048,
        "bytes_moved": 512,
        "status": "in_progress",
    }
    repo.save_file_move_record(copy_rec)
    incomplete = repo.get_incomplete_file_moves()
    assert len(incomplete) == 1
    assert incomplete[0]["action"] == "copy"

    # Progress update without re-specifying action must preserve 'copy'
    repo.save_file_move_record({
        "move_id": "copy_1",
        "source_path": "/hdd/model.bin",
        "target_path": "/ssd/model.bin",
        "bytes_total": 2048,
        "bytes_moved": 2048,
        "status": "completed",
    })
    repo.save_file_move_record({
        "move_id": "move_2",
        "action": "move",
        "source_path": "/hdd/other.bin",
        "target_path": "/ssd/other.bin",
        "status": "completed",
    })

    copies = repo.list_file_move_records(action="copy")
    moves = repo.list_file_move_records(action="move")
    assert [r["move_id"] for r in copies] == ["copy_1"]
    assert [r["move_id"] for r in moves] == ["move_2"]

    with pytest.raises(ValueError):
        repo.save_file_move_record({
            "move_id": "bad_1",
            "action": "delete",
            "source_path": "/hdd/bad.bin",
            "target_path": "/ssd/bad.bin",
        })
