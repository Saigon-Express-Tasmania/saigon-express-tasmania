from __future__ import annotations

import anthropic
import httpx2
import pytest
from pydantic import BaseModel, SecretStr

from conftest import CLAUDE_KEY, FakeClaude
from fbposter.core.claude import Claude, Cost, image_part, price, text_part
from fbposter.core.errors import AnswerError, ClaudeError, DeclinedError


class Colour(BaseModel):
    name: str


@pytest.fixture
def claude(claude_api: FakeClaude):
    with Claude(SecretStr(CLAUDE_KEY)) as claude:
        yield claude


def api_error(status: int, message: str) -> httpx2.Response:
    error = {"type": "some_error", "message": message}
    return httpx2.Response(status, json={"type": "error", "error": error})


def test_answer_in_a_fixed_shape(claude: Claude, claude_api: FakeClaude) -> None:
    claude_api.answer = lambda request: {"name": "red"}
    answer = claude.ask(Colour, [image_part(b"jpeg"), text_part("Which?")], system="Be brief")
    assert answer == Colour(name="red")
    request = claude_api.requests[0]
    assert request["model"] == "claude-opus-5-5"
    assert request["system"] == "Be brief"
    assert request["output_config"]["effort"] == "medium"
    assert request["output_config"]["format"]["type"] == "json_schema"
    assert request["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in claude_api.headers[0]["anthropic-beta"]
    # 1,000 tokens in and 100 out.
    assert claude.cost.usd == pytest.approx(0.004 + 0.002)


def test_the_cheap_model_has_no_fallback(claude: Claude, claude_api: FakeClaude) -> None:
    claude_api.answer = lambda request: {"name": "red"}
    claude.ask(Colour, [text_part("Which?")], model="claude-haiku-5-5", effort="low")
    assert "fallbacks" not in claude_api.requests[0]
    assert claude.cost.usd == pytest.approx(0.0001 + 0.00005)
    assert price("claude-haiku-5-5", 1_000_000, 0) * 40 == price("claude-opus-5-5", 1_000_000, 0)


def test_declined_cut_off_and_unreadable_answers(claude: Claude, claude_api: FakeClaude) -> None:
    claude_api.answer = lambda request: {"content": [], "stop_reason": "refusal"}
    with pytest.raises(DeclinedError):
        claude.ask(Colour, [text_part("Which?")])
    text = [{"type": "text", "text": '{"name": "re'}]
    claude_api.answer = lambda request: {"content": text, "stop_reason": "max_tokens"}
    with pytest.raises(AnswerError, match="too long"):
        claude.ask(Colour, [text_part("Which?")])
    claude_api.answer = lambda request: "not json"
    with pytest.raises(AnswerError, match="could not be read") as caught:
        claude.ask(Colour, [text_part("Which?")])
    assert "not json" not in str(caught.value)


@pytest.mark.parametrize(
    ("status", "message", "expected"),
    [
        (401, "invalid x-api-key", "rejected the API key"),
        (400, "Your credit balance is too low", "credit has run out"),
        (400, f"Bad value {CLAUDE_KEY} here", r"Bad value \[hidden\] here"),
        (429, "slow down", "Too many requests"),
        (529, "Overloaded", "not available right now"),
    ],
)
def test_errors_are_plain_and_hide_the_key(
    claude: Claude, claude_api: FakeClaude, status: int, message: str, expected: str
) -> None:
    claude_api.answer = lambda request: api_error(status, message)
    with pytest.raises(ClaudeError, match=expected) as caught:
        claude.ask(Colour, [text_part("Which?")])
    assert CLAUDE_KEY not in str(caught.value)
    # The SDK's own error holds the request with the key in it.
    assert caught.value.__suppress_context__


def test_no_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("no route")

    monkeypatch.setattr("anthropic._base_client.time.sleep", lambda seconds: None)
    http = anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(fail))
    with Claude(SecretStr(CLAUDE_KEY), http_client=http) as claude, pytest.raises(ClaudeError) as e:
        claude.ask(Colour, [text_part("Which?")])
    assert "Check your internet connection" in e.value.message


def test_web_search_goes_on_after_a_pause(claude_api: FakeClaude) -> None:
    def result(url: str) -> dict:
        found = {
            "type": "web_search_result",
            "url": url,
            "title": f"Page {url}",
            "encrypted_content": "x",
            "page_age": None,
        }
        return {"type": "web_search_tool_result", "tool_use_id": "srvtoolu_1", "content": [found]}

    usage = {
        "input_tokens": 1000,
        "output_tokens": 100,
        "server_tool_use": {"web_search_requests": 2, "web_fetch_requests": 0},
    }
    turns = [
        {"content": [result("https://a.example")], "stop_reason": "pause_turn", "usage": usage},
        {
            "content": [result("https://b.example"), {"type": "text", "text": "Notes"}],
            "usage": usage,
        },
    ]
    claude_api.answer = lambda request: turns[len(claude_api.requests) - 1]
    cost = Cost()
    with Claude(SecretStr(CLAUDE_KEY), cost=cost) as claude:
        notes, sources = claude.search(
            "What is new?", system="S", max_searches=3, location={"city": "Hobart"}
        )
    assert notes == "Notes"
    assert [source.url for source in sources] == ["https://a.example", "https://b.example"]
    first, second = claude_api.requests
    assert first["tools"][0]["max_uses"] == 3
    assert [message["role"] for message in second["messages"]] == ["user", "assistant"]
    assert cost.usd == pytest.approx(2 * 0.006 + 4 * 0.01)
