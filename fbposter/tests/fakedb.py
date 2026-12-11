"""The shared database and R2, faked: enough of PostgREST for fbposter's requests."""

from __future__ import annotations

import fnmatch
import itertools
import json
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import respx
from pydantic import SecretStr

from fbposter.core.db import Database, Remote

DB_URL = "https://db.test"
DB_PUBLIC_KEY = "sb_publishable_db_test_0123456789"
DB_KEY = "sb_secret_db_test_0123456789abcdef"
CDN_URL = "https://cdn.test"
BASE = datetime(2026, 12, 7, 0, 0, tzinfo=UTC)

UNIQUE = {
    "fb_posts": [("id",), ("name",)],
    "fb_seed_pictures": [("id",), ("sha256",)],
    "fb_config": [("key",)],
    "fb_archive_posts": [("id",)],
    "fb_web_research": [("day",)],
    "fb_trend_snapshots": [("id",), ("generated_at", "origin")],
    "fb_publish_events": [("id",)],
}
TIMES = {"updated_at", "created_at", "at", "generated_at", "schedule_at", "published_at"}


class FakeStorage:
    """R2: keeps what is uploaded."""

    def __init__(self) -> None:
        self.files: dict[str, tuple[bytes, str]] = {}

    def url(self, key: str) -> str:
        return f"{CDN_URL}/{key}"

    def upload(self, key: str, content: bytes, content_type: str = "image/jpeg") -> str:
        self.files[key] = (content, content_type)
        return self.url(key)


class FakeRest:
    """The fb_* tables behind PostgREST. Every request is kept in `requests`."""

    def __init__(self, web: respx.MockRouter, tables: tuple[str, ...] = tuple(UNIQUE)) -> None:
        self.tables: dict[str, list[dict[str, Any]]] = {name: [] for name in tables}
        self.requests: list[tuple[str, str, dict[str, str], Any]] = []
        # The Prefer header of every write: (method, table, header).
        self.prefers: list[tuple[str, str, str]] = []
        self.rpcs: dict[str, Callable[[dict], Any]] = {}
        # (method, table) -> answers to give instead, one per request.
        self.failures: dict[tuple[str, str], list[httpx.Response | Exception]] = {}
        self._ids = itertools.count(1)
        self._ticks = itertools.count(1)
        web.route(url__startswith=f"{DB_URL}/rest/v1/").mock(side_effect=self.handle)

    # Helpers for tests

    def remote(self, storage: FakeStorage | None = None) -> Remote:
        return Remote(
            db=Database(DB_URL, SecretStr(DB_KEY)),
            storage=storage or FakeStorage(),
            public_url=CDN_URL,
        )

    def add(self, table: str, **row: Any) -> dict[str, Any]:
        full = {**self._defaults(table), **row}
        self.tables[table].append(full)
        return full

    def fail(self, method: str, table: str, answer: httpx.Response | Exception) -> None:
        self.failures.setdefault((method, table), []).append(answer)

    def sent(self, method: str, table: str) -> list[tuple[dict[str, str], Any]]:
        return [(params, body) for m, t, params, body in self.requests if (m, t) == (method, table)]

    def now(self) -> str:
        return (BASE + timedelta(microseconds=next(self._ticks) * 1000)).isoformat()

    # PostgREST

    def handle(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["apikey"] == DB_KEY
        assert request.headers["authorization"] == f"Bearer {DB_KEY}"
        path = request.url.path.removeprefix("/rest/v1/")
        params = dict(request.url.params)
        body = json.loads(request.content) if request.content else None
        method = request.method
        if path.startswith("rpc/"):
            name = path.removeprefix("rpc/")
            self.requests.append((method, path, params, body))
            if name not in self.rpcs:
                return httpx.Response(404, json={"code": "PGRST202", "message": "no function"})
            return httpx.Response(200, json=self.rpcs[name](body or {}))
        table = path
        self.requests.append((method, table, params, body))
        waiting = self.failures.get((method, table))
        if waiting:
            answer = waiting.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        if table not in self.tables:
            return httpx.Response(
                404, json={"code": "PGRST205", "message": f"Could not find the table {table}"}
            )
        prefer = request.headers.get("prefer", "")
        if method in ("POST", "PATCH", "DELETE"):
            self.prefers.append((method, table, prefer))
        if method == "GET":
            return httpx.Response(200, json=self._get(table, params))
        if method == "HEAD":
            rows = [row for row in self.tables[table] if _matches(row, params)]
            return httpx.Response(200, headers={"content-range": f"0-0/{len(rows)}"})
        if method == "POST":
            return self._post(table, params, body, prefer)
        if method == "PATCH":
            changed = []
            for row in self.tables[table]:
                if _matches(row, params):
                    row.update(body)
                    if "updated_at" in self._defaults(table):
                        row["updated_at"] = self.now()
                    changed.append(dict(row))
            return httpx.Response(200, json=changed if "representation" in prefer else [])
        if method == "DELETE":
            self.tables[table] = [row for row in self.tables[table] if not _matches(row, params)]
            return httpx.Response(204)
        raise AssertionError(f"unexpected {method}")

    def _get(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        assert "order" in params, "every read is ordered, so pages do not overlap"
        rows = [row for row in self.tables[table] if _matches(row, params)]
        for part in reversed(params["order"].split(",")):
            column, *how = part.split(".")
            descending = "desc" in how
            rows.sort(key=lambda row, column=column: _sortable(row.get(column)), reverse=descending)
        start = int(params.get("offset", 0))
        rows = rows[start : start + int(params.get("limit", len(rows)))]
        columns = params.get("select", "*")
        if columns == "*":
            return [dict(row) for row in rows]
        names = columns.split(",")
        return [{name: row.get(name) for name in names} for row in rows]

    def _post(self, table: str, params: dict[str, str], body: Any, prefer: str) -> httpx.Response:
        rows = body if isinstance(body, list) else [body]
        conflict = tuple(params["on_conflict"].split(",")) if "on_conflict" in params else None
        written = []
        for row in rows:
            full = {**self._defaults(table), **row}
            clash = None
            for columns in UNIQUE.get(table, []):
                found = next(
                    (
                        old
                        for old in self.tables[table]
                        if all(_same(old.get(name), full.get(name)) for name in columns)
                    ),
                    None,
                )
                if found is None:
                    continue
                if columns != conflict:
                    return httpx.Response(
                        409, json={"code": "23505", "message": f"duplicate key {columns}"}
                    )
                clash = found
            if clash is None:
                self.tables[table].append(full)
                written.append(full)
            elif "merge-duplicates" in prefer:
                clash.update(row)
                written.append(clash)
            elif "ignore-duplicates" not in prefer:
                return httpx.Response(409, json={"code": "23505", "message": "duplicate key"})
        if "representation" in prefer:
            return httpx.Response(201, json=written)
        return httpx.Response(201)

    def _defaults(self, table: str) -> dict[str, Any]:
        now = self.now()
        if table == "fb_posts":
            return {
                "id": str(uuid.uuid4()),
                "status": "draft",
                "post_type": "text",
                "caption": "",
                "link": None,
                "images": [],
                "schedule_at": None,
                "generated": None,
                "origin": "admin",
                "reject_reason": None,
                "rejected_at": None,
                "fb_post_id": None,
                "permalink": None,
                "published_at": None,
                "published_caption": None,
                "created_at": now,
                "updated_at": now,
            }
        if table == "fb_publish_events":
            return {
                "id": next(self._ids),
                "post_id": None,
                "post_name": "",
                "event": "attempt",
                "post_type": None,
                "digest": None,
                "schedule_at": None,
                "fb_post_id": None,
                "permalink": None,
                "error": None,
                "origin": "admin",
                "at": now,
            }
        if table == "fb_seed_pictures":
            return {
                "name": "",
                "photo_ids": [],
                "look": None,
                "source": "poster",
                "image_url": None,
                "image_path": None,
                "width": None,
                "height": None,
                "described_at": None,
                "model": None,
                "description": None,
                "skipped": None,
                "created_at": now,
                "updated_at": now,
            }
        if table == "fb_config":
            return {"value": "", "updated_at": now}
        if table == "fb_trend_snapshots":
            return {"id": next(self._ids), "sources": {}, "items": [], "created_at": now}
        if table == "fb_web_research":
            return {"sources": [], "model": "", "cost_usd": 0, "created_at": now}
        if table == "fb_archive_posts":
            return {
                "message": "",
                "permalink": None,
                "reactions": 0,
                "comments": 0,
                "shares": 0,
                "photos": [],
                "fetched_at": now,
            }
        return {}


def _instant(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if not isinstance(value, str) or len(value) < 10:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _same(one: Any, two: Any) -> bool:
    if one == two:
        return True
    first, second = _instant(one), _instant(two)
    return first is not None and second is not None and first == second


def _sortable(value: Any) -> tuple:
    if value is None:
        return (0, "")
    instant = _instant(value)
    if instant is not None:
        return (1, instant.timestamp())
    return (1, value)


def _condition(row: dict[str, Any], column: str, condition: str) -> bool:
    negate = condition.startswith("not.")
    condition = condition.removeprefix("not.")
    operator, _, wanted = condition.partition(".")
    value = row.get(column)
    text = str(value).lower() if isinstance(value, bool) else str(value)
    if operator == "eq":
        result = _same(value, wanted) or text == wanted
    elif operator == "in":
        result = text in wanted.strip("()").split(",")
    elif operator == "like":
        result = value is not None and fnmatch.fnmatchcase(text, wanted)
    elif operator == "is":
        result = value is None if wanted == "null" else text == wanted
    else:
        raise AssertionError(f"unexpected filter {operator}")
    return not result if negate else result


def _matches(row: dict[str, Any], params: dict[str, str]) -> bool:
    for column, condition in params.items():
        if column in ("select", "order", "limit", "offset", "on_conflict", "columns"):
            continue
        if column == "or":
            parts = condition.strip("()").split(",")
            if not any(_condition(row, *part.split(".", 1)) for part in parts):
                return False
            continue
        if not _condition(row, column, condition):
            return False
    return True
