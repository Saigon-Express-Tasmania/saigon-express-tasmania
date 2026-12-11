from __future__ import annotations

import json
from datetime import UTC, datetime

import anthropic
import httpx2
import pytest
from pydantic import BaseModel, SecretStr

from conftest import CLAUDE_KEY, FakeClaude
from fbposter.core.claude import Claude, Cost, image_part, price, spending, text_part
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
    # What one turn found is read from the cache by the next.
    assert first["cache_control"] == second["cache_control"] == {"type": "ephemeral"}
    assert [message["role"] for message in second["messages"]] == ["user", "assistant"]
    assert cost.usd == pytest.approx(2 * 0.006 + 4 * 0.01)


def test_web_search_keeps_only_the_final_notes(claude_api: FakeClaude) -> None:
    search = {
        "type": "server_tool_use",
        "id": "srvtoolu_1",
        "name": "web_search",
        "input": {"query": "Hobart events"},
    }
    found = {"type": "web_search_tool_result", "tool_use_id": "srvtoolu_1", "content": []}
    claude_api.answer = lambda request: {
        "content": [
            {"type": "text", "text": "Let me search for events."},
            search,
            found,
            {"type": "text", "text": "Markets on Saturday."},
            {"type": "text", "text": " Carols on Sunday."},
        ]
    }
    with Claude(SecretStr(CLAUDE_KEY)) as claude:
        notes, _ = claude.search("What is on?", system="S", max_searches=1, location={})
    assert notes == "Markets on Saturday. Carols on Sunday."


def test_cached_tokens_cost_less(claude_api: FakeClaude, tmp_path) -> None:
    usage = {
        "input_tokens": 1_000,
        "cache_creation_input_tokens": 10_000,
        "cache_read_input_tokens": 100_000,
        "output_tokens": 100,
        "server_tool_use": {"web_search_requests": 1, "web_fetch_requests": 2},
    }
    claude_api.answer = lambda request: {
        "content": [{"type": "text", "text": "Notes"}],
        "usage": usage,
    }
    log = tmp_path / "data" / "costs.jsonl"
    with Claude(SecretStr(CLAUDE_KEY), cost=Cost(log)) as claude:
        claude.search(
            "What is new?",
            system="S",
            max_searches=3,
            location={"city": "Hobart"},
            model="claude-sonnet-5-5",
        )
    assert claude_api.requests[0]["model"] == "claude-sonnet-5-5"
    # US$2 a million in, 2.50 to write to the cache, 0.10 to read from it and 10 out.
    expected = (1_000 * 2 + 10_000 * 2.5 + 100_000 * 0.1 + 100 * 10) / 1_000_000 + 0.01
    assert claude.cost.usd == pytest.approx(expected)
    [line] = log.read_text(encoding="utf-8").splitlines()
    record = json.loads(line)
    assert record | {"time": "", "usd": 0} == {
        "time": "",
        "usd": 0,
        "step": "web research",
        "model": "claude-sonnet-5-5",
        "input": 1_000,
        "cache_write": 10_000,
        "cache_read": 100_000,
        "output": 100,
        "searches": 1,
        "fetches": 2,
    }
    assert record["usd"] == pytest.approx(expected)
    assert price("claude-opus-5-5", 0, 0, cache_read=1_000_000) == pytest.approx(0.20)


def test_spending_adds_up_the_log(tmp_path) -> None:
    log = tmp_path / "costs.jsonl"
    now = datetime(2026, 12, 9, 12, tzinfo=UTC)
    lines = [
        {"time": "2026-12-09T10:00:00+00:00", "usd": 0.5, "step": "web research"},
        {"time": "2026-12-09T11:00:00+00:00", "usd": 0.25, "step": "planning"},
        {"time": "2026-12-08T11:00:00+00:00", "usd": 0.125, "step": "planning"},
        # Too old, a time without a zone, and a broken line.
        {"time": "2026-11-01T11:00:00+00:00", "usd": 9, "step": "planning"},
        {"time": "2026-12-09T11:00:00", "usd": 9, "step": "planning"},
    ]
    log.write_text(
        "".join(json.dumps(line) + "\n" for line in lines) + "{not json\n", encoding="utf-8"
    )
    spent = spending(log, days=7, now=now, zone=UTC)
    assert spent.calls == 3
    assert spent.usd == pytest.approx(0.875)
    assert spent.by_step == {"web research": 0.5, "planning": 0.375}
    assert spent.by_day == {"2026-12-08": 0.125, "2026-12-09": 0.75}
    assert spending(tmp_path / "missing.jsonl").calls == 0
