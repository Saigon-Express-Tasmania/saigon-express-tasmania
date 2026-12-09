"""State shared by the window and its tabs."""

from __future__ import annotations

from collections.abc import Callable

from PySide6.QtCore import QObject, Qt, Signal
from PySide6.QtWidgets import QMessageBox, QWidget

from fbposter.core.auth import check_page
from fbposter.core.config import Paths, load_settings
from fbposter.core.errors import ConfigError, FbPosterError
from fbposter.core.graph import GraphClient
from fbposter.core.history import History
from fbposter.core.models import CheckResult, PageInfo
from fbposter.ui.workers import TaskRunner

# (parent, title, text, label of the action button) -> True if the user agreed
Confirm = Callable[[QWidget, str, str, str], bool]


def ask(parent: QWidget, title: str, text: str, action: str) -> bool:
    """A dialog where Enter and Esc both mean Cancel."""
    box = QMessageBox(parent)
    box.setIcon(QMessageBox.Icon.Warning)
    box.setWindowTitle(title)
    # Plain text: Qt would otherwise treat a post that contains <tags> as HTML.
    box.setTextFormat(Qt.TextFormat.PlainText)
    box.setText(text)
    agree = box.addButton(action, QMessageBox.ButtonRole.AcceptRole)
    cancel = box.addButton(QMessageBox.StandardButton.Cancel)
    box.setDefaultButton(cancel)
    box.setEscapeButton(cancel)
    box.exec()
    return box.clickedButton() is agree


class Session(QObject):
    checking = Signal()
    connected = Signal(object)  # CheckResult
    disconnected = Signal(object)  # FbPosterError
    writing_changed = Signal(bool)
    ai_changed = Signal(bool)
    posts_changed = Signal()

    def __init__(self, paths: Paths, confirm: Confirm = ask, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self.paths = paths
        self.history = History(paths.history)
        self.runner = TaskRunner(self)
        self.confirm = confirm
        self.page: PageInfo | None = None
        self._writing = False
        self._ai_busy = False
        self._check = 0

    @property
    def writing(self) -> bool:
        """True while a post is being published or deleted."""
        return self._writing

    @writing.setter
    def writing(self, value: bool) -> None:
        self._writing = value
        self.writing_changed.emit(value)

    @property
    def ai_busy(self) -> bool:
        """True while posts are generated or images described."""
        return self._ai_busy

    @ai_busy.setter
    def ai_busy(self, value: bool) -> None:
        self._ai_busy = value
        self.ai_changed.emit(value)

    def open_client(self, page: PageInfo) -> GraphClient:
        """A client for the Page the user sees in the window. Call it on a worker thread."""
        settings = load_settings(self.paths)
        page_id, token = settings.require_page()
        if page_id != page.id:
            raise ConfigError("The Page in .env has changed. Press Refresh, then try again.")
        return GraphClient(token, settings.graph_api_version)

    def check(self) -> None:
        """Look up the Page and token in the background."""
        self.page = None
        # Goes up with every check, so a late answer about earlier settings is ignored.
        self._check += 1
        number = self._check
        self.checking.emit()

        def work(_: object) -> CheckResult:
            return check_page(load_settings(self.paths))

        def done(result: CheckResult) -> None:
            if number == self._check:
                self.page = result.page
                self.connected.emit(result)

        def failed(error: FbPosterError) -> None:
            if number == self._check:
                self.disconnected.emit(error)

        self.runner.start(work, done=done, error=failed)
