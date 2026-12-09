"""Calls to the Claude API: one answer at a time, in a fixed shape, with the cost added up.

Claude plans, writes and looks at images. It cannot make images: see imagegen.py for that.
"""

from __future__ import annotations

import base64
import re
import threading
from dataclasses import dataclass
from types import TracebackType
from typing import Any, TypeVar

import anthropic
from pydantic import BaseModel, SecretStr, ValidationError

from fbposter.core.config import DEFAULT_CLAUDE_MODEL
from fbposter.core.errors import AnswerError, ClaudeError, DeclinedError

Answer = TypeVar("Answer", bound=BaseModel)

# US dollars per million tokens: (input, output).
PRICES = {
    "claude-opus-5-5": (4.0, 20.0),
    "claude-opus-5": (5.0, 25.0),
    "claude-opus-4-8": (5.0, 25.0),
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-haiku-5-5": (0.1, 0.5),
}
WEB_SEARCH_USD = 0.01
# If one of these declines by mistake, the API asks another model within the same call.
FALLBACK_BETA = "server-side-fallback-2026-07-01"
FALLBACK_MODELS = ("claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5")
MAX_SEARCH_TURNS = 5


def price(model: str, input_tokens: int, output_tokens: int) -> float:
    """Cost in US dollars. An unknown model counts as our default one."""
    into, out = PRICES.get(model, PRICES[DEFAULT_CLAUDE_MODEL])
    return (input_tokens * into + output_tokens * out) / 1_000_000


class Cost:
    """What a run has spent so far, in US dollars. Several threads may add to it."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.usd = 0.0

    def add(self, usd: float) -> None:
        with self._lock:
            self.usd += usd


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
    ) -> Answer:
        """Ask one question and get the answer as `shape`."""
        schema = {"type": "json_schema", "schema": anthropic.transform_schema(shape)}
        message = self._create(
            model=model or self.model,
            system=system,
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
        self, question: str, *, system: str, max_searches: int, location: dict[str, str]
    ) -> tuple[str, list[Source]]:
        """Let Claude search the web. Returns its notes and the pages it found."""
        messages: list[dict[str, Any]] = [{"role": "user", "content": question}]
        tool = {
            "type": "web_search_20260209",
            "name": "web_search",
            "max_uses": max_searches,
            "user_location": {"type": "approximate", **location},
        }
        sources: dict[str, Source] = {}
        for _ in range(MAX_SEARCH_TURNS):
            message = self._create(
                model=self.model,
                system=system,
                max_tokens=16_000,
                output_config={"effort": "medium"},
                tools=[tool],
                messages=messages,
            )
            for source in _sources(message):
                sources.setdefault(source.url, source)
            if message.stop_reason != "pause_turn":
                _check_finished(message)
                return _text(message), list(sources.values())
            # A long search pauses: sending the answer back makes the server carry on.
            messages.append({"role": "assistant", "content": message.content})
        raise ClaudeError("Claude's web search did not finish. Try again later.")

    def _create(self, *, model: str, system: str | None, **request: Any) -> Any:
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
        self.cost.add(
            price(
                message.model if message.model in PRICES else model,
                usage.input_tokens
                + (usage.cache_creation_input_tokens or 0)
                + (usage.cache_read_input_tokens or 0),
                usage.output_tokens,
            )
        )
        if usage.server_tool_use is not None:
            self.cost.add(usage.server_tool_use.web_search_requests * WEB_SEARCH_USD)
        return message


def _new_http_client() -> Any:
    return anthropic.DefaultHttpxClient()


def _text(message: Any) -> str:
    return "".join(block.text for block in message.content if block.type == "text").strip()


def _sources(message: Any) -> list[Source]:
    found = []
    for block in message.content:
        # `content` is an error object, not a list, when a search failed.
        if block.type == "web_search_tool_result" and isinstance(block.content, list):
            found += [Source(url=item.url, title=item.title or "") for item in block.content]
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
