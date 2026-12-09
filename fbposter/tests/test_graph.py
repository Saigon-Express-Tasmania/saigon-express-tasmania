from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest
import respx
from pydantic import SecretStr

from conftest import API, PAGE_ID, TOKEN
from fbposter.core.errors import (
    EXIT_API,
    ConfigError,
    DraftError,
    GraphApiError,
    NetworkError,
    OutcomeUnknownError,
)
from fbposter.core.graph import GraphClient, redact
from fbposter.core.models import GraphCall

CALL = GraphCall(path=f"{PAGE_ID}/feed", data={"message": "Hi"})


def meta_error(code: int, message: str = "Meta text", status: int = 400, **extra: object):
    error = {"message": message, "type": "OAuthException", "code": code, **extra}
    return httpx.Response(status, json={"error": error})


@pytest.fixture
def client(token: SecretStr):
    with GraphClient(token, "v26.0") as client:
        yield client


@pytest.mark.parametrize(
    ("code", "extra", "expected"),
    [
        (190, {}, "invalid or has expired"),
        (190, {"error_subcode": 463}, "it has expired"),
        (190, {"error_subcode": 460}, "password was changed"),
        (10, {}, "missing a permission: pages_manage_posts"),
        (200, {}, "missing a permission: pages_manage_posts"),
        (368, {}, "temporarily blocked"),
        (100, {}, "rejected a value in the request: Meta text"),
        (4, {}, "Too many requests"),
        (506, {}, "duplicate"),
        (9999, {}, "Meta text"),
    ],
)
@respx.mock
def test_error_mapping(client: GraphClient, code: int, extra: dict, expected: str) -> None:
    respx.post(f"{API}/{PAGE_ID}/feed").mock(return_value=meta_error(code, **extra))
    with pytest.raises(GraphApiError, match=expected) as caught:
        client.execute(CALL)
    assert caught.value.code == code
    assert caught.value.exit_code == EXIT_API
    assert "raw" not in caught.value.details()
    assert caught.value.details(verbose=True)["raw"]["message"] == "Meta text"


@respx.mock
def test_permission_named_by_meta_wins(client: GraphClient) -> None:
    respx.get(f"{API}/{PAGE_ID}/published_posts").mock(
        return_value=meta_error(10, "Requires pages_read_user_content or other", 403)
    )
    with pytest.raises(GraphApiError, match="permission: pages_read_user_content"):
        client.posts(PAGE_ID)


@respx.mock
def test_reading_names_the_read_permission(client: GraphClient) -> None:
    respx.get(f"{API}/{PAGE_ID}/published_posts").mock(return_value=meta_error(200))
    with pytest.raises(GraphApiError, match="permission: pages_read_engagement"):
        client.posts(PAGE_ID)


@respx.mock
def test_code_100_can_be_a_missing_permission(client: GraphClient) -> None:
    message = (
        "(#100) Object does not exist, cannot be loaded due to missing permission or reviewable "
        "feature, or does not support this operation. This endpoint requires the "
        "'pages_read_engagement' permission or the 'Page Public Content Access' feature. Refer to "
        "https://developers.facebook.com/docs/apps/review/login-permissions#manage-pages"
    )
    respx.get(f"{API}/me").mock(return_value=meta_error(100, message))
    with pytest.raises(GraphApiError, match=r"permission: pages_read_engagement\.") as caught:
        client.check(PAGE_ID)
    assert "new user token" in caught.value.message
    assert "rejected a value" not in caught.value.message


@respx.mock
def test_token_is_in_the_header_and_not_the_url(client: GraphClient) -> None:
    route = respx.post(f"{API}/{PAGE_ID}/feed").mock(
        return_value=httpx.Response(200, json={"id": "1_2"})
    )
    assert client.execute(CALL) == {"id": "1_2"}
    request = route.calls.last.request
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"
    assert TOKEN not in str(request.url)
    assert TOKEN.encode() not in request.content


@respx.mock
def test_token_is_removed_from_meta_errors(client: GraphClient) -> None:
    respx.post(f"{API}/{PAGE_ID}/feed").mock(
        return_value=meta_error(100, f"Bad token {TOKEN}", nested={"url": f"?access_token={TOKEN}"})
    )
    with pytest.raises(GraphApiError) as caught:
        client.execute(CALL)
    assert TOKEN not in str(caught.value)
    assert TOKEN not in str(caught.value.details(verbose=True))


@pytest.mark.parametrize(
    "text",
    [
        "https://x/?access_token=abc123&limit=1",
        "input_token=abc123",
        '{"access_token": "abc123"}',
        "{'client_secret': 'abc123'}",
        "Authorization: Bearer abc123",
        "fb_exchange_token=abc123",
    ],
)
def test_redact_patterns(text: str) -> None:
    assert "abc123" not in redact(text)
    assert "[hidden]" in redact(text)


def test_redact_known_shapes_and_exact_secrets() -> None:
    assert redact(f"oops {TOKEN}!") == "oops [hidden]!"
    assert redact("123456789|abcdefABCDEF123456") == "[hidden]"
    assert redact({"a": ["my-odd-secret"]}, "my-odd-secret") == {"a": ["[hidden]"]}
    assert redact("An ordinary message, 10:30 | tonight") == "An ordinary message, 10:30 | tonight"


@pytest.mark.parametrize("error", [httpx.ConnectError, httpx.ConnectTimeout])
@respx.mock
def test_failure_to_connect_is_safe(client: GraphClient, error: type[Exception]) -> None:
    respx.post(f"{API}/{PAGE_ID}/feed").mock(side_effect=error(f"boom {TOKEN}"))
    with pytest.raises(NetworkError, match="Nothing was sent") as caught:
        client.execute(CALL)
    assert TOKEN not in str(caught.value)
    assert caught.value.__cause__ is None


@pytest.mark.parametrize(
    "answer",
    [
        {"side_effect": httpx.ReadTimeout("boom")},
        {"side_effect": httpx.RemoteProtocolError("boom")},
        {"return_value": httpx.Response(502, text="<html>Bad gateway</html>")},
        {"return_value": httpx.Response(200, text="not json")},
        {"return_value": httpx.Response(302, headers={"Location": "https://elsewhere.test"})},
        {"return_value": meta_error(2, "Service temporarily unavailable", 500)},
        {"return_value": meta_error(1, "An unknown error occurred", 400)},
    ],
)
@respx.mock
def test_unclear_write_is_reported_as_unknown_and_not_retried(
    client: GraphClient, answer: dict
) -> None:
    route = respx.post(f"{API}/{PAGE_ID}/feed").mock(**answer)
    with pytest.raises(OutcomeUnknownError):
        client.execute(CALL)
    assert route.call_count == 1


@respx.mock
def test_read_timeout_on_a_read_is_a_network_error(client: GraphClient) -> None:
    respx.get(f"{API}/me").mock(side_effect=httpx.ReadTimeout("boom"))
    with pytest.raises(NetworkError):
        client.me()


@respx.mock
def test_check_reads_page_and_token(client: GraphClient) -> None:
    respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    data = {"is_valid": True, "expires_at": 0, "scopes": ["pages_show_list", "pages_manage_posts"]}
    respx.get(f"{API}/debug_token").mock(return_value=httpx.Response(200, json={"data": data}))
    result = client.check(PAGE_ID)
    assert result.page.name == "Test Page"
    assert result.token.never_expires is True
    assert result.token.missing_scopes == ("pages_read_engagement",)
    assert TOKEN not in result.model_dump_json()


@respx.mock
def test_check_still_passes_when_debug_token_is_refused(client: GraphClient) -> None:
    respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": PAGE_ID, "name": "Test Page"})
    )
    respx.get(f"{API}/debug_token").mock(return_value=meta_error(100))
    result = client.check(PAGE_ID)
    assert result.token.available is False
    assert "unavailable" in result.token.summary()


@respx.mock
def test_check_rejects_a_token_for_something_else(client: GraphClient) -> None:
    respx.get(f"{API}/me").mock(
        return_value=httpx.Response(200, json={"id": "999", "name": "Some Person"})
    )
    with pytest.raises(ConfigError, match=r"belongs to 'Some Person' \(999\)"):
        client.check(PAGE_ID)


@respx.mock
def test_list_posts_drops_paging_links(client: GraphClient) -> None:
    body = {
        "data": [
            {"id": "1_2", "message": "Hi", "created_time": "2026-12-07T01:02:03+0000"},
            {"id": "1_3", "permalink_url": "https://www.facebook.com/x/posts/3"},
        ],
        "paging": {"next": f"{API}/x?access_token={TOKEN}"},
    }
    respx.get(f"{API}/{PAGE_ID}/published_posts").mock(return_value=httpx.Response(200, json=body))
    first, second = client.posts(PAGE_ID)
    assert first.created_time == datetime(2026, 12, 7, 1, 2, 3, tzinfo=UTC)
    assert first.permalink == "https://www.facebook.com/1_2"
    assert second.permalink == "https://www.facebook.com/x/posts/3"
    assert second.message == ""


@respx.mock
def test_list_scheduled_posts_reads_unix_time(client: GraphClient) -> None:
    body = {"data": [{"id": "1_2", "scheduled_publish_time": 1797231600}]}
    route = respx.get(f"{API}/{PAGE_ID}/scheduled_posts").mock(
        return_value=httpx.Response(200, json=body)
    )
    (post,) = client.posts(PAGE_ID, scheduled=True)
    assert post.scheduled_time == datetime.fromtimestamp(1797231600, UTC)
    assert "scheduled_publish_time" in route.calls.last.request.url.params["fields"]


@respx.mock
def test_delete(client: GraphClient) -> None:
    route = respx.delete(f"{API}/1_2").mock(
        return_value=httpx.Response(200, json={"success": True})
    )
    client.delete("1_2")
    assert route.called


@pytest.mark.parametrize("post_id", ["me", "../me", "1_2/comments", "1_2?x=1", ""])
def test_delete_refuses_anything_but_a_post_id(client: GraphClient, post_id: str) -> None:
    with pytest.raises(DraftError, match="Not a valid post ID"):
        client.delete(post_id)
