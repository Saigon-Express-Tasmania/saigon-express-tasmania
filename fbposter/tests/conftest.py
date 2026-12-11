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
    "goal": "engage",
    "product_ids": [],
    "link": "",
    "caption": "Picnic sorted. 🥖\n\nCrispy pork banh mi for the beach.\n\n#SaigonExpress #Hobart",
    "alt_openings": ["Beach lunch, sorted.", "The sand is calling."],
    "suggested_time": "2026-12-08 10:30",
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
        cost = Cost(self.paths.costs)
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


# The website

SUPABASE = "https://shopdb.supabase.co"
PUBLIC_KEY = "sb_publishable_test0123456789"
SERVICE_KEY = "sb_secret_test0123456789abcdef"
SITE = "https://saigonexpress.com.au"
CDN = "https://cdn.saigonexpress.com.au"
SALES_TABLES = ("orders", "archived_orders", "order_items")
FONT = Path(__file__).resolve().parents[1] / "brand" / "fonts" / "BeVietnamPro-Bold.ttf"


def _product(number: int, name: str, kind: str = "alacarte", **more: object) -> dict:
    return {
        "id": number,
        "name": name,
        "category": "Noodles",
        "description": "",
        "slug": None,
        "is_popular": False,
        "image_urls": None,
        "image_url": None,
        "product_type": kind,
        "is_available": True,
        "is_published": True,
        "price": 18.5,
        **more,
    }


def _order(number: int, kind: str, status: str, created: str, **more: object) -> dict:
    return {
        "id": number,
        "order_type": kind,
        "status": status,
        "created_at": created,
        "is_testing": False,
        "customer_name": "Jane Citizen",
        "customer_email": "jane@example.com",
        "delivery_address": "1 Secret St",
        **more,
    }


RECENT = "2026-12-01T01:00:00Z"
TABLES: dict[str, list[dict]] = {
    "products": [
        _product(
            11,
            "Pho Bo",
            description="<p>Beef &amp; rice noodle soup</p>",
            slug="pho-bo",
            is_popular=True,
            image_urls={"400": f"{CDN}/pho-400.jpg", "1200": f"{CDN}/pho-1200.jpg"},
            image_url=f"{CDN}/pho.jpg",
        ),
        _product(
            12,
            "Banh Mi Thit",
            category="Rolls",
            slug="banh-mi-thit",
            image_url=f"{CDN}/banh-mi.jpg",
        ),
        # No slug, and a photo that is not on https.
        _product(
            13, "Rice paper rolls", category="Rolls", image_url="http://old.example.com/r.jpg"
        ),
        _product(14, "Secret new dish", is_published=False, image_url=f"{CDN}/secret.jpg"),
        _product(15, "Sold out soup", is_available=False),
        _product(
            31,
            "Party platter",
            "catering",
            category="Platters",
            slug="party-platter",
            image_url=f"{CDN}/platter.jpg",
        ),
        _product(41, "Wholesale rolls x50", "wholesale"),
    ],
    "promotions": [
        {
            "id": 1,
            "title": "Pho Tuesday",
            "description": "Every Tuesday",
            "badge": "Deal",
            "discount_label": "$2 off pho",
            "cta_href": "/menu",
            "is_active": True,
            "sort_order": 1,
            "starts_at": "2026-12-01T00:00:00Z",
            "expires_at": "2026-12-31T00:00:00Z",
        },
        {
            "id": 2,
            "title": "Spring deal",
            "description": "",
            "badge": "",
            "discount_label": "",
            "cta_href": "",
            "is_active": True,
            "sort_order": 2,
            "starts_at": None,
            "expires_at": "2026-11-01T00:00:00Z",
        },
        {
            "id": 3,
            "title": "Switched off",
            "description": "",
            "badge": "",
            "discount_label": "",
            "cta_href": "",
            "is_active": False,
            "sort_order": 3,
            "starts_at": None,
            "expires_at": None,
        },
    ],
    "store_locations": [
        {
            "id": 1,
            "name": "SGE North Hobart",
            "suburb": "North Hobart",
            "is_active": True,
            "sort_order": 1,
            "delivery_url": "northhobart.orders.example.com",
            "phone": "0362",
        },
        {
            "id": 2,
            "name": "Saigon Express Sorell",
            "suburb": "Sorell",
            "is_active": True,
            "sort_order": 2,
            "delivery_url": "https://sorell.orders.example.com",
            "phone": "0362",
        },
        {
            "id": 3,
            "name": "Closed store",
            "suburb": "Nowhere",
            "is_active": False,
            "sort_order": 3,
            "delivery_url": "",
            "phone": "",
        },
    ],
    "settings": [{"key": "site_url", "value": SITE}, {"key": "other", "value": "x"}],
    "orders": [
        _order(101, "catering", "completed", RECENT),
        # Older than 30 days, newer than 90.
        _order(102, "delivery", "confirmed", "2026-10-01T01:00:00Z"),
        _order(103, "pickup", "pending", RECENT),
        _order(104, "catering", "completed", RECENT, is_testing=True),
        _order(105, "wholesale", "completed", RECENT),
        _order(106, "delivery", "cancelled", RECENT),
        _order(107, "delivery", "completed", "2026-08-01T01:00:00Z"),
    ],
    "archived_orders": [
        _order(201, "catering", "completed", RECENT, archived_reason="delivered"),
        _order(202, "catering", "confirmed", RECENT, archived_reason="cancelled_by_member"),
    ],
    "order_items": [
        {
            "id": 1,
            "order_id": 101,
            "product_id": 31,
            "quantity": 2,
            "customisation": "Ring Jane on 0400 000 000",
        },
        {"id": 2, "order_id": 101, "product_id": 11, "quantity": 1, "customisation": None},
        {"id": 3, "order_id": 102, "product_id": 11, "quantity": 3, "customisation": None},
        {"id": 4, "order_id": 103, "product_id": 12, "quantity": 4, "customisation": None},
        {"id": 5, "order_id": 104, "product_id": 11, "quantity": 50, "customisation": None},
        {"id": 6, "order_id": 106, "product_id": 11, "quantity": 50, "customisation": None},
        {"id": 7, "order_id": 201, "product_id": 31, "quantity": 1, "customisation": None},
        {"id": 8, "order_id": 202, "product_id": 31, "quantity": 50, "customisation": None},
        {"id": 9, "order_id": 101, "product_id": 999, "quantity": 1, "customisation": None},
    ],
}
PAGES = [
    "/",
    "/menu",
    "/menu/pho-bo",
    "/menu/banh-mi-thit",
    "/menu/13",
    "/catering",
    "/catering/party-platter",
    "/stores",
    "/stores/north-hobart",
    "/stores/sorell",
    "/get-the-app",
    "/promotions",
    "/member/login",
]
SITEMAP = (
    '<?xml version="1.0" encoding="UTF-8"?><urlset>'
    + "".join(f"<url><loc>{SITE}{page}</loc></url>" for page in PAGES)
    + f"<url><loc>{SITE}/vi/menu</loc></url><url><loc>https://elsewhere.example.com/x</loc></url>"
    + "</urlset>"
)


class Website:
    """The website's database, answering like PostgREST, its sitemap and its photo host."""

    def __init__(self, web: respx.MockRouter) -> None:
        self.tables = {name: [dict(row) for row in rows] for name, rows in TABLES.items()}
        # Table, query and key of every request.
        self.queries: list[tuple[str, dict[str, str], str]] = []
        self.database = web.route(method="GET", url__startswith=f"{SUPABASE}/rest/v1/").mock(
            side_effect=self.answer
        )
        self.sitemap = web.get(f"{SITE}/sitemap.xml").mock(
            return_value=httpx.Response(
                200, text=SITEMAP, headers={"content-type": "application/xml"}
            )
        )
        self.photos = web.route(method="GET", url__startswith=f"{CDN}/").mock(
            side_effect=self.photo
        )

    def answer(self, request: httpx.Request) -> httpx.Response:
        table = request.url.path.removeprefix("/rest/v1/")
        params = dict(request.url.params)
        key = request.headers.get("apikey", "")
        assert request.headers["authorization"] == f"Bearer {key}"
        self.queries.append((table, params, key))
        if key not in (PUBLIC_KEY, SERVICE_KEY) or (table in SALES_TABLES and key != SERVICE_KEY):
            return httpx.Response(401, json={"message": "Invalid API key"})
        assert "order" in params
        rows = [row for row in self.tables[table] if _matches(row, params)]
        start = int(params.get("offset", 0))
        rows = rows[start : start + int(params.get("limit", len(rows)))]
        columns = params["select"].split(",")
        return httpx.Response(200, json=[{name: row.get(name) for name in columns} for row in rows])

    def photo(self, request: httpx.Request) -> httpx.Response:
        buffer = io.BytesIO()
        picture(len(request.url.path), (1200, 900)).save(buffer, "JPEG")
        return httpx.Response(
            200, content=buffer.getvalue(), headers={"content-type": "image/jpeg"}
        )

    def asked(self, table: str) -> list[dict[str, str]]:
        return [params for name, params, _ in self.queries if name == table]


def _matches(row: dict, params: dict[str, str]) -> bool:
    """PostgREST's eq, in and gte filters."""
    for column, condition in params.items():
        if column in ("select", "order", "limit", "offset"):
            continue
        operator, _, wanted = condition.partition(".")
        value = row.get(column)
        text = str(value).lower() if isinstance(value, bool) else str(value)
        if operator == "eq" and text != wanted:
            return False
        if operator == "in" and text not in wanted.strip("()").split(","):
            return False
        if operator == "gte" and (value is None or text < wanted):
            return False
    return True


def connect_website(paths: Paths, *, service: bool = True) -> None:
    lines = f"SUPABASE_URL={SUPABASE}\nSUPABASE_PUBLISHABLE_KEY={PUBLIC_KEY}\n"
    if service:
        lines += f"SUPABASE_SERVICE_ROLE_KEY={SERVICE_KEY}\n"
    with paths.env_file.open("a", encoding="utf-8") as file:
        file.write(lines)


@pytest.fixture
def website(studio: Studio) -> Website:
    """The studio, with the website connected and our typeface in place."""
    connect_website(studio.paths)
    studio.paths.fonts.mkdir(parents=True, exist_ok=True)
    (studio.paths.fonts / FONT.name).write_bytes(FONT.read_bytes())
    return Website(studio.web)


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
