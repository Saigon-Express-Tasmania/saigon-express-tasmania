"""What the generator knows before it plans. Free: it reads files, the website and the shared
database, never Claude."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from fbposter.core.config import Paths, Settings
from fbposter.core.db import Remote, mode, stored_text
from fbposter.core.errors import DatabaseError
from fbposter.core.seeds import load_records
from fbposter.core.shop import ShopData, load_shop, shop_data
from fbposter.core.trends import SourceStatus, WebIdeas, event_pages, load_trend_file, research_of

# The web research is done once per day in Hobart, as in the generator.
ZONE = ZoneInfo("Australia/Hobart")


@dataclass
class Knowledge:
    trends_at: datetime | None = None
    trend_sources: dict[str, SourceStatus] = field(default_factory=dict)
    trend_count: int = 0
    research_day: str = ""
    event_pages: list[str] = field(default_factory=list)
    shop: ShopData | None = None
    shop_warnings: list[str] = field(default_factory=list)
    described: int = 0
    has_playbook: bool = False
    # "on: ..." or "off: ...": where drafts and seeds are kept.
    database: str = ""

    def summary(self, now: datetime | None = None) -> str:
        """One line for the Generate dialog."""
        now = now or datetime.now(UTC)
        parts = []
        if self.shop:
            parts.append(f"{len(self.shop.menu())} menu items, {len(self.shop.catering())} packs")
            parts.append("sales known" if self.shop.orders_counted is not None else "no sales")
        else:
            parts.append("no website data")
        working = [name for name, item in self.trend_sources.items() if item.status == "ok"]
        if self.trends_at:
            parts.append(f"{len(working)} trend lists from {_age(self.trends_at, now)}")
        else:
            parts.append("no search trends yet")
        parts.append(f"{self.described} old pictures described" if self.described else "no seeds")
        return ", ".join(parts) + "."

    def rows(self, now: datetime | None = None) -> dict[str, str]:
        """Label and text, for the `sources` command."""
        now = now or datetime.now(UTC)
        rows = {}
        if self.database:
            rows["Database"] = self.database
        if self.trends_at:
            rows["Search trends"] = (
                f"{self.trend_count} lines, collected {_age(self.trends_at, now)}"
            )
        else:
            rows["Search trends"] = "none yet: they are collected when posts are generated"
        for name, item in self.trend_sources.items():
            text = f"{item.count} lines" if item.status == "ok" else item.status
            rows[f"  {name}"] = f"{text}: {item.message}" if item.message else text
        rows["Web research"] = (
            f"done on {self.research_day}" if self.research_day else "not done yet today"
        )
        rows["Event pages"] = ", ".join(self.event_pages) or "none listed"
        shop = self.shop
        if shop:
            rows["Website"] = f"{shop.site}, read {_age(shop.fetched_at, now)}"
            rows["Menu"] = (
                f"{len(shop.menu())} items, {sum(bool(d.photo) for d in shop.menu())} with photos"
            )
            rows["Catering"] = f"{len(shop.catering())} packs"
            live = shop.live_promotions(now)
            rows["Promotions"] = (
                f"{len(live)} live: {'; '.join(p.title for p in live)}" if live else "none live"
            )
            rows["Stores"] = ", ".join(store.name for store in shop.stores) or "none"
            rows["Pages"] = f"{len(shop.pages)} in sitemap.xml"
            if shop.orders_counted is None:
                rows["Sales"] = "not read"
            else:
                rows["Sales"] = f"{shop.orders_counted} orders in the last 90 days"
        else:
            rows["Website"] = "not read"
        rows["Old pictures"] = f"{self.described} described"
        rows["Style guide"] = "written" if self.has_playbook else "not written yet"
        return rows


def what_is_known(
    paths: Paths,
    settings: Settings,
    *,
    again: bool = False,
    website: bool = True,
    now: datetime | None = None,
    on_step: Callable[[str], None] = lambda step: None,
    remote: Remote | None = None,
) -> Knowledge:
    """Read everything the generator would use, without running anything that costs money.

    The website is read again when the saved copy is a day old, or when `again` is set. With
    `website` off only the saved copies are used, so nothing goes over the network. With `remote`
    the trends, research, briefs and seeds are read from the shared database.
    """
    knowledge = Knowledge(database=mode(paths, settings).line())
    if not website:
        remote = None
    if remote is not None:
        try:
            _from_database(knowledge, paths, remote, now or datetime.now(UTC))
        except DatabaseError as error:
            knowledge.shop_warnings.append(error.message)
            remote = None
    if remote is None:
        _from_files(knowledge, paths)
    if website:
        knowledge.shop, warnings = shop_data(
            paths, settings, now=now, again=again, on_step=on_step, remote=remote
        )
        knowledge.shop_warnings += warnings
    else:
        knowledge.shop = load_shop(paths)
    return knowledge


def _from_files(knowledge: Knowledge, paths: Paths) -> None:
    trends = load_trend_file(paths)
    if trends:
        knowledge.trends_at = trends.generated_at
        knowledge.trend_sources = dict(trends.sources)
        knowledge.trend_count = len(trends.items)
    try:
        ideas = WebIdeas.model_validate_json(paths.ideas.read_text(encoding="utf-8"))
        knowledge.research_day = ideas.day
    except (OSError, UnicodeDecodeError, ValidationError):
        pass
    knowledge.event_pages = event_pages(paths)
    try:
        lines = paths.descriptions.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        lines = []
    for line in lines:
        try:
            # Skipped pictures have a record but no description.
            knowledge.described += bool(json.loads(line).get("description"))
        except (ValueError, AttributeError):
            continue
    knowledge.has_playbook = paths.playbook.is_file()


def _from_database(knowledge: Knowledge, paths: Paths, remote: Remote, now: datetime) -> None:
    trends = load_trend_file(paths, remote)
    if trends:
        knowledge.trends_at = trends.generated_at
        knowledge.trend_sources = dict(trends.sources)
        knowledge.trend_count = len(trends.items)
    ideas = research_of(remote, f"{now.astimezone(ZONE):%Y-%m-%d}")
    knowledge.research_day = ideas.day if ideas else ""
    knowledge.event_pages = event_pages(paths, remote)
    records = load_records(paths, remote)
    knowledge.described = sum(record.description is not None for record in records.values())
    knowledge.has_playbook = stored_text(remote, "playbook", paths.playbook) is not None


def _age(when: datetime, now: datetime) -> str:
    hours = (now - when).total_seconds() / 3600
    if hours < 1:
        return "just now"
    if hours < 1.5:
        return "1 hour ago"
    if hours < 36:
        return f"{hours:.0f} hours ago"
    return f"{hours / 24:.0f} days ago"
