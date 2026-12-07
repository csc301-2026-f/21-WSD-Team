# SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
# SPDX-License-Identifier: GPL-3.0-only
import os
import subprocess
import threading
from typing import Callable, TypeVar

from .models import ErrorCode
from .constants import *


def validate_tracking_path(path: str) -> ErrorCode | None:
    """Validate a caller-supplied Linux path before filesystem access."""
    if not isinstance(path, str):
        return ErrorCode.INVALID_PATH
    try:
        os.fsencode(path)
    except UnicodeEncodeError:
        return ErrorCode.INVALID_PATH
    if not os.path.isabs(path):
        return ErrorCode.PATH_NOT_ABSOLUTE
    if any(ord(ch) < 32 or ord(ch) == 127 or ch in ";&|`<>" for ch in path):
        return ErrorCode.INVALID_PATH
    if "$(" in path or "${" in path:
        return ErrorCode.INVALID_PATH
    return None


def resolve_mergerfs_path(source_path: str) -> tuple[str, str] | ErrorCode:
    """
    Find where a file on a mergerfs mount is actually stored.

    Equivalent to `getfattr -n user.mergerfs.fullpath <source_path>`.

    :param source_path: Absolute path of a file inside a mergerfs mount
    :return: (actual_path, relative_path), e.g.
             ("/run/media/wisky/test2/UofT_document/a.md", "UofT_document/a.md"),
             or ErrorCode.NOT_ON_MERGERFS if the path is not on a mergerfs mount
             or mergerfs xattrs are disabled
    """
    error = validate_tracking_path(source_path)
    if error is not None:
        return error

    try:
        actual_path = os.fsdecode(os.getxattr(source_path, MERGERFS_FULLPATH_XATTR))
        relative_path = os.fsdecode(os.getxattr(source_path, MERGERFS_RELPATH_XATTR))
    except OSError:
        return ErrorCode.NOT_ON_MERGERFS

    return actual_path, relative_path.lstrip("/")


class _TransferHandle:
    """Track a background file transfer by polling its process and destination."""

    _failed_error: ErrorCode
    _cancelled_error: ErrorCode

    def _completed(self, returncode: int) -> bool:
        raise NotImplementedError

    def __init__(self, source_path: str, actual_path: str, destination_path: str,
                 total_bytes: int, process: subprocess.Popen):
        self.source_path = source_path
        self.actual_path = actual_path
        self.destination_path = destination_path
        self.total_bytes = total_bytes

        self._process = process
        self._result: str | ErrorCode | None = None
        self._last_progress = 0.0
        self._lock = threading.Lock()

    def is_running(self) -> bool:
        with self._lock:
            self._update_locked()
            return self._result is None

    def progress(self) -> float:
        """Return the fraction copied while running and 100.0 on success."""
        with self._lock:
            self._update_locked()
            if self._result == self.destination_path:
                return 100.0
            if self._result is not None:
                return self._last_progress
            if self.total_bytes > 0:
                try:
                    copied = os.path.getsize(self.destination_path)
                except OSError:
                    copied = 0
                self._last_progress = min(copied / self.total_bytes, 0.9999)
            return self._last_progress

    def result(self) -> str | ErrorCode | None:
        """Return None while running, then the destination path or an error."""
        with self._lock:
            self._update_locked()
            return self._result

    def wait(self, timeout: float | None = None) -> str | ErrorCode | None:
        """
        Block until the transfer finishes, or until timeout seconds have passed.

        :param timeout: Seconds to wait, or None to wait until finished
        :return: Same as result(); None if the timeout passed first
        """
        try:
            self._process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return None
        return self.result()

    def cancel(self) -> bool:
        """Stop the transfer and remove its partial destination if cancelled."""
        with self._lock:
            self._update_locked()
            if self._result is not None:
                return False

            self._process.terminate()
            try:
                self._process.wait(timeout=CANCEL_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
                self._process.kill()
                self._process.wait()

            if not self._completed(self._process.returncode):
                try:
                    os.remove(self.destination_path)
                except OSError:
                    pass
                self._result = self._cancelled_error
                return True

            self._result = self.destination_path
            return False

    def _update_locked(self) -> None:
        if self._result is not None:
            return
        returncode = self._process.poll()
        if returncode is None:
            return

        self._result = self.destination_path if self._completed(returncode) else self._failed_error


class MoveHandle(_TransferHandle):
    """A background mergerfs move."""

    _failed_error = ErrorCode.MOVE_FAILED
    _cancelled_error = ErrorCode.MOVE_CANCELLED

    def _completed(self, returncode: int) -> bool:
        return returncode == 0 or (
            not os.path.lexists(self.actual_path) and os.path.lexists(self.destination_path)
        )


class CopyHandle(_TransferHandle):
    """A background mergerfs copy."""

    _failed_error = ErrorCode.COPY_FAILED
    _cancelled_error = ErrorCode.COPY_CANCELLED

    def _completed(self, returncode: int) -> bool:
        return returncode == 0


def start_mergerfs_move(source_path: str, destination_mount: str) -> MoveHandle | ErrorCode:
    """
    Start moving a file in a mergerfs pool from the partition that holds it
    to another partition, keeping the same relative path. Returns immediately.

    Calls `mv` on the underlying partition paths, not on the mergerfs path.
    The destination directory must already exist. An existing file at the
    destination is never overwritten.

    :param source_path: Absolute path of the file inside the mergerfs mount
    :param destination_mount: Absolute mount point of the destination partition
    :return: MoveHandle for the running move, or an ErrorCode if it could not
             start: INVALID_PATH, PATH_NOT_ABSOLUTE, FILE_NOT_FOUND, NOT_A_DIRECTORY,
             NOT_ON_MERGERFS, ALREADY_ON_DESTINATION, FILE_ALREADY_EXISTS or
             MOVE_FAILED (mv could not be run)
    """
    return _start_mergerfs_transfer(source_path, destination_mount, MoveHandle)


def start_mergerfs_copy(source_path: str, destination_mount: str) -> CopyHandle | ErrorCode:
    """Copy to the same relative path on another partition and return immediately."""
    return _start_mergerfs_transfer(source_path, destination_mount, CopyHandle)


_Handle = TypeVar("_Handle", MoveHandle, CopyHandle)


def _start_mergerfs_transfer(
    source_path: str, destination_mount: str, handle_type: type[_Handle],
) -> _Handle | ErrorCode:
    for path in (source_path, destination_mount):
        error = validate_tracking_path(path)
        if error is not None:
            return error
    if not os.path.isfile(source_path):
        return ErrorCode.FILE_NOT_FOUND
    if not os.path.isdir(destination_mount):
        return ErrorCode.NOT_A_DIRECTORY

    resolved = resolve_mergerfs_path(source_path)
    if isinstance(resolved, ErrorCode):
        return resolved
    actual_path, relative_path = resolved
    destination_path = os.path.join(destination_mount, relative_path)

    if os.path.realpath(actual_path) == os.path.realpath(destination_path):
        return ErrorCode.ALREADY_ON_DESTINATION
    if os.path.lexists(destination_path):
        return ErrorCode.FILE_ALREADY_EXISTS

    try:
        total_bytes = os.path.getsize(actual_path)
    except OSError:
        return ErrorCode.FILE_NOT_FOUND

    if handle_type is CopyHandle:
        # Claim the destination before launching cp so concurrent copies cannot overwrite it.
        try:
            fd = os.open(destination_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        except FileExistsError:
            return ErrorCode.FILE_ALREADY_EXISTS
        except OSError:
            return ErrorCode.COPY_FAILED
        command = ["cp", "-p"]
    else:
        command = ["mv"]

    try:
        process = subprocess.Popen(
            [*command, "--", actual_path, destination_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        if handle_type is CopyHandle:
            os.unlink(destination_path)
        return handle_type._failed_error

    return handle_type(source_path, actual_path, destination_path, total_bytes, process)


def move_mergerfs_file(
    source_path: str,
    destination_mount: str,
    on_progress: Callable[[float], None] | None = None,
    progress_interval: float = DEFAULT_PROGRESS_INTERVAL,
) -> str | ErrorCode:
    """
    Blocking version of start_mergerfs_move(): waits until the move finishes.

    :param source_path: Absolute path of the file inside the mergerfs mount
    :param destination_mount: Absolute mount point of the destination partition
    :param on_progress: Called with the percentage moved (0.0 to 100.0), only
                        when the value changes
    :param progress_interval: Seconds between progress checks
    :return: New actual path of the file on the destination partition, or an
             ErrorCode (see start_mergerfs_move; also MOVE_FAILED if mv fails)
    """
    handle = start_mergerfs_move(source_path, destination_mount)
    return _wait_for_transfer(handle, on_progress, progress_interval)


def copy_mergerfs_file(
    source_path: str,
    destination_mount: str,
    on_progress: Callable[[float], None] | None = None,
    progress_interval: float = DEFAULT_PROGRESS_INTERVAL,
) -> str | ErrorCode:
    """Copy a mergerfs file and wait, reporting progress as it changes."""
    handle = start_mergerfs_copy(source_path, destination_mount)
    return _wait_for_transfer(handle, on_progress, progress_interval)


def _wait_for_transfer(
    handle: _TransferHandle | ErrorCode,
    on_progress: Callable[[float], None] | None,
    progress_interval: float,
) -> str | ErrorCode:
    if isinstance(handle, ErrorCode):
        return handle

    last_reported = None
    while True:
        result = handle.wait(timeout=progress_interval)
        percent = handle.progress()
        if on_progress is not None and percent != last_reported:
            last_reported = percent
            on_progress(percent)
        if result is not None:
            return result
