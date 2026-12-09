from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from conftest import NOW, PNG, WriteDraft
from fbposter.core.config import Paths
from fbposter.core.drafts import (
    MAX_IMAGE_BYTES,
    archive_draft,
    archive_name,
    list_drafts,
    load_draft,
    parse_draft,
    resolve_draft,
    set_schedule,
)
from fbposter.core.errors import DraftError
from fbposter.core.history import Event, History
from fbposter.core.models import DraftStatus, PostType

PROJECT = Path(__file__).resolve().parents[1]


def codes(path: Path, paths: Paths) -> list[str]:
    draft, issues = parse_draft(path, paths, now=NOW)
    if any(issue.severity == "error" for issue in issues):
        assert draft is None
    return [issue.code for issue in issues]


def test_text_draft(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft("type: text", "Xin chào!\n\nSecond line [not markup]")
    draft = load_draft(path, paths, now=NOW)
    assert draft.type is PostType.TEXT
    assert draft.message == "Xin chào!\n\nSecond line [not markup]"
    assert draft.schedule is None


def test_windows_file_with_bom_and_crlf(paths: Paths) -> None:
    path = paths.drafts / "bom.md"
    path.write_bytes("---\r\ntype: text\r\n---\r\nPhở\r\nBún\r\n".encode("utf-8-sig"))
    assert load_draft(path, paths, now=NOW).message == "Phở\nBún"


def test_body_may_contain_a_rule(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft("type: text", "Above\n---\nBelow")
    assert load_draft(path, paths, now=NOW).message == "Above\n---\nBelow"


def test_link_draft_with_comment(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft("type: link\nlink: https://example.com/a#b   # for type=link", "")
    assert load_draft(path, paths, now=NOW).link == "https://example.com/a#b"


def test_images_are_relative_to_the_drafts_folder(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft("type: photos\nimages: [images/a.png, https://example.com/b.jpg]")
    local, remote = load_draft(path, paths, now=NOW).images
    assert local.path == (paths.drafts / "images" / "a.png").resolve()
    assert remote.url == "https://example.com/b.jpg"
    assert remote.path is None


@pytest.mark.parametrize(
    ("front_matter", "body", "expected"),
    [
        ("", "Hi", "type_missing"),
        ("type: video", "Hi", "type_unknown"),
        ("type: text", "", "body_missing"),
        ("type: text\nlink: https://example.com", "Hi", "link_unexpected"),
        ("type: text\nimages: [images/a.png]", "Hi", "images_unexpected"),
        ("type: link", "Hi", "link_missing"),
        ("type: link\nlink: example.com", "Hi", "link_invalid"),
        ("type: photo", "Hi", "images_missing"),
        ("type: photo\nimages: [images/a.png, images/b.jpg]", "Hi", "images_count"),
        ("type: photos\nimages: [images/a.png]", "Hi", "images_count"),
        ("type: photo\nimages: [images/none.png]", "Hi", "image_missing"),
        ("type: photo\nimages: ['file:///C:/a.png']", "Hi", "image_url_invalid"),
        ("type: text\nschedlue: 2026-12-10T18:00:00+11:00", "Hi", "unknown_key"),
        ("type: text\nschedule:", "Hi", "schedule_invalid"),
        ("type: text\nschedule: tomorrow", "Hi", "schedule_invalid"),
        ("type: text\nschedule: 2026-12-10T18:00:00", "Hi", "schedule_no_offset"),
        ("type: text\nschedule: 2026-12-01T18:00:00+11:00", "Hi", "schedule_past"),
        ("type: [unclosed", "Hi", "front_matter_invalid"),
    ],
)
def test_validation_errors(
    write_draft: WriteDraft, paths: Paths, front_matter: str, body: str, expected: str
) -> None:
    assert codes(write_draft(front_matter, body), paths) == [expected]


def test_every_problem_is_reported_at_once(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft(
        "type: photo\nimages: [images/none.png]\nschedule: 2020-01-01T00:00:00+00:00"
    )
    with pytest.raises(DraftError) as caught:
        load_draft(path, paths, now=NOW)
    assert "Image not found: images/none.png" in str(caught.value)
    assert "in the past" in str(caught.value)


def test_misspelled_key_gets_a_hint(write_draft: WriteDraft, paths: Paths) -> None:
    _, issues = parse_draft(write_draft("type: photo\nimage: images/a.png"), paths, now=NOW)
    assert "Did you mean 'images'?" in issues[0].message


def test_missing_front_matter(paths: Paths) -> None:
    path = paths.drafts / "plain.md"
    path.write_text("Just text", encoding="utf-8")
    assert codes(path, paths) == ["front_matter_missing"]


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image_format"),
        (b"hello", "image_format"),
        (PNG + b"\x00" * MAX_IMAGE_BYTES, "image_too_large"),
        (PNG + b"\x00" * 1024 * 1024, "png_large"),
    ],
)
def test_image_content_is_checked(
    write_draft: WriteDraft, paths: Paths, content: bytes, expected: str
) -> None:
    (paths.drafts / "images" / "x.png").write_bytes(content)
    assert codes(write_draft("type: photo\nimages: images/x.png"), paths) == [expected]


@pytest.mark.parametrize(
    ("ahead", "expected"),
    [
        (timedelta(minutes=9, seconds=59), ["schedule_too_soon"]),
        (timedelta(minutes=10), []),
        (timedelta(days=30), []),
        (timedelta(days=30, seconds=1), ["schedule_too_far"]),
    ],
)
def test_schedule_window(
    write_draft: WriteDraft, paths: Paths, ahead: timedelta, expected: list[str]
) -> None:
    path = write_draft(f"type: text\nschedule: {(NOW + ahead).isoformat()}")
    assert codes(path, paths) == expected


def test_schedule_keeps_its_offset(write_draft: WriteDraft, paths: Paths) -> None:
    path = write_draft("type: text\nschedule: 2026-12-10T18:00:00+11:00")
    schedule = load_draft(path, paths, now=NOW).schedule
    assert schedule == datetime(2026, 12, 10, 18, tzinfo=timezone(timedelta(hours=11)))
    assert schedule == datetime(2026, 12, 10, 7, tzinfo=UTC)


def test_digest_follows_the_content_and_not_the_schedule(
    write_draft: WriteDraft, paths: Paths
) -> None:
    def digest(front_matter: str, body: str = "Hi") -> str:
        return load_draft(write_draft(front_matter, body), paths, now=NOW).digest

    plain = digest("type: text")
    assert digest("type: text\nschedule: 2026-12-10T18:00:00+11:00") == plain
    assert digest("type: text", "Hi!") != plain
    photo = digest("type: photo\nimages: images/a.png")
    (paths.drafts / "images" / "a.png").write_bytes(PNG + b"changed")
    assert digest("type: photo\nimages: images/a.png") != photo


def test_resolve_draft(write_draft: WriteDraft, paths: Paths, tmp_path: Path) -> None:
    path = write_draft("type: text").resolve()
    assert resolve_draft("post", paths) == path
    assert resolve_draft("post.md", paths) == path
    assert resolve_draft(str(path), paths) == path
    with pytest.raises(DraftError, match="not found"):
        resolve_draft("missing", paths)
    outside = tmp_path / "outside.md"
    outside.write_text("x", encoding="utf-8")
    with pytest.raises(DraftError, match="directly inside"):
        resolve_draft(str(outside), paths)
    archived = archive_draft(path, paths, "post--1.md")
    with pytest.raises(DraftError, match="already been published"):
        resolve_draft(str(archived), paths)


def test_archive_never_overwrites(write_draft: WriteDraft, paths: Paths) -> None:
    name = archive_name(write_draft("type: text"), "1_2")
    assert name == "post--1_2.md"
    first = archive_draft(paths.drafts / "post.md", paths, name)
    second = write_draft("type: text", "Different")
    with pytest.raises(FileExistsError):
        archive_draft(second, paths, name)
    assert second.exists()
    assert "Hello" in first.read_text(encoding="utf-8")


def test_list_drafts_statuses(write_draft: WriteDraft, paths: Paths, history: History) -> None:
    write_draft("type: text", "Waiting", "waiting.md")
    write_draft("type: nope", "Broken", "broken.md")
    schedule = NOW + timedelta(days=1)
    for name, event, when in (
        ("later", "scheduled", schedule),
        ("done", "published", None),
        ("gone", "published", None),
    ):
        path = write_draft("type: text", name, f"{name}.md")
        archive_draft(path, paths, f"{name}--{name}.md")
        history.append(
            Event(
                event=event,
                at=NOW,
                attempt_id=name,
                schedule=when,
                post_id=name,
                archived_as=f"{name}--{name}.md",
            )
        )
    history.append(Event(event="deleted", at=NOW, post_id="gone"))

    def statuses(now: datetime) -> dict[str, DraftStatus]:
        return {
            entry.path.name.split("--")[0].removesuffix(".md"): entry.status
            for entry in list_drafts(paths, history, now=now)
        }

    assert statuses(NOW) == {
        "broken": DraftStatus.DRAFT,
        "waiting": DraftStatus.DRAFT,
        "later": DraftStatus.SCHEDULED,
        "done": DraftStatus.PUBLISHED,
        "gone": DraftStatus.DELETED,
    }
    assert statuses(schedule + timedelta(minutes=1))["later"] is DraftStatus.PUBLISHED


@pytest.mark.parametrize("name", ["example-text", "example-link", "example-photo"])
def test_shipped_examples_are_valid(name: str) -> None:
    project = Paths(PROJECT)
    path = project.drafts / f"{name}.md"
    if not path.exists():
        pytest.skip("this example has been published or removed")
    assert load_draft(path, project).warnings == ()


def test_set_schedule(paths: Paths, write_draft: WriteDraft) -> None:
    path = write_draft("type: text\nschedule: 2026-12-08T09:00:00+11:00", "Hello\n---\nmore")
    hobart = timezone(timedelta(hours=11))
    when = datetime(2026, 12, 9, 10, 30, tzinfo=hobart)
    set_schedule(path, when, now=NOW)
    text = path.read_text(encoding="utf-8")
    assert text == "---\ntype: text\nschedule: 2026-12-09T10:30:00+11:00\n---\nHello\n---\nmore\n"
    assert load_draft(path, paths, now=NOW).schedule == when
    for wrong in (NOW - timedelta(hours=1), NOW + timedelta(minutes=5), NOW + timedelta(days=31)):
        with pytest.raises(DraftError):
            set_schedule(path, wrong, now=NOW)
    with pytest.raises(DraftError, match="UTC offset"):
        set_schedule(path, datetime(2026, 12, 9, 10, 30), now=NOW)
    assert path.read_text(encoding="utf-8") == text
    no_front = write_draft("", name="plain.md")
    no_front.write_text("Just text", encoding="utf-8")
    with pytest.raises(DraftError, match="no front matter"):
        set_schedule(no_front, when, now=NOW)
