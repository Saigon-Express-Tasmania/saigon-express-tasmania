"""Data passed between the core modules and the two front ends. None of it holds a token."""

from __future__ import annotations

import json
from datetime import datetime
from enum import StrEnum
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict


class _Frozen(BaseModel):
    model_config = ConfigDict(frozen=True)


class PostType(StrEnum):
    TEXT = "text"
    LINK = "link"
    PHOTO = "photo"
    PHOTOS = "photos"


class DraftStatus(StrEnum):
    DRAFT = "draft"
    SCHEDULED = "scheduled"
    PUBLISHED = "published"
    DELETED = "deleted"
    # Only posts in the shared database have these.
    FAILED = "failed"
    PUBLISHING = "publishing"
    UNKNOWN = "unknown"
    REJECTED = "rejected"


class Outcome(StrEnum):
    DRY_RUN = "dry_run"
    PUBLISHED = "published"
    SCHEDULED = "scheduled"


class Issue(_Frozen):
    """One problem found in a draft. Warnings do not stop it from being published."""

    code: str
    message: str
    field: str | None = None
    severity: Literal["error", "warning"] = "error"


class ImageRef(_Frozen):
    """An image as written in the draft: either a local file or a URL."""

    source: str
    path: Path | None = None
    url: str | None = None


class Draft(_Frozen):
    path: Path
    type: PostType
    message: str = ""
    link: str | None = None
    images: tuple[ImageRef, ...] = ()
    schedule: datetime | None = None
    # Hash of the content (text, link, image bytes), without the schedule.
    digest: str
    warnings: tuple[Issue, ...] = ()

    @property
    def name(self) -> str:
        return self.path.name


class GraphCall(_Frozen):
    """One write request. `path` is relative to the API version; the client adds the token."""

    method: Literal["POST"] = "POST"
    path: str
    data: dict[str, str]
    file: Path | None = None

    def describe(self) -> dict[str, Any]:
        result: dict[str, Any] = {"method": self.method, "path": f"/{self.path}", "data": self.data}
        if self.file is not None:
            result["file"] = {"field": "source", "path": str(self.file)}
        return result


class PublishPlan(_Frozen):
    """Every request needed for one draft, in order. Uploads only exist for multi-photo posts."""

    draft: Draft
    uploads: tuple[GraphCall, ...] = ()
    final: GraphCall

    def final_with(self, media_ids: list[str]) -> GraphCall:
        """The last request, with the real IDs of the uploaded photos filled in."""
        if len(media_ids) != len(self.uploads):
            raise ValueError("one media ID is needed for each upload")
        return self.final.model_copy(
            update={"data": {**self.final.data, **attached_media(media_ids)}}
        )

    def describe(self) -> list[dict[str, Any]]:
        return [call.describe() for call in (*self.uploads, self.final)]


def attached_media(media_ids: list[str]) -> dict[str, str]:
    return {
        f"attached_media[{index}]": json.dumps({"media_fbid": media_id})
        for index, media_id in enumerate(media_ids)
    }


class PostResult(_Frozen):
    outcome: Outcome
    draft: str
    type: PostType
    schedule: datetime | None = None
    post_id: str | None = None
    permalink: str | None = None
    archived_to: Path | None = None
    requests: list[dict[str, Any]] = []
    warnings: tuple[str, ...] = ()


class PagePost(_Frozen):
    """A post that is already on the Page, or waiting in its schedule."""

    id: str
    message: str = ""
    created_time: datetime | None = None
    scheduled_time: datetime | None = None
    permalink: str
    # None for a scheduled post, which has none yet.
    reactions: int | None = None
    comments: int | None = None
    shares: int | None = None


class OldPost(_Frozen):
    """A published post as saved in data/archive/posts.jsonl."""

    id: str
    message: str = ""
    created_time: datetime | None = None
    permalink: str
    reactions: int = 0
    comments: int = 0
    shares: int = 0
    # Photo IDs. Each one is a file in data/archive/images/, named after its ID.
    photos: tuple[str, ...] = ()


class PageInfo(_Frozen):
    id: str
    name: str


class TokenInfo(_Frozen):
    """What /debug_token said. `available` is False when Meta refused to answer."""

    available: bool
    is_page: bool = False
    expires_at: datetime | None = None
    never_expires: bool = False
    data_access_expires_at: datetime | None = None
    scopes: tuple[str, ...] = ()
    missing_scopes: tuple[str, ...] = ()

    def summary(self) -> str:
        if not self.available:
            return "valid (expiry and permissions unavailable)"
        if self.never_expires:
            expiry = "valid, does not expire"
        elif self.expires_at is not None:
            expiry = f"valid until {self.expires_at.astimezone():%Y-%m-%d %H:%M}"
        else:
            expiry = "valid"
        if self.missing_scopes:
            return f"{expiry}; missing {', '.join(self.missing_scopes)}"
        return expiry


class CheckResult(_Frozen):
    page: PageInfo
    token: TokenInfo
    api_version: str


def post_permalink(post_id: str) -> str:
    return f"https://www.facebook.com/{post_id}"


def describe_schedule(when: datetime) -> str:
    """The time as written in the draft, plus this computer's time when that differs."""
    offset = when.strftime("%z")
    text = f"{when:%a %d %b %Y, %H:%M} (UTC{offset[:3]}:{offset[3:5]})"
    local = when.astimezone()
    if local.utcoffset() != when.utcoffset():
        text += f", {local:%a %d %b, %H:%M} on this computer"
    return text
