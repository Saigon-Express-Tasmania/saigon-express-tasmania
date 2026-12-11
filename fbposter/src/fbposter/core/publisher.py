"""Turn a draft into API requests, and send them when the user asked for a live publish."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fbposter.core import posts as fb_posts
from fbposter.core.config import Paths
from fbposter.core.db import Database
from fbposter.core.drafts import archive_draft, archive_name, load_draft, schedule_issue
from fbposter.core.errors import (
    DatabaseError,
    DraftError,
    DuplicateError,
    FbPosterError,
    GraphApiError,
    HistoryError,
    OutcomeUnknownError,
)
from fbposter.core.graph import GraphClient
from fbposter.core.history import Event, EventName, History, publish_lock
from fbposter.core.models import (
    Draft,
    GraphCall,
    ImageRef,
    Outcome,
    PostResult,
    PostType,
    PublishPlan,
    attached_media,
    describe_schedule,
    post_permalink,
)

PAGE_ID_PLACEHOLDER = "{page_id}"


def build_plan(draft: Draft, page_id: str | None) -> PublishPlan:
    """The exact requests for a draft. Previews, dry runs and live publishing all use this."""
    page = page_id or PAGE_ID_PLACEHOLDER
    schedule = _schedule_fields(draft)

    if draft.type is PostType.PHOTO:
        data = _without_empty({"caption": draft.message})
        final = _photo_call(page, draft.images[0], {**data, **schedule})
        return PublishPlan(draft=draft, final=final)

    data = _without_empty({"message": draft.message, "link": draft.link or ""})
    uploads: tuple[GraphCall, ...] = ()
    if draft.type is PostType.PHOTOS:
        upload_fields = {"published": "false"}
        if schedule:
            # Meta requires both of these for a scheduled post with several photos.
            upload_fields["temporary"] = "true"
            schedule = {**schedule, "unpublished_content_type": "SCHEDULED"}
        uploads = tuple(_photo_call(page, image, upload_fields) for image in draft.images)
        data |= attached_media([f"<ID of photo {n}>" for n in range(1, len(uploads) + 1)])
    final = GraphCall(path=f"{page}/feed", data={**data, **schedule})
    return PublishPlan(draft=draft, uploads=uploads, final=final)


def dry_run(plan: PublishPlan) -> PostResult:
    """What a live publish would send. Needs no token, network or file access."""
    return _result(plan, Outcome.DRY_RUN)


def publish_live(
    plan: PublishPlan,
    client: GraphClient,
    paths: Paths,
    history: History,
    *,
    allow_duplicate: bool = False,
    on_step: Callable[[str], None] = lambda _: None,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> PostResult:
    """Publish for real, then log the result and archive the draft.

    The caller has already asked the user to confirm this exact plan.
    """
    draft = plan.draft
    if PAGE_ID_PLACEHOLDER in plan.final.path:
        raise ValueError("a live publish needs a plan built with a real Page ID")
    with publish_lock(paths.lock):
        current = load_draft(draft.path, paths, now=clock())
        if (current.digest, current.schedule) != (draft.digest, draft.schedule):
            raise DraftError(f"{draft.name} changed after you reviewed it. Check it and try again.")
        if not allow_duplicate:
            _refuse_duplicate(draft, history)

        attempt_id = uuid.uuid4().hex

        def log(event: EventName, **extra: str | None) -> None:
            history.append(
                Event(
                    event=event,
                    at=clock(),
                    attempt_id=attempt_id,
                    draft=draft.name,
                    type=draft.type,
                    digest=draft.digest,
                    schedule=draft.schedule,
                    **extra,
                )
            )

        try:
            log("attempt")
        except OSError as error:
            raise HistoryError(
                f"Cannot write {history.path} ({error.strerror}), so nothing was sent."
            ) from None

        try:
            media_ids = _upload_photos(plan, client, on_step)
            if draft.schedule is not None:
                # Uploads take time, so a schedule that was fine before may now be too soon.
                issue = schedule_issue(draft.schedule, clock())
                if issue is not None:
                    raise DraftError(issue.message, [issue])
            on_step("Sending the post")
            body = client.execute(plan.final_with(media_ids))
            # A scheduled photo may come back without post_id. Its `id` is then a photo, not a post.
            is_photo = draft.type is PostType.PHOTO
            post_id = _text(body.get("post_id")) or (None if is_photo else _text(body.get("id")))
            created_id = post_id or _text(body.get("id"))
            if created_id is None:
                raise OutcomeUnknownError("Facebook accepted the request but returned no ID.")
        except OutcomeUnknownError as error:
            _log_quietly(log, "unknown", error)
            error.message = (
                f"{error.message} The post may or may not be on the Page. Check `uv run fbposter "
                "list` and `uv run fbposter list --scheduled` before you try again."
            )
            raise
        except FbPosterError as error:
            _log_quietly(log, "failed", error)
            raise

        # The post exists from here on. Local problems become warnings, never a failure that could
        # make a script try again.
        warnings = [issue.message for issue in draft.warnings]
        outcome = Outcome.SCHEDULED if draft.schedule else Outcome.PUBLISHED
        permalink = post_permalink(post_id) if post_id else None
        if post_id is None:
            warnings.append(
                f"Facebook returned only a photo ID ({created_id}). Find the post's own ID with "
                "`uv run fbposter list --scheduled`."
            )
        name = archive_name(draft.path, created_id)
        try:
            log(outcome.value, post_id=post_id, permalink=permalink, archived_as=name)
        except OSError as error:
            warnings.append(f"Posted, but {history.path} could not be updated: {error.strerror}")
        archived_to = None
        try:
            archived_to = archive_draft(draft.path, paths, name)
        except OSError as error:
            warnings.append(
                f"Posted, but {draft.name} could not be moved to {paths.published}: "
                f"{error.strerror}. Move it yourself."
            )
        return _result(
            plan,
            outcome,
            post_id=post_id,
            permalink=permalink,
            archived_to=archived_to,
            warnings=tuple(warnings),
        )


def publish_db_post(
    plan: PublishPlan,
    reviewed: fb_posts.DbPost,
    client: GraphClient,
    paths: Paths,
    db: Database,
    *,
    allow_duplicate: bool = False,
    on_step: Callable[[str], None] = lambda _: None,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> PostResult:
    """Publish a post of the shared database for real, as the admin's facebook-page function
    does: the same checks, the same claim on the row, and the same publish log.

    The caller has already asked the user to confirm this exact plan.
    """
    draft = plan.draft
    if PAGE_ID_PLACEHOLDER in plan.final.path:
        raise ValueError("a live publish needs a plan built with a real Page ID")
    with publish_lock(paths.lock):
        post = fb_posts.get(db, reviewed.id)
        if post is None:
            raise DraftError(f"{reviewed.name} is no longer in the database.")
        claimable = (*fb_posts.WAITING, "unknown") if allow_duplicate else fb_posts.WAITING
        if post.status not in claimable:
            why = (
                "Its last try had no clear result. Check `uv run fbposter list` and `uv run "
                "fbposter list --scheduled` first, then publish with --allow-duplicate."
                if post.status == "unknown"
                else f"It is {post.status}."
            )
            raise DraftError(f"{post.name} cannot be published. {why}")
        current = fb_posts.ready_draft(post, now=clock())
        if (current.digest, current.schedule) != (draft.digest, draft.schedule):
            raise DraftError(f"{draft.name} changed after you reviewed it. Check it and try again.")
        if not allow_duplicate:
            event = fb_posts.blocking(fb_posts.all_events(db), post, current.digest)
            if event is not None:
                raise DuplicateError(_duplicate_message(event))
        # Only one publisher wins, and only if nobody changed the post since it was read.
        if fb_posts.claim(db, post, also_unknown=allow_duplicate) is None:
            raise DraftError(
                f"{post.name} changed or is being published by someone else. Look at it again."
            )

        attempt_id = fb_posts.new_attempt()

        def log(event: str, **extra: str | None) -> None:
            fb_posts.log_event(db, post, attempt_id=attempt_id, event=event, at=clock(), **extra)

        try:
            log("attempt")
        except DatabaseError as error:
            # Nothing was sent: the post goes back to how it was.
            _quietly(fb_posts.release, db, post, post.status)
            raise HistoryError(
                f"The publish log could not be written ({error.message}), so nothing was sent."
            ) from None

        try:
            media_ids = _upload_photos(plan, client, on_step)
            if draft.schedule is not None:
                issue = schedule_issue(draft.schedule, clock())
                if issue is not None:
                    raise DraftError(issue.message, [issue])
            on_step("Sending the post")
            body = client.execute(plan.final_with(media_ids))
            is_photo = draft.type is PostType.PHOTO
            post_id = _text(body.get("post_id")) or (None if is_photo else _text(body.get("id")))
            created_id = post_id or _text(body.get("id"))
            if created_id is None:
                raise OutcomeUnknownError("Facebook accepted the request but returned no ID.")
        except OutcomeUnknownError as error:
            error.message = (
                f"{error.message} The post may or may not be on the Page. Check `uv run fbposter "
                "list` and `uv run fbposter list --scheduled` before you try again."
            )
            _quietly(log, "unknown", error=error.message[:2000])
            _quietly(fb_posts.finish, db, post, {"status": "unknown"})
            raise
        except FbPosterError as error:
            _quietly(log, "failed", error=error.message[:2000])
            _quietly(fb_posts.finish, db, post, {"status": "failed"})
            raise

        # The post exists from here on. Problems with the database become warnings, never a
        # failure that could make someone try again.
        warnings = [issue.message for issue in draft.warnings]
        outcome = Outcome.SCHEDULED if draft.schedule else Outcome.PUBLISHED
        permalink = post_permalink(post_id) if post_id else None
        if post_id is None:
            warnings.append(
                f"Facebook returned only a photo ID ({created_id}). Find the post's own ID with "
                "`uv run fbposter list --scheduled`."
            )
        try:
            log(outcome.value, fb_post_id=post_id, permalink=permalink)
        except DatabaseError as error:
            warnings.append(f"Posted, but the publish log could not be updated: {error.message}")
        try:
            fb_posts.finish(
                db,
                post,
                {
                    "status": outcome.value,
                    "fb_post_id": post_id,
                    "permalink": permalink,
                    "published_at": clock().isoformat() if outcome is Outcome.PUBLISHED else None,
                    "published_caption": post.caption,
                },
            )
        except DatabaseError as error:
            warnings.append(f"Posted, but the post's row could not be updated: {error.message}")
        return _result(
            plan, outcome, post_id=post_id, permalink=permalink, warnings=tuple(warnings)
        )


def delete_post(
    post_id: str, client: GraphClient, history: History, db: Database | None = None
) -> list[str]:
    """Delete a post and log it, in the shared database too when there is one. Returns warnings.
    The caller has already asked to confirm."""
    client.delete(post_id)
    warnings = []
    try:
        history.append(Event(event="deleted", at=datetime.now(UTC), post_id=post_id))
    except OSError as error:
        warnings.append(f"Deleted, but {history.path} could not be updated: {error.strerror}")
    if db is not None:
        try:
            fb_posts.log_deleted(db, post_id, at=datetime.now(UTC))
        except DatabaseError as error:
            warnings.append(f"Deleted, but the shared publish log was not updated: {error.message}")
    return warnings


def _duplicate_message(event: fb_posts.PublishEvent) -> str:
    when = f"{event.at.astimezone():%d %b %Y, %H:%M}" if event.at else "an earlier date"
    if event.event in ("published", "scheduled"):
        where = event.permalink or "see `uv run fbposter list`"
        return f"The same content was already {event.event} on {when}: {where}"
    return (
        f"An earlier try to publish {event.post_name or 'this post'} on {when} had no clear "
        "result, so it may already be on the Page. Check `uv run fbposter list` and `uv run "
        "fbposter list --scheduled`."
    )


def _quietly(work: Callable[..., None], *args: Any, **extra: Any) -> None:
    # If this cannot be written, the earlier `attempt` event still blocks a repeat.
    try:
        work(*args, **extra)
    except DatabaseError:
        return


def _upload_photos(
    plan: PublishPlan, client: GraphClient, on_step: Callable[[str], None]
) -> list[str]:
    """Upload the photos of a multi-photo post. They stay invisible until the post uses them."""
    media_ids: list[str] = []
    for number, call in enumerate(plan.uploads, start=1):
        on_step(f"Uploading photo {number} of {len(plan.uploads)}")
        try:
            media_id = _text(client.execute(call).get("id"))
            if media_id is None:
                raise OutcomeUnknownError("Facebook returned no ID for the photo.")
        except FbPosterError as error:
            done = f" Photos already uploaded: {', '.join(media_ids)}." if media_ids else ""
            error.message = (
                f"Photo {number} of {len(plan.uploads)} failed, so nothing was posted. "
                f"{error.message}{done}"
            )
            if isinstance(error, OutcomeUnknownError):
                # Unclear for the photo, but certain for the post: it was never sent.
                raise _as_failed_upload(error) from None
            raise
        media_ids.append(media_id)
    return media_ids


def _as_failed_upload(error: OutcomeUnknownError) -> GraphApiError:
    return GraphApiError(
        error.message,
        code=error.code,
        subcode=error.subcode,
        http_status=error.http_status,
        raw=error.raw,
    )


def _refuse_duplicate(draft: Draft, history: History) -> None:
    event = history.blocking(draft)
    if event is None:
        return
    when = f"{event.at.astimezone():%d %b %Y, %H:%M}"
    if event.event in ("published", "scheduled"):
        where = event.permalink or "see `uv run fbposter list`"
        raise DuplicateError(f"The same content was already {event.event} on {when}: {where}")
    raise DuplicateError(
        f"An earlier try to publish {event.draft} on {when} had no clear result, so it may already "
        "be on the Page. Check `uv run fbposter list` and `uv run fbposter list --scheduled`."
    )


def _log_quietly(log: Callable[..., None], event: EventName, error: FbPosterError) -> None:
    # If this line cannot be written, the earlier `attempt` line still blocks a repeat.
    try:
        log(event, error=error.message)
    except OSError:
        return


def _photo_call(page: str, image: ImageRef, fields: dict[str, str]) -> GraphCall:
    path = f"{page}/photos"
    if image.url:
        return GraphCall(path=path, data={"url": image.url, **fields})
    return GraphCall(path=path, data=fields, file=image.path)


def _schedule_fields(draft: Draft) -> dict[str, str]:
    if draft.schedule is None:
        return {}
    return {
        "published": "false",
        "scheduled_publish_time": str(int(draft.schedule.timestamp())),
    }


def _result(plan: PublishPlan, outcome: Outcome, **extra: object) -> PostResult:
    draft = plan.draft
    fields: dict[str, object] = {
        "outcome": outcome,
        "draft": draft.name,
        "type": draft.type,
        "schedule": draft.schedule,
        "requests": plan.describe(),
        "warnings": tuple(issue.message for issue in draft.warnings),
    }
    return PostResult.model_validate({**fields, **extra})


def confirmation_text(draft: Draft, page_name: str) -> str:
    """What both front ends show before a live publish."""
    when = describe_schedule(draft.schedule) if draft.schedule else "now"
    return f"Page: {page_name}\nDraft: {draft.name}\nType: {draft.type}\nPublish: {when}"


def _without_empty(fields: dict[str, str]) -> dict[str, str]:
    return {key: value for key, value in fields.items() if value}


def _text(value: object) -> str | None:
    return str(value) if value else None
