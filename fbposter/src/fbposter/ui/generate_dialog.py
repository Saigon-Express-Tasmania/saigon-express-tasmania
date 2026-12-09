"""Asks what to generate, and the bar that shows how it is going."""

from __future__ import annotations

from dataclasses import dataclass

from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

from fbposter.core import generate, seeds
from fbposter.core.archive import fetch_old_posts
from fbposter.core.config import load_settings
from fbposter.core.errors import FbPosterError, StoppedError
from fbposter.core.graph import GraphClient
from fbposter.core.imagegen import Shape
from fbposter.ui.session import Session
from fbposter.ui.workers import Step, Work

RED = "#d13438"


@dataclass(frozen=True)
class Request:
    count: int
    topic: str
    shape: Shape


class GenerateDialog(QDialog):
    """After `accepted`, read `request`."""

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Generate posts")
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.count = QSpinBox()
        self.count.setRange(1, generate.MAX_POSTS)
        self.topic = QLineEdit()
        self.topic.setPlaceholderText("Optional. Empty: something that is trending")
        self.topic.setMinimumWidth(360)
        self.shape = QComboBox()
        self.shape.addItem("Square (1:1)", "square")
        self.shape.addItem("Portrait (4:5), taller on a phone", "portrait")

        form = QFormLayout()
        form.addRow("How many", self.count)
        form.addRow("About", self.topic)
        form.addRow("Image", self.shape)
        note = QLabel(
            "Claude writes and checks, Gemini draws. A post takes a few minutes and costs about "
            "US$0.50 to 1. It is saved as a draft: nothing is published until you do it.\n\n"
            "To have an offer mentioned, write it above exactly as it should appear."
        )
        note.setWordWrap(True)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Cancel)
        self.start_button = buttons.addButton("Generate", QDialogButtonBox.ButtonRole.AcceptRole)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)

        layout = QVBoxLayout(self)
        layout.addLayout(form)
        layout.addWidget(note)
        layout.addWidget(buttons)
        # Last: Qt picks another default when the buttons are added to the dialog.
        self.start_button.setDefault(True)

    @property
    def request(self) -> Request:
        return Request(self.count.value(), self.topic.text().strip(), self.shape.currentData())


class AiBar(QWidget):
    """Runs the slow, paid work, one job at a time, and shows its progress and result."""

    generated = Signal(object)  # GenerateResult

    def __init__(self, session: Session) -> None:
        super().__init__()
        self._session = session
        self._stop = False
        self.status = QLabel()
        self.status.setTextFormat(Qt.TextFormat.PlainText)
        self.status.setWordWrap(True)
        self.status.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.stop_button = QPushButton("Stop")
        self.stop_button.clicked.connect(self._on_stop)
        self.close_button = QPushButton("Close")
        self.close_button.clicked.connect(self.hide)
        layout = QHBoxLayout(self)
        layout.setContentsMargins(8, 4, 8, 4)
        layout.addWidget(self.status, stretch=1)
        layout.addWidget(self.stop_button)
        layout.addWidget(self.close_button)
        self.hide()

    # Jobs

    def generate(self, request: Request) -> None:
        paths = self._session.paths

        def work(step: Step) -> generate.GenerateResult:
            return generate.run(
                paths,
                load_settings(paths),
                count=request.count,
                topic=request.topic,
                shape=request.shape,
                on_step=step,
            )

        def done(result: generate.GenerateResult) -> None:
            number = len(result.posts)
            lines = [
                f"{number} new draft{'s' if number != 1 else ''}. Cost: about US${result.usd:.2f}. "
                "Nothing was published.",
                *result.warnings,
            ]
            self._finish("\n".join(lines))
            self.generated.emit(result)

        self._start("Generating posts", work, done)

    def update_seeds(self) -> None:
        """Fetch old posts, then ask before Claude describes what is new."""
        paths = self._session.paths

        def look(step: Step) -> tuple[seeds.UpdatePlan, str]:
            settings = load_settings(paths)
            if settings.fb_page_id and settings.fb_page_token:
                with GraphClient(settings.fb_page_token, settings.graph_api_version) as client:
                    fetched = fetch_old_posts(client, settings.fb_page_id, paths, on_step=step)
                news = f"{fetched.posts} old posts saved, {fetched.new_photos} new photos."
                if fetched.failed_photos:
                    news += f" {fetched.failed_photos} photos could not be saved: try again later."
            else:
                news = "Old posts were not fetched, because no Page is set up."
            library = seeds.scan(paths, settings, on_step=step)
            return seeds.plan_update(library, settings), news

        def looked(found: tuple[seeds.UpdatePlan, str]) -> None:
            plan, news = found
            if plan.empty:
                self._finish(f"{news} Everything is described already, so Claude was not used.")
                return
            text = f"{news}\n\n{plan.describe()}\n\nEach picture is only ever described once."
            if not self._session.confirm(self, "Describe new pictures?", text, "Go ahead"):
                self._finish(f"{news} Nothing was sent to Claude.")
                return
            self._start(
                "Describing images",
                lambda step: seeds.run_update(paths, load_settings(paths), plan, on_step=step),
                lambda result: self._finish(f"{news} {result.describe()}"),
            )

        self._start("Updating seeds", look, looked)

    # Progress

    def _start(self, title: str, work: Work, done) -> None:
        self._stop = False
        self._session.ai_busy = True
        self.stop_button.setText("Stop")
        self.stop_button.setEnabled(True)
        self.stop_button.show()
        self.close_button.hide()
        self._say(f"{title}...")
        self.show()

        def stoppable(step: Step) -> object:
            def checked(text: str) -> None:
                # Between two steps is the only safe place to stop.
                if self._stop:
                    raise StoppedError("Stopped. What was finished is kept.")
                step(text)

            return work(checked)

        self._session.runner.start(
            stoppable, done=done, error=self._failed, step=lambda text: self._say(f"{text}...")
        )

    def _on_stop(self) -> None:
        self._stop = True
        self.stop_button.setEnabled(False)
        self.stop_button.setText("Stopping after this step")

    def _finish(self, text: str, color: str = "") -> None:
        self._session.ai_busy = False
        self.stop_button.hide()
        self.close_button.show()
        self._say(text, color)

    def _failed(self, error: FbPosterError) -> None:
        self._finish(error.message, "" if isinstance(error, StoppedError) else RED)
        # A stopped or failed run may have finished some drafts.
        self.generated.emit(None)

    def _say(self, text: str, color: str = "") -> None:
        self.status.setText(text)
        self.status.setStyleSheet(f"color: {color};" if color else "")
