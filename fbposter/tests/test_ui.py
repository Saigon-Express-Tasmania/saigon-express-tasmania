from __future__ import annotations

import shutil
import sys
import threading
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from PySide6.QtCore import Qt
from PySide6.QtGui import QCloseEvent
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QLabel, QLineEdit, QMessageBox, QWidget

from conftest import API, APP_SECRET, IDEA, PAGE_ID, TOKEN, Studio, Website, WriteDraft, picture
from fbposter.core.config import Paths, load_settings, read_env, save_env
from fbposter.core.generate import ZONE, Planned, load_info
from fbposter.core.graph import REQUIRED_SCOPES
from fbposter.core.shop import shop_data
from fbposter.ui.generate_dialog import GenerateDialog
from fbposter.ui.main_window import MainWindow
from fbposter.ui.settings_dialog import SettingsDialog
from test_formats import PHO, PLATTER

FEED = f"{API}/{PAGE_ID}/feed"
PLACEHOLDER = Path(__file__).resolve().parents[1] / "drafts" / "images" / "placeholder.png"


@pytest.fixture(scope="session")
def app() -> QApplication:
    return QApplication.instance() or QApplication([])


class Window:
    """Drives a real window. Dialogs are replaced by `answers`, and their text is kept."""

    def __init__(self, paths: Paths) -> None:
        self.answers: list[bool] = []
        self.questions: list[str] = []
        self.window = MainWindow(paths, self._confirm)
        self.drafts = self.window.drafts
        self.posts = self.window.posts
        self.session = self.window.session

    def _confirm(self, parent: QWidget, title: str, text: str, action: str) -> bool:
        self.questions.append(text)
        return self.answers.pop(0)

    def wait(self, condition: Callable[[], bool] | None = None) -> None:
        deadline = time.monotonic() + 10
        while self.session.runner.active or (condition is not None and not condition()):
            assert time.monotonic() < deadline, "the window did not finish in time"
            QApplication.processEvents()
            time.sleep(0.005)
        QApplication.processEvents()

    def start(self) -> None:
        self.window.show()
        self.window.start()
        self.wait()

    def open_settings(self) -> SettingsDialog:
        self.window.settings_action.trigger()
        dialog = QApplication.activeModalWidget()
        assert isinstance(dialog, SettingsDialog)
        return dialog

    def open_generate(self) -> GenerateDialog:
        self.drafts.generate_button.click()
        dialog = QApplication.activeModalWidget()
        assert isinstance(dialog, GenerateDialog)
        return dialog

    def statuses(self) -> dict[str, str]:
        items = [
            self.drafts.tree.topLevelItem(i) for i in range(self.drafts.tree.topLevelItemCount())
        ]
        return {item.text(0): item.text(1) for item in items}

    def select(self, name: str) -> None:
        for index in range(self.drafts.tree.topLevelItemCount()):
            item = self.drafts.tree.topLevelItem(index)
            if item.text(0) == name:
                self.drafts.tree.setCurrentItem(item)
                self.wait()
                return
        raise AssertionError(f"{name} is not in the list")


@pytest.fixture
def ui(app: QApplication, paths: Paths) -> Iterator[Window]:
    window = Window(paths)
    yield window
    window.wait()
    window.session.writing = False
    window.window.close()
    window.window.deleteLater()
    QApplication.processEvents()


def mock_page(web: Any = respx) -> None:
    web.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    data = {"is_valid": True, "expires_at": 0, "scopes": []}
    web.get(f"{API}/debug_token").mock(return_value=httpx.Response(200, json={"data": data}))


@respx.mock
def test_starts_safely_without_settings(ui: Window, write_draft: WriteDraft) -> None:
    write_draft("type: text")
    ui.start()
    assert not ui.drafts.live.isChecked()
    assert ui.window.page_label.text() == "Page: not connected"
    assert "FB_PAGE_ID and FB_PAGE_TOKEN not set" in ui.window.token_label.text()
    ui.select("post.md")
    ui.drafts.live.setChecked(True)
    assert not ui.drafts.publish_button.isEnabled()
    assert not respx.calls


@respx.mock
def test_live_mode_is_off_even_if_dry_run_is_false(
    configured: Paths, ui: Window, write_draft: WriteDraft
) -> None:
    mock_page()
    with configured.env_file.open("a", encoding="utf-8") as file:
        file.write("DRY_RUN=false\n")
    path = write_draft("type: text", "Xin chào")
    ui.start()
    assert ui.window.page_label.text() == "Page: Test Page"
    assert "does not expire" in ui.window.token_label.text()
    ui.select("post.md")
    assert ui.drafts.publish_button.text() == "Publish (dry run)"
    ui.drafts.publish_button.click()
    assert "Nothing was sent" in ui.drafts.output_title.text()
    assert f"/{PAGE_ID}/feed" in ui.drafts.output.toPlainText()
    assert "Xin chào" in ui.drafts.output.toPlainText()
    assert ui.questions == []
    assert all(call.request.method == "GET" for call in respx.calls)
    assert path.exists()


@respx.mock
def test_preview(ui: Window, write_draft: WriteDraft, paths: Paths) -> None:
    shutil.copy(PLACEHOLDER, paths.drafts / "images" / "real.png")
    write_draft("type: link\nlink: https://example.com", "<b>Not</b> HTML", "link.md")
    write_draft("type: photos\nimages: [images/real.png, images/b.jpg]", "Photos", "photos.md")
    write_draft("type: photo\nimages: [images/none.png]", "Broken text", "broken.md")
    ui.start()
    assert ui.statuses() == {
        "broken.md": "draft (has errors)",
        "link.md": "draft",
        "photos.md": "draft",
    }

    ui.select("link.md")
    assert ui.drafts.message.toPlainText() == "<b>Not</b> HTML"
    assert ui.drafts.link.text() == "Link: https://example.com"
    assert ui.drafts.images.isHidden()

    ui.select("photos.md")
    assert ui.drafts.images.count() == 2
    assert not ui.drafts.images.item(0).icon().isNull()
    assert ui.drafts.images.item(1).text() == "No preview: b.jpg"

    ui.select("broken.md")
    assert "Image not found: images/none.png" in ui.drafts.issues.text()
    assert "Broken text" in ui.drafts.message.toPlainText()
    assert not ui.drafts.publish_button.isEnabled()


@respx.mock
def test_remote_thumbnail_does_not_get_the_token(
    configured: Paths, ui: Window, write_draft: WriteDraft
) -> None:
    mock_page()
    route = respx.get("https://example.com/a.png").mock(
        return_value=httpx.Response(200, content=PLACEHOLDER.read_bytes())
    )
    write_draft("type: photo\nimages: [https://example.com/a.png]")
    ui.start()
    ui.select("post.md")
    assert not ui.drafts.images.item(0).icon().isNull()
    assert "Authorization" not in route.calls.last.request.headers


@respx.mock
def test_live_publish(configured: Paths, ui: Window, write_draft: WriteDraft) -> None:
    mock_page()
    threads: list[int] = []

    def answer(request: httpx.Request) -> httpx.Response:
        threads.append(threading.get_ident())
        return httpx.Response(200, json={"id": "1_2"})

    route = respx.post(FEED).mock(side_effect=answer)
    schedule = datetime.now(UTC) + timedelta(days=1)
    write_draft(f"type: text\nschedule: {schedule.isoformat(timespec='seconds')}")
    ui.start()
    ui.select("post.md")
    ui.drafts.live.setChecked(True)
    assert ui.drafts.mode.text() == "LIVE: posts to Test Page"

    ui.answers = [False]
    ui.drafts.publish_button.click()
    ui.wait()
    assert not route.called
    for expected in ("Page: Test Page", "Type: text", f"Publish: {schedule:%a %d %b %Y, %H:%M}"):
        assert expected in ui.questions[0]

    ui.answers = [True]
    ui.drafts.publish_button.click()
    assert ui.session.writing
    assert not ui.drafts.publish_button.isEnabled()
    event = QCloseEvent()
    ui.window.closeEvent(event)
    assert not event.isAccepted()
    ui.window.exit_action.trigger()
    assert ui.window.isVisible()
    assert not ui.window.settings_action.isEnabled()
    ui.wait()
    assert ui.window.settings_action.isEnabled()
    assert not ui.session.writing
    assert route.call_count == 1
    assert threads != [threading.get_ident()]
    assert ui.drafts.output_title.text() == "Scheduled: post.md"
    assert "https://www.facebook.com/1_2" in ui.drafts.output.toPlainText()
    assert ui.statuses() == {"post--1_2.md": "scheduled"}


@respx.mock
def test_failed_publish_shows_the_reason(
    configured: Paths, ui: Window, write_draft: WriteDraft
) -> None:
    mock_page()
    error = {"code": 368, "message": f"blocked {TOKEN}"}
    respx.post(FEED).mock(return_value=httpx.Response(400, json={"error": error}))
    write_draft("type: text")
    ui.start()
    ui.select("post.md")
    ui.drafts.live.setChecked(True)
    ui.answers = [True]
    ui.drafts.publish_button.click()
    ui.wait()
    assert ui.drafts.output_title.text() == "Not published"
    assert "temporarily blocked" in ui.drafts.output.toPlainText()
    assert TOKEN not in ui.drafts.output.toPlainText()
    assert ui.statuses() == {"post.md": "draft"}


@respx.mock
def test_possible_duplicate_needs_a_second_yes(
    configured: Paths, ui: Window, write_draft: WriteDraft
) -> None:
    mock_page()
    route = respx.post(FEED).mock(
        side_effect=[httpx.ReadTimeout("x"), httpx.Response(200, json={"id": "1_2"})]
    )
    write_draft("type: text")
    ui.start()
    ui.select("post.md")
    ui.drafts.live.setChecked(True)
    ui.answers = [True]
    ui.drafts.publish_button.click()
    ui.wait()
    assert ui.drafts.output_title.text() == "No clear answer from Facebook"

    ui.answers = [True, False]
    ui.drafts.publish_button.click()
    ui.wait()
    assert route.call_count == 1
    assert "may create a second post" in ui.questions[-1]

    ui.answers = [True, True]
    ui.drafts.publish_button.click()
    ui.wait()
    assert route.call_count == 2
    assert ui.drafts.output_title.text() == "Published: post.md"


@respx.mock
def test_posts_tab(configured: Paths, ui: Window) -> None:
    mock_page()
    counts = {
        "reactions": {"summary": {"total_count": 12}},
        "comments": {"summary": {"total_count": 3}},
        "shares": {"count": 2},
    }
    published = [{"id": "1_2", "message": "First", **counts}, {"id": "1_3", "message": "Second"}]
    respx.get(f"{API}/{PAGE_ID}/published_posts").mock(
        side_effect=[
            httpx.Response(200, json={"data": published}),
            httpx.Response(200, json={"data": published[:1]}),
        ]
    )
    respx.get(f"{API}/{PAGE_ID}/scheduled_posts").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    route = respx.delete(f"{API}/1_3").mock(
        return_value=httpx.Response(200, json={"success": True})
    )
    ui.start()
    ui.window.tabs.setCurrentWidget(ui.posts)
    ui.wait()
    assert ui.posts.table.rowCount() == 2
    row = [ui.posts.table.item(0, column).text() for column in range(6)]
    assert row[1:] == ["First", "12", "3", "2", "1_2"]
    fields = respx.calls[-1].request.url.params["fields"]
    assert "comments.limit(0).summary(total_count)" in fields
    assert not ui.posts.delete_button.isEnabled()

    ui.posts.table.selectRow(1)
    ui.answers = [False]
    ui.posts.delete_button.click()
    ui.wait()
    assert not route.called
    assert "Second" in ui.questions[0]
    assert "1_3" in ui.questions[0]

    ui.answers = [True]
    ui.posts.delete_button.click()
    ui.wait()
    assert route.call_count == 1
    assert ui.posts.table.rowCount() == 1

    ui.posts.kind.setCurrentIndex(1)
    ui.wait()
    assert ui.posts.table.rowCount() == 0
    assert ui.posts.note.text() == "No posts."


def test_file_menu(ui: Window) -> None:
    ui.window.show()
    menu = ui.window.menuBar().actions()[0]
    assert menu.text() == "&File"
    items = [action.text() for action in menu.menu().actions() if not action.isSeparator()]
    assert items == ["&Generate posts...", "&Update seeds...", "&Settings...", "E&xit"]
    ui.window.exit_action.trigger()
    assert not ui.window.isVisible()


@respx.mock
def test_settings_connect_the_page(ui: Window, paths: Paths) -> None:
    mock_page()
    ui.start()
    assert ui.window.page_label.text() == "Page: not connected"
    dialog = ui.open_settings()
    dialog.rows["FB_PAGE_ID"].edit.setText("my-page")
    dialog.rows["FB_PAGE_TOKEN"].edit.setText(f" {TOKEN} ")
    dialog.save_button.click()
    assert "digits only" in dialog.problem.text()
    assert not paths.env_file.exists()

    dialog.rows["FB_PAGE_ID"].edit.setText(PAGE_ID)
    dialog.save_button.click()
    ui.wait()
    assert read_env(paths.env_file) == {"FB_PAGE_ID": PAGE_ID, "FB_PAGE_TOKEN": TOKEN}
    assert ui.window.page_label.text() == "Page: Test Page"


def mock_lasting_token() -> respx.Route:
    """Meta swaps a short-lived user token for a Page token. Returns the first question's route."""

    def debug(request: httpx.Request) -> httpx.Response:
        short = request.url.params["input_token"] == "short-token"
        data = {"is_valid": True, "expires_at": 1796700000 if short else 0}
        return httpx.Response(200, json={"data": {**data, "scopes": list(REQUIRED_SCOPES)}})

    mock_page()
    page = {"id": PAGE_ID, "name": "Test Page", "access_token": TOKEN}
    respx.get(f"{API}/oauth/access_token").mock(
        return_value=httpx.Response(200, json={"access_token": "long-token"})
    )
    respx.get(f"{API}/me/accounts").mock(return_value=httpx.Response(200, json={"data": [page]}))
    return respx.get(f"{API}/debug_token").mock(side_effect=debug)


@respx.mock
def test_settings_swap_a_token_for_a_lasting_one(ui: Window, paths: Paths) -> None:
    mock_lasting_token()
    dialog = ui.open_settings()
    dialog.rows["FB_APP_ID"].edit.setText("42")
    dialog.rows["FB_PAGE_TOKEN"].edit.setText("short-token")
    dialog.save_button.click()
    assert "both the App ID and the App Secret" in dialog.problem.text()
    assert not respx.calls

    dialog.rows["FB_APP_SECRET"].edit.setText(APP_SECRET)
    dialog.rows["PIXABAY_API_KEY"].edit.setText("pixabay")
    dialog.save_button.click()
    assert dialog.progress.isVisible()
    assert not dialog.problem.isVisible()
    assert not dialog.save_button.isEnabled()
    ui.wait(lambda: ui.session.page is not None)
    assert read_env(paths.env_file) == {
        "FB_APP_ID": "42",
        "FB_APP_SECRET": APP_SECRET,
        "FB_PAGE_ID": PAGE_ID,
        "FB_PAGE_TOKEN": TOKEN,
        "PIXABAY_API_KEY": "pixabay",
    }
    assert ui.window.token_label.text() == "Token: valid, does not expire"


@respx.mock
def test_settings_keep_the_old_token_if_the_new_one_fails(configured: Paths, ui: Window) -> None:
    save_env(configured.env_file, {"FB_APP_ID": "42", "FB_APP_SECRET": APP_SECRET})
    before = configured.env_file.read_bytes()
    debug = mock_lasting_token()
    debug.mock(return_value=httpx.Response(200, json={"data": {"is_valid": False}}))
    dialog = ui.open_settings()
    dialog.rows["FB_PAGE_TOKEN"].edit.setText("short-token")
    dialog.save_button.click()
    ui.wait()
    assert "rejected the access token" in dialog.problem.text()
    assert "Nothing was saved" in dialog.problem.text()
    assert dialog.save_button.isEnabled()
    assert dialog.rows["FB_PAGE_TOKEN"].edit.isEnabled()
    assert not dialog.progress.isVisible()
    assert configured.env_file.read_bytes() == before

    # The saved app is enough: only a token is needed the next time.
    mock_lasting_token()
    dialog.save_button.click()
    ui.wait(lambda: ui.session.page is not None)
    assert read_env(configured.env_file)["FB_PAGE_TOKEN"] == TOKEN


@respx.mock
def test_settings_cancel_while_facebook_is_asked(
    configured: Paths, ui: Window, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Qt does not pass on an error in a callback, such as using a window that is gone.
    errors: list[object] = []
    monkeypatch.setattr(sys, "excepthook", lambda *error: errors.append(error[1]))
    before = configured.env_file.read_bytes()
    asked, release = threading.Event(), threading.Event()

    def answer(request: httpx.Request) -> httpx.Response:
        asked.set()
        release.wait(10)
        data = {"is_valid": True, "expires_at": 0, "scopes": list(REQUIRED_SCOPES)}
        return httpx.Response(200, json={"data": data})

    mock_lasting_token().mock(side_effect=answer)
    dialog = ui.open_settings()
    dialog.rows["FB_APP_ID"].edit.setText("42")
    dialog.rows["FB_APP_SECRET"].edit.setText(APP_SECRET)
    dialog.save_button.click()
    assert asked.wait(10)
    dialog.reject()
    QApplication.processEvents()
    release.set()
    ui.wait()
    assert errors == []
    assert configured.env_file.read_bytes() == before


@respx.mock
def test_settings_keep_replace_and_remove_keys(configured: Paths, ui: Window) -> None:
    with configured.env_file.open("a", encoding="utf-8") as file:
        file.write("PIXABAY_API_KEY=old-pixabay\nPEXELS_API_KEY=old-pexels\n")
    before = read_env(configured.env_file)
    dialog = ui.open_settings()
    dialog.rows["PIXABAY_API_KEY"].edit.setText("new-pixabay")
    dialog.rows["PEXELS_API_KEY"].remove.click()
    dialog.rows["ANTHROPIC_API_KEY"].edit.setText("sk-ant-new")
    dialog.reject()
    assert read_env(configured.env_file) == before

    dialog = ui.open_settings()
    dialog.rows["PIXABAY_API_KEY"].edit.setText("new-pixabay")
    dialog.rows["PEXELS_API_KEY"].remove.click()
    dialog.rows["ANTHROPIC_API_KEY"].edit.setText("sk-ant-new")
    dialog.save_button.click()
    assert read_env(configured.env_file) == {
        "FB_PAGE_ID": PAGE_ID,
        "FB_PAGE_TOKEN": TOKEN,
        "PIXABAY_API_KEY": "new-pixabay",
        "ANTHROPIC_API_KEY": "sk-ant-new",
    }
    # Only a change to the Page is a reason to contact Facebook.
    assert not respx.calls


def test_settings_never_hold_a_saved_secret(
    configured: Paths, ui: Window, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FLICKR_API_KEY", "flickr-from-environment")
    dialog = ui.open_settings()
    edits = dialog.findChildren(QLineEdit)
    shown = [label.text() for label in dialog.findChildren(QLabel)]
    shown += [edit.text() + edit.placeholderText() for edit in edits]
    assert PAGE_ID in "".join(edit.text() for edit in edits)
    assert TOKEN not in "".join(shown)
    assert "flickr-from-environment" not in "".join(shown)
    assert any("FLICKR_API_KEY environment variable is set" in text for text in shown)
    visible = [
        name
        for name, row in dialog.rows.items()
        if row.edit.echoMode() is not QLineEdit.EchoMode.Password
    ]
    # The website's address and public key are public anyway.
    assert visible == ["FB_APP_ID", "FB_PAGE_ID", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]
    dialog.reject()


def test_settings_explain_a_damaged_file(
    paths: Paths, ui: Window, monkeypatch: pytest.MonkeyPatch
) -> None:
    shown: list[str] = []
    monkeypatch.setattr(QMessageBox, "critical", lambda *args: shown.append(args[2]))
    paths.env_file.write_text(f"FB_PAGE_TOKEN={TOKEN}", encoding="utf-16")
    ui.window.settings_action.trigger()
    assert "UTF-8" in shown[0]


def test_example_file_lists_every_setting(ui: Window) -> None:
    example = (Path(__file__).resolve().parents[1] / ".env.example").read_text(encoding="utf-8")
    dialog = ui.open_settings()
    assert [name for name in dialog.rows if f"{name}=" not in example.splitlines()] == []
    dialog.reject()


@respx.mock
def test_late_answer_about_earlier_settings_is_ignored(configured: Paths, ui: Window) -> None:
    asked, release = threading.Event(), threading.Event()

    def answer(request: httpx.Request) -> httpx.Response:
        if request.headers["Authorization"] == f"Bearer {TOKEN}":
            asked.set()
            release.wait(10)
            return httpx.Response(200, json={"id": PAGE_ID, "name": "Old Page"})
        return httpx.Response(200, json={"id": "222", "name": "New Page"})

    respx.get(f"{API}/me").mock(side_effect=answer)
    respx.get(f"{API}/debug_token").mock(return_value=httpx.Response(400, json={}))
    ui.session.check()
    assert asked.wait(10)
    dialog = ui.open_settings()
    dialog.rows["FB_PAGE_ID"].edit.setText("222")
    dialog.rows["FB_PAGE_TOKEN"].edit.setText("new-token")
    dialog.save_button.click()
    deadline = time.monotonic() + 5
    while ui.session.page is None and time.monotonic() < deadline:
        QApplication.processEvents()
        time.sleep(0.005)
    assert ui.session.page is not None
    release.set()
    ui.wait()
    assert ui.window.page_label.text() == "Page: New Page"


# Generating posts


def test_generate_look_and_reject(studio: Studio, ui: Window) -> None:
    mock_page(studio.web)
    studio.checks = [{"words": "", "problems": [], "remarks": ["The plate is dark"]}]
    ui.start()
    dialog = ui.open_generate()
    dialog.topic.setText("  picnic  ")
    dialog.shape.setCurrentIndex(1)
    QTest.keyClick(dialog.topic, Qt.Key.Key_Return)
    assert not ui.drafts.generate_button.isEnabled()
    ui.wait()
    assert "<owner_request>\npicnic\n</owner_request>" in studio.plan_text()
    assert "portrait (4:5)" in studio.plan_text()

    # The new draft is opened, with everything needed to decide.
    assert "1 new draft. " in ui.window.ai_bar.status.text()
    assert "Nothing was published." in ui.window.ai_bar.status.text()
    [name] = ui.statuses()
    assert name.endswith("-banh-mi-picnic.md")
    assert name in ui.drafts.details.text()
    assert "School holidays start this week." in ui.drafts.about.text()
    assert "Based on: summer picnics (google_suggest)" in ui.drafts.about.text()
    assert "The plate is dark" in ui.drafts.issues.text()
    assert ui.drafts.message.toPlainText().startswith("Picnic sorted.")
    assert not ui.drafts.images.item(0).icon().isNull()
    assert ui.drafts.generate_button.isEnabled()

    # The warnings are also in the question before it goes out.
    ui.drafts.live.setChecked(True)
    ui.answers = [False]
    ui.drafts.publish_button.click()
    assert "Check these first:\n• The plate is dark" in ui.questions[0]

    ui.drafts.reject_button.click()
    ui.wait()
    assert ui.statuses() == {}
    assert (studio.paths.rejected / name).is_file()
    sent = [call.request for call in studio.web.calls if call.request.method != "GET"]
    assert {request.url.host for request in sent} == {"generativelanguage.googleapis.com"}


def test_generate_options_and_ideas_first(studio: Studio, website: Website, ui: Window) -> None:
    mock_page(studio.web)
    for row in website.tables["promotions"]:
        row["expires_at"] = None
    shop_data(studio.paths, load_settings(studio.paths))
    count = len(website.queries)
    studio.ideas = [PHO, PLATTER, {**PLATTER, "topic": "Party time"}]
    shown: list[list[str]] = []

    def choose(parent: QWidget, planned: Planned) -> list[int]:
        shown.append([idea.topic for idea in planned.ideas])
        return [1]

    ui.window.ai_bar.choose_ideas = choose
    ui.start()
    dialog = ui.open_generate()
    assert "3 menu items, 1 packs, sales known" in dialog.known.text()
    # Opening the dialog reads only what is saved.
    assert len(website.queries) == count
    assert dialog.topic.completer().model().rowCount() == 4
    assert dialog.store.isHidden()
    dialog.more.click()
    assert not dialog.store.isHidden()
    stores = [dialog.store.itemText(index) for index in range(dialog.store.count())]
    assert stores == ["The whole business", "SGE North Hobart", "Saigon Express Sorell"]
    assert dialog.promotions.isEnabled()
    assert dialog.live.text() == "Live now: Pho Tuesday; Spring deal"
    assert "US$0.45 to 0.70" in dialog.cost.text()
    # Nothing has been searched today, so this run pays for the day's research.
    assert "first run of the day also searches the web" in dialog.cost.text()
    dialog.format.setCurrentIndex(dialog.format.findData("link"))
    assert not dialog.shape.isEnabled()
    assert "US$0.25 to 0.45" in dialog.cost.text()
    dialog.goal.setCurrentIndex(dialog.goal.findData("catering"))
    dialog.store.setCurrentIndex(2)
    dialog.promotions.setChecked(True)
    dialog.pick.setChecked(True)
    request = dialog.request
    assert request.pick
    options = request.options
    assert (options.format, options.goal, options.store, options.promotions) == (
        "link",
        "catering",
        "Saigon Express Sorell",
        True,
    )
    dialog.start_button.click()
    ui.wait()
    assert shown == [["Pho weather", "Office lunch", "Party time"]]
    assert "1 new draft. " in ui.window.ai_bar.status.text()
    [name] = ui.statuses()
    assert name.endswith("-office-lunch.md")
    assert (
        "Aim: catering orders, for Saigon Express Sorell, sends people to "
        "https://saigonexpress.com.au/catering/party-platter"
    ) in ui.drafts.about.text()
    assert "utm_campaign" in ui.drafts.link.text()
    assert not ui.drafts.link_button.isHidden()
    assert "<promotions>" in studio.plan_text()
    assert not studio.gemini.called

    # Nothing chosen: nothing is made.
    ui.window.ai_bar.choose_ideas = lambda parent, planned: []
    dialog = ui.open_generate()
    dialog.format.setCurrentIndex(dialog.format.findData("link"))
    dialog.pick.setChecked(True)
    dialog.start_button.click()
    ui.wait()
    assert "No idea was chosen, so nothing was drawn." in ui.window.ai_bar.status.text()
    assert len(ui.statuses()) == 1
    assert ui.window.generate_action.isEnabled()


def test_reject_with_a_reason_and_the_suggested_time(studio: Studio, ui: Window) -> None:
    mock_page(studio.web)
    when = (datetime.now(ZONE) + timedelta(days=2)).replace(
        hour=10, minute=30, second=0, microsecond=0
    )
    studio.ideas = [{**IDEA, "suggested_time": f"{when:%Y-%m-%d %H:%M}"}]
    ui.start()
    ui.open_generate().start_button.click()
    ui.wait()
    [name] = ui.statuses()
    about = ui.drafts.about.text()
    assert "Best time to post: " in about
    assert "Other first lines: Beach lunch, sorted. / The sand is calling." in about
    assert ui.drafts.link_button.isHidden()
    assert not ui.drafts.schedule_button.isHidden()
    ui.drafts.schedule_button.click()
    ui.wait()
    path = studio.paths.drafts / name
    assert f"schedule: {when.isoformat()}" in path.read_text(encoding="utf-8")
    assert "10:30" in ui.drafts.details.text()
    assert ui.drafts.schedule_button.isHidden()

    ui.drafts.reason.setText("Too dark, and no picnics this week")
    QTest.keyClick(ui.drafts.reason, Qt.Key.Key_Return)
    ui.wait()
    assert ui.statuses() == {}
    assert ui.drafts.reason.text() == ""
    assert load_info(studio.paths, path).reject_reason == "Too dark, and no picnics this week"


def test_own_drafts_cannot_be_rejected(ui: Window, write_draft: WriteDraft) -> None:
    write_draft("type: text")
    ui.start()
    ui.select("post.md")
    assert not ui.drafts.file_button.isHidden()
    assert ui.drafts.reject_button.isHidden()
    assert ui.drafts.about.isHidden()


def test_generate_needs_the_keys(ui: Window) -> None:
    ui.start()
    ui.open_generate().start_button.click()
    ui.wait()
    assert "ANTHROPIC_API_KEY" in ui.window.ai_bar.status.text()
    assert not ui.window.ai_bar.close_button.isHidden()
    assert ui.window.generate_action.isEnabled()


def test_update_seeds_asks_once(studio: Studio, ui: Window, posters: Path) -> None:
    mock_page(studio.web)
    old_posts = studio.web.get(f"{API}/{PAGE_ID}/published_posts")
    old_posts.mock(return_value=httpx.Response(200, json={"data": []}))
    picture(1).save(posters / "one.png")
    ui.start()
    ui.answers = [False]
    ui.window.seeds_action.trigger()
    ui.wait()
    assert old_posts.called
    assert "Claude will describe 1 new image." in ui.questions[0]
    assert "US$" in ui.questions[0]
    assert "Nothing was sent to Claude." in ui.window.ai_bar.status.text()
    assert studio.claude.requests == []

    ui.answers = [True]
    ui.window.seeds_action.trigger()
    ui.wait()
    assert len(studio.claude.requests) == 1

    ui.window.seeds_action.trigger()
    ui.wait()
    assert "Everything is described already" in ui.window.ai_bar.status.text()
    assert len(ui.questions) == 2
    assert len(studio.claude.requests) == 1


def test_stop_and_no_closing_meanwhile(studio: Studio, ui: Window) -> None:
    mock_page(studio.web)
    reached, go_on = threading.Event(), threading.Event()

    def slow(request: dict) -> object:
        reached.set()
        assert go_on.wait(10)
        return studio.answer(request)

    studio.claude.answer = slow
    ui.start()
    ui.open_generate().start_button.click()
    assert reached.wait(10)
    ui.window.close()
    assert ui.window.isVisible()
    assert not ui.window.settings_action.isEnabled()
    ui.window.ai_bar.stop_button.click()
    go_on.set()
    ui.wait()
    assert "Stopped" in ui.window.ai_bar.status.text()
    assert studio.gemini.call_count == 0
    assert ui.window.settings_action.isEnabled()


@respx.mock
def test_drafts_in_the_shared_database(
    configured: Paths, ui: Window, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fakedb import FakeRest
    from fbposter.core.generate import GeneratedPost

    mock_page()
    rest = FakeRest(respx)
    when = (datetime.now(ZONE) + timedelta(days=2)).replace(second=0, microsecond=0)
    info = GeneratedPost(
        name="auto-2026-12-07-hello",
        created_at=datetime.now(UTC),
        topic="Hello",
        trend="t",
        caption="Hello",
        suggested_time=when,
        warnings=["Check the photo"],
    )
    rest.add(
        "fb_posts",
        name=info.name,
        post_type="text",
        caption="Hello",
        origin="fbposter",
        generated=info.model_dump(mode="json"),
    )
    rest.add("fb_posts", name="sent-by-the-admin", post_type="text", status="published")
    monkeypatch.setattr(ui.session, "connect_shared", rest.remote)
    ui.session.edit_text = lambda parent, title, text: f"{text} again"
    (configured.drafts / "mine.md").write_text("---\ntype: text\n---\nBy hand\n", "utf-8")
    ui.start()
    assert ui.statuses() == {
        info.name: "draft",
        "mine.md": "draft",
        "sent-by-the-admin": "published",
    }

    ui.select(info.name)
    assert "Check the photo" in ui.drafts.issues.text()
    assert ui.drafts.file_button.text() == "Edit text..."
    ui.drafts.file_button.click()
    ui.wait()
    assert rest.tables["fb_posts"][0]["caption"] == "Hello again"
    assert ui.drafts.message.toPlainText() == "Hello again"

    ui.drafts.publish_button.click()
    ui.wait()
    assert '"message": "Hello again"' in ui.drafts.output.toPlainText()

    ui.drafts.schedule_button.click()
    ui.wait()
    saved = datetime.fromisoformat(rest.tables["fb_posts"][0]["schedule_at"])
    assert saved == when
    assert ui.drafts.schedule_button.isHidden()

    ui.drafts.reason.setText("Not this week")
    QTest.keyClick(ui.drafts.reason, Qt.Key.Key_Return)
    ui.wait()
    row = rest.tables["fb_posts"][0]
    assert (row["status"], row["reject_reason"]) == ("rejected", "Not this week")
    assert info.name not in ui.statuses()
    assert not (configured.rejected / f"{info.name}.md").exists()
