"""Drafts on the left, preview and publishing on the right."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
from PySide6.QtCore import QSize, Qt, QUrl
from PySide6.QtGui import (
    QColor,
    QDesktopServices,
    QFontDatabase,
    QIcon,
    QImage,
    QImageReader,
    QPixmap,
)
from PySide6.QtWidgets import (
    QCheckBox,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QPlainTextEdit,
    QPushButton,
    QSplitter,
    QTreeWidget,
    QTreeWidgetItem,
    QVBoxLayout,
    QWidget,
)

from fbposter.core import posts as fb_posts
from fbposter.core.db import Remote
from fbposter.core.drafts import DraftEntry, list_drafts, load_draft, set_schedule
from fbposter.core.errors import ConfigError, DraftError, DuplicateError, FbPosterError
from fbposter.core.generate import (
    GeneratedPost,
    GenerateResult,
    info_of,
    load_info,
    rechecked_warnings,
    reject_draft,
)
from fbposter.core.models import (
    Draft,
    DraftStatus,
    ImageRef,
    Outcome,
    PageInfo,
    PostResult,
    describe_schedule,
)
from fbposter.core.publisher import (
    build_plan,
    confirmation_text,
    dry_run,
    publish_db_post,
    publish_live,
)
from fbposter.core.shop import load_shop
from fbposter.ui.session import Session
from fbposter.ui.workers import Step

THUMBNAIL = QSize(180, 135)
MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024
RED = "#d13438"
AMBER = "#b8730b"


class DraftsTab(QWidget):
    def __init__(self, session: Session) -> None:
        super().__init__()
        self._session = session
        self._selected: DraftEntry | None = None
        self._info: GeneratedPost | None = None
        # Goes up with every selection, so late thumbnails of an earlier draft are ignored.
        self._selection = 0

        self.tree = QTreeWidget()
        self.tree.setHeaderLabels(["Draft", "Status"])
        self.tree.setRootIsDecorated(False)
        self.tree.header().setStretchLastSection(False)
        self.tree.header().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.tree.header().setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)
        self.tree.currentItemChanged.connect(self._on_selection)

        self.details = _plain_label()
        self.about = _plain_label()
        self.issues = _plain_label()
        self.message = _read_only_box()
        self.link = _plain_label()
        self.images = QListWidget()
        self.images.setViewMode(QListWidget.ViewMode.IconMode)
        self.images.setIconSize(THUMBNAIL)
        self.images.setMovement(QListWidget.Movement.Static)
        self.images.setSelectionMode(QListWidget.SelectionMode.NoSelection)
        self.images.setWrapping(False)
        self.images.setFixedHeight(THUMBNAIL.height() + 50)
        self.images.itemDoubleClicked.connect(self._open_image)
        self.output_title = _plain_label()
        self.output = _read_only_box()
        self.output.setFont(QFontDatabase.systemFont(QFontDatabase.SystemFont.FixedFont))

        self.live = QCheckBox("Live mode")
        self.live.setChecked(False)
        self.live.toggled.connect(self._update_controls)
        self.mode = _plain_label()
        self.mode.setWordWrap(False)
        self.publish_button = QPushButton()
        self.publish_button.clicked.connect(self._on_publish)
        self.refresh_button = QPushButton("Refresh")
        self.refresh_button.clicked.connect(self._on_refresh)
        self.folder_button = QPushButton("Open drafts folder")
        self.folder_button.clicked.connect(self._open_folder)
        self.generate_button = QPushButton("Generate posts...")
        self.file_button = QPushButton("Open file")
        self.file_button.setToolTip("Edit the text, then press Refresh")
        self.file_button.clicked.connect(self._open_file)
        self.reject_button = QPushButton("Reject")
        self.reject_button.setToolTip("Move it to data/rejected and do not suggest it again")
        self.reject_button.clicked.connect(self._on_reject)
        self.reason = QLineEdit()
        self.reason.setPlaceholderText("Why reject it? Optional; the next posts avoid it")
        self.reason.setMaxLength(300)
        self.reason.returnPressed.connect(self._on_reject)
        self.schedule_button = QPushButton("Schedule at suggested time")
        self.schedule_button.setToolTip("Writes the suggested time into the draft")
        self.schedule_button.clicked.connect(self._on_schedule)
        self.link_button = QPushButton("Open link")
        self.link_button.clicked.connect(self._open_link)

        self._build_layout()
        session.connected.connect(self._update_controls)
        session.disconnected.connect(self._update_controls)
        session.writing_changed.connect(self._update_controls)
        session.ai_changed.connect(self._update_controls)
        session.posts_changed.connect(self.reload)
        self._show(None)

    def _build_layout(self) -> None:
        preview = QWidget()
        right = QVBoxLayout(preview)
        right.setContentsMargins(8, 0, 0, 0)
        title = QHBoxLayout()
        title.addWidget(self.details, stretch=1)
        title.addWidget(self.file_button, alignment=Qt.AlignmentFlag.AlignTop)
        title.addWidget(self.reject_button, alignment=Qt.AlignmentFlag.AlignTop)
        right.addLayout(title)
        reject = QHBoxLayout()
        reject.addWidget(self.reason, stretch=1)
        reject.addWidget(self.schedule_button)
        right.addLayout(reject)
        right.addWidget(self.about)
        right.addWidget(self.issues)
        right.addWidget(self.message, stretch=3)
        link = QHBoxLayout()
        link.addWidget(self.link, stretch=1)
        link.addWidget(self.link_button)
        right.addLayout(link)
        right.addWidget(self.images)
        right.addWidget(self.output_title)
        right.addWidget(self.output, stretch=2)

        splitter = QSplitter(Qt.Orientation.Horizontal)
        splitter.addWidget(self.tree)
        splitter.addWidget(preview)
        splitter.setStretchFactor(0, 2)
        splitter.setStretchFactor(1, 3)
        splitter.setSizes([380, 620])

        buttons = QHBoxLayout()
        buttons.addWidget(self.generate_button)
        buttons.addWidget(self.refresh_button)
        buttons.addWidget(self.folder_button)
        buttons.addStretch()
        buttons.addWidget(self.mode)
        buttons.addWidget(self.live)
        buttons.addWidget(self.publish_button)

        layout = QVBoxLayout(self)
        layout.addWidget(splitter, stretch=1)
        layout.addLayout(buttons)

    # Draft list

    def reload(self, select: Path | None = None) -> None:
        """Read the drafts again in the background: drafts/, and in database mode the shared
        database. Keeps the selection unless `select` is given."""
        session = self._session
        paths, history = session.paths, session.history

        def work(_: Step) -> list[DraftEntry]:
            remote = session.connect_shared()
            if remote is None:
                return list_drafts(paths, history)
            with remote:
                return fb_posts.list_shared(paths, history, remote.db)

        session.runner.start(
            work, done=lambda entries: self._fill(entries, select), error=self._list_failed
        )

    def show_generated(self, result: GenerateResult | None) -> None:
        """List the new drafts and open the first one."""
        first = self._session.paths.drafts / f"{result.posts[0].name}.md" if result else None
        self.reload(first)

    def _fill(self, entries: list[DraftEntry], select: Path | None) -> None:
        wanted = select or (self._selected.path if self._selected else None)
        self.tree.blockSignals(True)
        self.tree.clear()
        current = None
        for entry in entries:
            broken = entry.draft is None and not entry.archived
            status = f"{entry.status} (has errors)" if broken else str(entry.status)
            item = QTreeWidgetItem([entry.path.name, status])
            shared = " (in the shared database)" if entry.post else ""
            item.setToolTip(0, f"{entry.path.name}{shared}")
            item.setData(0, Qt.ItemDataRole.UserRole, entry)
            if broken:
                item.setForeground(1, QColor(RED))
            self.tree.addTopLevelItem(item)
            if _same(entry, wanted):
                current = item
        self.tree.setCurrentItem(current)
        self.tree.blockSignals(False)
        entry = current.data(0, Qt.ItemDataRole.UserRole) if current else None
        self._show(entry, keep_output=select is None)

    def _list_failed(self, error: FbPosterError) -> None:
        self.tree.clear()
        self._show_output("Could not list the drafts", error.message, RED)

    def _on_selection(self, current: QTreeWidgetItem | None) -> None:
        self._show(current.data(0, Qt.ItemDataRole.UserRole) if current else None)

    # Preview

    def _show(self, entry: DraftEntry | None, *, keep_output: bool = False) -> None:
        self._selected = entry
        self._selection += 1
        draft = entry.draft if entry else None
        if not keep_output:
            self._show_output("", "")

        if entry is None:
            self.details.setText("Select a draft to preview it.")
        elif draft is None:
            self.details.setText(f"{entry.path.name}\nThis draft cannot be published yet.")
        else:
            when = describe_schedule(draft.schedule) if draft.schedule else "now"
            label = "Publish" if _publishable(entry) else "Schedule"
            timing = f"{label}: {when}" if draft.schedule or label == "Publish" else "Not scheduled"
            status = f"    Status: {entry.status}" if entry.post and not _publishable(entry) else ""
            self.details.setText(f"{entry.path.name}\nType: {draft.type}    {timing}{status}")

        if entry is not None and entry.post is not None:
            self._info = info_of(entry.post)
        else:
            self._info = load_info(self._session.paths, entry.path) if entry else None
        self.about.setVisible(self._info is not None)
        self.about.setText(_about(self._info) if self._info else "")

        issues = entry.issues if entry else []
        messages = [issue.message for issue in issues]
        if self._info and entry and not entry.archived:
            messages += self._info.warnings
        self.issues.setVisible(bool(messages))
        self.issues.setText("\n".join(f"• {message}" for message in messages))
        has_error = any(issue.severity == "error" for issue in issues)
        self.issues.setStyleSheet(f"color: {RED if has_error else AMBER};")

        # A file with errors has no parsed text, so show it as it is.
        self.message.setPlainText(draft.message if draft else _raw_text(entry))
        self.link.setVisible(bool(draft and draft.link))
        self.link_button.setVisible(bool(draft and draft.link))
        self.link.setText(f"Link: {draft.link}" if draft and draft.link else "")
        self._show_images(draft.images if draft else ())
        self._update_controls()

    def _show_images(self, images: tuple[ImageRef, ...]) -> None:
        self.images.clear()
        self.images.setVisible(bool(images))
        if not images:
            return
        for image in images:
            item = QListWidgetItem(f"Loading {Path(image.source).name}")
            item.setToolTip(f"{image.source}\nDouble-click to see it full size")
            item.setData(Qt.ItemDataRole.UserRole, image)
            self.images.addItem(item)
        selection = self._selection

        def done(thumbnails: list[QImage]) -> None:
            if selection != self._selection:
                return
            for index, (image, thumbnail) in enumerate(zip(images, thumbnails, strict=True)):
                item = self.images.item(index)
                name = Path(image.source).name
                if thumbnail.isNull():
                    item.setText(f"No preview: {name}")
                else:
                    item.setText(name)
                    item.setIcon(QIcon(QPixmap.fromImage(thumbnail)))

        self._session.runner.start(
            lambda _: [_thumbnail(image) for image in images],
            done=done,
            error=lambda error: self._show_output("Could not load images", error.message, RED),
        )

    def _show_output(self, title: str, text: str, color: str = "") -> None:
        self.output_title.setVisible(bool(title))
        self.output_title.setText(title)
        self.output_title.setStyleSheet(f"font-weight: bold; color: {color};" if color else "")
        self.output.setVisible(bool(text))
        self.output.setPlainText(text)

    # Actions

    def _update_controls(self, *_: object) -> None:
        live, page = self.live.isChecked(), self._session.page
        idle = not self._session.writing
        entry = self._selected
        ready = (
            entry is not None
            and entry.draft is not None
            and not entry.archived
            and _publishable(entry)
        )
        self.publish_button.setEnabled(idle and ready and (page is not None or not live))
        self.publish_button.setText("Publish live" if live else "Publish (dry run)")
        self.refresh_button.setEnabled(idle)
        self.generate_button.setEnabled(not self._session.ai_busy)
        waiting = entry is not None and not entry.archived
        shared = entry is not None and entry.post is not None
        self.file_button.setVisible(waiting and (not shared or _publishable(entry)))
        self.file_button.setText("Edit text..." if shared else "Open file")
        self.file_button.setToolTip(
            "Change the text in the shared database"
            if shared
            else "Edit the text, then press Refresh"
        )
        self.reject_button.setToolTip(
            "Mark it rejected in the shared database and do not suggest it again"
            if shared
            else "Move it to data/rejected and do not suggest it again"
        )
        rejectable = waiting and self._info is not None and _publishable(entry)
        self.reject_button.setVisible(rejectable)
        self.reason.setVisible(rejectable)
        self.schedule_button.setVisible(
            rejectable
            and entry.draft is not None
            and entry.draft.schedule is None
            and self._info.suggested_time is not None
        )
        self.file_button.setEnabled(idle)
        self.reject_button.setEnabled(idle)
        self.reason.setEnabled(idle)
        self.schedule_button.setEnabled(idle)
        self.live.setEnabled(idle)
        self.tree.setEnabled(idle)
        if not live:
            self.mode.setText("Publish is a dry run.")
            self.mode.setStyleSheet("")
        else:
            self.mode.setText(f"LIVE: posts to {page.name}" if page else "LIVE: not connected")
            self.mode.setStyleSheet(f"font-weight: bold; color: {RED};")

    def _on_refresh(self) -> None:
        self._show_output("", "")
        self.reload()
        self._session.check()

    def _open_folder(self) -> None:
        folder = self._session.paths.drafts
        folder.mkdir(parents=True, exist_ok=True)
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(folder)))

    def _open_file(self) -> None:
        entry = self._selected
        if entry is None:
            return
        if entry.post is None:
            _open(entry.path)
            return
        post = entry.post
        text = self._session.edit_text(self, f"Edit {post.name}", post.caption)
        if text is None or text.strip() == post.caption.strip():
            return
        info, paths = self._info, self._session.paths

        def change(remote: Remote) -> object:
            current = fb_posts.get(remote.db, post.id)
            if current is None:
                raise DraftError(f"{post.name} is no longer in the database.")
            warnings: list[str] = []
            if info is not None:
                warnings = rechecked_warnings(
                    info,
                    current.caption,
                    text.strip(),
                    load_shop(paths),
                    link_card=current.post_type == "link",
                )
            return fb_posts.set_caption(remote.db, current, text.strip(), warnings)

        self._change_shared(change, "Not changed", "The text was changed.", entry.path)

    def _open_image(self, item: QListWidgetItem) -> None:
        image: ImageRef = item.data(Qt.ItemDataRole.UserRole)
        if image.path is not None:
            _open(image.path)
        elif image.url:
            QDesktopServices.openUrl(QUrl(image.url))

    def _on_reject(self) -> None:
        if self._selected is None:
            return
        post = self._selected.post
        if post is not None:
            reason = self.reason.text()
            self.reason.clear()

            def reject(remote: Remote) -> object:
                return fb_posts.reject(remote.db, post, reason, now=datetime.now(UTC))

            self._show(None)
            self._change_shared(reject, "Not rejected", "Rejected. It is not suggested again.")
            return
        try:
            moved = reject_draft(self._session.paths, self._selected.path, self.reason.text())
        except FbPosterError as error:
            self._show_output("Not rejected", error.message, RED)
            return
        self.reason.clear()
        self._show(None)
        self._show_output(f"Rejected. It is kept in {moved.parent}", "")
        self.reload()

    def _on_schedule(self) -> None:
        entry, info = self._selected, self._info
        if entry is None or info is None or info.suggested_time is None:
            return
        when = describe_schedule(info.suggested_time)
        if entry.post is not None:
            post, suggested = entry.post, info.suggested_time

            def schedule(remote: Remote) -> object:
                return fb_posts.set_schedule(remote.db, post, suggested, now=datetime.now(UTC))

            self._change_shared(
                schedule,
                "Not scheduled",
                f"It will be scheduled for {when} when you publish it.",
                entry.path,
            )
            return
        try:
            set_schedule(entry.path, info.suggested_time)
        except FbPosterError as error:
            self._show_output("Not scheduled", error.message, RED)
            return
        self._show_output(f"It will be scheduled for {when} when you publish it.", "")
        self.reload(entry.path)

    def _change_shared(
        self,
        work: Callable[[Remote], object],
        failed_title: str,
        done_text: str,
        select: Path | None = None,
    ) -> None:
        """Change a post in the shared database in the background, then list the drafts again."""
        session = self._session

        def run(_: Step) -> object:
            with _shared(session) as remote:
                return work(remote)

        def done(_: object) -> None:
            session.writing = False
            self._show_output(done_text, "")
            self.reload(select)

        def failed(error: FbPosterError) -> None:
            session.writing = False
            self._show_output(failed_title, error.message, RED)
            self.reload(select)

        session.writing = True
        session.runner.start(run, done=done, error=failed)

    def _open_link(self) -> None:
        draft = self._selected.draft if self._selected else None
        if draft and draft.link and draft.link.startswith(("https://", "http://")):
            QDesktopServices.openUrl(QUrl(draft.link))

    def _on_publish(self) -> None:
        entry, page = self._selected, self._session.page
        if entry is None or entry.draft is None:
            return
        if not self.live.isChecked():
            if entry.post is not None:
                self._dry_run_shared(entry.post, page)
            else:
                self._dry_run(entry.path, page)
        elif page is not None:
            text = (
                f"This posts to Facebook for real.\n\n{confirmation_text(entry.draft, page.name)}"
            )
            if self._info and self._info.warnings:
                warnings = "\n".join(f"• {item}" for item in self._info.warnings)
                text += f"\n\nCheck these first:\n{warnings}"
            if self._session.confirm(self, "Publish this draft?", text, "Publish"):
                self._publish(entry.draft, page, allow_duplicate=False, post=entry.post)

    def _dry_run(self, path: Path, page: PageInfo | None) -> None:
        try:
            # Read it again, in case the file was edited after the list was loaded.
            draft = load_draft(path, self._session.paths)
        except FbPosterError as error:
            self._show_output("Not ready to publish", error.message, RED)
            self.reload()
            return
        result = dry_run(build_plan(draft, page.id if page else None))
        self._show_output(
            "Dry run. Nothing was sent. This is what a live publish would send:",
            json.dumps(result.requests, indent=2, ensure_ascii=False),
        )

    def _dry_run_shared(self, post: fb_posts.DbPost, page: PageInfo | None) -> None:
        session = self._session

        def work(_: Step) -> PostResult:
            # Read it again, in case it was changed in the admin after the list was loaded.
            with _shared(session) as remote:
                current = fb_posts.get(remote.db, post.id)
            if current is None:
                raise DraftError(f"{post.name} is no longer in the database.")
            draft = fb_posts.ready_draft(current, now=datetime.now(UTC))
            return dry_run(build_plan(draft, page.id if page else None))

        def done(result: PostResult) -> None:
            self._show_output(
                "Dry run. Nothing was sent. This is what a live publish would send:",
                json.dumps(result.requests, indent=2, ensure_ascii=False),
            )

        def failed(error: FbPosterError) -> None:
            self._show_output("Not ready to publish", error.message, RED)
            self.reload()

        session.runner.start(work, done=done, error=failed)

    def _publish(
        self,
        draft: Draft,
        page: PageInfo,
        *,
        allow_duplicate: bool,
        post: fb_posts.DbPost | None = None,
    ) -> None:
        session = self._session

        def work(step: Step) -> PostResult:
            if post is not None:
                with _shared(session) as remote, session.open_client(page) as client:
                    return publish_db_post(
                        build_plan(draft, page.id),
                        post,
                        client,
                        session.paths,
                        remote.db,
                        allow_duplicate=allow_duplicate,
                        on_step=step,
                    )
            with session.open_client(page) as client:
                return publish_live(
                    build_plan(draft, page.id),
                    client,
                    session.paths,
                    session.history,
                    allow_duplicate=allow_duplicate,
                    on_step=step,
                )

        def failed(error: FbPosterError) -> None:
            session.writing = False
            if isinstance(error, DuplicateError) and not allow_duplicate:
                text = f"{error.message}\n\nPublishing again may create a second post."
                if session.confirm(self, "Possible duplicate", text, "Publish anyway"):
                    self._publish(draft, page, allow_duplicate=True, post=post)
                    return
            self._show_output("Not published", error.message, RED)
            if error.kind == "outcome_unknown":
                self.output_title.setText("No clear answer from Facebook")
            self.reload()

        session.writing = True
        self._show_output("Publishing...", "")
        session.runner.start(
            work,
            done=self._published,
            error=failed,
            step=lambda text: self._show_output(f"{text}...", ""),
        )

    def _published(self, result: PostResult) -> None:
        self._session.writing = False
        lines = [f"Post ID: {result.post_id or 'unknown'}"]
        if result.schedule:
            lines.append(f"Goes out: {describe_schedule(result.schedule)}")
        if result.permalink:
            lines.append(f"Link: {result.permalink}")
        if result.archived_to:
            lines.append(f"Draft moved to: {result.archived_to}")
        lines += [f"Warning: {warning}" for warning in result.warnings]
        title = "Scheduled" if result.outcome is Outcome.SCHEDULED else "Published"
        self._show_output(f"{title}: {result.draft}", "\n".join(lines))
        self._session.posts_changed.emit()


def _publishable(entry: DraftEntry) -> bool:
    """A draft, or a post in the database whose last try failed for sure."""
    if entry.status is DraftStatus.DRAFT:
        return True
    return entry.post is not None and entry.status is DraftStatus.FAILED


def _same(entry: DraftEntry, wanted: Path | None) -> bool:
    if wanted is None:
        return False
    if entry.post is not None:
        return wanted.name in (entry.post.name, f"{entry.post.name}.md")
    return entry.path == wanted


@contextmanager
def _shared(session: Any) -> Iterator[Remote]:
    """The shared database, on a worker thread."""
    remote = session.connect_shared()
    if remote is None:
        raise ConfigError("The shared database is not set up any more. Press Refresh.")
    with remote:
        yield remote


def _open(path: Path) -> None:
    """Open a file in its usual program, or show its folder if it has none."""
    if not QDesktopServices.openUrl(QUrl.fromLocalFile(str(path))):
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(path.parent)))


def _about(info: GeneratedPost) -> str:
    source = f" ({info.trend_source})" if info.trend_source else ""
    lines = [
        f"Generated {info.created_at:%d %b %Y}. {info.why}",
        f"Based on: {info.trend}{source}",
    ]
    aim = [f"Aim: {GOAL_NAMES.get(info.goal, info.goal)}"] if info.goal else []
    if info.store:
        aim.append(f"for {info.store}")
    if info.link:
        aim.append(f"sends people to {info.link}")
    if aim:
        lines.append(", ".join(aim))
    if info.suggested_time:
        lines.append(f"Best time to post: {describe_schedule(info.suggested_time)}")
    if info.alt_openings:
        lines.append("Other first lines: " + " / ".join(info.alt_openings))
    return "\n".join(lines)


GOAL_NAMES = {
    "menu": "orders from the menu",
    "catering": "catering orders",
    "app": "app downloads",
    "visit": "store visits",
    "engage": "comments and shares",
}


def _plain_label() -> QLabel:
    label = QLabel()
    # Qt would otherwise treat draft text that contains <tags> as HTML.
    label.setTextFormat(Qt.TextFormat.PlainText)
    label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
    label.setWordWrap(True)
    return label


def _read_only_box() -> QPlainTextEdit:
    box = QPlainTextEdit()
    box.setReadOnly(True)
    return box


def _raw_text(entry: DraftEntry | None) -> str:
    if entry is None:
        return ""
    if entry.post is not None:
        return entry.post.caption
    try:
        return entry.path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return ""


def _thumbnail(image: ImageRef) -> QImage:
    """Runs on a worker thread. QImage is safe there; QPixmap is not."""
    if image.path is not None:
        reader = QImageReader(str(image.path))
        reader.setAutoTransform(True)
        picture = reader.read()
    else:
        picture = QImage.fromData(_download(image.url or ""))
    if picture.isNull():
        return picture
    return picture.scaled(
        THUMBNAIL * 2,
        Qt.AspectRatioMode.KeepAspectRatio,
        Qt.TransformationMode.SmoothTransformation,
    )


def _download(url: str) -> bytes:
    """Fetch an image for its thumbnail. A separate request, so the token is never sent along."""
    content = b""
    try:
        with httpx.stream("GET", url, timeout=15, follow_redirects=True) as response:
            if not response.is_success:
                return b""
            for chunk in response.iter_bytes():
                content += chunk
                if len(content) > MAX_REMOTE_IMAGE_BYTES:
                    return b""
    except (httpx.HTTPError, httpx.InvalidURL):
        return b""
    return content
