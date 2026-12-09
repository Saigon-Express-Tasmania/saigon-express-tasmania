"""Run slow work on a thread pool and hand the result back on the UI thread."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import suppress
from typing import Any

from PySide6.QtCore import QObject, QRunnable, Qt, QThreadPool, Signal, Slot

from fbposter.core.errors import FbPosterError
from fbposter.core.graph import redact

Step = Callable[[str], None]
Work = Callable[[Step], Any]


class _Task(QRunnable):
    def __init__(self, work: Work, number: int, report: Callable[[int, str, object], None]) -> None:
        super().__init__()
        self._work, self._number, self._report = work, number, report

    def run(self) -> None:
        try:
            result = self._work(lambda text: self._report(self._number, "step", text))
        except FbPosterError as error:
            self._report(self._number, "error", error)
        except Exception as error:
            message = f"Unexpected problem: {type(error).__name__}: {redact(str(error))}"
            self._report(self._number, "error", FbPosterError(message))
        else:
            self._report(self._number, "done", result)


class TaskRunner(QObject):
    """Create it on the UI thread. `work` must not touch widgets; the callbacks may."""

    _reported = Signal(int, str, object)

    def __init__(self, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self._pool = QThreadPool(self)
        self._callbacks: dict[int, dict[str, Callable[[Any], None]]] = {}
        self._count = 0
        # Queued, so callbacks always run on the thread this object lives on.
        self._reported.connect(self._deliver, Qt.ConnectionType.QueuedConnection)

    @property
    def active(self) -> bool:
        return bool(self._callbacks)

    def start(
        self,
        work: Work,
        *,
        done: Callable[[Any], None],
        error: Callable[[FbPosterError], None],
        step: Callable[[str], None] = lambda _: None,
    ) -> None:
        self._count += 1
        self._callbacks[self._count] = {"done": done, "error": error, "step": step}
        self._pool.start(_Task(work, self._count, self._report))

    def _report(self, number: int, kind: str, value: object) -> None:
        # Qt raises RuntimeError if the window was closed while the task was running.
        with suppress(RuntimeError):
            self._reported.emit(number, kind, value)

    @Slot(int, str, object)
    def _deliver(self, number: int, kind: str, value: object) -> None:
        callbacks = self._callbacks[number]
        if kind != "step":
            del self._callbacks[number]
        callbacks[kind](value)
