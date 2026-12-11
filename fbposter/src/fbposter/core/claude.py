"""Calls to the Claude API: one answer at a time, in a fixed shape, with the cost added up.

Claude plans, writes and looks at images. It cannot make images: see imagegen.py for that.
"""

from __future__ import annotations

import base64
import json
import re
import threading
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo
from pathlib import Path
from types import TracebackType
from typing import Any, TypeVar

import anthropic
from pydantic import BaseModel, SecretStr, ValidationError

from fbposter.core.config import DEFAULT_CLAUDE_MODEL
from fbposter.core.errors import AnswerError, ClaudeError, DeclinedError

Answer = TypeVar("Answer", bound=BaseModel)

# US dollars per million tokens: (input, output, read from the cache).
PRICES = {
    "claude-opus-5-5": (4.0, 20.0, 0.20),
    "claude-opus-5": (5.0, 25.0, 0.50),
    "claude-opus-4-8": (5.0, 25.0, 0.50),
    "claude-sonnet-5-5": (2.0, 10.0, 0.10),
    "claude-haiku-5-5": (0.1, 0.5, 0.01),
}
# Writing to the cache, which is kept 5 minutes, costs a quarter more than plain input.
CACHE_WRITE = 1.25
WEB_SEARCH_USD = 0.01
# If one of these declines by mistake, the API asks another model within the same call.
FALLBACK_BETA = "server-side-fallback-2026-07-01"
FALLBACK_MODELS = ("claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5")
MAX_SEARCH_TURNS = 8
# A fetched page counts as input; this keeps a long one from costing much.
MAX_FETCH_TOKENS = 8_000


def price(
    model: str,
    input_tokens: int,
    output_tokens: int,
    *,
    cache_write: int = 0,
    cache_read: int = 0,
) -> float:
    """Cost in US dollars. An unknown model counts as our default one."""
    into, out, read = PRICES.get(model, PRICES[DEFAULT_CLAUDE_MODEL])
    tokens = input_tokens * into + cache_write * into * CACHE_WRITE + cache_read * read
    return (tokens + output_tokens * out) / 1_000_000


class Cost:
    """What a run has spent so far, in US dollars. Several threads may add to it.

    With a `log`, each call is also written there as one line, to show where the money goes."""

    def __init__(self, log: Path | None = None) -> None:
        self._lock = threading.Lock()
        self._log = log
        self.usd = 0.0

    def add(self, usd: float, **details: Any) -> None:
        with self._lock:
            self.usd += usd
            if self._log is None:
                return
            now = datetime.now(UTC).isoformat(timespec="seconds")
            line = json.dumps({"time": now, "usd": round(usd, 6), **details})
            try:
                self._log.parent.mkdir(parents=True, exist_ok=True)
                with self._log.open("a", encoding="utf-8", newline="\n") as file:
                    file.write(line + "\n")
            except OSError:
                # The log only explains the cost; the post matters more.
                pass


@dataclass(frozen=True)
class Spending:
    """What the logged calls of the last days cost, most first."""

    days: int
    usd: float
    calls: int
    by_step: dict[str, float]
    by_day: dict[str, float]


def spending(
    log: Path, *, days: int = 7, now: datetime | None = None, zone: tzinfo | None = None
) -> Spending:
    """Add up the calls `Cost` logged in the last `days` days, by step and by local day."""
    since = (now or datetime.now(UTC)) - timedelta(days=days)
    try:
        lines = log.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        lines = []
    total, calls = 0.0, 0
    by_step: dict[str, float] = {}
    by_day: dict[str, float] = {}
    for line in lines:
        try:
            record = json.loads(line)
            when = datetime.fromisoformat(record["time"])
            usd = float(record["usd"])
            step = str(record.get("step") or "other")
        except (ValueError, KeyError, TypeError):
            continue
        if when.tzinfo is None or when < since:
            continue
        day = f"{when.astimezone(zone):%Y-%m-%d}"
        total += usd
        calls += 1
        by_step[step] = by_step.get(step, 0.0) + usd
        by_day[day] = by_day.get(day, 0.0) + usd
    return Spending(
        days=days,
        usd=total,
        calls=calls,
        by_step=dict(sorted(by_step.items(), key=lambda item: -item[1])),
        by_day=dict(sorted(by_day.items())),
    )


@dataclass(frozen=True)
class Source:
    url: str
    title: str


def text_part(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text}


def image_part(jpeg: bytes) -> dict[str, Any]:
    data = base64.b64encode(jpeg).decode()
    return {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/jpeg", "data": data},
    }


class Claude:
    """One connection to the Claude API. Use it as a context manager. Threads may share it."""

    def __init__(
        self,
        key: SecretStr,
        *,
        model: str = DEFAULT_CLAUDE_MODEL,
        cost: Cost | None = None,
        http_client: Any = None,
    ) -> None:
        self.model = model
        self.cost = cost or Cost()
        self._client = anthropic.Anthropic(
            api_key=key.get_secret_value(),
            max_retries=3,
            timeout=600.0,
            http_client=http_client or _new_http_client(),
        )

    def __enter__(self) -> Claude:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self._client.close()

    def ask(
        self,
        shape: type[Answer],
        content: list[dict[str, Any]],
        *,
        system: str | None = None,
        model: str | None = None,
        effort: str = "medium",
        max_tokens: int = 16_000,
        step: str | None = None,
    ) -> Answer:
        """Ask one question and get the answer as `shape`. `step` names it in the cost log."""
        schema = {"type": "json_schema", "schema": anthropic.transform_schema(shape)}
        message = self._create(
            model=model or self.model,
            system=system,
            step=step or shape.__name__,
            max_tokens=max_tokens,
            output_config={"effort": effort, "format": schema},
            messages=[{"role": "user", "content": content}],
        )
        _check_finished(message)
        try:
            return shape.model_validate_json(_text(message))
        except ValidationError:
            # `from None`: pydantic would quote the whole answer.
            raise AnswerError("Claude's answer could not be read. Try again.") from None

    def search(
        self,
        question: str,
        *,
        system: str,
        max_searches: int,
        location: dict[str, str],
        fetch_domains: list[str] | None = None,
        max_fetches: int = 0,
        model: str | None = None,
    ) -> tuple[str, list[Source]]:
        """Let Claude search the web, and read pages of `fetch_domains` that the question names.

        Returns its notes and the pages it found."""
        messages: list[dict[str, Any]] = [{"role": "user", "content": question}]
        tools: list[dict[str, Any]] = [
            {
                "type": "web_search_20260209",
                "name": "web_search",
                "max_uses": max_searches,
                "user_location": {"type": "approximate", **location},
            }
        ]
        if fetch_domains and max_fetches:
            tools.append(
                {
                    "type": "web_fetch_20260209",
                    "name": "web_fetch",
                    "max_uses": max_fetches,
                    "allowed_domains": fetch_domains,
                    "max_content_tokens": MAX_FETCH_TOKENS,
                }
            )
        sources: dict[str, Source] = {}
        for _ in range(MAX_SEARCH_TURNS):
            message = self._create(
                model=model or self.model,
                system=system,
                step="web research",
                max_tokens=16_000,
                output_config={"effort": "medium"},
                tools=tools,
                messages=messages,
                # Each search, and each turn after a pause, sends everything found so far
                # again. From the cache that costs a twentieth.
                cache_control={"type": "ephemeral"},
            )
            for source in _sources(message):
                sources.setdefault(source.url, source)
            if message.stop_reason != "pause_turn":
                _check_finished(message)
                return _final_text(message), list(sources.values())
            # A long search pauses: sending the answer back makes the server carry on.
            messages.append({"role": "assistant", "content": message.content})
        raise ClaudeError("Claude's web search did not finish. Try again later.")

    def _create(self, *, model: str, system: str | None, step: str, **request: Any) -> Any:
        if system is not None:
            request["system"] = system
        if model in FALLBACK_MODELS:
            request |= {"betas": [FALLBACK_BETA], "fallbacks": "default"}
        try:
            message = self._client.beta.messages.create(model=model, **request)
        # `from None`: the SDK's errors hold the whole request, and with it the API key.
        except anthropic.APIError as error:
            raise _explain(error) from None
        usage = message.usage
        used = message.model if message.model in PRICES else model
        written = usage.cache_creation_input_tokens or 0
        read = usage.cache_read_input_tokens or 0
        tools = usage.server_tool_use
        searches = (tools.web_search_requests or 0) if tools else 0
        fetches = (tools.web_fetch_requests or 0) if tools else 0
        usd = price(
            used, usage.input_tokens, usage.output_tokens, cache_write=written, cache_read=read
        )
        self.cost.add(
            usd + searches * WEB_SEARCH_USD,
            step=step,
            model=used,
            input=usage.input_tokens,
            cache_write=written,
            cache_read=read,
            output=usage.output_tokens,
            searches=searches,
            fetches=fetches,
        )
        return message


def _new_http_client() -> Any:
    return anthropic.DefaultHttpxClient()


def _text(message: Any) -> str:
    return "".join(block.text for block in message.content if block.type == "text").strip()


def _final_text(message: Any) -> str:
    """The answer after the last search or fetch, without what Claude said while searching."""
    blocks = list(message.content)
    last_tool = max(
        (
            number
            for number, block in enumerate(blocks)
            if block.type not in ("text", "thinking", "redacted_thinking")
        ),
        default=-1,
    )
    text = "".join(block.text for block in blocks[last_tool + 1 :] if block.type == "text")
    return text.strip() or _text(message)


def _sources(message: Any) -> list[Source]:
    found = []
    for block in message.content:
        # `content` is an error object, not a list, when a search failed.
        if block.type == "web_search_tool_result" and isinstance(block.content, list):
            found += [Source(url=item.url, title=item.title or "") for item in block.content]
        elif block.type == "web_fetch_tool_result" and block.content.type == "web_fetch_result":
            title = getattr(block.content.content, "title", None) or ""
            found.append(Source(url=block.content.url, title=title))
    return found


def _check_finished(message: Any) -> None:
    if message.stop_reason == "refusal":
        raise DeclinedError("Claude declined this request.")
    if message.stop_reason == "max_tokens":
        raise AnswerError("Claude's answer was cut off because it was too long. Try again.")


def _explain(error: anthropic.APIError) -> ClaudeError:
    """A plain sentence for an SDK error."""
    if isinstance(error, anthropic.APITimeoutError):
        return ClaudeError("Claude did not answer in time. Try again.")
    if isinstance(error, anthropic.APIConnectionError):
        return ClaudeError("Could not connect to Claude. Check your internet connection.")
    if isinstance(error, anthropic.AuthenticationError):
        return ClaudeError(
            "Claude rejected the API key. Check ANTHROPIC_API_KEY under File > Settings."
        )
    if isinstance(error, anthropic.RateLimitError):
        return ClaudeError("Too many requests to Claude right now. Wait a minute, then try again.")
    detail = ""
    if isinstance(error.body, dict) and isinstance(error.body.get("error"), dict):
        detail = str(error.body["error"].get("message") or "")
    if "credit balance" in detail:
        return ClaudeError(
            "Your Claude API credit has run out. Add credit in the Claude Console, then try again."
        )
    if isinstance(error, anthropic.InternalServerError):
        return ClaudeError("Claude is not available right now. Try again in a few minutes.")
    return ClaudeError(
        "Claude refused the request"
        + (f": {re.sub(r'sk-ant-[^ ]+', '[hidden]', detail)}" if detail else ".")
    )
