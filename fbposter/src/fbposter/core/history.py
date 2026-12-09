"""Append-only log of publish attempts and results (data/history.jsonl).

An `attempt` line is written before a post is sent. If no result line follows it, the app stopped
half-way and the post may exist, so it counts as `unknown` and blocks an accidental second post.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ValidationError

from fbposter.core.errors import BusyError, HistoryError
from fbposter.core.models import Draft, DraftStatus, PostType

EventName = Literal["attempt", "published", "scheduled", "failed", "unknown", "deleted"]


class Event(BaseModel):
    event: EventName
    at: datetime
    attempt_id: str | None = None
    draft: str | None = None
    type: PostType | None = None
    digest: str | None = None
    schedule: datetime | None = None
    post_id: str | None = None
    permalink: str | None = None
    archived_as: str | None = None
    error: str | None = None


class History:
    def __init__(self, path: Path) -> None:
        self.path = path

    def append(self, event: Event) -> None:
        """Add one line and force it to disk. Raises OSError if that fails."""
        append_line(self.path, event.model_dump_json(exclude_none=True))

    def events(self) -> list[Event]:
        try:
            lines = self.path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            return []
        except (OSError, UnicodeDecodeError):
            raise HistoryError(f"Cannot read {self.path}") from None
        events = []
        for number, line in enumerate(lines, start=1):
            if not line.strip():
                continue
            try:
                events.append(Event.model_validate_json(line))
            except ValidationError:
                # Skipping it could hide a post that already went out.
                raise HistoryError(
                    f"Line {number} of {self.path} is damaged. Fix or remove that line, after "
                    "checking on Facebook whether its post went out."
                ) from None
        return events

    def blocking(self, draft: Draft) -> Event | None:
        """The earlier attempt that makes publishing this draft risky, if there is one."""
        attempts, deleted = self._attempts()
        latest_for_name = next(
            (event for event in reversed(attempts) if event.draft == draft.name), None
        )
        for event in reversed(attempts):
            same_content = event.digest == draft.digest
            if event.event in ("published", "scheduled"):
                if same_content and event.post_id not in deleted:
                    return event
            elif event.event in ("attempt", "unknown") and (
                # Also by name: fixing a typo does not make an unclear first try safe to repeat.
                same_content or event is latest_for_name
            ):
                return event
        return None

    def posted(self, digest: str, now: datetime) -> DraftStatus | None:
        """Status of the newest post with exactly this content."""
        attempts, deleted = self._attempts()
        for event in reversed(attempts):
            if event.digest == digest and event.event in ("published", "scheduled"):
                return _status(event, deleted, now)
        return None

    def archived_status(self, archived_as: str, now: datetime) -> DraftStatus:
        attempts, deleted = self._attempts()
        for event in reversed(attempts):
            if event.archived_as == archived_as:
                return _status(event, deleted, now)
        return DraftStatus.PUBLISHED

    def _attempts(self) -> tuple[list[Event], set[str]]:
        """The last event of each attempt, oldest attempt first, and the deleted post IDs."""
        latest: dict[str, Event] = {}
        deleted: set[str] = set()
        for event in self.events():
            if event.event == "deleted":
                if event.post_id:
                    deleted.add(event.post_id)
            elif event.attempt_id:
                latest[event.attempt_id] = event
        return list(latest.values()), deleted


def _status(event: Event, deleted: set[str], now: datetime) -> DraftStatus:
    if event.post_id in deleted:
        return DraftStatus.DELETED
    if event.event == "scheduled" and event.schedule is not None and event.schedule > now:
        return DraftStatus.SCHEDULED
    return DraftStatus.PUBLISHED


def append_line(path: Path, line: str) -> None:
    """Add one line and force it to disk. Raises OSError if that fails."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as file:
        file.seek(0, os.SEEK_END)
        if file.tell() > 0:
            file.seek(-1, os.SEEK_END)
            if file.read(1) != b"\n":
                file.write(b"\n")
        file.write(line.encode() + b"\n")
        file.flush()
        os.fsync(file.fileno())


@contextmanager
def only_one(path: Path, busy: str) -> Iterator[None]:
    """Let one holder run at a time across the CLI and the UI. Others get a BusyError.

    This is an operating system lock, so it is released even if the process crashes.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as file:
        try:
            _lock(file.fileno())
        except OSError:
            raise BusyError(busy) from None
        try:
            yield
        finally:
            _unlock(file.fileno())


def publish_lock(path: Path) -> AbstractContextManager[None]:
    return only_one(
        path, "Another fbposter window or command is publishing right now. Wait for it to finish."
    )


if sys.platform == "win32":
    import msvcrt

    def _lock(fd: int) -> None:
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)

    def _unlock(fd: int) -> None:
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)

else:
    import fcntl

    def _lock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_UN)
