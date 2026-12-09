from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
import respx
from pydantic import SecretStr

from conftest import API, NOW, PAGE_ID, TOKEN, WriteDraft
from fbposter.core import publisher
from fbposter.core.config import Paths
from fbposter.core.drafts import load_draft
from fbposter.core.errors import (
    BusyError,
    DraftError,
    DuplicateError,
    GraphApiError,
    HistoryError,
    NetworkError,
    OutcomeUnknownError,
)
from fbposter.core.graph import GraphClient
from fbposter.core.history import History, publish_lock
from fbposter.core.models import Outcome, PostResult, PublishPlan
from fbposter.core.publisher import build_plan, delete_post, dry_run, publish_live

SCHEDULE = "2026-12-10T18:00:00+11:00"
SCHEDULE_UNIX = str(int(datetime(2026, 12, 10, 7, tzinfo=UTC).timestamp()))
FEED = f"{API}/{PAGE_ID}/feed"
PHOTOS = f"{API}/{PAGE_ID}/photos"


def ok(**body: object) -> httpx.Response:
    return httpx.Response(200, json=body)


def refused(code: int = 100, status: int = 400) -> httpx.Response:
    return httpx.Response(status, json={"error": {"message": "No", "code": code}})


def form(request: httpx.Request) -> dict[str, str]:
    return {key: values[0] for key, values in parse_qs(request.content.decode()).items()}


class Setup:
    """Plans and publishes drafts at a fixed time."""

    def __init__(self, paths: Paths, history: History, write: WriteDraft, token: SecretStr) -> None:
        self.paths, self.history, self.write, self.token = paths, history, write, token
        self.steps: list[str] = []

    def plan(self, front_matter: str = "type: text", body: str = "Hello") -> PublishPlan:
        path = self.write(front_matter, body)
        return build_plan(load_draft(path, self.paths, now=NOW), PAGE_ID)

    def publish(self, plan: PublishPlan, **options: object) -> PostResult:
        options = {"clock": lambda: NOW, "on_step": self.steps.append, **options}
        with GraphClient(self.token, "v26.0") as client:
            return publish_live(plan, client, self.paths, self.history, **options)

    @property
    def events(self) -> list[str]:
        return [event.event for event in self.history.events()]


@pytest.fixture
def setup(paths: Paths, history: History, write_draft: WriteDraft, token: SecretStr) -> Setup:
    return Setup(paths, history, write_draft, token)


# Payloads


def test_text_payload(setup: Setup) -> None:
    plan = setup.plan("type: text", "Hello\nworld")
    assert plan.describe() == [
        {"method": "POST", "path": f"/{PAGE_ID}/feed", "data": {"message": "Hello\nworld"}}
    ]


def test_link_payload(setup: Setup) -> None:
    plan = setup.plan("type: link\nlink: https://example.com")
    assert plan.final.data == {"message": "Hello", "link": "https://example.com"}
    assert plan.final.path == f"{PAGE_ID}/feed"


def test_link_payload_without_text(setup: Setup) -> None:
    plan = setup.plan("type: link\nlink: https://example.com", "")
    assert plan.final.data == {"link": "https://example.com"}


def test_local_photo_payload(setup: Setup) -> None:
    plan = setup.plan("type: photo\nimages: [images/a.png]")
    assert plan.uploads == ()
    assert plan.final.path == f"{PAGE_ID}/photos"
    assert plan.final.data == {"caption": "Hello"}
    assert plan.final.file == (setup.paths.drafts / "images" / "a.png").resolve()


def test_url_photo_payload(setup: Setup) -> None:
    plan = setup.plan("type: photo\nimages: [https://example.com/a.jpg]")
    assert plan.final.data == {"url": "https://example.com/a.jpg", "caption": "Hello"}
    assert plan.final.file is None


def test_multi_photo_payload(setup: Setup) -> None:
    plan = setup.plan("type: photos\nimages: [images/a.png, https://example.com/b.jpg]")
    first, second = plan.uploads
    assert first.data == {"published": "false"}
    assert first.file is not None
    assert second.data == {"url": "https://example.com/b.jpg", "published": "false"}
    assert plan.final_with(["11", "22"]).data == {
        "message": "Hello",
        "attached_media[0]": '{"media_fbid": "11"}',
        "attached_media[1]": '{"media_fbid": "22"}',
    }


@pytest.mark.parametrize(
    "front_matter",
    [
        "type: text",
        "type: link\nlink: https://example.com",
        "type: photo\nimages: [images/a.png]",
        "type: photos\nimages: [images/a.png, images/b.jpg]",
    ],
)
def test_schedule_becomes_unix_seconds(setup: Setup, front_matter: str) -> None:
    data = setup.plan(f"{front_matter}\nschedule: {SCHEDULE}").final.data
    assert data["published"] == "false"
    assert data["scheduled_publish_time"] == SCHEDULE_UNIX


def test_scheduled_multi_photo_uses_temporary_uploads(setup: Setup) -> None:
    plan = setup.plan(f"type: photos\nimages: [images/a.png, images/b.jpg]\nschedule: {SCHEDULE}")
    assert plan.uploads[0].data == {"published": "false", "temporary": "true"}
    assert plan.final.data["unpublished_content_type"] == "SCHEDULED"


# Dry run


@respx.mock
def test_dry_run_sends_and_changes_nothing(setup: Setup) -> None:
    plan = setup.plan("type: photos\nimages: [images/a.png, images/b.jpg]")
    result = dry_run(plan)
    assert result.outcome is Outcome.DRY_RUN
    assert result.post_id is None
    assert result.requests == plan.describe()
    assert len(result.requests) == 3
    assert not respx.calls
    assert plan.draft.path.exists()
    assert not setup.paths.data.exists()


def test_dry_run_works_without_a_page_id(setup: Setup) -> None:
    plan = build_plan(setup.plan().draft, None)
    assert dry_run(plan).requests[0]["path"] == "/{page_id}/feed"
    with pytest.raises(ValueError, match="real Page ID"):
        setup.publish(plan)


# Live publish


@respx.mock
def test_live_text_post(setup: Setup) -> None:
    route = respx.post(FEED).mock(return_value=ok(id="1_2"))
    plan = setup.plan("type: text", "Phở & bún = ngon?")
    result = setup.publish(plan)
    assert form(route.calls.last.request) == {"message": "Phở & bún = ngon?"}
    assert result.outcome is Outcome.PUBLISHED
    assert result.post_id == "1_2"
    assert result.permalink == "https://www.facebook.com/1_2"
    assert result.archived_to == setup.paths.published / "post--1_2.md"
    assert result.archived_to.exists()
    assert not plan.draft.path.exists()
    assert setup.events == ["attempt", "published"]
    assert TOKEN not in setup.paths.history.read_text(encoding="utf-8")


@respx.mock
def test_live_photo_post_uploads_the_file(setup: Setup) -> None:
    route = respx.post(PHOTOS).mock(return_value=ok(id="55", post_id="1_55"))
    result = setup.publish(setup.plan("type: photo\nimages: [images/a.png]"))
    request = route.calls.last.request
    assert request.headers["Content-Type"].startswith("multipart/form-data")
    assert b'name="source"; filename="a.png"' in request.content
    assert b'name="caption"' in request.content
    assert result.post_id == "1_55"


@respx.mock
def test_photo_id_is_never_presented_as_a_post_id(setup: Setup) -> None:
    respx.post(PHOTOS).mock(return_value=ok(id="55"))
    result = setup.publish(setup.plan(f"type: photo\nimages: [images/a.png]\nschedule: {SCHEDULE}"))
    assert result.outcome is Outcome.SCHEDULED
    assert result.post_id is None
    assert result.permalink is None
    assert "photo ID (55)" in result.warnings[0]


@respx.mock
def test_live_multi_photo_post(setup: Setup) -> None:
    photos = respx.post(PHOTOS).mock(side_effect=[ok(id="11"), ok(id="22")])
    feed = respx.post(FEED).mock(return_value=ok(id="1_2"))
    setup.publish(setup.plan("type: photos\nimages: [images/a.png, images/b.jpg]"))
    assert photos.call_count == 2
    sent = form(feed.calls.last.request)
    assert json.loads(sent["attached_media[0]"]) == {"media_fbid": "11"}
    assert json.loads(sent["attached_media[1]"]) == {"media_fbid": "22"}
    assert setup.steps == ["Uploading photo 1 of 2", "Uploading photo 2 of 2", "Sending the post"]


@pytest.mark.parametrize("answer", [refused(324), httpx.Response(502), httpx.ReadTimeout("x")])
@respx.mock
def test_failed_upload_stops_before_the_post(setup: Setup, answer: object) -> None:
    respx.post(PHOTOS).mock(side_effect=[ok(id="11"), answer])
    feed = respx.post(FEED).mock(return_value=ok(id="1_2"))
    plan = setup.plan("type: photos\nimages: [images/a.png, images/b.jpg]")
    with pytest.raises(GraphApiError, match="Photo 2 of 2 failed, so nothing was posted") as caught:
        setup.publish(plan)
    assert not isinstance(caught.value, OutcomeUnknownError)
    assert "already uploaded: 11" in str(caught.value)
    assert not feed.called
    assert plan.draft.path.exists()
    assert setup.events == ["attempt", "failed"]


@respx.mock
def test_schedule_is_checked_again_after_uploads(setup: Setup) -> None:
    respx.post(PHOTOS).mock(side_effect=[ok(id="11"), ok(id="22")])
    feed = respx.post(FEED)
    soon = (NOW + timedelta(minutes=10)).isoformat()
    plan = setup.plan(f"type: photos\nimages: [images/a.png, images/b.jpg]\nschedule: {soon}")

    def clock() -> datetime:
        return NOW + timedelta(minutes=1) if setup.steps else NOW

    with pytest.raises(DraftError, match="too soon"):
        setup.publish(plan, clock=clock)
    assert not feed.called


@respx.mock
def test_rejected_post_can_be_tried_again(setup: Setup) -> None:
    respx.post(FEED).mock(side_effect=[refused(), ok(id="1_2")])
    plan = setup.plan()
    with pytest.raises(GraphApiError):
        setup.publish(plan)
    assert plan.draft.path.exists()
    assert setup.publish(plan).post_id == "1_2"
    assert setup.events == ["attempt", "failed", "attempt", "published"]


@respx.mock
def test_no_connection_can_be_tried_again(setup: Setup) -> None:
    respx.post(FEED).mock(side_effect=[httpx.ConnectError("x"), ok(id="1_2")])
    plan = setup.plan()
    with pytest.raises(NetworkError):
        setup.publish(plan)
    assert setup.publish(plan).post_id == "1_2"


# Duplicates


@pytest.mark.parametrize("answer", [httpx.ReadTimeout("x"), httpx.Response(502), ok(nothing=1)])
@respx.mock
def test_unknown_result_blocks_a_second_try(setup: Setup, answer: object) -> None:
    route = respx.post(FEED).mock(side_effect=[answer, ok(id="1_2")])
    plan = setup.plan()
    with pytest.raises(OutcomeUnknownError, match="may or may not be on the Page"):
        setup.publish(plan)
    assert plan.draft.path.exists()
    assert setup.events == ["attempt", "unknown"]

    with pytest.raises(DuplicateError, match="no clear result"):
        setup.publish(plan)
    edited = setup.plan("type: text", "Hello, typo fixed")
    with pytest.raises(DuplicateError, match="no clear result"):
        setup.publish(edited)
    assert route.call_count == 1

    assert setup.publish(edited, allow_duplicate=True).post_id == "1_2"


@respx.mock
def test_crash_while_sending_blocks_a_second_try(setup: Setup) -> None:
    def interrupt(request: httpx.Request) -> httpx.Response:
        raise KeyboardInterrupt

    respx.post(FEED).mock(side_effect=interrupt)
    plan = setup.plan()
    with pytest.raises(KeyboardInterrupt):
        setup.publish(plan)
    assert setup.events == ["attempt"]
    with pytest.raises(DuplicateError):
        setup.publish(plan)


@respx.mock
def test_same_content_is_not_posted_twice(setup: Setup, token: SecretStr) -> None:
    respx.post(FEED).mock(side_effect=[ok(id="1_2"), ok(id="1_3")])
    respx.delete(f"{API}/1_2").mock(return_value=ok(success=True))
    setup.publish(setup.plan())
    with pytest.raises(DuplicateError, match="already published"):
        setup.publish(setup.plan())
    # Once the first post is deleted, posting the same content again is fine.
    with GraphClient(token, "v26.0") as client:
        assert delete_post("1_2", client, setup.history) == []
    assert setup.publish(setup.plan()).post_id == "1_3"


@respx.mock
def test_reusing_a_file_name_for_new_content_is_fine(setup: Setup) -> None:
    respx.post(FEED).mock(side_effect=[ok(id="1_2"), ok(id="1_3")])
    setup.publish(setup.plan("type: text", "Monday"))
    assert setup.publish(setup.plan("type: text", "Tuesday")).post_id == "1_3"


@respx.mock
def test_draft_changed_after_review(setup: Setup) -> None:
    plan = setup.plan("type: text", "Reviewed")
    setup.write("type: text", "Something else")
    with pytest.raises(DraftError, match="changed after you reviewed it"):
        setup.publish(plan)
    assert not respx.calls


@respx.mock
def test_schedule_removed_after_review(setup: Setup) -> None:
    plan = setup.plan(f"type: text\nschedule: {SCHEDULE}")
    setup.write("type: text")
    with pytest.raises(DraftError, match="changed after you reviewed it"):
        setup.publish(plan)
    assert not respx.calls


@respx.mock
def test_only_one_publish_at_a_time(setup: Setup) -> None:
    plan = setup.plan()
    with (
        publish_lock(setup.paths.lock),
        pytest.raises(BusyError, match="publishing right now"),
    ):
        setup.publish(plan)
    assert not respx.calls
    respx.post(FEED).mock(return_value=ok(id="1_2"))
    assert setup.publish(plan).post_id == "1_2"


# Local problems


@respx.mock
def test_nothing_is_sent_if_history_cannot_be_written(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(self: History, event: object) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(History, "append", fail)
    with pytest.raises(HistoryError, match="nothing was sent"):
        setup.publish(setup.plan())
    assert not respx.calls


@respx.mock
def test_move_failure_after_posting_is_a_warning(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(*args: object) -> Path:
        raise PermissionError(13, "The file is open in another program")

    monkeypatch.setattr(publisher, "archive_draft", fail)
    respx.post(FEED).mock(return_value=ok(id="1_2"))
    plan = setup.plan()
    result = setup.publish(plan)
    assert result.post_id == "1_2"
    assert result.archived_to is None
    assert "could not be moved" in result.warnings[0]
    with pytest.raises(DuplicateError, match="already published"):
        setup.publish(plan)
