from __future__ import annotations

import pytest

from conftest import NOW
from fbposter.core.errors import BusyError, HistoryError
from fbposter.core.history import Event, History, publish_lock


def test_no_file_means_no_events(history: History) -> None:
    assert history.events() == []


def test_append_only_adds_lines(history: History) -> None:
    history.append(Event(event="attempt", at=NOW, attempt_id="a", draft="phở.md"))
    first = history.path.read_bytes()
    history.append(Event(event="published", at=NOW, attempt_id="a", post_id="1_2"))
    assert history.path.read_bytes().startswith(first)
    assert [event.event for event in history.events()] == ["attempt", "published"]
    assert history.events()[0].draft == "phở.md"


def test_append_after_a_cut_off_line_starts_a_new_line(history: History) -> None:
    history.path.parent.mkdir()
    history.path.write_text('{"event":"attempt"', encoding="utf-8")
    history.append(Event(event="deleted", at=NOW, post_id="1_2"))
    assert len(history.path.read_text(encoding="utf-8").splitlines()) == 2


def test_damaged_line_is_reported_and_not_skipped(history: History) -> None:
    history.append(Event(event="deleted", at=NOW, post_id="1_2"))
    with history.path.open("a", encoding="utf-8") as file:
        file.write("garbage\n")
    with pytest.raises(HistoryError, match="Line 2"):
        history.events()


def test_lock_is_released_after_an_error(history: History) -> None:
    lock = history.path.with_name("publish.lock")
    with pytest.raises(RuntimeError), publish_lock(lock):
        raise RuntimeError
    with publish_lock(lock), pytest.raises(BusyError), publish_lock(lock):
        pass
