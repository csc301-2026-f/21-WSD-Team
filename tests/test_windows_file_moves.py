"""Windows filesystem tests; controlled pauses make cancellation deterministic."""
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
import pytest

if sys.platform != "win32":
    pytest.skip("Windows filesystem and dependencies required", allow_module_level=True)
pytest.importorskip("wmi")
pytest.importorskip("win32file")
from backend.windows.file_operations import (
    MoveHandle, MoveStatus, MoveErrorCode, WindowsFileMover,
)
from backend.core.service import CoreService


def status(handle):
    core = CoreService(Mock(), Mock(), Mock())
    core.movements["test"] = handle
    return core.get_action_status("test")


def test_real_file_move_and_completion(tmp_path):
    source, target = tmp_path / "source", tmp_path / "target"
    payload = bytes(range(256)) * 8192
    source.write_bytes(payload)
    handle = MoveHandle(source_path=source, destination_path=target,
                        total_bytes=len(payload), chunk_size=4096)
    assert handle.wait(10)
    assert target.read_bytes() == payload
    assert not source.exists()
    assert not handle.temp_path.exists()
    assert status(handle) == {
        "progress": 100, "is_running": False, "result": str(target),
    }


def test_running_and_cancel_cleanup(tmp_path, monkeypatch):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"a" * 16384)
    entered, release = threading.Event(), threading.Event()
    original = Path.open

    class PausedReader:
        def __enter__(self):
            self.stream = original(source, "rb")
            return self
        def __exit__(self, *args):
            self.stream.close()
        def read(self, size):
            entered.set()
            assert release.wait(5)
            return self.stream.read(size)

    def open_file(path, *args, **kwargs):
        if path == source and args == ("rb",):
            return PausedReader()
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", open_file)
    handle = MoveHandle(source_path=source, destination_path=target,
                        total_bytes=16384, chunk_size=1024)
    try:
        assert entered.wait(5)
        assert status(handle)["is_running"] is True
        assert status(handle)["result"] is None
        assert handle.cancel(0) is False
    finally:
        release.set()
    assert handle.wait(5)
    assert status(handle)["result"] == "MOVE_CANCELLED"
    assert status(handle)["is_running"] is False
    assert source.stat().st_size == 16384
    assert not target.exists()
    assert not handle.temp_path.exists()


def test_failure_preserves_existing_temporary_file(tmp_path):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"source")
    temp = tmp_path / "target.moving"
    temp.write_bytes(b"another operation")
    handle = MoveHandle(source_path=source, destination_path=target, total_bytes=6)
    assert handle.wait(5)
    assert status(handle)["is_running"] is False
    assert status(handle)["result"] == "MOVE_FAILED"
    assert source.read_bytes() == b"source"
    assert temp.read_bytes() == b"another operation"


def test_cancel_at_switch_keeps_source(tmp_path, monkeypatch):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"source")
    original = MoveHandle.switch
    def cancel_before_switch(handle):
        handle._cancel_event.set()
        return original(handle)
    monkeypatch.setattr(MoveHandle, "switch", cancel_before_switch)
    handle = MoveHandle(source_path=source, destination_path=target, total_bytes=6)
    assert handle.wait(5)
    assert status(handle)["result"] == "MOVE_CANCELLED"
    assert source.read_bytes() == b"source"
    assert not target.exists()
    assert not handle.temp_path.exists()


def test_blocking_wrapper_real_file(tmp_path):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"wrapper")
    root = Path(tmp_path.anchor)
    provider = SimpleNamespace(list_devices=lambda: [
        SimpleNamespace(device_id=1, mount_points=[str(root).rstrip("\\/")]),
    ])
    mover = WindowsFileMover(provider)
    result = mover.move_file(source, str(root).rstrip("\\/"), target.relative_to(root))
    assert result.move_error is None
    assert target.read_bytes() == b"wrapper"
    assert not source.exists()
