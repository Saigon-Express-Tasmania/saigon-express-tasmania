"""The database fbposter shares with the admin dashboard (Supabase), and the database mode.

In database mode, the drafts, the publish log, the seed descriptions, the playbook, the briefs,
the old posts, the trends and the day's research are kept in the database's fb_* tables, and the
pictures on R2, so the admin's Facebook posts page and this app work from the same things. It is
on when the service-role key and R2 are both set up, unless FBPOSTER_DATABASE=off. Without them,
everything stays in local files, as before.

The service-role key can read and change everything, so it travels only in headers and is never
part of a message.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from types import TracebackType
from typing import Any

import httpx
from pydantic import SecretStr

from fbposter.core import r2
from fbposter.core.config import Paths, Settings
from fbposter.core.errors import DatabaseError, ShopError, StorageError
from fbposter.core.shop import connection

# The database hands out at most this many rows per request.
PAGE_ROWS = 1000
MAX_PAGES = 100
# Rows per insert or upsert request.
WRITE_BATCH = 500
TIMEOUT = 30.0
MISSING_TABLE = ("PGRST205", "42P01", "PGRST202", "42883")


class Database:
    """PostgREST with one key. Use it as a context manager."""

    def __init__(
        self, url: str, key: SecretStr, *, transport: httpx.BaseTransport | None = None
    ) -> None:
        secret = key.get_secret_value()
        self._http = httpx.Client(
            base_url=f"{url.rstrip('/')}/rest/v1",
            headers={"apikey": secret, "Authorization": f"Bearer {secret}"},
            timeout=TIMEOUT,
            transport=transport,
        )

    def __enter__(self) -> Database:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    # Reading

    def select(
        self,
        table: str,
        *,
        columns: str = "*",
        filters: dict[str, str] | None = None,
        order: str,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        """Every matching row, read a page at a time. `order` keeps the pages from overlapping."""
        return list(self.rows(table, columns=columns, filters=filters, order=order, limit=limit))

    def rows(
        self,
        table: str,
        *,
        columns: str = "*",
        filters: dict[str, str] | None = None,
        order: str,
        limit: int | None = None,
    ) -> Iterator[dict[str, Any]]:
        query = {"select": columns, **(filters or {}), "order": order}
        left = limit
        for page in range(MAX_PAGES):
            size = PAGE_ROWS if left is None else min(PAGE_ROWS, left)
            if size <= 0:
                return
            params = {**query, "limit": str(size), "offset": str(page * PAGE_ROWS)}
            batch = self._rows(self._request("GET", f"/{table}", table, params=params), table)
            yield from batch
            if left is not None:
                left -= len(batch)
            if len(batch) < size:
                return
        raise DatabaseError(f"The {table} table has more rows than fbposter reads.")

    def first(
        self, table: str, *, columns: str = "*", filters: dict[str, str] | None = None, order: str
    ) -> dict[str, Any] | None:
        found = self.select(table, columns=columns, filters=filters, order=order, limit=1)
        return found[0] if found else None

    def count(self, table: str, filters: dict[str, str] | None = None) -> int:
        """How many rows the table has, or how many match every filter."""
        response = self._request(
            "HEAD",
            f"/{table}",
            table,
            params={"select": "*", **(filters or {}), "limit": "1"},
            headers={"Prefer": "count=exact"},
        )
        total = response.headers.get("content-range", "").rpartition("/")[2]
        if not total.isdigit():
            raise DatabaseError(f"The database did not say how many rows {table} has.")
        return int(total)

    # Writing

    def insert(
        self,
        table: str,
        rows: dict[str, Any] | list[dict[str, Any]],
        *,
        returning: bool = False,
    ) -> list[dict[str, Any]]:
        return self._write(table, _as_list(rows), prefer=[], params={}, returning=returning)

    def upsert(
        self,
        table: str,
        rows: dict[str, Any] | list[dict[str, Any]],
        *,
        on_conflict: str,
        ignore_duplicates: bool = False,
        returning: bool = False,
    ) -> list[dict[str, Any]]:
        """Insert, or update the row with the same `on_conflict` columns (or leave it, with
        `ignore_duplicates`)."""
        resolution = "ignore-duplicates" if ignore_duplicates else "merge-duplicates"
        return self._write(
            table,
            _as_list(rows),
            prefer=[f"resolution={resolution}"],
            params={"on_conflict": on_conflict},
            returning=returning,
        )

    def update(
        self,
        table: str,
        filters: dict[str, str],
        values: dict[str, Any],
        *,
        returning: bool = True,
    ) -> list[dict[str, Any]]:
        """Change the rows that match every filter, and return them as they are now. An empty
        list means no row matched, for example because another app changed its status first."""
        if not filters:
            raise ValueError("an update needs a filter")
        response = self._request(
            "PATCH",
            f"/{table}",
            table,
            params=filters,
            content=_json(values),
            headers={
                "Content-Type": "application/json",
                "Prefer": "return=representation" if returning else "return=minimal",
            },
        )
        return self._rows(response, table) if returning else []

    def delete(self, table: str, filters: dict[str, str]) -> None:
        """Remove the rows that match every filter."""
        if not filters:
            raise ValueError("a delete needs a filter")
        self._request(
            "DELETE", f"/{table}", table, params=filters, headers={"Prefer": "return=minimal"}
        )

    def rpc(self, name: str, args: dict[str, Any] | None = None) -> Any:
        response = self._request(
            "POST",
            f"/rpc/{name}",
            name,
            content=_json(args or {}),
            headers={"Content-Type": "application/json"},
        )
        try:
            return response.json()
        except ValueError:
            raise DatabaseError(f"The database sent something unexpected for {name}.") from None

    # Transport

    def _write(
        self,
        table: str,
        rows: list[dict[str, Any]],
        *,
        prefer: list[str],
        params: dict[str, str],
        returning: bool,
    ) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for start in range(0, len(rows), WRITE_BATCH):
            batch = rows[start : start + WRITE_BATCH]
            # Missing columns take their defaults, so the rows of one request may differ.
            wanted = [*prefer, "missing=default"]
            wanted.append("return=representation" if returning else "return=minimal")
            response = self._request(
                "POST",
                f"/{table}",
                table,
                params={**params, "columns": _columns(batch)} if batch else params,
                content=_json(batch),
                headers={"Content-Type": "application/json", "Prefer": ",".join(wanted)},
            )
            if returning:
                result += self._rows(response, table)
        return result

    def _request(self, method: str, path: str, what: str, **options: Any) -> httpx.Response:
        try:
            response = self._http.request(method, path, **options)
        # The class name only: httpx errors can quote header values, and the key is one.
        except httpx.HTTPError as error:
            raise DatabaseError(
                f"Could not reach the database ({type(error).__name__}) for {what}."
            ) from None
        if response.is_success:
            return response
        raise _error(response, what)

    def _rows(self, response: httpx.Response, table: str) -> list[dict[str, Any]]:
        try:
            body = response.json()
        except ValueError:
            body = None
        if not isinstance(body, list):
            raise DatabaseError(f"The database sent something unexpected for {table}.")
        return [row for row in body if isinstance(row, dict)]


def _error(response: httpx.Response, what: str) -> DatabaseError:
    try:
        body = response.json()
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else {}
    code = str(body.get("code") or "")
    message = " ".join(str(body.get("message") or "").split())[:300]
    if response.status_code in (401, 403) and code not in ("42501",):
        return DatabaseError(
            f"The database refused the key for {what}. Check SUPABASE_SERVICE_ROLE_KEY."
        )
    if code in MISSING_TABLE or (response.status_code == 404 and not code):
        return DatabaseError(
            f"The database has no {what} yet. Push the Facebook posts migration "
            "(npm run supabase:push), or set FBPOSTER_DATABASE=off to use local files."
        )
    detail = f": {message}" if message else ""
    return DatabaseError(f"The database answered {response.status_code} for {what}{detail}.")


def _as_list(rows: dict[str, Any] | list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [rows] if isinstance(rows, dict) else list(rows)


def _columns(rows: Iterable[dict[str, Any]]) -> str:
    names: dict[str, None] = {}
    for row in rows:
        names |= dict.fromkeys(row)
    for name in names:
        if not re.fullmatch(r"[a-z_][a-z0-9_]*", name):
            raise ValueError(f"not a column name: {name}")
    return ",".join(names)


def _json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False).encode()


# The database mode


@dataclass
class Remote:
    """The shared database and R2, together. Use it as a context manager."""

    db: Database
    storage: r2.Storage
    public_url: str = ""
    _config: dict[str, str] | None = None

    def __enter__(self) -> Remote:
        return self

    def __exit__(self, *problem: object) -> None:
        self.db.close()

    def config(self, key: str) -> str | None:
        """A value of fb_config, or None when it is not set. Read once per run."""
        if self._config is None:
            rows = self.db.select("fb_config", columns="key,value", order="key")
            self._config = {
                str(row.get("key")): str(row.get("value") or "")
                for row in rows
                if isinstance(row.get("value"), str)
            }
        value = self._config.get(key, "")
        return value if value.strip() else None

    def set_config(self, key: str, value: str) -> None:
        self.db.upsert("fb_config", {"key": key, "value": value}, on_conflict="key")
        if self._config is not None:
            self._config[key] = value

    def models(self, settings: Settings) -> Settings:
        """The settings, with the models fb_config names instead of the .env defaults."""
        changes = {}
        for key in ("research_model", "seed_model", "check_model"):
            value = (self.config(key) or "").strip()
            if value and re.fullmatch(r"[a-z0-9][a-z0-9.-]*", value):
                changes[key] = value
        return settings.model_copy(update=changes) if changes else settings


def stored_text(remote: Remote | None, key: str, path: Path) -> str | None:
    """A text the admin can edit: fb_config first, else the file. None when neither has one."""
    if remote is not None:
        value = remote.config(key)
        if value is not None:
            return value
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return None
    return text if text.strip() else None


@dataclass(frozen=True)
class Mode:
    """Whether the database is used, and why (not)."""

    on: bool
    reason: str

    def line(self) -> str:
        return f"{'on' if self.on else 'off'}: {self.reason}"


def mode(paths: Paths, settings: Settings) -> Mode:
    """Database mode is on when the service-role key and R2 are set up, and not switched off."""
    if settings.fbposter_database == "off":
        return Mode(False, "FBPOSTER_DATABASE=off, so everything is kept in local files")
    missing = []
    try:
        link = connection(paths, settings)
    except ShopError as error:
        return Mode(False, error.message)
    if link is None:
        missing.append("SUPABASE_URL")
    if settings.supabase_service_role_key is None:
        missing.append("SUPABASE_SERVICE_ROLE_KEY")
    try:
        storage = r2.r2_config(paths, settings)
    except StorageError as error:
        return Mode(False, error.message)
    if storage is None:
        missing.append("R2_* (or the admin's VITE_R2_*)")
    if missing:
        return Mode(False, f"{' and '.join(missing)} not set, so everything is kept in local files")
    assert link is not None and storage is not None
    return Mode(True, f"drafts and seeds are shared with the admin ({link.host}, {storage.bucket})")


def connect(paths: Paths, settings: Settings) -> Remote | None:
    """The database and R2 in database mode, else None. Close what it returns."""
    if not mode(paths, settings).on:
        return None
    link = connection(paths, settings)
    storage = r2.r2_config(paths, settings)
    key = settings.supabase_service_role_key
    if link is None or storage is None or key is None:
        return None
    return Remote(
        db=Database(link.url, key),
        storage=r2.open_storage(storage),
        public_url=storage.public_url,
    )
