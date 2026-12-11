"""Posts that are on the Page or waiting in its schedule."""

from __future__ import annotations

import contextlib

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QAbstractItemView,
    QComboBox,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QPushButton,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from fbposter.core.errors import FbPosterError
from fbposter.core.models import PagePost
from fbposter.core.publisher import delete_post
from fbposter.ui.session import Session

# Reactions, comments and shares are counted on published posts only.
COLUMNS = ["Time", "Text", "Reactions", "Comments", "Shares", "Post ID"]


class PostsTab(QWidget):
    def __init__(self, session: Session) -> None:
        super().__init__()
        self._session = session
        self._posts: list[PagePost] = []
        # Goes up with every request, so a slow older answer cannot replace a newer one.
        self._request = 0
        # A warning to show once the list has been loaded again.
        self._warning = ""

        self.kind = QComboBox()
        self.kind.addItems(["Published", "Scheduled"])
        self.kind.currentIndexChanged.connect(self.reload)
        self.refresh_button = QPushButton("Refresh")
        self.refresh_button.clicked.connect(self.reload)
        self.delete_button = QPushButton("Delete...")
        self.delete_button.clicked.connect(self._on_delete)

        self.table = QTableWidget(0, len(COLUMNS))
        self.table.setHorizontalHeaderLabels(COLUMNS)
        self.table.verticalHeader().hide()
        self.table.setWordWrap(False)
        self.table.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
        self.table.setSelectionBehavior(QAbstractItemView.SelectionBehavior.SelectRows)
        self.table.setSelectionMode(QAbstractItemView.SelectionMode.SingleSelection)
        header = self.table.horizontalHeader()
        for column in range(len(COLUMNS)):
            header.setSectionResizeMode(column, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(1, QHeaderView.ResizeMode.Stretch)
        self.table.itemSelectionChanged.connect(self._update_controls)

        self.note = QLabel()
        self.note.setTextFormat(Qt.TextFormat.PlainText)
        self.note.setWordWrap(True)

        top = QHBoxLayout()
        top.addWidget(self.kind)
        top.addWidget(self.refresh_button)
        top.addStretch()
        top.addWidget(self.delete_button)
        layout = QVBoxLayout(self)
        layout.addLayout(top)
        layout.addWidget(self.table, stretch=1)
        layout.addWidget(self.note)

        session.connected.connect(self._update_controls)
        session.disconnected.connect(self._update_controls)
        session.writing_changed.connect(self._update_controls)
        session.posts_changed.connect(self.reload)
        self._update_controls()

    @property
    def _selected(self) -> PagePost | None:
        rows = self.table.selectionModel().selectedRows()
        return self._posts[rows[0].row()] if rows else None

    def reload(self, *_: object) -> None:
        self._request += 1
        self._fill([])
        page = self._session.page
        if page is None:
            self.note.setText("Not connected to a Page. See the status bar below.")
            return
        request, scheduled = self._request, self.kind.currentIndex() == 1
        self.note.setText("Loading...")

        def work(_: object) -> list[PagePost]:
            with self._session.open_client(page) as client:
                return client.posts(page.id, scheduled=scheduled)

        def done(posts: list[PagePost]) -> None:
            if request == self._request:
                self._fill(posts)
                self.note.setText(self._warning or ("" if posts else "No posts."))
                self._warning = ""

        def failed(error: FbPosterError) -> None:
            if request == self._request:
                self.note.setText(error.message)

        self._session.runner.start(work, done=done, error=failed)

    def _fill(self, posts: list[PagePost]) -> None:
        self._posts = posts
        self.table.clearContents()
        self.table.setRowCount(len(posts))
        for row, post in enumerate(posts):
            when = post.scheduled_time or post.created_time
            time = f"{when.astimezone():%Y-%m-%d %H:%M}" if when else ""
            text = " ".join(post.message.split()) or "(no text)"
            counts = (post.reactions, post.comments, post.shares)
            values = (time, text, *("" if count is None else str(count) for count in counts))
            for column, value in enumerate((*values, post.id)):
                item = QTableWidgetItem(value)
                if 2 <= column <= 4:
                    item.setTextAlignment(
                        Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
                    )
                self.table.setItem(row, column, item)
        self._update_controls()

    def _update_controls(self, *_: object) -> None:
        idle = not self._session.writing
        self.kind.setEnabled(idle)
        self.refresh_button.setEnabled(idle)
        self.table.setEnabled(idle)
        self.delete_button.setEnabled(
            idle and self._session.page is not None and self._selected is not None
        )

    def _on_delete(self) -> None:
        post, page, session = self._selected, self._session.page, self._session
        if post is None or page is None:
            return
        excerpt = " ".join(post.message.split())[:200] or "(no text)"
        text = (
            f"This deletes the post from {page.name} right away, even with Live mode off. It "
            f"cannot be undone.\n\n{excerpt}\n\nPost ID: {post.id}"
        )
        if not session.confirm(self, "Delete this post?", text, "Delete"):
            return

        def work(_: object) -> list[str]:
            remote = session.connect_shared()
            with (
                remote if remote is not None else contextlib.nullcontext(),
                session.open_client(page) as client,
            ):
                db = remote.db if remote is not None else None
                return delete_post(post.id, client, session.history, db)

        def done(warnings: list[str]) -> None:
            session.writing = False
            self._warning = "\n".join(warnings)
            session.posts_changed.emit()

        def failed(error: FbPosterError) -> None:
            session.writing = False
            self.note.setText(error.message)

        session.writing = True
        self.note.setText("Deleting...")
        session.runner.start(work, done=done, error=failed)
