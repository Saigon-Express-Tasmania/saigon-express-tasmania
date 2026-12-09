"""What we know about old images and posts, used as seeds for new ones.

Claude describes each picture once. The descriptions are kept in seeds/descriptions.jsonl, which is
in git, and nothing but `seeds redo` ever makes one again: not a renamed file, not a re-compressed
copy from Facebook, and not a change to the prompt or the model below.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable, Iterable
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from PIL.Image import Image
from pydantic import BaseModel, Field, ValidationError

from fbposter.core.archive import load_posts
from fbposter.core.claude import Claude, Cost, image_part, price, text_part
from fbposter.core.config import Paths, Settings
from fbposter.core.errors import AnswerError, ClaudeError, DeclinedError, SeedError
from fbposter.core.history import append_line, only_one
from fbposter.core.images import (
    IMAGE_SUFFIXES,
    Look,
    UnreadableImage,
    facebook_photo_id,
    look_at,
    open_image,
    shrink,
    to_jpeg,
)
from fbposter.core.models import OldPost

Step = Callable[[str], None]

BUSY = "fbposter is already updating seeds or generating posts. Wait for it to finish."

# Claude charges by size: 756 pixels is 729 tokens, and still enough to read a poster's headline.
SEND_PIXELS = 756
HINT_CHARACTERS = 300
WORKERS = 4
# Per image, for the estimate: the image, the instructions with the answer's shape, and the answer
# with the thinking before it. The first full run cost twice the estimate with 350 out.
INPUT_TOKENS = 1_700
OUTPUT_TOKENS = 1_000
# The style guide's longest answer, thinking included. The estimate counts all of it.
PLAYBOOK_TOKENS = 16_000

INSTRUCTIONS = (
    "Catalogue this picture from a Vietnamese restaurant's Facebook page, so that a designer can "
    "pick it from a list without seeing it. A few words per field."
)


class Description(BaseModel):
    """Claude's answer about one picture."""

    kind: Literal["poster", "food", "drink", "people", "venue", "other"]
    dishes: list[str] = Field(description="Dishes or drinks shown, by their usual names.")
    shows: str = Field(description="What is in the picture, at most 15 words.")
    layout: str = Field(description="Composition and typography, at most 12 words.")
    colours: list[str] = Field(description="Up to 3 main colours.")
    mood: str = Field(description="1 to 3 words.")
    occasion: str = Field(description="Holiday, season or event, else empty.")
    headline: str = Field(description="The largest words, copied exactly, else empty.")
    has_offer: bool = Field(description="Shows a price, discount, date, phone number or QR code.")
    has_people: bool = Field(description="A person, even partly, such as a face or hands.")
    good_style: bool = Field(description="A polished design worth imitating.")
    good_dish: bool = Field(
        description="One main dish, realistic, large and unobstructed: shows how it should look."
    )


class Record(BaseModel):
    """One line of descriptions.jsonl. A later line with the same ID replaces an earlier one."""

    id: str
    name: str
    sha256: str
    photo_ids: tuple[str, ...] = ()
    look: Look | None = None
    at: datetime
    model: str | None = None
    description: Description | None = None
    # Why there is no description.
    skipped: str | None = None


@dataclass(frozen=True)
class SeedFile:
    path: Path
    sha256: str
    photo_id: str | None
    look: Look | None


@dataclass
class Picture:
    """One picture, which may exist as several files."""

    files: list[SeedFile]
    record: Record | None = None

    @property
    def best(self) -> SeedFile:
        """The largest version."""
        return max(self.files, key=lambda item: item.look.width if item.look else 0)


@dataclass
class Seed:
    """A described picture that is on this computer, with how its posts did."""

    id: str
    path: Path
    description: Description
    reactions: int = 0
    last_posted: datetime | None = None


@dataclass
class Library:
    pictures: list[Picture] = field(default_factory=list)
    posts: list[OldPost] = field(default_factory=list)
    described: int = 0
    skipped: int = 0
    has_playbook: bool = False

    @property
    def new(self) -> list[Picture]:
        return [picture for picture in self.pictures if picture.record is None]

    def seeds(self) -> list[Seed]:
        """Every picture a new post can use."""
        posts: dict[str, list[OldPost]] = {}
        for post in self.posts:
            for photo_id in post.photos:
                posts.setdefault(photo_id, []).append(post)
        found = []
        for picture in self.pictures:
            if picture.record is None or picture.record.description is None:
                continue
            ids = {*picture.record.photo_ids, *(item.photo_id for item in picture.files)}
            used_in = {post.id: post for item in ids if item for post in posts.get(item, [])}
            times = [post.created_time for post in used_in.values() if post.created_time]
            found.append(
                Seed(
                    id=picture.record.id,
                    path=picture.best.path,
                    description=picture.record.description,
                    reactions=max((post.reactions for post in used_in.values()), default=0),
                    last_posted=max(times, default=None),
                )
            )
        return found


@dataclass(frozen=True)
class UpdatePlan:
    """What an update would send to Claude, for the user to agree to."""

    images: int
    playbook_posts: int
    usd: float

    @property
    def empty(self) -> bool:
        return not self.images and not self.playbook_posts

    def describe(self) -> str:
        parts = []
        if self.images:
            parts.append(f"describe {self.images} new image{'s' if self.images != 1 else ''}")
        if self.playbook_posts:
            parts.append(f"write a style guide from {self.playbook_posts} old posts")
        cost = f"about US${self.usd:.2f}" if self.usd >= 0.01 else "less than US$0.01"
        return f"Claude will {' and '.join(parts)}. Estimated cost: {cost}."


# Reading what is there


def load_records(paths: Paths) -> dict[str, Record]:
    try:
        lines = paths.descriptions.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return {}
    except (OSError, UnicodeDecodeError):
        raise SeedError(f"Cannot read {paths.descriptions}") from None
    records = {}
    for number, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            record = Record.model_validate_json(line)
        except ValidationError:
            # Skipping it would describe, and pay for, that picture again.
            raise SeedError(
                f"Line {number} of {paths.descriptions} is damaged. Repair that line, or restore "
                "the file from git."
            ) from None
        records[record.id] = record
    return records


def scan(paths: Paths, settings: Settings, *, on_step: Step = lambda step: None) -> Library:
    """Match every image file with its description. Never contacts Claude."""
    records = load_records(paths)
    matcher = _Matcher(records.values())
    made_here = _generated_looks(paths)
    by_record: dict[str, Picture] = {}
    new: list[Picture] = []
    for item in _read_files(paths, settings, on_step):
        record = matcher.find(item)
        if record is not None:
            picture = by_record.setdefault(record.id, Picture([], record))
        else:
            # The same new picture can be in the folder twice, or both there and on the Page.
            picture = next((other for other in new if _same(item, other.files)), Picture([]))
            if not picture.files:
                new.append(picture)
        picture.files.append(item)
    for picture in [item for item in new if _made_here(item, made_here)]:
        # Saved, so that it is still known when data/ is gone.
        picture.record = _record(picture, skipped="made by fbposter")
        records[picture.record.id] = picture.record
        _save(paths, picture.record)
    described = sum(record.description is not None for record in records.values())
    return Library(
        pictures=[*by_record.values(), *new],
        posts=load_posts(paths),
        described=described,
        skipped=len(records) - described,
        has_playbook=paths.playbook.is_file(),
    )


class _Matcher:
    """Finds the description that belongs to a file."""

    def __init__(self, records: Iterable[Record]) -> None:
        self._records = list(records)
        self._by_content = {record.sha256: record for record in self._records}
        self._by_photo = {item: record for record in self._records for item in record.photo_ids}

    def find(self, item: SeedFile) -> Record | None:
        found = self._by_content.get(item.sha256) or self._by_photo.get(item.photo_id or "")
        if found is not None or item.look is None:
            return found
        looks = (record for record in self._records if record.look is not None)
        return next((record for record in looks if record.look.same_as(item.look)), None)


def _same(item: SeedFile, others: list[SeedFile]) -> bool:
    return any(
        item.sha256 == other.sha256
        or (item.photo_id is not None and item.photo_id == other.photo_id)
        or (item.look is not None and other.look is not None and item.look.same_as(other.look))
        for other in others
    )


def seed_folder(paths: Paths, settings: Settings) -> Path:
    return (paths.home / settings.seed_images_dir).resolve()


def _read_files(paths: Paths, settings: Settings, on_step: Step) -> list[SeedFile]:
    """Every image file with its hash and look. Unchanged files come from the saved index."""
    files = [
        path
        for folder in (seed_folder(paths, settings), paths.archive_images)
        if folder.is_dir()
        for path in sorted(folder.rglob("*"))
        if path.suffix.lower() in IMAGE_SUFFIXES and path.is_file()
    ]
    index = _load_index(paths)
    fresh: dict[str, dict] = {}
    result = []
    for number, path in enumerate(files, start=1):
        stat = path.stat()
        stamp = [stat.st_size, stat.st_mtime_ns]
        entry = index.get(str(path))
        if entry is None or entry["stamp"] != stamp:
            if number % 25 == 0:
                on_step(f"Looking at image files: {number} of {len(files)}")
            entry = {"stamp": stamp, **_measure(path)}
        fresh[str(path)] = entry
        in_archive = path.parent == paths.archive_images
        result.append(
            SeedFile(
                path=path,
                sha256=entry["sha256"],
                photo_id=path.stem if in_archive else facebook_photo_id(path.name),
                look=Look(**entry["look"]) if entry["look"] else None,
            )
        )
    if fresh != index:
        _write(paths.seed_index, json.dumps(fresh))
    return result


def _measure(path: Path) -> dict:
    content = path.read_bytes()
    try:
        look = look_at(open_image(content))
    except UnreadableImage:
        look = None
    return {
        "sha256": hashlib.sha256(content).hexdigest(),
        "look": {"thumbnail": look.thumbnail, "width": look.width, "height": look.height}
        if look
        else None,
    }


def _load_index(paths: Paths) -> dict[str, dict]:
    try:
        index = json.loads(paths.seed_index.read_text(encoding="utf-8"))
        return index if isinstance(index, dict) else {}
    except (OSError, ValueError):
        # Only a saving of time: without it, every file is measured again.
        return {}


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.tmp")
    temporary.write_text(text, encoding="utf-8", newline="\n")
    os.replace(temporary, path)


# Updating


def plan_update(
    library: Library, settings: Settings, *, limit: int | None = None, playbook: bool = False
) -> UpdatePlan:
    images = len(library.new) if limit is None else min(limit, len(library.new))
    usd = images * price(settings.seed_model, INPUT_TOKENS, OUTPUT_TOKENS)
    posts = []
    if playbook or not library.has_playbook:
        posts = _playbook_posts(library.posts)
        if posts:
            characters = sum(len(_post_text(post)) for post in posts)
            usd += price(settings.claude_model, characters // 3, PLAYBOOK_TOKENS)
    return UpdatePlan(images=images, playbook_posts=len(posts), usd=usd)


@dataclass(frozen=True)
class UpdateResult:
    described: int
    playbook: bool
    usd: float

    def describe(self) -> str:
        parts = []
        if self.described:
            parts.append(f"{self.described} image{'s' if self.described != 1 else ''} described")
        if self.playbook:
            parts.append("style guide written")
        return f"Done: {', '.join(parts) or 'nothing was new'}. Cost: US${self.usd:.2f}."


def run_update(
    paths: Paths, settings: Settings, plan: UpdatePlan, *, on_step: Step = lambda step: None
) -> UpdateResult:
    """Carry out a plan that the user agreed to."""
    cost = Cost(paths.costs)
    with Claude(settings.require_claude(), model=settings.claude_model, cost=cost) as claude:
        described = 0
        if plan.images:
            described = describe_new(paths, settings, claude, limit=plan.images, on_step=on_step)
        if plan.playbook_posts:
            write_playbook(paths, claude, on_step=on_step)
    return UpdateResult(described=described, playbook=bool(plan.playbook_posts), usd=cost.usd)


def describe_new(
    paths: Paths,
    settings: Settings,
    claude: Claude,
    *,
    limit: int,
    on_step: Step = lambda step: None,
) -> int:
    """Describe up to `limit` new pictures and save each answer as it arrives. Returns how many."""
    with only_one(paths.ai_lock, BUSY):
        # Looked up again inside the lock, in case another run has just finished.
        library = scan(paths, settings, on_step=on_step)
        hints = {photo: post.message for post in library.posts for photo in post.photos}
        return _describe_all(paths, settings, claude, library.new[:limit], hints, on_step)


def _describe_all(
    paths: Paths,
    settings: Settings,
    claude: Claude,
    pictures: list[Picture],
    hints: dict[str, str],
    on_step: Step,
) -> int:
    done = 0
    failure: ClaudeError | None = None
    waiting: set[Future[Record]] = set()

    def finish(future: Future[Record], report: Step = on_step) -> None:
        nonlocal done, failure
        waiting.discard(future)
        try:
            record = future.result()
        except CancelledError:
            return
        except ClaudeError as error:
            # Claude cannot be reached or paid: the rest would fail the same way.
            failure = failure or error
            for other in waiting:
                other.cancel()
            return
        _save(paths, record)
        done += 1
        report(f"Describing images: {done} of {len(pictures)}")

    with ThreadPoolExecutor(WORKERS) as pool:
        for picture in pictures:
            hint = next((hints[f.photo_id] for f in picture.files if f.photo_id in hints), "")
            waiting.add(pool.submit(_describe, claude, settings.seed_model, picture, hint))
        try:
            for future in as_completed(list(waiting)):
                finish(future)
        except BaseException:
            # Stopped by the user: keep the answers that are already paid for.
            for future in waiting:
                future.cancel()
            pool.shutdown()
            for future in list(waiting):
                finish(future, lambda step: None)
            raise
    if failure is not None:
        failure.message += (
            f" {done} image{'s were' if done != 1 else ' was'} described and saved, "
            f"{len(pictures) - done} are left. Run it again to continue."
        )
        raise failure
    return done


def _describe(claude: Claude, model: str, picture: Picture, hint: str) -> Record:
    """Ask about one picture. Anything that would go wrong again is saved as skipped."""
    try:
        image = open_image(picture.best.path)
    except UnreadableImage:
        return _record(picture, skipped="not a readable image")
    for attempt in (1, 2):
        try:
            return _record(picture, model=model, description=ask_about(claude, model, image, hint))
        except DeclinedError:
            return _record(picture, model=model, skipped="Claude declined to describe it")
        except AnswerError:
            if attempt == 2:
                return _record(picture, model=model, skipped="no usable answer")
    raise AssertionError("unreachable")


def ask_about(claude: Claude, model: str, image: Image, hint: str = "") -> Description:
    """One request: a small copy of the image, a short question and a short answer."""
    content = [image_part(to_jpeg(shrink(image, SEND_PIXELS), quality=80)), text_part(INSTRUCTIONS)]
    hint = " ".join(hint.split())[:HINT_CHARACTERS]
    if hint:
        content.append(text_part(f"It was posted with this text, which may name the dish: {hint}"))
    return claude.ask(
        Description,
        content,
        model=model,
        effort="low",
        max_tokens=3_000,
        step="describing old pictures",
    )


def _record(
    picture: Picture,
    *,
    model: str | None = None,
    description: Description | None = None,
    skipped: str | None = None,
) -> Record:
    best = picture.best
    return Record(
        id=best.sha256[:10],
        name=best.path.name,
        sha256=best.sha256,
        photo_ids=tuple(sorted({item.photo_id for item in picture.files if item.photo_id})),
        look=best.look,
        at=datetime.now(UTC).replace(microsecond=0),
        model=model,
        description=description,
        skipped=skipped,
    )


def _generated_looks(paths: Paths) -> list[tuple[str, Look]]:
    """Hash and look of every picture fbposter generated.

    They come back from the Page as old posts, but do not show what our food really looks like.
    """
    looks = []
    for path in paths.generated.glob("*.json"):
        try:
            info = json.loads(path.read_text(encoding="utf-8"))
            # Older records have one image; newer ones a list, which can be empty.
            images = [info["image"]] if info.get("image") else []
            images += info.get("images") or []
            looks += [(image["sha256"], Look(**image["look"])) for image in images]
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return looks


def _made_here(picture: Picture, made_here: list[tuple[str, Look]]) -> bool:
    return any(
        item.sha256 == sha256 or (item.look is not None and item.look.same_as(look))
        for item in picture.files
        for sha256, look in made_here
    )


def _save(paths: Paths, record: Record) -> None:
    try:
        append_line(paths.descriptions, record.model_dump_json(exclude_none=True))
    except OSError as error:
        raise SeedError(f"Could not write {paths.descriptions}: {error.strerror}") from None


def find_picture(library: Library, name: str) -> Picture:
    """By ID, file name or Facebook photo ID."""
    for picture in library.pictures:
        names = {item.path.name.lower() for item in picture.files}
        names |= {item.photo_id for item in picture.files if item.photo_id}
        if picture.record is not None:
            names |= {picture.record.id, picture.record.name.lower()}
        if name.lower() in names:
            return picture
    raise SeedError(f"No image called {name} in the seed folder or the saved posts.")


def describe_again(paths: Paths, settings: Settings, claude: Claude, name: str) -> Record:
    """The only way to describe a picture a second time."""
    with only_one(paths.ai_lock, BUSY):
        library = scan(paths, settings)
        picture = find_picture(library, name)
        hints = {photo: post.message for post in library.posts for photo in post.photos}
        hint = next((hints[f.photo_id] for f in picture.files if f.photo_id in hints), "")
        record = _describe(claude, settings.seed_model, picture, hint)
        if picture.record is not None:
            # Replaces the earlier line, even if a larger copy of the file has turned up since.
            record = record.model_copy(update={"id": picture.record.id})
        _save(paths, record)
        return record


# The style guide made from old posts

PLAYBOOK_CHARACTERS = 180_000
BEST_POSTS = 15

PLAYBOOK_SYSTEM = """You study the past Facebook posts of Saigon Express, a group of Vietnamese \
restaurants in Hobart, Tasmania. Your notes are the only thing the person who writes the next \
posts will see of them, so they must be specific enough to write in the same voice.

The posts are old. Their prices, offers, dates, opening hours and events no longer apply: describe \
how such posts were written, never the details themselves."""

PLAYBOOK_TASK = f"""Write the guide, at most 600 words of Markdown, with these sections (## \
headings): Voice, Length and structure, Emoji and hashtags, Themes (with roughly how often each \
appears), What got the most reactions, comments and shares, What did poorly, Avoid repeating \
(phrases and ideas that are worn out).

Then pick up to {BEST_POSTS} posts that show the voice at its best and still make sense today, so \
no old offers or events. Give their IDs, best first. They are added word for word below your \
guide, so do not quote them in it."""


class Playbook(BaseModel):
    guide: str = Field(description="The guide in Markdown.")
    best_posts: list[str] = Field(description="Post IDs, best first.")


def write_playbook(paths: Paths, claude: Claude, *, on_step: Step = lambda step: None) -> None:
    """Condense the saved posts into seeds/playbook.md."""
    with only_one(paths.ai_lock, BUSY):
        posts = {post.id: post for post in _playbook_posts(load_posts(paths))}
        if not posts:
            raise SeedError("There are no saved posts with text yet. Fetch the old posts first.")
        on_step(f"Writing the style guide from {len(posts)} old posts")
        listing = "\n\n".join(_post_text(post) for post in posts.values())
        answer = claude.ask(
            Playbook,
            [text_part(f"<old_posts>\n{listing}\n</old_posts>"), text_part(PLAYBOOK_TASK)],
            system=PLAYBOOK_SYSTEM,
            max_tokens=PLAYBOOK_TOKENS,
            step="style guide",
        )
        best = [posts[post_id] for post_id in dict.fromkeys(answer.best_posts) if post_id in posts]
        examples = "\n\n".join(
            f"### {post.reactions} reactions\n\n{post.message.strip()}"
            for post in best[:BEST_POSTS]
        )
        today = f"{datetime.now():%Y-%m-%d}"
        _write(
            paths.playbook,
            f"<!-- Made from {len(posts)} old posts by `fbposter seeds update` on {today}. You can "
            "edit it: it is only replaced when you run `seeds update --playbook`. -->\n\n"
            f"{answer.guide.strip()}\n\n## Good posts, word for word\n\n{examples}\n",
        )


def _playbook_posts(posts: list[OldPost]) -> list[OldPost]:
    """Posts with text, each text once. If they are too many: the most liked and the newest."""
    texts: dict[str, OldPost] = {}
    for post in posts:
        key = " ".join(post.message.split()).lower()
        if len(key) >= 20 and (key not in texts or texts[key].reactions < post.reactions):
            texts[key] = post
    liked = sorted(texts.values(), key=_engagement, reverse=True)
    chosen: dict[str, OldPost] = {}
    size = 0
    # load_posts returns the newest first, and `texts` keeps that order.
    for candidates, budget in (
        (liked, PLAYBOOK_CHARACTERS * 2 // 3),
        (texts.values(), PLAYBOOK_CHARACTERS),
    ):
        for post in candidates:
            if post.id in chosen:
                continue
            if size + len(_post_text(post)) > budget:
                break
            size += len(_post_text(post))
            chosen[post.id] = post
    return list(chosen.values())


def _engagement(post: OldPost) -> int:
    """How much a post got people going. A comment or a share takes more than a tap."""
    return post.reactions + post.comments + 2 * post.shares


def _post_text(post: OldPost) -> str:
    when = f"{post.created_time:%B %Y}" if post.created_time else "unknown date"
    return (
        f"[{post.id}] {when}, {post.reactions} reactions, {post.comments} comments, "
        f"{post.shares} shares\n"
        f"{post.message.strip()[:1500]}"
    )
