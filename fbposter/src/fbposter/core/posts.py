"""Posts kept in the database (fb_posts) and their publish log (fb_publish_events).

The admin's facebook-page Edge Function publishes the same rows, so the digest, the claim and the
duplicate rules here must stay the same as there.
"""

from __future__ import annotations

import hashlib
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

from fbposter.core.config import Paths
from fbposter.core.db import Database
from fbposter.core.drafts import DraftEntry, list_drafts, schedule_issue
from fbposter.core.errors import DatabaseError, DraftError
from fbposter.core.history import History
from fbposter.core.models import Draft, DraftStatus, ImageRef, Issue, PostType

COLUMNS = (
    "id,name,status,post_type,caption,link,images,schedule_at,generated,origin,reject_reason,"
    "rejected_at,fb_post_id,permalink,published_at,published_caption,created_at,updated_at"
)
# A post in these states may be claimed for publishing.
WAITING = ("draft", "failed")
# Shown in the Drafts tab as waiting, and as gone out.
OPEN = ("draft", "failed", "publishing", "unknown")
DONE = ("scheduled", "published", "deleted")
# How many posts that went out the Drafts tab shows.
SHOWN_DONE = 50
# Generated drafts are named so. In database mode they are in the database, not in drafts/.
GENERATED_PREFIX = "auto-"
EVENT_COLUMNS = (
    "id,post_id,post_name,attempt_id,event,post_type,digest,schedule_at,fb_post_id,permalink,"
    "error,origin,at"
)


def post_digest(post_type: str, link: str | None, images: list[str], caption: str) -> str:
    """What the duplicate guard compares: lowercase hex sha256 of the type, link, images and text.

    Each image counts by its sha256, or by its address when it has none. The caption is taken
    exactly as stored, not trimmed. The schedule is not part of it: moving a post is not new
    content. The admin's facebook-page function (_shared/facebook/publish.ts) does the same.
    """
    text = f"{post_type}\n{link or ''}\n{','.join(images)}\n{caption}"
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class PostImage(BaseModel):
    """One image of a post, on the CDN."""

    model_config = ConfigDict(extra="ignore")

    url: str
    path: str = ""
    sha256: str = ""
    look: dict[str, Any] | None = None
    width: int | None = None
    height: int | None = None
    made_by_ai: bool = False


class DbPost(BaseModel):
    """One row of fb_posts."""

    model_config = ConfigDict(extra="ignore")

    id: str
    name: str
    status: str
    post_type: PostType
    caption: str = ""
    link: str | None = None
    images: list[PostImage] = []
    schedule_at: datetime | None = None
    generated: dict[str, Any] | None = None
    origin: str = "admin"
    reject_reason: str | None = None
    rejected_at: datetime | None = None
    fb_post_id: str | None = None
    permalink: str | None = None
    published_at: datetime | None = None
    published_caption: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None

    @property
    def digest(self) -> str:
        images = [image.sha256 or image.url for image in self.images]
        return post_digest(self.post_type.value, self.link, images, self.caption)

    @property
    def warnings(self) -> list[str]:
        found = (self.generated or {}).get("warnings")
        return [str(item) for item in found] if isinstance(found, list) else []


def _post(row: dict[str, Any]) -> DbPost:
    try:
        return DbPost.model_validate(row)
    except ValidationError:
        name = row.get("name") or row.get("id") or "?"
        raise DatabaseError(f"The post {name} in the database cannot be read.") from None


def find(db: Database, name: str) -> DbPost | None:
    """The post with this name, or None."""
    row = db.first("fb_posts", columns=COLUMNS, filters={"name": f"eq.{name}"}, order="id")
    return _post(row) if row else None


def get(db: Database, post_id: str) -> DbPost | None:
    row = db.first("fb_posts", columns=COLUMNS, filters={"id": f"eq.{post_id}"}, order="id")
    return _post(row) if row else None


def list_posts(
    db: Database, statuses: tuple[str, ...], *, limit: int | None = None
) -> list[DbPost]:
    """Newest first."""
    rows = db.select(
        "fb_posts",
        columns=COLUMNS,
        filters={"status": f"in.({','.join(statuses)})"},
        order="created_at.desc,id",
        limit=limit,
    )
    return [_post(row) for row in rows]


def names_like(db: Database, base: str) -> set[str]:
    """The names already taken that start with `base`."""
    rows = db.select("fb_posts", columns="name", filters={"name": f"like.{base}*"}, order="name")
    return {str(row.get("name")) for row in rows}


def lookup(db: Database, name: str) -> DbPost | None:
    """The post a user means by `name` or `name.md`, or None when it is not in the database."""
    name = name.removesuffix(".md")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,99}", name):
        return None
    return find(db, name)


def entry_of(post: DbPost, *, now: datetime) -> DraftEntry:
    """A post as a line of the Drafts tab."""
    waiting = post.status in WAITING
    draft, issues = to_draft(post, now=now, check_schedule=waiting)
    try:
        status = DraftStatus(post.status)
    except ValueError:
        status = DraftStatus.DRAFT
    return DraftEntry(
        Path(post.name), status, draft, issues, archived=post.status not in OPEN, post=post
    )


def list_shared(
    paths: Paths, history: History, db: Database, *, now: datetime | None = None
) -> list[DraftEntry]:
    """The Drafts tab in database mode: the posts waiting in the database, the drafts written by
    hand in drafts/, then what went out, newest first."""
    now = now or datetime.now(UTC)
    waiting = [entry_of(post, now=now) for post in list_posts(db, OPEN)]
    done = [entry_of(post, now=now) for post in list_posts(db, DONE, limit=SHOWN_DONE)]
    names = {str(row.get("name")) for row in db.select("fb_posts", columns="name", order="name")}
    # A generated draft that is in the database is shown from there. One that could not be
    # saved there, and is only in drafts/, is shown as a file.
    local = [
        entry
        for entry in list_drafts(paths, history, now=now)
        if not (
            entry.path.name.startswith(GENERATED_PREFIX) and entry.path.stem.split("--")[0] in names
        )
    ]
    return [
        *waiting,
        *(entry for entry in local if not entry.archived),
        *done,
        *(entry for entry in local if entry.archived),
    ]


def to_draft(
    post: DbPost, *, now: datetime, check_schedule: bool = True
) -> tuple[Draft | None, list[Issue]]:
    """The post as a draft the publisher can send, and every problem with it."""
    issues: list[Issue] = []

    def add(code: str, field: str | None, message: str) -> None:
        issues.append(Issue(code=code, field=field, message=message))

    kind = post.post_type
    count = len(post.images)
    # The same checks as validatePost in _shared/facebook/publish.ts.
    if kind is PostType.TEXT and not post.caption.strip():
        add("body_missing", None, "A text post needs some text")
    if kind is PostType.LINK and not _https(post.link):
        add("link_invalid", "link", "A link post needs a full https:// address")
    if kind in (PostType.TEXT, PostType.LINK) and count:
        add("images_unexpected", "images", f"A {kind} post cannot have images")
    if kind is PostType.PHOTO and count != 1:
        add("images_count", "images", f"A photo post takes 1 image, not {count}")
    if kind is PostType.PHOTOS and count < 2:
        add("images_count", "images", "A photos post needs at least 2 images")
    for number, image in enumerate(post.images, start=1):
        if not _https(image.url):
            add("image_url_invalid", "images", f"Image {number} has no public https address")
    if post.schedule_at is not None and check_schedule:
        problem = schedule_issue(post.schedule_at, now)
        if problem is not None:
            issues.append(problem)
    if any(issue.severity == "error" for issue in issues):
        return None, issues
    draft = Draft(
        path=Path(post.name),
        type=kind,
        # As stored, so both publishers send the same text.
        message=post.caption,
        link=post.link if kind is PostType.LINK else None,
        images=tuple(ImageRef(source=image.url, url=image.url) for image in post.images),
        schedule=post.schedule_at,
        digest=post.digest,
        warnings=tuple(issues),
    )
    return draft, issues


def _https(value: str | None) -> bool:
    return bool(value) and re.fullmatch(r"https://\S+", value or "") is not None


def ready_draft(post: DbPost, *, now: datetime) -> Draft:
    """The draft, or a DraftError that lists what is wrong."""
    draft, issues = to_draft(post, now=now)
    if draft is None:
        lines = "\n".join(f"- {issue.message}" for issue in issues)
        raise DraftError(f"{post.name} is not ready to publish:\n{lines}", issues)
    return draft


# Changes a person makes to a waiting draft


def _change(db: Database, post: DbPost, values: dict[str, Any]) -> DbPost:
    rows = db.update(
        "fb_posts",
        {"id": f"eq.{post.id}", "status": f"in.({','.join(WAITING)})"},
        values,
    )
    if not rows:
        raise DraftError(f"{post.name} is no longer a draft. Refresh the list.")
    return _post(rows[0])


def set_caption(db: Database, post: DbPost, caption: str, warnings: list[str]) -> DbPost:
    """New text. The warnings about the text are those of the new one; `generated.caption` stays
    as it was generated, so the next posts learn from the change."""
    values: dict[str, Any] = {"caption": caption}
    if post.generated is not None:
        values["generated"] = {**post.generated, "warnings": warnings}
    return _change(db, post, values)


def set_schedule(db: Database, post: DbPost, when: datetime | None, *, now: datetime) -> DbPost:
    if when is not None:
        if when.utcoffset() is None:
            raise DraftError("The time needs a UTC offset.")
        problem = schedule_issue(when, now)
        if problem is not None:
            raise DraftError(problem.message)
    return _change(db, post, {"schedule_at": when.isoformat() if when else None})


def reject(db: Database, post: DbPost, reason: str, *, now: datetime) -> DbPost:
    """Its subject is not suggested again, and the reason says what to avoid."""
    reason = " ".join(reason.split())[:300]
    return _change(
        db,
        post,
        {"status": "rejected", "reject_reason": reason or None, "rejected_at": now.isoformat()},
    )


# Publishing


class PublishEvent(BaseModel):
    """One row of fb_publish_events."""

    model_config = ConfigDict(extra="ignore")

    id: int = 0
    post_id: str | None = None
    post_name: str = ""
    attempt_id: str = ""
    event: str
    post_type: str | None = None
    digest: str | None = None
    schedule_at: datetime | None = None
    fb_post_id: str | None = None
    permalink: str | None = None
    error: str | None = None
    origin: str = "admin"
    at: datetime | None = None


def all_events(db: Database) -> list[PublishEvent]:
    """Every publish event, oldest first, as the admin's function reads them."""
    events = []
    for row in db.rows("fb_publish_events", columns=EVENT_COLUMNS, order="at.asc,id.asc"):
        try:
            events.append(PublishEvent.model_validate(row))
        except ValidationError:
            # Skipping it could hide a post that already went out.
            raise DatabaseError(
                f"Publish event {row.get('id')} in the database cannot be read, so fbposter "
                "cannot tell whether this post went out already."
            ) from None
    return events


def blocking(events: list[PublishEvent], post: DbPost, digest: str) -> PublishEvent | None:
    """The earlier attempt that makes publishing this post risky, if there is one: the same
    content already published or scheduled (and not deleted since), or an attempt with no clear
    outcome for the same content or the same post. A fixed typo does not make an unclear first
    try safe.

    The same rules, in the same order, as blockingEvent in _shared/facebook/publish.ts.
    """
    deleted = {
        event.fb_post_id for event in events if event.event == "deleted" and event.fb_post_id
    }
    earliest = datetime.min.replace(tzinfo=UTC)
    # The last event of each attempt, the attempt whose last event is oldest first.
    latest: dict[str, PublishEvent] = {}
    for event in sorted(events, key=lambda item: item.at or earliest):
        if event.event == "deleted":
            continue
        latest.pop(event.attempt_id, None)
        latest[event.attempt_id] = event
    attempts = list(latest.values())

    def same_post(event: PublishEvent) -> bool:
        return event.post_id == post.id if event.post_id else event.post_name == post.name

    latest_for_post = next((event for event in reversed(attempts) if same_post(event)), None)
    for event in reversed(attempts):
        same_content = event.digest == digest
        if event.event in ("published", "scheduled"):
            if same_content and event.fb_post_id not in deleted:
                return event
        elif event.event in ("attempt", "unknown") and (same_content or event is latest_for_post):
            return event
    return None


def claim(db: Database, post: DbPost, *, also_unknown: bool = False) -> DbPost | None:
    """Mark the post as being published, if it is still waiting and nobody changed it since it
    was read. None: it changed, or someone else got there first."""
    statuses = (*WAITING, "unknown") if also_unknown else WAITING
    if post.updated_at is None:
        raise DatabaseError(f"The post {post.name} in the database has no updated_at.")
    rows = db.update(
        "fb_posts",
        {
            "id": f"eq.{post.id}",
            "status": f"in.({','.join(statuses)})",
            "updated_at": f"eq.{post.updated_at.isoformat()}",
        },
        {"status": "publishing"},
    )
    return _post(rows[0]) if rows else None


def release(db: Database, post: DbPost, status: str) -> None:
    """Give back a claim when nothing was sent: the post goes back to `status`."""
    db.update(
        "fb_posts",
        {"id": f"eq.{post.id}", "status": "eq.publishing"},
        {"status": status},
        returning=False,
    )


def log_event(
    db: Database,
    post: DbPost,
    *,
    attempt_id: str,
    event: str,
    at: datetime,
    origin: str = "fbposter",
    **extra: str | None,
) -> None:
    db.insert(
        "fb_publish_events",
        {
            "post_id": post.id,
            "post_name": post.name,
            "attempt_id": attempt_id,
            "event": event,
            "post_type": post.post_type.value,
            "digest": post.digest,
            "schedule_at": post.schedule_at.isoformat() if post.schedule_at else None,
            "fb_post_id": extra.get("fb_post_id"),
            "permalink": extra.get("permalink"),
            "error": extra.get("error"),
            "origin": origin,
            "at": at.isoformat(),
        },
    )


def finish(db: Database, post: DbPost, values: dict[str, Any]) -> None:
    """Write how publishing ended onto the post."""
    db.update(
        "fb_posts",
        {"id": f"eq.{post.id}", "status": "eq.publishing"},
        values,
        returning=False,
    )


def log_deleted(db: Database, fb_post_id: str, *, at: datetime) -> None:
    """A post was deleted from the Page: its content may be published again. As the admin's
    function does: a `deleted` event, the row marked deleted, and the old post forgotten."""
    row = db.first(
        "fb_posts", columns="id,name", filters={"fb_post_id": f"eq.{fb_post_id}"}, order="id"
    )
    db.insert(
        "fb_publish_events",
        {
            "post_id": row["id"] if row else None,
            "post_name": str(row.get("name") or "") if row else "",
            "attempt_id": new_attempt(),
            "event": "deleted",
            "fb_post_id": fb_post_id,
            "origin": "fbposter",
            "at": at.isoformat(),
        },
    )
    if row:
        db.update("fb_posts", {"id": f"eq.{row['id']}"}, {"status": "deleted"}, returning=False)
    db.delete("fb_archive_posts", {"id": f"eq.{fb_post_id}"})


def new_attempt() -> str:
    return str(uuid.uuid4())
