"""The window: a File menu, two tabs and a status bar with the Page and token state."""

from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtGui import QAction, QCloseEvent
from PySide6.QtWidgets import (
    QLabel,
    QMainWindow,
    QMessageBox,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from fbposter.core.config import Paths
from fbposter.core.errors import ConfigError, FbPosterError
from fbposter.core.models import CheckResult
from fbposter.ui.drafts_tab import DraftsTab
from fbposter.ui.generate_dialog import AiBar, GenerateDialog
from fbposter.ui.posts_tab import PostsTab
from fbposter.ui.session import Confirm, Session, ask
from fbposter.ui.settings_dialog import SettingsDialog


class MainWindow(QMainWindow):
    def __init__(self, paths: Paths, confirm: Confirm = ask) -> None:
        super().__init__()
        self.setWindowTitle("fbposter")
        self.resize(1040, 720)
        self.session = Session(paths, confirm, self)

        self.settings_action = QAction("&Settings...", self)
        self.settings_action.setShortcut("Ctrl+,")
        self.settings_action.triggered.connect(self._open_settings)
        self.exit_action = QAction("E&xit", self)
        self.exit_action.setShortcut("Ctrl+Q")
        self.exit_action.triggered.connect(self.close)
        self.generate_action = QAction("&Generate posts...", self)
        self.generate_action.setShortcut("Ctrl+G")
        self.generate_action.triggered.connect(self._open_generate)
        self.seeds_action = QAction("&Update seeds...", self)
        self.seeds_action.setToolTip("Fetch old posts and describe their pictures")
        menu = self.menuBar().addMenu("&File")
        menu.addAction(self.generate_action)
        menu.addAction(self.seeds_action)
        menu.addSeparator()
        menu.addAction(self.settings_action)
        menu.addSeparator()
        menu.addAction(self.exit_action)

        self.drafts = DraftsTab(self.session)
        self.posts = PostsTab(self.session)
        self.tabs = QTabWidget()
        self.tabs.addTab(self.drafts, "Drafts")
        self.tabs.addTab(self.posts, "Posts on the Page")
        self.tabs.currentChanged.connect(self._on_tab)
        self.ai_bar = AiBar(self.session)
        self.seeds_action.triggered.connect(self.ai_bar.update_seeds)
        self.drafts.generate_button.clicked.connect(self.generate_action.trigger)
        self.ai_bar.generated.connect(self.drafts.show_generated)
        content = QWidget()
        layout = QVBoxLayout(content)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.tabs, stretch=1)
        layout.addWidget(self.ai_bar)
        self.setCentralWidget(content)

        self.page_label = QLabel()
        self.token_label = QLabel()
        for label in (self.page_label, self.token_label):
            label.setTextFormat(Qt.TextFormat.PlainText)
            label.setContentsMargins(6, 0, 12, 0)
        self.statusBar().addWidget(self.page_label)
        self.statusBar().addWidget(self.token_label, 1)

        self.session.checking.connect(self._on_checking)
        self.session.connected.connect(self._on_connected)
        self.session.disconnected.connect(self._on_disconnected)
        self.session.writing_changed.connect(self._update_actions)
        self.session.ai_changed.connect(self._update_actions)

    def start(self) -> None:
        """Load the drafts and look up the Page. Both run in the background."""
        self.drafts.reload()
        self.session.check()

    def _update_actions(self) -> None:
        busy = self.session.ai_busy
        self.settings_action.setDisabled(self.session.writing or busy)
        self.generate_action.setDisabled(busy)
        self.seeds_action.setDisabled(busy)

    def _open_generate(self) -> None:
        dialog = GenerateDialog(self.session.paths, self)
        dialog.accepted.connect(lambda: self.ai_bar.generate(dialog.request))
        dialog.open()

    def _open_settings(self) -> None:
        try:
            dialog = SettingsDialog(self.session, self)
        except ConfigError as error:
            QMessageBox.critical(self, "Settings", error.message)
            return
        dialog.accepted.connect(lambda: self._on_settings_saved(dialog.changed))
        dialog.open()

    def _on_settings_saved(self, changed: frozenset[str]) -> None:
        if changed & {"FB_PAGE_ID", "FB_PAGE_TOKEN"}:
            self.session.check()
        elif changed:
            self.statusBar().showMessage("Settings saved.", 5000)

    def _on_checking(self) -> None:
        self.page_label.setText("Page: checking...")
        self.token_label.setText("")
        self.token_label.setToolTip("")

    def _on_connected(self, result: CheckResult) -> None:
        self.page_label.setText(f"Page: {result.page.name}")
        self.page_label.setToolTip(f"Page ID {result.page.id}, API {result.api_version}")
        self.token_label.setText(f"Token: {result.token.summary()}")
        if self.tabs.currentWidget() is self.posts:
            self.posts.reload()

    def _on_disconnected(self, error: FbPosterError) -> None:
        self.page_label.setText("Page: not connected")
        self.page_label.setToolTip("")
        prefix = "Settings" if isinstance(error, ConfigError) else "Token"
        self.token_label.setText(f"{prefix}: {error.message}")
        self.token_label.setToolTip(error.message)

    def _on_tab(self, _: int) -> None:
        if self.tabs.currentWidget() is self.posts and not self.session.writing:
            self.posts.reload()

    def closeEvent(self, event: QCloseEvent) -> None:
        if self.session.writing:
            self.statusBar().showMessage("Wait until Facebook has answered before closing.", 5000)
            event.ignore()
        elif self.session.ai_busy:
            self.statusBar().showMessage("Press Stop first, or wait until it has finished.", 5000)
            event.ignore()
        else:
            event.accept()
