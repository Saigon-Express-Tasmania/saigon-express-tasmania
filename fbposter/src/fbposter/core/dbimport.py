"""`fbposter db import`: copies what fbposter kept in files into the shared database, once.

It is free: it uploads, and never asks Claude. Without --apply it only reads files and says what
it would send. With --apply it adds only what the database does not have yet, so it can run
again safely: rows that are there already are left alone, even if the admin changed them since.
The files stay where they are.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from fbposter.core import posts as fb_posts
from fbposter.core import r2, seeds
from fbposter.core.archive import archive_row, load_posts
from fbposter.core.config import Paths, Settings
from fbposter.core.db import Remote
from fbposter.core.drafts import (
    _FRONT_MATTER,
    _parse_front_matter,
    _parse_link,
    _parse_schedule,
    _parse_type,
)
from fbposter.core.errors import HistoryError, SeedError
from fbposter.core.generate import PREFIX, GeneratedPost, image_entry, load_all_info, post_kind
from fbposter.core.history import Event, History
from fbposter.core.models import OldPost, PostType, post_permalink
from fbposter.core.trends import TrendFile, WebIdeas, research_row, snapshot_row

Step = Callable[[str], None]
# Rows sent together after their pictures are uploaded.
SEED_BATCH = 25
# The keys fbposter keeps in files. trend_keywords stays with the keyword tool.
CONFIG_FILES = ("playbook", "facebook_brief", "event_pages")
# Names deleted events get when the log gave them no attempt.
DELETED_ATTEMPTS = uuid.UUID("6f0c3d2e-6a52-4c1b-9d43-0f6b0a7e9a11")


@dataclass
class SeedItem:
    record: seeds.Record
    file: Path | None
    source: str

    @property
    def uploads(self) -> bool:
        """Pictures with people are never sent to an image model, so they need no copy."""
        described = self.record.description
        return self.file is not None and described is not None and not described.has_people


@dataclass
class PostImage:
    file: Path | None = None
    url: str | None = None


@dataclass
class PostItem:
    info: GeneratedPost
    status: str
    post_type: str
    caption: str
    link: str | None
    images: list[PostImage]
    schedule_at: datetime | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def name(self) -> str:
        return self.info.name


@dataclass
class ImportPlan:
    seeds: list[SeedItem] = field(default_factory=list)
    archive: list[OldPost] = field(default_factory=list)
    archive_at: datetime | None = None
    config: dict[str, str] = field(default_factory=dict)
    posts: list[PostItem] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    trends: list[TrendFile] = field(default_factory=list)
    research: WebIdeas | None = None
    problems: list[str] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        return {
            "seed_pictures": len(self.seeds),
            "seed_images": sum(item.uploads for item in self.seeds),
            "archive_posts": len(self.archive),
            "config": len(self.config),
            "posts": len(self.posts),
            "post_images": sum(bool(image.file) for post in self.posts for image in post.images),
            "publish_events": len(self.events),
            "trend_snapshots": len(self.trends),
            "web_research": int(self.research is not None),
        }


@dataclass
class ImportResult:
    added: dict[str, int] = field(default_factory=dict)
    # Already in the database, so left as they are.
    kept: dict[str, int] = field(default_factory=dict)
    uploaded: int = 0
    problems: list[str] = field(default_factory=list)


LABELS = {
    "seed_pictures": "Seed descriptions",
    "seed_images": "Seed pictures to upload",
    "archive_posts": "Old posts",
    "config": "Style guide, brief and event pages",
    "posts": "Generated posts",
    "post_images": "Post images to upload",
    "publish_events": "Publish log lines",
    "trend_snapshots": "Trend snapshots",
    "web_research": "Web research",
}


# Reading the files


def plan_import(
    paths: Paths, settings: Settings, *, on_step: Step = lambda step: None
) -> ImportPlan:
    """What an import would send. Reads files only."""
    plan = ImportPlan()
    _plan_seeds(plan, paths, settings, on_step)
    try:
        plan.archive = load_posts(paths)
    except SeedError as error:
        plan.problems.append(error.message)
    if paths.archive_posts.is_file():
        plan.archive_at = datetime.fromtimestamp(paths.archive_posts.stat().st_mtime, UTC)
    files = {
        "playbook": paths.playbook,
        "facebook_brief": paths.facebook_brief,
        "event_pages": paths.event_pages,
    }
    for key in CONFIG_FILES:
        try:
            text = files[key].read_text(encoding="utf-8-sig")
        except (OSError, UnicodeDecodeError):
            continue
        if text.strip():
            plan.config[key] = text
    _plan_posts(plan, paths)
    try:
        plan.events = History(paths.history).events()
    except HistoryError as error:
        plan.problems.append(f"The publish log was not imported. {error.message}")
    plan.trends = _trend_files(paths)
    try:
        plan.research = WebIdeas.model_validate_json(paths.ideas.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValidationError):
        plan.research = None
    return plan


def _plan_seeds(plan: ImportPlan, paths: Paths, settings: Settings, on_step: Step) -> None:
    records = seeds.file_records(paths)
    if not records:
        return
    on_step("Finding the seed pictures")
    files = seeds._read_files(paths, settings, on_step)
    by_sha: dict[str, Path] = {}
    for item in files:
        by_sha.setdefault(item.sha256, item.path)
    for record in records.values():
        file = by_sha.get(record.sha256)
        if file is None and record.look is not None:
            # A re-compressed or resized copy: the largest one that looks the same.
            alike = [
                item for item in files if item.look is not None and item.look.same_as(record.look)
            ]
            if alike:
                best = max(alike, key=lambda item: item.look.width * item.look.height)
                file = best.path
        source = seeds.source_of(paths, file) if file is not None else "poster"
        item = SeedItem(record=record, file=file, source=source)
        if file is None and record.description is not None and not record.description.has_people:
            plan.problems.append(
                f"No file was found for seed {record.id} ({record.name}): only its description "
                "is imported."
            )
        plan.seeds.append(item)


def _plan_posts(plan: ImportPlan, paths: Paths) -> None:
    published = _published_files(paths)
    outcomes = _outcomes(paths)
    for info in sorted(load_all_info(paths), key=lambda item: item.created_at):
        name = info.name
        if (paths.drafts / f"{name}.md").is_file():
            item = _post_from(paths, info, paths.drafts / f"{name}.md", "draft")
        elif name in published:
            file, fb_post_id = published[name]
            item = _post_from(paths, info, file, "published")
            if item is not None:
                event = outcomes.get(fb_post_id)
                scheduled = (
                    event is not None
                    and event.event == "scheduled"
                    and event.schedule is not None
                    and event.schedule > datetime.now(UTC)
                )
                when = event.at if event and event.event == "published" else None
                if event is not None and event.event == "scheduled" and not scheduled:
                    when = event.schedule
                item.status = "scheduled" if scheduled else "published"
                item.extra = {
                    "fb_post_id": fb_post_id,
                    "permalink": (event.permalink if event else None) or post_permalink(fb_post_id),
                    "published_at": when.isoformat() if when else None,
                    "published_caption": item.caption,
                }
        elif (paths.rejected / f"{name}.md").is_file():
            file = paths.rejected / f"{name}.md"
            item = _post_from(paths, info, file, "rejected", images_in=paths.rejected)
            if item is not None:
                rejected_at = datetime.fromtimestamp(file.stat().st_mtime, UTC)
                item.extra = {
                    "reject_reason": info.reject_reason or None,
                    "rejected_at": rejected_at.isoformat(),
                }
        else:
            plan.problems.append(f"{name} has no draft file any more, so it is not imported.")
            continue
        if item is None:
            plan.problems.append(f"{name} could not be read, so it is not imported.")
            continue
        plan.posts.append(item)


def _published_files(paths: Paths) -> dict[str, tuple[Path, str]]:
    """Published drafts by name: drafts/published/<name>--<post ID>.md."""
    found = {}
    for file in sorted(paths.published.glob(f"{PREFIX}*--*.md")):
        name, _, post_id = file.stem.partition("--")
        if post_id:
            found[name] = (file, post_id)
    return found


def _outcomes(paths: Paths) -> dict[str, Event]:
    """The last published or scheduled event of each Facebook post in the publish log."""
    try:
        events = History(paths.history).events()
    except HistoryError:
        # plan_import says so.
        return {}
    return {
        event.post_id: event
        for event in events
        if event.event in ("published", "scheduled") and event.post_id
    }


def _post_from(
    paths: Paths,
    info: GeneratedPost,
    file: Path,
    status: str,
    *,
    images_in: Path | None = None,
) -> PostItem | None:
    """A draft file read the way the database keeps it: text, link and image files."""
    try:
        text = file.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return None
    match = _FRONT_MATTER.match(text)
    if match is None:
        return None
    meta, problem = _parse_front_matter(match.group(1))
    if problem is not None:
        return None
    issues: list[Any] = []
    kind = _parse_type(meta, issues)
    link = _parse_link(meta, issues)
    schedule = _parse_schedule(meta, issues) if status == "draft" else None
    sources = meta.get("images") or []
    sources = [sources] if isinstance(sources, str) else sources
    images = []
    for source in sources if isinstance(sources, list) else []:
        source = str(source)
        if "://" in source:
            images.append(PostImage(url=source))
            continue
        candidates = [(paths.drafts / source).resolve()]
        if images_in is not None:
            candidates.append(images_in / Path(source).name)
        found = next((path for path in candidates if path.is_file()), None)
        if found is None:
            return None
        images.append(PostImage(file=found))
    caption = match.group(2).strip()
    post_type = kind.value if kind else post_kind(images, link or "")
    return PostItem(
        info=info,
        status=status,
        post_type=post_type,
        caption=caption,
        link=link if post_type == PostType.LINK.value else None,
        images=images,
        schedule_at=schedule,
    )


def _trend_files(paths: Paths) -> list[TrendFile]:
    """The keyword tool's latest.json and its dated copies, each run once."""
    runs: dict[datetime, TrendFile] = {}
    folder = paths.trend_files
    if not folder.is_dir():
        return []
    for file in sorted(folder.glob("*.json")):
        try:
            trends = TrendFile.model_validate_json(file.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, ValidationError):
            continue
        runs.setdefault(trends.generated_at, trends)
    return [runs[when] for when in sorted(runs)]


# Sending


def apply_import(
    plan: ImportPlan, remote: Remote, paths: Paths, *, on_step: Step = lambda step: None
) -> ImportResult:
    """Add to the database what it does not have yet. Uploads the pictures first, so no row
    ever points at a missing one."""
    result = ImportResult(problems=list(plan.problems))
    db = remote.db

    on_step("Importing the style guide, the brief and the event pages")
    have = {
        str(row["key"]): str(row.get("value") or "")
        for row in db.select("fb_config", columns="key,value", order="key")
    }
    new_config = [
        {"key": key, "value": value}
        for key, value in plan.config.items()
        if not have.get(key, "").strip()
    ]
    if new_config:
        db.upsert("fb_config", new_config, on_conflict="key")
    _count(result, "config", len(new_config), len(plan.config))

    _apply_seeds(plan, remote, result, on_step)

    on_step("Importing the old posts")
    known = {str(row["id"]) for row in db.select("fb_archive_posts", columns="id", order="id")}
    fetched = plan.archive_at or datetime.now(UTC)
    rows = [archive_row(post, fetched) for post in plan.archive if post.id not in known]
    if rows:
        db.upsert("fb_archive_posts", rows, on_conflict="id", ignore_duplicates=True)
    _count(result, "archive_posts", len(rows), len(plan.archive))

    _apply_posts(plan, remote, result, on_step)
    _apply_events(plan, remote, result, on_step)

    on_step("Importing the trends and the web research")
    known_runs = {
        (_instant(row.get("generated_at")), row.get("origin"))
        for row in db.select("fb_trend_snapshots", columns="generated_at,origin", order="id")
    }
    snapshots = [
        snapshot_row(trends, "import")
        for trends in plan.trends
        if (trends.generated_at, "import") not in known_runs
    ]
    if snapshots:
        db.upsert(
            "fb_trend_snapshots",
            snapshots,
            on_conflict="generated_at,origin",
            ignore_duplicates=True,
        )
    _count(result, "trend_snapshots", len(snapshots), len(plan.trends))
    added = 0
    if plan.research is not None:
        day = plan.research.day
        if db.first("fb_web_research", columns="day", filters={"day": f"eq.{day}"}, order="day"):
            added = 0
        else:
            db.upsert(
                "fb_web_research",
                research_row(plan.research, "", 0.0),
                on_conflict="day",
                ignore_duplicates=True,
            )
            added = 1
    _count(result, "web_research", added, int(plan.research is not None))
    return result


def _apply_seeds(plan: ImportPlan, remote: Remote, result: ImportResult, on_step: Step) -> None:
    db = remote.db
    rows = db.select("fb_seed_pictures", columns="id,sha256", order="id")
    known_ids = {str(row["id"]) for row in rows}
    known_shas = {str(row["sha256"]) for row in rows}
    new = [
        item
        for item in plan.seeds
        if item.record.id not in known_ids and item.record.sha256 not in known_shas
    ]
    waiting: list[dict[str, Any]] = []

    def send() -> None:
        if waiting:
            db.upsert("fb_seed_pictures", waiting, on_conflict="id", ignore_duplicates=True)
            waiting.clear()

    try:
        for number, item in enumerate(new, start=1):
            if number % 10 == 0 or number == len(new):
                on_step(f"Importing the seed pictures: {number} of {len(new)}")
            row = seeds.picture_row(
                remote, item.record, item.file if item.uploads else None, source=item.source
            )
            if row.get("image_url"):
                result.uploaded += 1
            waiting.append(row)
            if len(waiting) >= SEED_BATCH:
                send()
    finally:
        # What is uploaded is recorded, even when a later picture fails.
        send()
    _count(result, "seed_pictures", len(new), len(plan.seeds))


def _apply_posts(plan: ImportPlan, remote: Remote, result: ImportResult, on_step: Step) -> None:
    db = remote.db
    known = {str(row["name"]) for row in db.select("fb_posts", columns="name", order="name")}
    added = 0
    for item in plan.posts:
        if item.name in known:
            continue
        on_step(f"Importing {item.name}")
        looks = item.info.all_images()
        stored = []
        for number, image in enumerate(item.images, start=1):
            if image.file is None:
                stored.append(
                    {
                        "url": image.url,
                        "path": None,
                        "sha256": None,
                        "look": None,
                        "width": None,
                        "height": None,
                        "made_by_ai": False,
                    }
                )
                continue
            content = image.file.read_bytes()
            key = r2.post_key(item.name, number)
            url = remote.storage.upload(key, content, _content_type(image.file))
            result.uploaded += 1
            stored.append(
                image_entry(url, key, content, looks, number, made_by_ai=item.info.format == "ai")
            )
        row = {
            "name": item.name,
            "status": item.status,
            "origin": "fbposter",
            "post_type": item.post_type,
            "caption": item.caption,
            "link": item.link,
            "images": stored,
            "schedule_at": item.schedule_at.isoformat() if item.schedule_at else None,
            "generated": item.info.model_dump(mode="json"),
            "created_at": item.info.created_at.isoformat(),
            **item.extra,
        }
        db.upsert("fb_posts", row, on_conflict="name", ignore_duplicates=True)
        added += 1
    _count(result, "posts", added, len(plan.posts))


def _apply_events(plan: ImportPlan, remote: Remote, result: ImportResult, on_step: Step) -> None:
    if not plan.events:
        _count(result, "publish_events", 0, 0)
        return
    on_step("Importing the publish log")
    db = remote.db
    posts = {
        post.name: post
        for post in (
            fb_posts.DbPost.model_validate(row)
            for row in db.select("fb_posts", columns=fb_posts.COLUMNS, order="id")
        )
    }
    known = {
        (str(row.get("attempt_id")), str(row.get("event")))
        for row in db.select("fb_publish_events", columns="attempt_id,event", order="id")
    }
    rows = []
    for event in plan.events:
        attempt = _attempt_id(event)
        if (attempt, event.event) in known:
            continue
        name = (event.draft or "").removesuffix(".md")
        post = posts.get(name)
        if post is None and event.post_id:
            post = next((item for item in posts.values() if item.fb_post_id == event.post_id), None)
        rows.append(
            {
                "post_id": post.id if post else None,
                "post_name": post.name if post else name,
                "attempt_id": attempt,
                "event": event.event,
                "post_type": event.type.value if event.type else None,
                # The database's digest, so the guard knows the content once it is imported.
                "digest": post.digest if post else event.digest,
                "schedule_at": event.schedule.isoformat() if event.schedule else None,
                "fb_post_id": event.post_id,
                "permalink": event.permalink,
                "error": (event.error or "")[:2000] or None,
                "origin": "import",
                "at": event.at.isoformat(),
            }
        )
    if rows:
        db.insert("fb_publish_events", rows)
    _count(result, "publish_events", len(rows), len(plan.events))


def _attempt_id(event: Event) -> str:
    if event.attempt_id:
        try:
            return str(uuid.UUID(event.attempt_id))
        except ValueError:
            return str(uuid.uuid5(DELETED_ATTEMPTS, event.attempt_id))
    # A deletion has no attempt: a fixed one, so a second import knows it.
    seed = f"{event.event}:{event.post_id}:{event.at.isoformat()}"
    return str(uuid.uuid5(DELETED_ATTEMPTS, seed))


def _instant(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value))
    except ValueError:
        return None


def _content_type(file: Path) -> str:
    """The images fbposter saved are JPEGs; a hand-made draft may hold others."""
    return {".png": "image/png", ".webp": "image/webp", ".gif": "image/gif"}.get(
        file.suffix.lower(), "image/jpeg"
    )


def _count(result: ImportResult, what: str, added: int, total: int) -> None:
    result.added[what] = added
    result.kept[what] = max(total - added, 0)


# Looking


TABLES = (
    "fb_posts",
    "fb_publish_events",
    "fb_seed_pictures",
    "fb_archive_posts",
    "fb_config",
    "fb_trend_snapshots",
    "fb_web_research",
)
POST_STATUSES = (
    "draft",
    "publishing",
    "scheduled",
    "published",
    "rejected",
    "failed",
    "unknown",
    "deleted",
)


def status(remote: Remote) -> dict[str, Any]:
    """How many rows each table has, and the posts by status. Reads only."""
    counts: dict[str, Any] = {table: remote.db.count(table) for table in TABLES}
    counts["posts_by_status"] = {
        name: number
        for name in POST_STATUSES
        if (number := remote.db.count("fb_posts", {"status": f"eq.{name}"}))
    }
    counts["seed_pictures_with_image"] = remote.db.count(
        "fb_seed_pictures", {"image_url": "not.is.null"}
    )
    return counts
