from __future__ import annotations

import io
import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx

from conftest import API, APP_SECRET, PAGE_ID, TOKEN, WriteDraft
from fbposter import cli
from fbposter.core.config import Paths, read_env, save_env
from fbposter.core.graph import REQUIRED_SCOPES
from fbposter.core.history import History

FEED = f"{API}/{PAGE_ID}/feed"


class Terminal(io.StringIO):
    def isatty(self) -> bool:
        return True


@pytest.fixture
def answer(monkeypatch: pytest.MonkeyPatch):
    """Pretend a person is typing these lines."""

    def set_answers(*lines: str) -> None:
        monkeypatch.setattr("sys.stdin", Terminal("".join(f"{line}\n" for line in lines)))

    return set_answers


@pytest.fixture(autouse=True)
def no_terminal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.stdin", io.StringIO(""))


def mock_page() -> None:
    respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    respx.get(f"{API}/debug_token").mock(
        return_value=httpx.Response(400, json={"error": {"code": 100, "message": "no"}})
    )


def mock_feed() -> respx.Route:
    return respx.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))


# check


@respx.mock
def test_check(configured: Paths, capsys: pytest.CaptureFixture[str]) -> None:
    mock_page()
    assert cli.run(["check"]) == 0
    out = capsys.readouterr().out
    assert "Test Page" in out
    assert PAGE_ID in out
    assert TOKEN not in out


@respx.mock
def test_check_json(configured: Paths, capsys: pytest.CaptureFixture[str]) -> None:
    mock_page()
    assert cli.run(["check", "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["ok"] is True
    assert result["page"] == {"id": PAGE_ID, "name": "Test Page"}
    assert result["token"]["available"] is False
    assert result["dry_run"] is True


def test_check_without_settings(paths: Paths, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.run(["check"]) == 1
    assert "auth setup" in capsys.readouterr().err


@respx.mock
def test_verbose_shows_the_raw_error_without_the_token(
    configured: Paths, capsys: pytest.CaptureFixture[str]
) -> None:
    error = {"code": 190, "message": f"Bad {TOKEN}", "fbtrace_id": "trace-1"}
    respx.get(f"{API}/me").mock(return_value=httpx.Response(400, json={"error": error}))
    assert cli.run(["check"]) == 2
    plain = capsys.readouterr()
    assert "trace-1" not in plain.err
    assert cli.run(["check", "-v"]) == 2
    verbose = capsys.readouterr()
    assert "trace-1" in verbose.err
    assert cli.run(["check", "--json", "--verbose"]) == 2
    as_json = capsys.readouterr()
    assert json.loads(as_json.out)["error"]["raw"]["fbtrace_id"] == "trace-1"
    for output in (plain, verbose, as_json):
        assert TOKEN not in output.out + output.err


# preview and dry run


@respx.mock
def test_preview_needs_no_settings(
    write_draft: WriteDraft, capsys: pytest.CaptureFixture[str]
) -> None:
    write_draft("type: link\nlink: https://example.com", "Phở [bold]today[/bold] 🍜")
    assert cli.run(["preview", "post"]) == 0
    out = capsys.readouterr().out
    assert "POST /{page_id}/feed" in out
    assert "Phở [bold]today[/bold] 🍜" in out
    assert "https://example.com" in out
    assert not respx.calls


def test_preview_reports_problems(
    write_draft: WriteDraft, capsys: pytest.CaptureFixture[str]
) -> None:
    write_draft("type: photo\nimages: [images/none.png]")
    assert cli.run(["preview", "post"]) == 1
    assert "Image not found: images/none.png" in capsys.readouterr().err


@respx.mock
def test_publish_is_a_dry_run_by_default(
    configured: Paths, write_draft: WriteDraft, capsys: pytest.CaptureFixture[str]
) -> None:
    path = write_draft("type: text")
    assert cli.run(["publish", "post"]) == 0
    assert cli.run(["publish", "post", "--yes"]) == 0
    assert "Dry run. Nothing was sent." in capsys.readouterr().out
    assert not respx.calls
    assert path.exists()


@respx.mock
def test_dry_run_json(write_draft: WriteDraft, capsys: pytest.CaptureFixture[str]) -> None:
    write_draft("type: text", "Xin chào")
    assert cli.run(["publish", "post", "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["outcome"] == "dry_run"
    assert result["requests"][0]["data"] == {"message": "Xin chào"}
    assert not respx.calls


# live publish


@respx.mock
def test_live_publish_with_yes(
    configured: Paths, write_draft: WriteDraft, capsys: pytest.CaptureFixture[str]
) -> None:
    route = mock_feed()
    path = write_draft("type: text")
    assert cli.run(["publish", "post.md", "--live", "--yes", "--json"]) == 0
    output = capsys.readouterr()
    result = json.loads(output.out)
    assert result["outcome"] == "published"
    assert result["post_id"] == "1_2"
    assert result["permalink"] == "https://www.facebook.com/1_2"
    assert route.call_count == 1
    assert not path.exists()
    assert (configured.published / "post--1_2.md").exists()
    assert TOKEN not in output.out + output.err


@respx.mock
def test_live_publish_asks_first(
    configured: Paths, write_draft: WriteDraft, capsys: pytest.CaptureFixture[str], answer
) -> None:
    mock_page()
    route = mock_feed()
    schedule = (datetime.now(UTC) + timedelta(days=1)).isoformat(timespec="seconds")
    write_draft(f"type: text\nschedule: {schedule}")
    answer("n")
    assert cli.run(["publish", "post", "--live"]) == 1
    output = capsys.readouterr()
    assert "Page: Test Page" in output.out
    assert "Type: text" in output.out
    assert "Publish: " in output.out
    assert "Nothing was sent" in output.err
    assert not route.called
    answer("y")
    assert cli.run(["publish", "post", "--live"]) == 0
    assert "Scheduled." in capsys.readouterr().out
    assert route.call_count == 1


@respx.mock
def test_dry_run_false_still_asks(configured: Paths, write_draft: WriteDraft, capsys) -> None:
    with configured.env_file.open("a", encoding="utf-8") as file:
        file.write("DRY_RUN=false\n")
    write_draft("type: text")
    assert cli.run(["publish", "post"]) == 1
    assert "no terminal" in capsys.readouterr().err
    assert cli.run(["publish", "post", "--json"]) == 1
    result = json.loads(capsys.readouterr().out)
    assert result["error"]["kind"] == "confirmation_required"
    assert not respx.calls


@respx.mock
def test_api_error_exit_code(configured: Paths, write_draft: WriteDraft, capsys) -> None:
    respx.post(FEED).mock(
        return_value=httpx.Response(403, json={"error": {"code": 200, "message": "no"}})
    )
    path = write_draft("type: text")
    assert cli.run(["publish", "post", "--live", "--yes", "--json"]) == 2
    result = json.loads(capsys.readouterr().out)
    assert result["ok"] is False
    assert result["error"]["code"] == 200
    assert "pages_manage_posts" in result["error"]["message"]
    assert path.exists()


@respx.mock
def test_unknown_result_then_duplicate_guard(
    configured: Paths, write_draft: WriteDraft, capsys
) -> None:
    route = respx.post(FEED).mock(
        side_effect=[httpx.ReadTimeout("x"), httpx.Response(200, json={"id": "1_2"})]
    )
    write_draft("type: text")
    command = ["publish", "post", "--live", "--yes", "--json"]
    assert cli.run(command) == 2
    assert json.loads(capsys.readouterr().out)["error"]["kind"] == "outcome_unknown"
    assert cli.run(command) == 1
    error = json.loads(capsys.readouterr().out)["error"]
    assert error["kind"] == "duplicate"
    assert "--allow-duplicate" in error["message"]
    assert route.call_count == 1
    assert cli.run([*command, "--allow-duplicate"]) == 0


# list and delete


@respx.mock
def test_list(configured: Paths, capsys: pytest.CaptureFixture[str]) -> None:
    post = {"id": "1_2", "message": "Hi [red]there", "created_time": "2026-12-07T01:02:03+0000"}
    respx.get(f"{API}/{PAGE_ID}/published_posts").mock(
        return_value=httpx.Response(200, json={"data": [post]})
    )
    respx.get(f"{API}/{PAGE_ID}/scheduled_posts").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    assert cli.run(["list"]) == 0
    out = capsys.readouterr().out
    assert "1_2" in out
    assert "Hi [red]there" in out
    assert cli.run(["list", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["posts"][0]["id"] == "1_2"
    assert cli.run(["list", "--scheduled"]) == 0
    assert "No scheduled posts" in capsys.readouterr().out


@respx.mock
def test_delete_always_asks(configured: Paths, capsys: pytest.CaptureFixture[str], answer) -> None:
    route = respx.delete(f"{API}/1_2").mock(
        return_value=httpx.Response(200, json={"success": True})
    )
    assert cli.run(["delete", "1_2"]) == 1
    assert "no terminal" in capsys.readouterr().err
    answer("n")
    assert cli.run(["delete", "1_2"]) == 1
    assert not route.called
    answer("y")
    assert cli.run(["delete", "1_2"]) == 0
    assert route.call_count == 1
    assert [event.event for event in History(configured.history).events()] == ["deleted"]


def test_delete_has_no_yes_option(configured: Paths) -> None:
    assert cli.run(["delete", "1_2", "--yes"]) == 1


# auth setup


def mock_setup(monkeypatch: pytest.MonkeyPatch, scopes: list[str], *secrets: str) -> None:
    typed = iter(secrets or [APP_SECRET, "short-user-token"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt: next(typed))
    respx.get(f"{API}/oauth/access_token").mock(
        return_value=httpx.Response(200, json={"access_token": "long-user-token"})
    )
    pages = [
        {"id": "111", "name": "Other Page", "access_token": "other-token"},
        {"id": PAGE_ID, "name": "Test Page", "access_token": TOKEN, "tasks": ["CREATE_CONTENT"]},
    ]
    respx.get(f"{API}/me/accounts").mock(return_value=httpx.Response(200, json={"data": pages}))
    data = {"is_valid": True, "expires_at": 0, "scopes": scopes}
    respx.get(f"{API}/debug_token").mock(return_value=httpx.Response(200, json={"data": data}))


@respx.mock
def test_auth_setup(
    paths: Paths, capsys: pytest.CaptureFixture[str], answer, monkeypatch: pytest.MonkeyPatch
) -> None:
    mock_setup(monkeypatch, list(REQUIRED_SCOPES))
    answer("42", "7", "2")
    assert cli.run(["auth", "setup"]) == 0
    assert read_env(paths.env_file) == {
        "FB_APP_ID": "42",
        "FB_APP_SECRET": APP_SECRET,
        "FB_PAGE_ID": PAGE_ID,
        "FB_PAGE_TOKEN": TOKEN,
    }
    output = capsys.readouterr()
    shown = output.out + output.err
    assert "Pick a number from 1 to 2" in shown
    assert "does not expire" in shown
    for secret in (APP_SECRET, "short-user-token", "long-user-token", "other-token", TOKEN):
        assert secret not in shown


@respx.mock
def test_auth_setup_remembers_the_app(
    paths: Paths, capsys: pytest.CaptureFixture[str], answer, monkeypatch: pytest.MonkeyPatch
) -> None:
    save_env(paths.env_file, {"FB_APP_ID": "42", "FB_APP_SECRET": APP_SECRET})
    mock_setup(monkeypatch, list(REQUIRED_SCOPES), "", "short-user-token")
    answer("", "2")
    assert cli.run(["auth", "setup"]) == 0
    assert read_env(paths.env_file)["FB_APP_SECRET"] == APP_SECRET
    assert read_env(paths.env_file)["FB_PAGE_TOKEN"] == TOKEN
    # Another app has another secret, so then it has to be typed in.
    mock_setup(monkeypatch, list(REQUIRED_SCOPES), "")
    answer("y", "43")
    assert cli.run(["auth", "setup"]) == 1
    assert "Nothing was entered" in capsys.readouterr().err


@respx.mock
def test_auth_setup_does_not_save_a_token_that_cannot_work(
    configured: Paths, capsys: pytest.CaptureFixture[str], answer, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = configured.env_file.read_bytes()
    mock_setup(monkeypatch, ["pages_show_list"])
    answer("y", "42")
    assert cli.run(["auth", "setup"]) == 2
    error = capsys.readouterr().err
    assert "missing a permission: pages_read_engagement, pages_manage_posts." in error
    assert "Nothing was saved" in error
    assert configured.env_file.read_bytes() == before


@respx.mock
def test_auth_setup_asks_before_replacing(configured: Paths, answer) -> None:
    before = configured.env_file.read_bytes()
    answer("n")
    assert cli.run(["auth", "setup"]) == 1
    assert configured.env_file.read_bytes() == before
    assert not respx.calls


# arguments


def test_usage_errors_exit_with_1(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.run(["publish"]) == 1
    assert cli.run(["nonsense"]) == 1
    capsys.readouterr()
    assert cli.run(["list", "--json", "--limit", "0"]) == 1
    assert json.loads(capsys.readouterr().out)["error"]["kind"] == "usage"


def test_help_exits_with_0() -> None:
    assert cli.run(["--help"]) == 0


@pytest.mark.parametrize("command", ["check", "preview", "publish", "list", "delete"])
def test_no_command_takes_a_secret(command: str, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.run([command, "--help"]) == 0
    out = capsys.readouterr().out.lower()
    assert "--token" not in out
    assert "--secret" not in out
