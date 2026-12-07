"""CORE path routing tests use mocked agents and storage."""
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from backend.core.service import CoreService, CoreError
from backend.core.agent_adapter import LinuxAgentAdapter


def service():
    agent = Mock()
    handle = SimpleNamespace(
        source_path="C:/data/a.bin", destination_path="D:/data/a.bin",
        total_bytes=10,
    )
    agent.start_move.return_value = (handle, None)
    return CoreService(agent, Mock(), Mock(), host_id="test")


@pytest.mark.parametrize("destination,relative", [
    ("D:", None), ("D:/", None), ("D:\\", None),
    ("D:/folder/b.bin", "folder\\b.bin"),
    ("D:\\folder\\b.bin", "folder\\b.bin"),
])
def test_windows_destination(destination, relative):
    core = service()
    action_id = core.execute_movement("C:/data/a.bin", destination)
    core.agent.start_move.assert_called_once_with("C:/data/a.bin", "D:", relative)
    assert action_id in core.movements


def test_recommended_drive_preserves_relative_path():
    core = service()
    core.database.list_recommendations.return_value = [{
        "recommendation_id": "r", "action": "move", "file_id": "f",
        "target_device_id": "target",
    }]
    core.database.query_file_activity_windows.return_value = [
        {"file_id": "f", "path": "C:/data/a.bin"},
    ]
    core.agent.get_devices.return_value = [
        {"device_id": "target", "mount_points": ["D:"]},
    ]
    core.execute_movement(None, None, "r")
    core.agent.start_move.assert_called_once_with("C:/data/a.bin", "D:", None)


@pytest.mark.parametrize("destination", [
    None, "", 1, "relative.bin", "D:relative.bin", "/folder/file",
    "D:/folder/", "D:/../file", "D:/folder//file", "D:/file:stream",
    "D:/bad?.bin", "D:/bad\x00.bin", "//server/share/file",
])
def test_invalid_windows_destination(destination):
    core = service()
    with pytest.raises(ValueError):
        core.execute_movement("C:/data/a.bin", destination)
    core.agent.start_move.assert_not_called()
    core.database.save_file_move_record.assert_not_called()


def test_move_error_uses_exception_text():
    core = service()
    error = ValueError("destination exists")
    error.code = SimpleNamespace(name="DESTINATION_EXISTS")
    core.agent.start_move.return_value = (None, error)
    result = core.execute_movement("C:/data/a.bin", "D:")
    assert isinstance(result, CoreError)
    assert result.code == "DESTINATION_EXISTS"
    assert not core.movements


def test_linux_destination_is_forwarded_unchanged():
    core = service()
    core.agent = Mock(spec=LinuxAgentAdapter)
    core.agent.start_move_file.return_value = SimpleNamespace(
        source_path="/pool/a", destination_path="/ssd/a", total_bytes=10,
    )
    core.execute_movement("/pool/a", "/ssd")
    core.agent.start_move_file.assert_called_once_with("/pool/a", "/ssd")


def test_invalid_destination_http_response():
    from backend.core.http_api import create_http_api
    core = service()
    response = create_http_api(core).test_client().post(
        "/api/v1/actions/execute",
        json={"file_path": "C:/data/a.bin", "destination_mount": "D:relative"},
    )
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_DESTINATION"
    core.agent.start_move.assert_not_called()
