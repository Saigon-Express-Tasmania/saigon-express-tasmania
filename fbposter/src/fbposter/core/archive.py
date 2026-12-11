"""A local copy of the Page's old posts: their texts, reactions and photos. Only reads the Page.

In database mode the posts are also kept in the shared fb_archive_posts table, which the admin
fills too, and read from there.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from fbposter.core.config import Paths
from fbposter.core.errors import SeedError
from fbposter.core.graph import GraphClient
from fbposter.core.models import OldPost

if TYPE_CHECKING:
    from fbposter.core.db import Remote

ARCHIVE_COLUMNS = "id,message,created_time,permalink,reactions,comments,shares,photos,fetched_at"

DEFAULT_MONTHS = 24
MAX_PHOTO_BYTES = 25 * 1024 * 1024


@dataclass(frozen=True)
class FetchResult:
    posts: int
    new_posts: int
    new_photos: int
    failed_photos: int


def load_posts(paths: Paths, remote: Remote | None = None) -> list[OldPost]:
    """The saved posts, newest first: from the database in database mode when it has any."""
    if remote is not None:
        rows = remote.db.select(
            "fb_archive_posts", columns=ARCHIVE_COLUMNS, order="created_time.desc.nullslast,id"
        )
        posts = []
        for row in rows:
            link = row.get("permalink") or f"https://www.facebook.com/{row.get('id')}"
            try:
                posts.append(OldPost.model_validate({**row, "permalink": link}))
            except ValidationError:
                continue
        if posts:
            return posts
    try:
        lines = paths.archive_posts.read_text(encoding="utf-8").splitlines()
        return [OldPost.model_validate_json(line) for line in lines if line.strip()]
    except FileNotFoundError:
        return []
    except (OSError, ValueError, ValidationError):
        raise SeedError(
            f"Cannot read {paths.archive_posts}. Delete it and fetch the old posts again."
        ) from None


def photo_file(paths: Paths, photo_id: str) -> Path:
    return paths.archive_images / f"{photo_id}.jpg"


def fetch_old_posts(
    client: GraphClient,
    page_id: str,
    paths: Paths,
    *,
    months: int | None = DEFAULT_MONTHS,
    now: datetime | None = None,
    on_step: Callable[[str], None] = lambda step: None,
    remote: Remote | None = None,
) -> FetchResult:
    """Save the posts of the last `months` months (None: all of them) and the photos we miss."""
    oldest = None
    if months is not None:
        oldest = (now or datetime.now(UTC)) - timedelta(days=round(months * 30.44))
    saved = {post.id: post for post in load_posts(paths)}
    known = len(saved)
    addresses: dict[str, str] = {}
    fresh: list[OldPost] = []
    on_step("Reading old posts")
    for number, (post, photos) in enumerate(client.old_posts(page_id), start=1):
        if oldest and post.created_time and post.created_time < oldest:
            break
        # Posts we have are read again too, because their reactions change.
        saved[post.id] = post
        fresh.append(post)
        addresses |= photos
        if number % 50 == 0:
            on_step(f"Reading old posts: {number} so far")
    _save_posts(paths, list(saved.values()))
    if remote is not None:
        remote.db.upsert(
            "fb_archive_posts",
            [archive_row(post, now or datetime.now(UTC)) for post in fresh],
            on_conflict="id",
        )

    missing = {
        photo_id: url
        for photo_id, url in addresses.items()
        if not photo_file(paths, photo_id).is_file()
    }
    done = 0
    downloaded = 0
    # A client of its own: the Page token must never go to the servers that hold the photos.
    with httpx.Client(timeout=60.0) as http, ThreadPoolExecutor(4) as pool:
        files = [(url, photo_file(paths, photo_id)) for photo_id, url in missing.items()]
        for ok in pool.map(lambda item: _download(http, *item), files):
            done += 1
            downloaded += ok
            if done % 10 == 0 or done == len(files):
                on_step(f"Saving photos: {done} of {len(files)}")
    return FetchResult(
        posts=len(saved),
        new_posts=len(saved) - known,
        new_photos=downloaded,
        failed_photos=len(missing) - downloaded,
    )


def archive_row(post: OldPost, fetched_at: datetime) -> dict[str, Any]:
    """A post as a row of fb_archive_posts."""
    return {
        "id": post.id,
        "message": post.message,
        "created_time": post.created_time.isoformat() if post.created_time else None,
        "permalink": post.permalink,
        "reactions": post.reactions,
        "comments": post.comments,
        "shares": post.shares,
        "photos": list(post.photos),
        "fetched_at": fetched_at.isoformat(),
    }


def _save_posts(paths: Paths, posts: list[OldPost]) -> None:
    earliest = datetime.min.replace(tzinfo=UTC)
    posts.sort(key=lambda post: post.created_time or earliest, reverse=True)
    paths.archive_posts.parent.mkdir(parents=True, exist_ok=True)
    temporary = paths.archive_posts.with_suffix(".tmp")
    text = "".join(f"{post.model_dump_json()}\n" for post in posts)
    temporary.write_text(text, encoding="utf-8", newline="\n")
    os.replace(temporary, paths.archive_posts)


def _download(http: httpx.Client, url: str, target: Path) -> bool:
    """Save one photo. A failure is not fatal: the next fetch tries it again."""
    parts = urlsplit(url)
    if parts.scheme != "https" or not (parts.hostname or "").endswith(".fbcdn.net"):
        return False
    content = b""
    try:
        with http.stream("GET", url) as response:
            kind = response.headers.get("content-type", "")
            if response.status_code != 200 or not kind.startswith("image/"):
                return False
            for chunk in response.iter_bytes():
                content += chunk
                if len(content) > MAX_PHOTO_BYTES:
                    return False
    except httpx.HTTPError:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_bytes(content)
    os.replace(temporary, target)
    return True
