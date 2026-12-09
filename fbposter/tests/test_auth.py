from __future__ import annotations

from typing import Any

import httpx
import pytest
import respx
from pydantic import SecretStr

from conftest import API, APP_SECRET, PAGE_ID, TOKEN
from fbposter.core.auth import MetaApp, PageAccount, check_page, list_pages, pick_page
from fbposter.core.config import Paths, load_settings, save_env
from fbposter.core.errors import ConfigError, GraphApiError, NetworkError
from fbposter.core.graph import REQUIRED_SCOPES

SHORT = SecretStr("short-lived-token")
APP = MetaApp("42", SecretStr(APP_SECRET))
PAGES = [PageAccount("1", "One", SecretStr("t1")), PageAccount("2", "Two", SecretStr("t2"))]


def mock_debug(*answers: dict[str, Any]) -> respx.Route:
    """What Meta says about each token that is looked up."""
    valid = {"is_valid": True, "expires_at": 1796700000, "scopes": list(REQUIRED_SCOPES)}
    responses = [httpx.Response(200, json={"data": {**valid, **answer}}) for answer in answers]
    return respx.get(f"{API}/debug_token").mock(side_effect=responses)


def mock_exchange(token: str = "long") -> respx.Route:
    body = {"access_token": token, "expires_in": 5183944}
    return respx.get(f"{API}/oauth/access_token").mock(return_value=httpx.Response(200, json=body))


def mock_accounts() -> respx.Route:
    page = {"id": PAGE_ID, "name": "Test Page", "access_token": TOKEN}
    return respx.get(f"{API}/me/accounts").mock(
        return_value=httpx.Response(200, json={"data": [page]})
    )


def refused(code: int, message: str = "No") -> httpx.Response:
    return httpx.Response(400, json={"error": {"code": code, "message": message}})


@respx.mock
def test_user_token_becomes_a_lasting_page_token() -> None:
    debug, exchange, accounts = mock_debug({"type": "USER"}), mock_exchange(), mock_accounts()
    pages = APP.pages(SHORT)
    assert APP.env_values(pages[0]) == {
        "FB_APP_ID": "42",
        "FB_APP_SECRET": APP_SECRET,
        "FB_PAGE_ID": PAGE_ID,
        "FB_PAGE_TOKEN": TOKEN,
    }
    asked = debug.calls.last.request
    assert asked.headers["Authorization"] == f"Bearer 42|{APP_SECRET}"
    assert asked.url.params["input_token"] == SHORT.get_secret_value()
    assert dict(exchange.calls.last.request.url.params) == {
        "grant_type": "fb_exchange_token",
        "client_id": "42",
        "client_secret": APP_SECRET,
        "fb_exchange_token": SHORT.get_secret_value(),
    }
    # The Pages must be asked for with the long-lived token, or their tokens would expire too.
    assert accounts.calls.last.request.headers["Authorization"] == "Bearer long"
    assert APP_SECRET not in repr(APP)


@respx.mock
def test_lasting_user_token_is_not_exchanged() -> None:
    """A system user's token, for example."""
    mock_debug({"expires_at": 0})
    accounts = mock_accounts()
    assert APP.pages(SHORT)[0].id == PAGE_ID
    sent = accounts.calls.last.request.headers["Authorization"]
    assert sent == f"Bearer {SHORT.get_secret_value()}"


@respx.mock
@pytest.mark.parametrize("sign", [{"type": "PAGE"}, {"profile_id": PAGE_ID}])
def test_page_token_is_extended(sign: dict[str, str]) -> None:
    mock_debug(sign, {**sign, "expires_at": 0})
    mock_exchange("lasting")
    me = respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    (page,) = APP.pages(SHORT)
    assert (page.id, page.token.get_secret_value()) == (PAGE_ID, "lasting")
    assert me.calls.last.request.headers["Authorization"] == "Bearer lasting"


@respx.mock
def test_lasting_page_token_is_kept() -> None:
    mock_debug({"type": "PAGE", "expires_at": 0})
    respx.get(f"{API}/me").mock(return_value=httpx.Response(200, json={"id": PAGE_ID}))
    assert APP.pages(SHORT)[0].token == SHORT


@respx.mock
@pytest.mark.parametrize("exchanged", [True, False])
def test_page_token_that_meta_does_not_extend(exchanged: bool) -> None:
    mock_debug({"type": "PAGE"}, {"type": "PAGE"})
    if exchanged:
        mock_exchange()
    else:
        respx.get(f"{API}/oauth/access_token").mock(return_value=refused(100))
    with pytest.raises(GraphApiError, match="Choose a user token"):
        APP.pages(SHORT)


@respx.mock
def test_missing_permission_is_named_first() -> None:
    mock_debug({"scopes": ["pages_show_list"]})
    with pytest.raises(GraphApiError, match="pages_read_engagement, pages_manage_posts"):
        APP.pages(SHORT)


@respx.mock
def test_expired_token() -> None:
    error = {"code": 190, "subcode": 463, "message": f"Expired: {SHORT.get_secret_value()}"}
    mock_debug({"is_valid": False, "error": error})
    with pytest.raises(GraphApiError, match="it has expired") as caught:
        APP.pages(SHORT)
    assert SHORT.get_secret_value() not in str(caught.value.details(verbose=True))


@respx.mock
@pytest.mark.parametrize(
    ("code", "expected"),
    [(190, "App ID and App Secret"), (101, "App ID and App Secret"), (100, "another app")],
)
def test_wrong_app(code: int, expected: str) -> None:
    respx.get(f"{API}/debug_token").mock(return_value=refused(code))
    with pytest.raises(GraphApiError, match=expected):
        APP.pages(SHORT)


@respx.mock
@pytest.mark.parametrize("has_business", [True, False])
def test_no_pages(has_business: bool) -> None:
    extra = ["business_management"] if has_business else []
    mock_debug({"expires_at": 0, "scopes": [*REQUIRED_SCOPES, *extra]})
    respx.get(f"{API}/me/accounts").mock(return_value=httpx.Response(200, json={"data": []}))
    with pytest.raises(GraphApiError, match=r"no Pages.*assign the Page") as caught:
        APP.pages(SHORT)
    assert ("business_management" in caught.value.message) is not has_business


@respx.mock
def test_exchange_error_hides_secrets() -> None:
    text = f"Bad {SHORT.get_secret_value()} and {APP_SECRET}"
    respx.get(f"{API}/oauth/access_token").mock(return_value=refused(1, text))
    with pytest.raises(GraphApiError) as caught:
        APP.exchange(SHORT)
    shown = str(caught.value) + str(caught.value.details(verbose=True))
    assert APP_SECRET not in shown
    assert SHORT.get_secret_value() not in shown


@respx.mock
def test_list_pages_follows_cursors(token: SecretStr) -> None:
    first = {
        "data": [{"id": "1", "name": "One", "access_token": "t1", "tasks": ["CREATE_CONTENT"]}],
        "paging": {"cursors": {"after": "abc"}, "next": f"{API}/me/accounts?access_token={TOKEN}"},
    }
    second = {"data": [{"id": "2", "name": "Two", "access_token": "t2", "tasks": ["ANALYZE"]}]}
    route = respx.get(f"{API}/me/accounts").mock(
        side_effect=[httpx.Response(200, json=first), httpx.Response(200, json=second)]
    )
    pages = list_pages(token, "v26.0")
    assert [(page.name, page.can_post) for page in pages] == [("One", True), ("Two", False)]
    assert route.calls.last.request.url.params["after"] == "abc"
    assert TOKEN not in str(route.calls.last.request.url)
    assert "t1" not in repr(pages)


def test_pick_page() -> None:
    assert pick_page(PAGES, "2").name == "Two"
    assert pick_page(PAGES[:1], "").name == "One"
    with pytest.raises(ConfigError, match=r"several Pages.*One \(1\), Two \(2\)"):
        pick_page(PAGES, "")
    with pytest.raises(ConfigError, match=r"not for Page 3.*One \(1\), Two \(2\)"):
        pick_page(PAGES, "3")


@respx.mock
def test_check_asks_as_the_app_if_the_page_token_may_not(configured: Paths) -> None:
    respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    debug = respx.get(f"{API}/debug_token").mock(return_value=refused(100))
    assert not check_page(load_settings(configured)).token.available
    assert debug.call_count == 1

    save_env(configured.env_file, {"FB_APP_ID": "42", "FB_APP_SECRET": APP_SECRET})
    answer = {"is_valid": True, "expires_at": 0, "scopes": list(REQUIRED_SCOPES)}
    debug.mock(side_effect=[refused(100), httpx.Response(200, json={"data": answer})])
    assert check_page(load_settings(configured)).token.summary() == "valid, does not expire"

    # The token works, whatever happens to the question about its expiry.
    debug.mock(side_effect=[refused(100), httpx.ConnectError("x")])
    assert not check_page(load_settings(configured)).token.available


@respx.mock
def test_check_still_fails_without_a_connection(configured: Paths) -> None:
    respx.get(f"{API}/me").mock(side_effect=httpx.ConnectError("x"))
    with pytest.raises(NetworkError):
        check_page(load_settings(configured))


def test_save_keeps_other_lines(paths: Paths) -> None:
    paths.env_file.write_text(
        "# note\nDRY_RUN=false\nFB_PAGE_TOKEN=old\nFB_PAGE_TOKEN=older\nOTHER=1\n", encoding="utf-8"
    )
    save_env(paths.env_file, {"FB_PAGE_ID": PAGE_ID, "FB_PAGE_TOKEN": TOKEN})
    assert paths.env_file.read_text(encoding="utf-8").splitlines() == [
        "# note",
        "DRY_RUN=false",
        f"FB_PAGE_TOKEN={TOKEN}",
        "OTHER=1",
        f"FB_PAGE_ID={PAGE_ID}",
    ]
    assert load_settings(paths).require_page()[0] == PAGE_ID
    assert not paths.env_file.with_name(".env.tmp").exists()


def test_save_starts_from_the_example(paths: Paths) -> None:
    example = paths.home / ".env.example"
    example.write_text("FB_PAGE_ID=\nFB_PAGE_TOKEN=\nDRY_RUN=true\n", encoding="utf-8")
    save_env(paths.env_file, {"FB_PAGE_TOKEN": TOKEN})
    assert "DRY_RUN=true" in paths.env_file.read_text(encoding="utf-8")
    assert TOKEN not in example.read_text(encoding="utf-8")


def test_save_refuses_a_token_that_would_break_the_file(paths: Paths) -> None:
    with pytest.raises(ConfigError):
        save_env(paths.env_file, {"FB_PAGE_TOKEN": "a\nDRY_RUN=false"})
    assert not paths.env_file.exists()
