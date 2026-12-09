from __future__ import annotations

import base64
import io
import json
import os
import random
import socket
import threading
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import anthropic
import httpx
import httpx2
import pytest
import respx
from PIL import Image
from pydantic import SecretStr

# Must be set before anything imports PySide6.
os.environ["QT_QPA_PLATFORM"] = "offscreen"

from fbposter.core import claude
from fbposter.core.claude import Claude, Cost
from fbposter.core.config import Paths, Settings, load_settings
from fbposter.core.generate import GenerateResult, generate_posts
from fbposter.core.history import History
from fbposter.core.imagegen import Gemini

CLAUDE_KEY = "sk-ant-test-key-0123456789"
GEMINI_KEY = "AIzaTestKey0123456789"
PAGE_ID = "1234567890"
APP_SECRET = "0123456789abcdef-app-secret"
TOKEN = "EAAtestTOKENtestTOKENtestTOKEN0123456789"
API = "https://graph.facebook.com/v26.0"
NOW = datetime(2026, 12, 7, 0, 0, tzinfo=UTC)
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


@pytest.fixture(autouse=True)
def no_real_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fail any test that gets past the HTTP mock."""

    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("a test tried to open a real network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)


@pytest.fixture(autouse=True)
def paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Paths:
    """A temporary project folder, so tests never see the real .env, drafts or history."""
    for name in Settings.model_fields:
        monkeypatch.delenv(name.upper(), raising=False)
    home = tmp_path / "home"
    (home / "drafts" / "images").mkdir(parents=True)
    (home / "drafts" / "images" / "a.png").write_bytes(PNG)
    (home / "drafts" / "images" / "b.jpg").write_bytes(JPEG)
    monkeypatch.setenv("FBPOSTER_HOME", str(home))
    return Paths(home)


class FakeClaude:
    """Answers instead of the Claude API. `answer` gets each request's JSON body."""

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.headers: list[dict] = []
        self.answer: Callable[[dict], object] = lambda request: {}
        self._lock = threading.Lock()

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        with self._lock:
            self.requests.append(body)
            self.headers.append(dict(request.headers))
            answer = self.answer(body)
        if isinstance(answer, httpx2.Response):
            return answer
        if not isinstance(answer, dict) or "content" not in answer:
            text = answer if isinstance(answer, str) else json.dumps(answer)
            answer = {"content": [{"type": "text", "text": text}]}
        message = {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": body["model"],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1000, "output_tokens": 100},
            **answer,
        }
        return httpx2.Response(200, json=message)


def asks_for(request: dict) -> set[str]:
    """The fields of the answer a request wants."""
    schema = request.get("output_config", {}).get("format", {}).get("schema", {})
    return set(schema.get("properties", {}))


@pytest.fixture
def claude_api(monkeypatch: pytest.MonkeyPatch) -> FakeClaude:
    fake = FakeClaude()
    monkeypatch.setattr(
        claude,
        "_new_http_client",
        lambda: anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(fake.handle)),
    )
    # The SDK waits between retries.
    monkeypatch.setattr("anthropic._base_client.time.sleep", lambda seconds: None)
    return fake


def picture(number: int, size: tuple[int, int] = (900, 900)) -> Image.Image:
    """A picture of coloured blocks, different for every number."""
    blocks = random.Random(number)
    small = Image.new("RGB", (8, 8))
    small.putdata([tuple(blocks.randrange(256) for _ in range(3)) for _ in range(64)])
    return small.resize(size, Image.Resampling.BICUBIC)


DESCRIPTION = {
    "kind": "food",
    "dishes": ["banh mi"],
    "shows": "A crispy pork roll on a board",
    "layout": "dish in the centre, headline on top",
    "colours": ["red", "gold"],
    "mood": "warm",
    "occasion": "",
    "headline": "Crunch time",
    "has_offer": False,
    "has_people": False,
    "good_style": True,
    "good_dish": True,
}


@pytest.fixture
def posters(paths: Paths) -> Path:
    """The folder with our own posters."""
    folder = paths.site / "refs" / "POSTER FB INSTA SAIGON"
    folder.mkdir(parents=True)
    return folder


@pytest.fixture
def ready(configured: Paths) -> Paths:
    """Everything is set up, including the two AI keys."""
    with configured.env_file.open("a", encoding="utf-8") as file:
        file.write(f"ANTHROPIC_API_KEY={CLAUDE_KEY}\nGEMINI_API_KEY={GEMINI_KEY}\n")
    return configured


LOGO = Path(__file__).resolve().parents[1] / "brand" / "logo.png"
MODEL = "https://generativelanguage.googleapis.com/v1/models/gemini-3-pro-image"
IDEA = {
    "topic": "Bánh mì picnic",
    "trend": "summer picnics",
    "trend_source": "google_suggest",
    "why": "School holidays start this week.",
    "caption": "Picnic sorted. 🥖\n\nCrispy pork banh mi for the beach.\n\n#SaigonExpress #Hobart",
    "image_words": ["Picnic sorted"],
    "image_brief": "A crispy pork banh mi on a picnic rug.",
    "logo_corner": "top left",
    "dish_pictures": [],
    "style_pictures": [],
}
FINE = {"words": "Picnic sorted", "problems": [], "remarks": []}


def drawn(image: Image.Image | None = None, **more: object) -> httpx.Response:
    """Gemini's answer: a sketch it marks as a thought, then the result."""
    buffer = io.BytesIO()
    (image or picture(50, (1024, 1024))).save(buffer, "PNG")

    def part(content: bytes, **extra: object) -> dict:
        data = base64.b64encode(content).decode()
        return {"inlineData": {"mimeType": "image/png", "data": data}, **extra}

    parts = [{"text": "Here it is"}, part(b"sketch", thought=True), part(buffer.getvalue())]
    candidate = {"content": {"parts": parts}, "finishReason": "STOP", **more}
    return httpx.Response(200, json={"candidates": [candidate]})


class Studio:
    """The generator with a fake Claude and a fake Gemini."""

    def __init__(self, paths: Paths, claude: FakeClaude, web: respx.MockRouter) -> None:
        self.paths = paths
        self.claude = claude
        self.web = web
        self.ideas: list[dict] = [IDEA]
        self.checks: list[dict] = []
        claude.answer = self.answer
        self.model = web.get(MODEL).mock(return_value=httpx.Response(200, json={}))
        self.gemini = web.post(f"{MODEL}:generateContent").mock(return_value=drawn())

    def answer(self, request: dict) -> object:
        wanted = asks_for(request)
        if "posts" in wanted:
            return {"posts": self.ideas}
        if "problems" in wanted:
            return self.checks.pop(0) if self.checks else FINE
        if "dishes" in wanted:
            return DESCRIPTION
        return "Notes from the web: https://example.com/event"

    def generate(self, **options: object) -> GenerateResult:
        settings = load_settings(self.paths)
        cost = Cost()
        with (
            Claude(settings.require_claude(), cost=cost) as claude,
            Gemini(settings.require_gemini(), settings.gemini_image_model, cost=cost) as gemini,
        ):
            return generate_posts(self.paths, settings, claude, gemini, now=NOW, **options)

    def asked(self, field: str) -> list[dict]:
        return [request for request in self.claude.requests if field in asks_for(request)]

    def plan_text(self) -> str:
        return self.asked("posts")[-1]["messages"][0]["content"][0]["text"]

    def drawing(self, number: int = -1) -> list[dict]:
        body = json.loads(self.gemini.calls[number].request.content)
        return body["contents"][0]["parts"]


@pytest.fixture
def studio(ready: Paths, claude_api: FakeClaude) -> Iterator[Studio]:
    ready.logo.parent.mkdir()
    ready.logo.write_bytes(LOGO.read_bytes())
    ready.facebook_brief.write_text("Two emoji at most.", encoding="utf-8")
    ready.brand_brief.parent.mkdir()
    ready.brand_brief.write_text("Eight stores in Tasmania.", encoding="utf-8")
    ready.trends.parent.mkdir(parents=True)
    item = {"term": "banh mi near me", "source": "google_suggest", "region": "AU", "growth": 40}
    file = {"generated_at": NOW.isoformat(), "sources": {}, "items": [item]}
    ready.trends.write_text(json.dumps(file), encoding="utf-8")
    with respx.mock(assert_all_called=False) as web:
        yield Studio(ready, claude_api, web)


@pytest.fixture
def history(paths: Paths) -> History:
    return History(paths.history)


@pytest.fixture
def token() -> SecretStr:
    return SecretStr(TOKEN)


@pytest.fixture
def configured(paths: Paths) -> Paths:
    paths.env_file.write_text(f"FB_PAGE_ID={PAGE_ID}\nFB_PAGE_TOKEN={TOKEN}\n", encoding="utf-8")
    return paths


WriteDraft = Callable[..., Path]


@pytest.fixture
def write_draft(paths: Paths) -> WriteDraft:
    def write(front_matter: str, body: str = "Hello", name: str = "post.md") -> Path:
        path = paths.drafts / name
        path.write_text(f"---\n{front_matter}\n---\n{body}\n", encoding="utf-8")
        return path

    return write
