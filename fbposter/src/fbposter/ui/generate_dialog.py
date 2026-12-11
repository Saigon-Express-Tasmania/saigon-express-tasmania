"""Asks what to generate, and the bar that shows how it is going."""

from __future__ import annotations

import contextlib
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QCompleter,
    QDialog,
    QDialogButtonBox,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QPushButton,
    QSpinBox,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from fbposter.core import generate, seeds
from fbposter.core.archive import fetch_old_posts
from fbposter.core.claude import spending
from fbposter.core.config import Paths, load_settings, settings_or_defaults
from fbposter.core.errors import FbPosterError, StoppedError
from fbposter.core.graph import GraphClient
from fbposter.core.sources import what_is_known
from fbposter.ui.session import Session
from fbposter.ui.workers import Step, Work

RED = "#d13438"

FORMATS = (
    ("AI image, guided by our menu photos", "ai"),
    ("Real menu photo with our headline", "photo"),
    ("Several real menu photos", "photos"),
    ("Link to a page of our website", "link"),
)
GOALS = (
    ("Let Claude choose", "auto"),
    ("Orders from the menu", "menu"),
    ("Catering orders", "catering"),
    ("App downloads", "app"),
    ("Store visits", "visit"),
    ("Comments and shares", "engage"),
)
# What Claude and Gemini cost for one post of each kind, from real runs. Most of it is planning.
COSTS = {
    "ai": "Claude plans, writes and checks; Gemini draws. A post takes a few minutes and costs "
    "about US$0.45 to 0.70.",
    "photo": "Claude plans, writes and checks; the photo comes from the website's menu. About "
    "US$0.30 to 0.50 a post.",
    "photos": "Claude plans, writes and checks; the photos come from the website's menu. About "
    "US$0.30 to 0.50 a post.",
    "link": "Claude plans and writes; Facebook shows the page's own picture. About US$0.25 to "
    "0.45 a post.",
}
# The day's web research, paid for once a day, Hobart time, by the first run (an estimate).
RESEARCH_COST = "about US$0.30 to 0.80"


@dataclass(frozen=True)
class Request:
    options: generate.GenerateOptions
    # Plan more ideas than needed and ask which to make.
    pick: bool = False


class GenerateDialog(QDialog):
    """After `accepted`, read `request`."""

    def __init__(self, paths: Paths, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Generate posts")
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        # Only what is saved: opening the dialog must not wait for the website.
        known = what_is_known(paths, settings_or_defaults(paths), website=False)
        shop = known.shop
        if known.research_day == f"{datetime.now(generate.ZONE):%Y-%m-%d}":
            self._research = "Today's web research is done, so it is not paid for again."
        else:
            self._research = (
                "The first run of the day also searches the web for news and events: "
                f"{RESEARCH_COST} more."
            )
        spent = spending(paths.costs, days=7)
        if spent.calls:
            self._research += f" Spent in the last 7 days: about US${spent.usd:.2f}."

        self.count = QSpinBox()
        self.count.setRange(1, generate.MAX_POSTS)
        self.format = _choices(FORMATS)
        self.goal = _choices(GOALS)
        self.topic = QLineEdit()
        self.topic.setPlaceholderText("Optional: a dish, an occasion, a language, an offer")
        self.topic.setMinimumWidth(380)
        if shop:
            completer = QCompleter(sorted({dish.name for dish in shop.dishes}), self)
            completer.setCaseSensitivity(Qt.CaseSensitivity.CaseInsensitive)
            completer.setFilterMode(Qt.MatchFlag.MatchContains)
            self.topic.setCompleter(completer)

        self.store = QComboBox()
        self.store.addItem("The whole business", "")
        for store in shop.stores if shop else []:
            self.store.addItem(store.name, store.name)
        self.store.setEnabled(self.store.count() > 1)
        self.shape = QComboBox()
        self.shape.addItem("Square (1:1)", "square")
        self.shape.addItem("Portrait (4:5), taller on a phone", "portrait")
        live = shop.live_promotions(datetime.now(UTC)) if shop else []
        self.promotions = QCheckBox("Mention a live promotion")
        # The titles go below, wrapped: there can be many.
        self.live = QLabel("Live now: " + "; ".join(item.title for item in live))
        self.live.setWordWrap(True)
        self.live.setTextFormat(Qt.TextFormat.PlainText)
        if not live and shop:
            self.promotions.setText("Mention a live promotion (none is live on the website)")
            self.promotions.setEnabled(False)
        self.pick = QCheckBox(
            f"Show me {generate.EXTRA_IDEAS} more ideas first, and make only the ones I pick"
        )
        self.more = QToolButton()
        self.more.setText("More options")
        self.more.setCheckable(True)
        self.more.setArrowType(Qt.ArrowType.RightArrow)
        self.more.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextBesideIcon)

        # One form, so the labels of the extra rows line up with the others.
        self._form = form = QFormLayout()
        form.addRow("How many", self.count)
        form.addRow("Kind of post", self.format)
        form.addRow("Aim", self.goal)
        form.addRow("About", self.topic)
        form.addRow(self.more)
        self._extra = [self.store, self.shape, self.promotions, self.pick]
        form.addRow("Store", self.store)
        form.addRow("Image", self.shape)
        form.addRow("", self.promotions)
        if live:
            self._extra.append(self.live)
            form.addRow("", self.live)
        form.addRow("", self.pick)
        self._show_more(False)
        self.more.toggled.connect(self._show_more)

        self.known = QLabel(f"The generator knows: {known.summary()}")
        self.known.setWordWrap(True)
        self.known.setTextFormat(Qt.TextFormat.PlainText)
        self.cost = QLabel()
        self.cost.setWordWrap(True)
        self.cost.setTextFormat(Qt.TextFormat.PlainText)
        self.format.currentIndexChanged.connect(self._format_changed)
        self._format_changed()

        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Cancel)
        self.start_button = buttons.addButton("Generate", QDialogButtonBox.ButtonRole.AcceptRole)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)

        layout = QVBoxLayout(self)
        layout.addLayout(form)
        layout.addWidget(self.known)
        layout.addWidget(self.cost)
        layout.addWidget(buttons)
        # Last: Qt picks another default when the buttons are added to the dialog.
        self.start_button.setDefault(True)

    @property
    def request(self) -> Request:
        options = generate.GenerateOptions(
            count=self.count.value(),
            topic=self.topic.text().strip(),
            shape=self.shape.currentData(),
            format=self.format.currentData(),
            goal=self.goal.currentData(),
            store=self.store.currentData() or "",
            promotions=self.promotions.isEnabled() and self.promotions.isChecked(),
        )
        return Request(options, pick=self.pick.isChecked())

    def _show_more(self, shown: bool) -> None:
        for widget in self._extra:
            self._form.setRowVisible(widget, shown)
        self.more.setArrowType(Qt.ArrowType.DownArrow if shown else Qt.ArrowType.RightArrow)
        self.adjustSize()

    def _format_changed(self, *_: object) -> None:
        kind = self.format.currentData()
        self.shape.setEnabled(kind != "link")
        self.cost.setText(
            f"{COSTS[kind]} {self._research}\n\n"
            "It is saved as a draft: nothing is published until you do it. "
            "To have an offer mentioned, write it under About exactly as it should appear, or "
            "tick a live promotion."
        )


class IdeasDialog(QDialog):
    """The planned ideas, to tick the ones worth making."""

    def __init__(self, planned: generate.Planned, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Pick the ideas to make")
        self.list = QListWidget()
        self.list.setWordWrap(True)
        for number, idea in enumerate(planned.ideas):
            opening = next((line for line in idea.caption.splitlines() if line.strip()), "")
            item = QListWidgetItem(f"{idea.topic}  [{idea.goal}]\n{idea.why}\n“{opening}”")
            item.setFlags(item.flags() | Qt.ItemFlag.ItemIsUserCheckable)
            checked = number < planned.options.count
            item.setCheckState(Qt.CheckState.Checked if checked else Qt.CheckState.Unchecked)
            self.list.addItem(item)
        note = QLabel(
            f"Planning cost about US${planned.usd:.2f}. Only the ticked ideas are drawn and "
            f"saved, at most {generate.MAX_POSTS}."
        )
        note.setWordWrap(True)
        self.problem = QLabel()
        self.problem.setStyleSheet(f"color: {RED};")
        self.problem.hide()
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Cancel)
        self.make_button = buttons.addButton("Make these", QDialogButtonBox.ButtonRole.AcceptRole)
        buttons.accepted.connect(self._accept)
        buttons.rejected.connect(self.reject)
        layout = QVBoxLayout(self)
        layout.addWidget(self.list)
        layout.addWidget(note)
        layout.addWidget(self.problem)
        layout.addWidget(buttons)
        self.resize(560, 480)

    @property
    def chosen(self) -> list[int]:
        return [
            row
            for row in range(self.list.count())
            if self.list.item(row).checkState() == Qt.CheckState.Checked
        ]

    def _accept(self) -> None:
        if not 1 <= len(self.chosen) <= generate.MAX_POSTS:
            self.problem.setText(f"Tick 1 to {generate.MAX_POSTS} ideas.")
            self.problem.show()
            return
        self.accept()


def pick_ideas(parent: QWidget, planned: generate.Planned) -> list[int]:
    """Ask which ideas to make. Empty when cancelled."""
    dialog = IdeasDialog(planned, parent)
    return dialog.chosen if dialog.exec() == QDialog.DialogCode.Accepted else []


class AiBar(QWidget):
    """Runs the slow, paid work, one job at a time, and shows its progress and result."""

    generated = Signal(object)  # GenerateResult

    def __init__(self, session: Session) -> None:
        super().__init__()
        self._session = session
        self._stop = False
        # Replaced in tests.
        self.choose_ideas: Callable[[QWidget, generate.Planned], list[int]] = pick_ideas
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
        if request.pick:
            self._plan_first(request.options)
            return

        def work(step: Step) -> generate.GenerateResult:
            return generate.run(paths, load_settings(paths), request.options, on_step=step)

        self._start("Generating posts", work, self._generated)

    def _plan_first(self, options: generate.GenerateOptions) -> None:
        """Plan, let the owner pick, then make only those."""
        paths = self._session.paths

        def plan(step: Step) -> generate.Planned:
            return generate.run_plan(paths, load_settings(paths), options, on_step=step)

        def planned(result: generate.Planned) -> None:
            chosen = self.choose_ideas(self, result)
            if not chosen:
                self._finish(
                    f"No idea was chosen, so nothing was drawn. Planning cost about "
                    f"US${result.usd:.2f}."
                )
                return
            self._start(
                "Making the chosen posts",
                lambda step: generate.run_make(
                    paths, load_settings(paths), result, chosen, on_step=step
                ),
                self._generated,
            )

        self._start("Planning ideas", plan, planned)

    def _generated(self, result: generate.GenerateResult) -> None:
        number = len(result.posts)
        lines = [
            f"{number} new draft{'s' if number != 1 else ''}. Cost: about US${result.usd:.2f}. "
            "Nothing was published.",
            *result.warnings,
        ]
        self._finish("\n".join(lines))
        self.generated.emit(result)

    def update_seeds(self) -> None:
        """Fetch old posts, then ask before Claude describes what is new."""
        paths = self._session.paths

        def look(step: Step) -> tuple[seeds.UpdatePlan, str]:
            settings = load_settings(paths)
            remote = self._session.connect_shared()
            with remote if remote is not None else contextlib.nullcontext():
                if settings.fb_page_id and settings.fb_page_token:
                    with GraphClient(settings.fb_page_token, settings.graph_api_version) as client:
                        fetched = fetch_old_posts(
                            client, settings.fb_page_id, paths, on_step=step, remote=remote
                        )
                    news = f"{fetched.posts} old posts saved, {fetched.new_photos} new photos."
                    if fetched.failed_photos:
                        news += (
                            f" {fetched.failed_photos} photos could not be saved: try again later."
                        )
                else:
                    news = "Old posts were not fetched, because no Page is set up."
                library = seeds.scan(paths, settings, on_step=step, remote=remote)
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


def _choices(items: tuple[tuple[str, str], ...]) -> QComboBox:
    box = QComboBox()
    for label, value in items:
        box.addItem(label, value)
    return box
