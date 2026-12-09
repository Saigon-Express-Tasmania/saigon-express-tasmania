"""The Settings window: Facebook access and API keys, saved to .env.

A saved secret is never put into the window. It only shows that there is one.
A new Facebook token is first swapped for one that does not expire.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from pydantic import SecretStr
from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QDialog,
    QDialogButtonBox,
    QFrame,
    QGridLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QScrollArea,
    QVBoxLayout,
    QWidget,
)

from fbposter.core.auth import MetaApp, pick_page
from fbposter.core.config import read_env, require_clean, save_env, settings_or_defaults
from fbposter.core.errors import ConfigError, FbPosterError
from fbposter.ui.drafts_tab import RED
from fbposter.ui.session import Session


@dataclass(frozen=True)
class Field:
    name: str  # in .env
    label: str
    url: str = ""  # where to get it
    note: str = ""
    secret: bool = True


@dataclass(frozen=True)
class Section:
    title: str
    note: str
    fields: tuple[Field, ...]


# ANTHROPIC, PIXABAY, PEXELS and UNSPLASH use the same names as the website's blog generator.
SECTIONS = (
    Section(
        "Facebook Page",
        "Fill in the App ID, the App Secret and a token from the Graph API Explorer. Save swaps "
        "the token for a Page token that does not expire. Without the app, the token is saved as "
        "it is and usually stops working after an hour or two.",
        (
            Field("FB_APP_ID", "App ID", "https://developers.facebook.com/apps/", secret=False),
            Field(
                "FB_APP_SECRET",
                "App Secret",
                note="In your app's dashboard, under App settings > Basic.",
            ),
            Field(
                "FB_PAGE_TOKEN",
                "Access token",
                "https://developers.facebook.com/tools/explorer/",
                "Choose your app and a user token there, and tick pages_show_list, "
                "pages_read_engagement and pages_manage_posts.",
            ),
            Field(
                "FB_PAGE_ID",
                "Page ID",
                note="You can leave it empty if you manage only one Page.",
                secret=False,
            ),
        ),
    ),
    Section(
        "Generating posts",
        "Claude plans, writes and checks posts and describes old pictures. Gemini draws the "
        "images. Both are paid for by use.",
        (
            Field(
                "ANTHROPIC_API_KEY", "Claude API key", "https://platform.claude.com/settings/keys"
            ),
            Field(
                "GEMINI_API_KEY",
                "Gemini API key",
                "https://aistudio.google.com/apikey",
                "Drawing images needs a key whose project has billing turned on.",
            ),
        ),
    ),
    Section(
        "Website",
        "Posts use the website's menu, photos, promotions, stores and pages, read from its "
        "database. fbposter only reads. Left empty, the address and public key come from the "
        "website's own .env.local.",
        (
            Field(
                "SUPABASE_URL",
                "Database address",
                "https://supabase.com/dashboard/project/_/settings/api",
                "Like https://abcdefgh.supabase.co",
                secret=False,
            ),
            Field(
                "SUPABASE_PUBLISHABLE_KEY",
                "Public key",
                "https://supabase.com/dashboard/project/_/settings/api-keys",
                "The publishable key, sb_publishable_... It is public: the website uses it too.",
                secret=False,
            ),
            Field(
                "SUPABASE_SERVICE_ROLE_KEY",
                "Secret key, for sales totals",
                "https://supabase.com/dashboard/project/_/settings/api-keys",
                "Optional. Only how many of each dish sold is read and kept. The key itself can "
                "change anything in the database, so keep it here and nowhere else.",
            ),
        ),
    ),
    Section(
        "Image libraries",
        "Only saved for now. fbposter does not use these keys yet. "
        "Wikimedia Commons and The Met need no key.",
        (
            Field("PIXABAY_API_KEY", "Pixabay API key", "https://pixabay.com/api/docs/"),
            Field("UNSPLASH_ACCESS_KEY", "Unsplash access key", "https://unsplash.com/developers"),
            Field(
                "PEXELS_API_KEY",
                "Pexels API key",
                "https://www.pexels.com/api/",
                "Pexels was not giving out new keys in December 2026. Existing keys are fine.",
            ),
            Field(
                "OPENVERSE_CLIENT_ID",
                "Openverse client ID",
                "https://api.openverse.org/v1/#tag/auth",
                "Optional. Openverse works without it, with lower limits.",
            ),
            Field("OPENVERSE_CLIENT_SECRET", "Openverse client secret"),
            Field(
                "FLICKR_API_KEY",
                "Flickr API key",
                "https://www.flickr.com/services/apps/create/",
                "Needs a Flickr Pro account, and Flickr's permission for business use.",
            ),
            Field(
                "EUROPEANA_API_KEY",
                "Europeana API key",
                "https://www.europeana.eu/how-to-register-for-and-manage-an-api-key",
            ),
            Field("SMITHSONIAN_API_KEY", "Smithsonian API key", "https://api.data.gov/signup/"),
        ),
    ),
)


FACEBOOK = frozenset(field.name for field in SECTIONS[0].fields)


class FieldRow:
    """The widgets for one value."""

    def __init__(self, field: Field, saved: str) -> None:
        self.field = field
        self._saved = saved
        self.edit = QLineEdit()
        self.remove = QPushButton("Remove")
        self.remove.setCheckable(True)
        # Enter in a text field must mean Save, not Remove.
        self.remove.setAutoDefault(False)
        self.remove.setAccessibleName(f"Remove {field.label}")
        if not (field.secret and saved):
            self.remove.hide()
        self.remove.toggled.connect(self._update)
        if field.secret:
            self.edit.setEchoMode(QLineEdit.EchoMode.Password)
        else:
            self.edit.setText(saved)
        self._update()

    def _update(self) -> None:
        removing = self.remove.isChecked()
        self.remove.setText("Keep" if removing else "Remove")
        self.edit.setEnabled(not removing)
        if removing:
            self.edit.clear()
            self.edit.setPlaceholderText("Removed when you press Save")
        elif self.field.secret and self._saved:
            self.edit.setPlaceholderText("Saved. Paste a new one to replace it")
        else:
            self.edit.setPlaceholderText("Not set")

    def change(self) -> str | None:
        """The new value, "" to remove it, or None to leave it as it is."""
        text = self.edit.text().strip()
        if self.remove.isChecked():
            return ""
        if self.field.secret:
            return text or None
        return text if text != self._saved else None


class SettingsDialog(QDialog):
    """Raises ConfigError if .env cannot be read. After `accepted`, see `changed`."""

    def __init__(self, session: Session, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Settings")
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.changed: frozenset[str] = frozenset()
        self.rows: dict[str, FieldRow] = {}
        self._session = session
        self._saved = read_env(session.paths.env_file)
        self._closed = False
        self.finished.connect(self._on_finished)

        self._form = form = QWidget()
        self._grid = QGridLayout(form)
        self._grid.setColumnStretch(1, 1)
        for section in SECTIONS:
            self._add_section(section)
        self._grid.setRowStretch(self._grid.rowCount(), 1)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        scroll.setWidget(form)

        self.progress = _note("Asking Facebook for a token that does not expire...")
        self.progress.hide()
        self.problem = _note("")
        self.problem.setStyleSheet(f"color: {RED};")
        self.problem.hide()
        buttons = QDialogButtonBox(
            QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel
        )
        buttons.accepted.connect(self._save)
        buttons.rejected.connect(self.reject)
        self.save_button = buttons.button(QDialogButtonBox.StandardButton.Save)
        self.save_button.setDefault(True)
        # A second Enter while Facebook is being asked must not cancel it.
        buttons.button(QDialogButtonBox.StandardButton.Cancel).setAutoDefault(False)

        layout = QVBoxLayout(self)
        layout.addWidget(scroll, stretch=1)
        layout.addWidget(_note(f"Saved as plain text in {session.paths.env_file}"))
        layout.addWidget(self.progress)
        layout.addWidget(self.problem)
        layout.addWidget(buttons)
        self.resize(720, 700)

    def _add_section(self, section: Section) -> None:
        grid = self._grid
        title = QLabel(section.title)
        title.setStyleSheet("font-weight: bold;")
        title.setContentsMargins(0, 8 if self.rows else 0, 0, 0)
        grid.addWidget(title, grid.rowCount(), 0, 1, 4)
        grid.addWidget(_note(section.note), grid.rowCount(), 0, 1, 4)
        for field in section.fields:
            row = FieldRow(field, self._saved.get(field.name, ""))
            self.rows[field.name] = row
            label = QLabel(field.label)
            label.setBuddy(row.edit)
            line = grid.rowCount()
            grid.addWidget(label, line, 0)
            grid.addWidget(row.edit, line, 1)
            grid.addWidget(row.remove, line, 2)
            if field.url:
                link = QLabel(f'<a href="{field.url}">Get one</a>')
                link.setToolTip(field.url)
                link.setOpenExternalLinks(True)
                grid.addWidget(link, line, 3)
            notes = [field.note] if field.note else []
            if os.environ.get(field.name):
                notes.append(f"The {field.name} environment variable is set and overrides this.")
            if notes:
                grid.addWidget(_note(" ".join(notes)), line + 1, 1, 1, 3)

    def _save(self) -> None:
        values = {name: row.change() for name, row in self.rows.items()}
        changes = {name: value for name, value in values.items() if value is not None}
        try:
            for name, label in (("FB_APP_ID", "App ID"), ("FB_PAGE_ID", "Page ID")):
                number = changes.get(name, "")
                if number and not (number.isascii() and number.isdigit()):
                    raise ConfigError(f"The {label} must be digits only. Nothing was saved.")
            require_clean(changes)
            if changes.keys() & FACEBOOK and self._connect(changes):
                return
            self._write(changes)
        except ConfigError as error:
            self._show_problem(error.message)

    def _connect(self, changes: dict[str, str]) -> bool:
        """Get a lasting token in the background, then save. False if there is nothing to ask."""
        values = {**self._saved, **changes}
        app_id, secret = values.get("FB_APP_ID", ""), values.get("FB_APP_SECRET", "")
        token, page_id = values.get("FB_PAGE_TOKEN", ""), values.get("FB_PAGE_ID", "")
        if bool(app_id) != bool(secret):
            raise ConfigError(
                "Fill in both the App ID and the App Secret, or neither. Nothing was saved."
            )
        if not (app_id and token):
            return False
        version = settings_or_defaults(self._session.paths).graph_api_version
        app = MetaApp(app_id, SecretStr(secret), version)

        def work(_: object) -> dict[str, str]:
            return app.env_values(pick_page(app.pages(SecretStr(token)), page_id))

        def done(facebook: dict[str, str]) -> None:
            if self._closed:
                return
            self._set_busy(False)
            try:
                self._write({**changes, **facebook})
            except ConfigError as error:
                self._show_problem(error.message)

        def failed(error: FbPosterError) -> None:
            if not self._closed:
                self._set_busy(False)
                self._show_problem(f"{error.message} Nothing was saved.")

        self._set_busy(True)
        self._session.runner.start(work, done=done, error=failed)
        return True

    def _write(self, changes: dict[str, str]) -> None:
        if changes:
            save_env(self._session.paths.env_file, changes)
        self.changed = frozenset(changes)
        self.accept()

    def _set_busy(self, busy: bool) -> None:
        self._form.setDisabled(busy)
        self.save_button.setDisabled(busy)
        self.progress.setVisible(busy)
        self.problem.hide()

    def _show_problem(self, text: str) -> None:
        self.problem.setText(text)
        self.problem.show()

    def _on_finished(self) -> None:
        # Qt deletes the window after this, so a late answer must not touch it.
        self._closed = True


def _note(text: str) -> QLabel:
    label = QLabel(text)
    label.setTextFormat(Qt.TextFormat.PlainText)
    label.setWordWrap(True)
    return label
