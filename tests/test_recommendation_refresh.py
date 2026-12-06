from datetime import datetime, timedelta, timezone

import pytest

from backend.algorithms.algo01 import evaluate_raid0_policy
from backend.algorithms.algo02 import evaluate_ssd_caching_policy
from backend.core import service as service_module
from backend.core.algo_adapter import AlgorithmAdapter
from backend.core.db_adapter import DataBaseAdaptor
from backend.core.http_api import create_http_api
from backend.core.service import CoreService
from backend.db.repository import SQLiteHistoryRepository

HOST = "host-test"
START = datetime(2026, 12, 4, 10, 0, 0, tzinfo=timezone.utc)
ACTIONABLE = {"move", "cache"}


def _device(device_id, media_type, free_bytes):
    return {
        "host_id": HOST, "device_id": device_id, "display_name": device_id,
        "media_type": media_type, "capacity_bytes": 10**12, "free_bytes": free_bytes,
        "mount_points": [f"/mnt/{device_id}"], "is_available": True,
    }


DEVICES = [_device("hdd-1", "hdd", 5 * 10**11), _device("ssd-1", "ssd", 9 * 10**11)]

# Inputs that should produce no actionable recommendation, so the policy
# falls back to its single "none" explanation record.
NO_ACTION_CASES = {
    "no_file_activity": (DEVICES, {"file_activity": []}),
    "no_ssd": ([_device("hdd-1", "hdd", 5 * 10**11), _device("hdd-2", "hdd", 5 * 10**11)],
               {"file_activity": []}),
    "duplicate_device_id": ([DEVICES[0], dict(DEVICES[0])], {"file_activity": []}),
}

POLICIES = {"raid0": evaluate_raid0_policy, "ssd_caching": evaluate_ssd_caching_policy}


def _stamp(moment):
    return moment.isoformat().replace("+00:00", "Z")


def _run(policy, devices, history, moment):
    realtime = {"host_id": HOST, "evaluation_time_utc": _stamp(moment)}
    return policy(devices, realtime, history, {}, {"file_move": True, "file_cache": True})


# ---------------------------------------------------------------------------
# Part 1: one algorithm run (passes today)
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("mode", sorted(POLICIES))
@pytest.mark.parametrize("case", sorted(NO_ACTION_CASES))
def test_one_run_returns_exactly_one_none_record(mode, case):
    devices, history = NO_ACTION_CASES[case]
    result = _run(POLICIES[mode], devices, history, START)

    nones = [r for r in result if r["action"] == "none"]
    assert len(result) == 1 and len(nones) == 1, result
    assert nones[0]["mode"] == mode
    # A "none" record must not pretend to be about a file or device.
    assert nones[0]["file_id"] is None
    assert nones[0]["source_device_id"] is None
    assert nones[0]["target_device_id"] is None
    assert nones[0]["requires_approval"] is False


@pytest.mark.parametrize("mode", sorted(POLICIES))
def test_none_is_never_mixed_with_real_recommendations(mode):
    devices, history = NO_ACTION_CASES["no_file_activity"]
    result = _run(POLICIES[mode], devices, history, START)
    actions = {r["action"] for r in result}
    assert not ("none" in actions and actions & ACTIONABLE), result


@pytest.mark.parametrize("mode", sorted(POLICIES))
def test_none_id_changes_with_time_which_is_why_the_database_piles_them_up(mode):
    """Documents the cause: same inputs, a minute apart, give a different ID.

    If the team fixes the bug by making the "none" ID stable instead of by
    replacing old records, this test will start failing; delete it then.
    """
    devices, history = NO_ACTION_CASES["no_file_activity"]
    first = _run(POLICIES[mode], devices, history, START)[0]
    later = _run(POLICIES[mode], devices, history, START + timedelta(minutes=1))[0]
    assert first["recommendation_id"] != later["recommendation_id"]


# ---------------------------------------------------------------------------
# Part 2: several refreshes through CORE -> real SQLite -> HTTP API
# ---------------------------------------------------------------------------

class FakeAgent:
    """Enough of an agent for refresh_recommendation outside demo mode."""

    def get_devices(self):
        return [dict(d) for d in DEVICES]


class SteppingClock(datetime):
    """datetime whose now() moves forward one minute per call."""

    current = START

    @classmethod
    def now(cls, tz=None):
        cls.current += timedelta(minutes=1)
        return cls.current


@pytest.fixture
def client(tmp_path, monkeypatch):
    SteppingClock.current = START
    monkeypatch.setattr(service_module, "datetime", SteppingClock)
    repository = SQLiteHistoryRepository(str(tmp_path / "wsd.db"))
    core = CoreService(
        FakeAgent(),
        AlgorithmAdapter(evaluate_raid0_policy, evaluate_ssd_caching_policy),
        DataBaseAdaptor(repository),
        {"file_move": True, "file_cache": False},
        host_id=HOST,
    )
    app = create_http_api(core)
    app.testing = True
    return app.test_client()


def _refresh(client, mode):
    response = client.post(f"/api/v1/recommendations/refresh?mode={mode}")
    assert response.status_code == 200, response.get_json()
    return response.get_json()["data"]


def _saved(client, mode):
    response = client.get(f"/api/v1/recommendations?mode={mode}")
    assert response.status_code == 200, response.get_json()
    return response.get_json()["data"]


@pytest.mark.parametrize("mode", sorted(POLICIES))
def test_single_refresh_shows_one_none(client, mode):
    """Passes today: one refresh on an empty database is fine."""
    assert [r["action"] for r in _refresh(client, mode)] == ["none"]
    assert [r["action"] for r in _saved(client, mode)] == ["none"]


@pytest.mark.xfail(strict=True, reason="Bug: each refresh adds another empty 'none' "
                   "recommendation; remove this marker when the fix is merged")
@pytest.mark.parametrize("mode", sorted(POLICIES))
def test_repeated_refreshes_leave_at_most_one_none_per_mode(client, mode):
    for _ in range(3):
        _refresh(client, mode)
    nones = [r for r in _saved(client, mode) if r["action"] == "none"]
    assert len(nones) <= 1, f"{len(nones)} empty cards would be shown in the frontend"


@pytest.mark.xfail(strict=True, reason="Bug: saved recommendations keep every old "
                   "refresh; remove this marker when the fix is merged")
@pytest.mark.parametrize("mode", sorted(POLICIES))
def test_saved_list_matches_latest_refresh(client, mode):
    _refresh(client, mode)
    latest = _refresh(client, mode)
    assert _saved(client, mode) == latest


def test_refreshing_one_mode_does_not_touch_the_other(client):
    """Guard for the fix: clearing old raid0 records must keep ssd_caching ones."""
    ssd = _refresh(client, "ssd_caching")
    _refresh(client, "raid0")
    assert _saved(client, "ssd_caching") == ssd
