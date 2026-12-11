"""Load, validate, list and archive the Markdown drafts in drafts/."""

from __future__ import annotations

import difflib
import hashlib
import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

import yaml

from fbposter.core.config import Paths
from fbposter.core.errors import DraftError
from fbposter.core.history import History
from fbposter.core.models import Draft, DraftStatus, ImageRef, Issue, PostType

if TYPE_CHECKING:
    from fbposter.core.posts import DbPost

ALLOWED_KEYS = ("type", "link", "images", "schedule")

# Meta's Posts guide says 10 minutes to 30 days. Its feed reference says 75 days, so 30 is the
# limit both pages agree on.
MIN_SCHEDULE_AHEAD = timedelta(minutes=10)
MAX_SCHEDULE_AHEAD = timedelta(days=30)

# From Meta's Page photos reference.
MAX_IMAGE_BYTES = 4 * 1024 * 1024
PNG_ADVISED_BYTES = 1024 * 1024
IMAGE_SIGNATURES = (
    (b"\xff\xd8\xff", "jpeg"),
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
    (b"BM", "bmp"),
    (b"II*\x00", "tiff"),
    (b"MM\x00*", "tiff"),
)

_FRONT_MATTER = re.compile(r"\A---[ \t]*\n(.*?)^---[ \t]*(?:\n|\Z)(.*)\Z", re.DOTALL | re.MULTILINE)


@dataclass(frozen=True)
class DraftEntry:
    """A file in drafts/, or a post in the shared database, with its status. `draft` is None
    when it has errors."""

    path: Path
    status: DraftStatus
    draft: Draft | None
    issues: list[Issue] = field(default_factory=list)
    archived: bool = False
    # Set for a post in the shared database; `path` is then only its name.
    post: DbPost | None = None


def load_draft(path: Path, paths: Paths, *, now: datetime | None = None) -> Draft:
    """Load a draft that is about to be previewed or published, or raise DraftError."""
    draft, issues = parse_draft(path, paths, now=now)
    if draft is None:
        errors = [issue for issue in issues if issue.severity == "error"]
        lines = "\n".join(f"- {issue.message}" for issue in errors)
        raise DraftError(f"{path.name} is not ready to publish:\n{lines}", errors)
    return draft


def parse_draft(
    path: Path, paths: Paths, *, now: datetime | None = None, check_schedule: bool = True
) -> tuple[Draft | None, list[Issue]]:
    """Validate a draft file and report every problem at once, not only the first."""
    try:
        text = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return None, [Issue(code="draft_not_found", message=f"Draft not found: {path}")]
    except (OSError, UnicodeDecodeError) as error:
        reason = "it is not UTF-8 text" if isinstance(error, UnicodeDecodeError) else error.strerror
        return None, [Issue(code="draft_unreadable", message=f"Cannot read the file: {reason}")]

    match = _FRONT_MATTER.match(text)
    if match is None:
        message = "The file must start with front matter between two lines of ---"
        return None, [Issue(code="front_matter_missing", message=message)]
    meta, issue = _parse_front_matter(match.group(1))
    if issue is not None:
        return None, [issue]

    message = match.group(2).strip()
    issues = _unknown_keys(meta)
    post_type = _parse_type(meta, issues)
    link = _parse_link(meta, issues)
    images = _parse_images(meta, paths, issues)
    schedule = _parse_schedule(meta, issues)
    if schedule is not None and check_schedule:
        problem = schedule_issue(schedule, now or datetime.now(UTC))
        if problem is not None:
            issues.append(problem)
    if post_type is not None:
        _check_type_rules(post_type, message, meta, issues)

    if post_type is None or any(issue.severity == "error" for issue in issues):
        return None, issues
    try:
        digest = _digest(post_type, message, link, images)
    except OSError as error:
        problem = f"Cannot read an image: {error.strerror}"
        return None, [*issues, Issue(code="image_unreadable", field="images", message=problem)]
    draft = Draft(
        path=path,
        type=post_type,
        message=message,
        link=link,
        images=images,
        schedule=schedule,
        digest=digest,
        warnings=tuple(issues),
    )
    return draft, issues


def schedule_issue(schedule: datetime, now: datetime) -> Issue | None:
    """Why Meta would refuse this publish time, or None if it is acceptable."""
    ahead = schedule - now
    if ahead <= timedelta(0):
        code, message = "schedule_past", f"The schedule is in the past: {schedule.isoformat()}"
    elif ahead < MIN_SCHEDULE_AHEAD:
        code = "schedule_too_soon"
        message = (
            f"The schedule is too soon: {schedule.isoformat()}. Meta needs at least 10 minutes' "
            "notice. Pick a later time, or remove the schedule to post now."
        )
    elif ahead > MAX_SCHEDULE_AHEAD:
        code = "schedule_too_far"
        latest = (now + MAX_SCHEDULE_AHEAD).astimezone(schedule.tzinfo)
        message = (
            f"The schedule is too far ahead: {schedule.isoformat()}. Meta accepts up to 30 days, "
            f"so the latest time right now is {latest.isoformat(timespec='minutes')}."
        )
    else:
        return None
    return Issue(code=code, field="schedule", message=message)


def set_schedule(path: Path, when: datetime, *, now: datetime | None = None) -> None:
    """Write `schedule:` into a draft's front matter, replacing any that is there.

    Refused when Meta would refuse the time, so a draft never becomes unpublishable this way.
    """
    if when.utcoffset() is None:
        raise DraftError("The time needs a UTC offset.")
    problem = schedule_issue(when, now or datetime.now(UTC))
    if problem is not None:
        raise DraftError(problem.message)
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as error:
        raise DraftError(f"Cannot read {path.name}.") from error
    match = _FRONT_MATTER.match(text)
    if match is None:
        raise DraftError(f"{path.name} has no front matter.")
    lines = [line for line in match.group(1).splitlines() if not re.match(r"\s*schedule\s*:", line)]
    lines.append(f"schedule: {when.isoformat(timespec='seconds')}")
    front = "\n".join(lines)
    try:
        path.write_text(f"---\n{front}\n---\n{match.group(2)}", encoding="utf-8", newline="\n")
    except OSError as error:
        raise DraftError(f"Could not write {path.name}: {error.strerror}") from None


def resolve_draft(name: str, paths: Paths) -> Path:
    """Turn what the user typed (`post`, `post.md` or a path) into a file in drafts/."""
    drafts = paths.drafts.resolve()
    candidates = [paths.drafts / name, paths.drafts / f"{name}.md", Path(name)]
    for candidate in candidates:
        if not candidate.is_file():
            continue
        path = candidate.resolve()
        if path.parent == paths.published.resolve():
            raise DraftError(
                f"{path.name} has already been published. To post it again, copy it back to "
                f"{paths.drafts}."
            )
        if path.parent != drafts or path.suffix.lower() != ".md":
            raise DraftError(f"Drafts must be .md files directly inside {paths.drafts}")
        return path
    raise DraftError(f"Draft not found: {name} (looked in {paths.drafts})")


def list_drafts(paths: Paths, history: History, *, now: datetime | None = None) -> list[DraftEntry]:
    """Waiting drafts first, then the archived ones, newest first."""
    now = now or datetime.now(UTC)
    entries = []
    for path in sorted(paths.drafts.glob("*.md"), key=lambda item: item.name.lower()):
        draft, issues = parse_draft(path, paths, now=now)
        status = DraftStatus.DRAFT
        # Only still here after publishing if moving the file failed.
        posted = history.posted(draft.digest, now) if draft else None
        if posted in (DraftStatus.PUBLISHED, DraftStatus.SCHEDULED):
            status = posted
        entries.append(DraftEntry(path, status, draft, issues))

    archived = sorted(
        paths.published.glob("*.md"), key=lambda item: item.stat().st_mtime, reverse=True
    )
    for path in archived:
        draft, issues = parse_draft(path, paths, now=now, check_schedule=False)
        status = history.archived_status(path.name, now)
        entries.append(DraftEntry(path, status, draft, issues, archived=True))
    return entries


def archive_name(path: Path, post_id: str) -> str:
    """Includes the post ID, so a reused draft name never overwrites an older file."""
    return f"{path.stem}--{re.sub(r'[^0-9A-Za-z_-]', '_', post_id)}.md"


def archive_draft(path: Path, paths: Paths, name: str) -> Path:
    """Move a published draft to drafts/published/. Raises OSError if it stays locked."""
    paths.published.mkdir(parents=True, exist_ok=True)
    target = paths.published / name
    if target.exists():
        raise FileExistsError(17, "a file with that name is already there", str(target))
    for attempt in range(4):
        try:
            return path.rename(target)
        except PermissionError:
            # On Windows an editor or virus scanner can hold the file for a moment.
            if attempt == 3:
                raise
            time.sleep(0.25)
    raise AssertionError("unreachable")


def _parse_front_matter(source: str) -> tuple[dict[str, Any], Issue | None]:
    try:
        # BaseLoader keeps every value as text, so YAML cannot drop the offset from a date.
        meta = yaml.load(source, Loader=yaml.BaseLoader)
    except yaml.YAMLError as error:
        mark = getattr(error, "problem_mark", None)
        # +2: lines count from 0 and the opening --- is line 1 of the file.
        where = f" on line {mark.line + 2}" if mark is not None else ""
        message = f"The front matter is not valid YAML{where}"
        return {}, Issue(code="front_matter_invalid", message=message)
    if meta in (None, ""):
        return {}, None
    if not isinstance(meta, dict):
        message = "The front matter must be a list of `key: value` lines"
        return {}, Issue(code="front_matter_invalid", message=message)
    return meta, None


def _unknown_keys(meta: dict[str, Any]) -> list[Issue]:
    # An error, not a warning: a misspelled `schedule` would otherwise publish straight away.
    issues = []
    for key in meta:
        if key in ALLOWED_KEYS:
            continue
        close = difflib.get_close_matches(str(key), ALLOWED_KEYS, n=1)
        hint = f"Did you mean '{close[0]}'?" if close else f"Allowed: {', '.join(ALLOWED_KEYS)}."
        message = f"Unknown front matter key '{key}'. {hint}"
        issues.append(Issue(code="unknown_key", field=str(key), message=message))
    return issues


def _parse_type(meta: dict[str, Any], issues: list[Issue]) -> PostType | None:
    allowed = ", ".join(PostType)
    value = meta.get("type")
    if not value:
        message = f"'type' is missing. Use one of: {allowed}."
        issues.append(Issue(code="type_missing", field="type", message=message))
        return None
    try:
        return PostType(value)
    except ValueError:
        message = f"Unknown type '{value}'. Use one of: {allowed}."
        issues.append(Issue(code="type_unknown", field="type", message=message))
        return None


def _parse_link(meta: dict[str, Any], issues: list[Issue]) -> str | None:
    value = meta.get("link")
    if not value:
        return None
    if not isinstance(value, str) or not _is_web_url(value):
        message = f"'link' must be a full http(s) address, not '{value}'"
        issues.append(Issue(code="link_invalid", field="link", message=message))
        return None
    return value


def _parse_images(meta: dict[str, Any], paths: Paths, issues: list[Issue]) -> tuple[ImageRef, ...]:
    value = meta.get("images")
    if not value:
        return ()
    sources = [value] if isinstance(value, str) else value
    if not isinstance(sources, list) or not all(isinstance(item, str) and item for item in sources):
        message = "'images' must be a list of file paths or URLs, like [images/a.jpg]"
        issues.append(Issue(code="images_invalid", field="images", message=message))
        return ()
    images = []
    for source in sources:
        if "://" in source:
            if not _is_web_url(source):
                message = f"Image address must start with http:// or https://: {source}"
                issues.append(Issue(code="image_url_invalid", field="images", message=message))
            images.append(ImageRef(source=source, url=source))
            continue
        # Relative to drafts/, so the path still works once the draft is in drafts/published/.
        path = (paths.drafts / source).resolve()
        issue = _image_file_issue(source, path)
        if issue is not None:
            issues.append(issue)
        images.append(ImageRef(source=source, path=path))
    return tuple(images)


def _image_file_issue(source: str, path: Path) -> Issue | None:
    if not path.is_file():
        message = f"Image not found: {source} (looked for {path})"
        return Issue(code="image_missing", field="images", message=message)
    try:
        size = path.stat().st_size
        with path.open("rb") as file:
            head = file.read(16)
    except OSError as error:
        message = f"Cannot read image {source}: {error.strerror}"
        return Issue(code="image_unreadable", field="images", message=message)
    kind = next((name for magic, name in IMAGE_SIGNATURES if head.startswith(magic)), None)
    if kind is None:
        found = "WebP" if head[:4] == b"RIFF" and head[8:12] == b"WEBP" else "not a known image"
        message = f"{source} is {found}. Meta accepts JPEG, PNG, GIF, BMP and TIFF."
        return Issue(code="image_format", field="images", message=message)
    megabytes = size / 1024 / 1024
    if size > MAX_IMAGE_BYTES:
        message = f"{source} is {megabytes:.1f} MB. Meta accepts photos up to 4 MB."
        return Issue(code="image_too_large", field="images", message=message)
    if kind == "png" and size > PNG_ADVISED_BYTES:
        message = f"{source} is a {megabytes:.1f} MB PNG. Over 1 MB it may look blurry on Facebook."
        return Issue(code="png_large", field="images", message=message, severity="warning")
    return None


def _parse_schedule(meta: dict[str, Any], issues: list[Issue]) -> datetime | None:
    if "schedule" not in meta:
        return None
    value = meta["schedule"]
    example = "2026-12-10T18:00:00+11:00"
    if not value or not isinstance(value, str):
        message = f"'schedule' is empty. Give a time like {example}, or remove the line to post now"
        issues.append(Issue(code="schedule_invalid", field="schedule", message=message))
        return None
    try:
        schedule = datetime.fromisoformat(value)
    except ValueError:
        message = f"'schedule' is not a valid ISO 8601 time: {value}. Example: {example}"
        issues.append(Issue(code="schedule_invalid", field="schedule", message=message))
        return None
    if schedule.utcoffset() is None:
        message = f"'schedule' needs a UTC offset, like {example}. Got: {value}"
        issues.append(Issue(code="schedule_no_offset", field="schedule", message=message))
        return None
    return schedule


def _check_type_rules(
    post_type: PostType, message: str, meta: dict[str, Any], issues: list[Issue]
) -> None:
    def add(code: str, name: str | None, text: str) -> None:
        issues.append(Issue(code=code, field=name, message=text))

    if post_type is PostType.TEXT and not message:
        add("body_missing", None, "A text post needs some text below the front matter")
    if post_type is PostType.LINK:
        if not meta.get("link"):
            add("link_missing", "link", "A link post needs 'link'")
    elif meta.get("link"):
        add("link_unexpected", "link", f"'link' only works with type: link, not {post_type}")

    images = meta.get("images")
    count = 0 if not images else 1 if isinstance(images, str) else len(images)
    if post_type in (PostType.TEXT, PostType.LINK):
        if count:
            add("images_unexpected", "images", f"'images' does not work with type: {post_type}")
    elif count == 0:
        add("images_missing", "images", f"A {post_type} post needs 'images'")
    elif post_type is PostType.PHOTO and count > 1:
        add("images_count", "images", f"type: photo takes 1 image, not {count}. Use type: photos")
    elif post_type is PostType.PHOTOS and count == 1:
        add("images_count", "images", "type: photos needs at least 2 images. Use type: photo")


def _is_web_url(value: str) -> bool:
    try:
        parts = urlsplit(value)
    except ValueError:
        return False
    return (
        parts.scheme in ("http", "https") and bool(parts.hostname) and not re.search(r"\s", value)
    )


def _digest(
    post_type: PostType, message: str, link: str | None, images: tuple[ImageRef, ...]
) -> str:
    digest = hashlib.sha256()
    for part in (post_type.value, message, link or ""):
        digest.update(hashlib.sha256(part.encode()).digest())
    for image in images:
        content = image.path.read_bytes() if image.path else (image.url or "").encode()
        digest.update(hashlib.sha256(content).digest())
    return digest.hexdigest()
