"""Command line front end. Exit codes: 0 success, 1 validation error, 2 API error."""

from __future__ import annotations

import getpass
import json
import os
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from enum import StrEnum
from typing import Annotated, Any

import typer
from pydantic import SecretStr
from rich.console import Console
from rich.table import Table
from rich.text import Text

from fbposter.core import auth, dbimport, generate, seeds
from fbposter.core import posts as fb_posts
from fbposter.core.archive import DEFAULT_MONTHS, fetch_old_posts
from fbposter.core.claude import Claude, spending
from fbposter.core.config import (
    Paths,
    Settings,
    load_settings,
    project_paths,
    require_clean,
    save_env,
    settings_or_defaults,
)
from fbposter.core.db import Remote, connect, mode
from fbposter.core.drafts import load_draft, resolve_draft
from fbposter.core.errors import (
    EXIT_OK,
    EXIT_VALIDATION,
    ClaudeError,
    ConfigError,
    ConfirmationError,
    DuplicateError,
    FbPosterError,
    GraphApiError,
)
from fbposter.core.graph import GraphClient, require_post_id
from fbposter.core.history import History
from fbposter.core.models import PostResult, PublishPlan, TokenInfo, describe_schedule
from fbposter.core.publisher import (
    build_plan,
    confirmation_text,
    delete_post,
    dry_run,
    publish_db_post,
    publish_live,
)
from fbposter.core.sources import what_is_known

app = typer.Typer(
    help="Generate drafts and publish them to one Facebook Page.",
    no_args_is_help=True,
    add_completion=False,
    # The default error screen can print local variables, which may include a token.
    pretty_exceptions_enable=False,
)
auth_app = typer.Typer(help="Set up access to your Page.", no_args_is_help=True)
app.add_typer(auth_app, name="auth")
seeds_app = typer.Typer(
    help="Old posts and pictures that new posts are based on.", no_args_is_help=True
)
app.add_typer(seeds_app, name="seeds")
db_app = typer.Typer(
    help="The database the drafts and seeds are shared through with the admin.",
    no_args_is_help=True,
)
app.add_typer(db_app, name="db")


class ImageShape(StrEnum):
    SQUARE = "square"
    PORTRAIT = "portrait"


class PostFormat(StrEnum):
    AI = "ai"
    PHOTO = "photo"
    PHOTOS = "photos"
    LINK = "link"


class PostGoal(StrEnum):
    AUTO = "auto"
    MENU = "menu"
    CATERING = "catering"
    APP = "app"
    VISIT = "visit"
    ENGAGE = "engage"


JsonOption = Annotated[bool, typer.Option("--json", help="Print one JSON object on stdout.")]
VerboseOption = Annotated[
    bool, typer.Option("--verbose", "-v", help="Show Meta's own error, with tokens removed.")
]
YesOption = Annotated[bool, typer.Option("--yes", help="Do not ask before using Claude.")]
DraftArgument = Annotated[
    str,
    typer.Argument(
        help="A draft in the shared database by its name, or a file in drafts/ (with or without "
        ".md)"
    ),
]


@app.command()
def check(as_json: JsonOption = False, verbose: VerboseOption = False) -> None:
    """Verify the settings and token, and show which Page they belong to."""
    paths = project_paths()
    settings = load_settings(paths)
    result = auth.check_page(settings)
    database = mode(paths, settings)
    if as_json:
        _print_json(
            {
                "ok": True,
                **result.model_dump(mode="json"),
                "dry_run": settings.dry_run,
                "database": {"on": database.on, "reason": database.reason},
            }
        )
        return
    publishing = "dry run unless you pass --live" if settings.dry_run else "LIVE (DRY_RUN=false)"
    _print_fields(
        {
            "Page": result.page.name,
            "Page ID": result.page.id,
            "Token": result.token.summary(),
            "API version": result.api_version,
            "Publish mode": publishing,
            "Database": database.line(),
        }
    )


@app.command()
def preview(draft: DraftArgument) -> None:
    """Show exactly what would be sent. Never contacts Facebook."""
    paths = project_paths()
    settings = load_settings(paths)
    with _shared(paths, settings) as remote:
        shared = fb_posts.lookup(remote.db, draft) if remote else None
        if shared is not None:
            loaded = fb_posts.ready_draft(shared, now=datetime.now(UTC))
        else:
            loaded = load_draft(resolve_draft(draft, paths), paths)
    _print_result(dry_run(build_plan(loaded, settings.fb_page_id)))


@app.command()
def publish(
    draft: DraftArgument,
    yes: Annotated[bool, typer.Option("--yes", help="Do not ask before a live publish.")] = False,
    live: Annotated[bool, typer.Option("--live", help="Really publish, not a dry run.")] = False,
    allow_duplicate: Annotated[
        bool,
        typer.Option(
            "--allow-duplicate", help="Publish even if this was, or may have been, posted before."
        ),
    ] = False,
    as_json: JsonOption = False,
    verbose: VerboseOption = False,
) -> None:
    """Publish or schedule a draft. A dry run unless --live is given or DRY_RUN=false."""
    paths = project_paths()
    settings = load_settings(paths)
    with _shared(paths, settings) as remote:
        shared = fb_posts.lookup(remote.db, draft) if remote else None
        if shared is not None:
            loaded = fb_posts.ready_draft(shared, now=datetime.now(UTC))
        else:
            loaded = load_draft(resolve_draft(draft, paths), paths)
        plan = build_plan(loaded, settings.fb_page_id)
        if not live and settings.dry_run:
            result = dry_run(plan)
        else:
            if as_json and not yes:
                raise ConfirmationError(
                    "A live publish with --json also needs --yes. Nothing was sent."
                )
            result = _publish_live(
                paths,
                settings,
                plan,
                remote if shared is not None else None,
                shared,
                yes=yes,
                allow_duplicate=allow_duplicate,
            )
    if as_json:
        _print_json({"ok": True, **result.model_dump(mode="json")})
    else:
        _print_result(result, hint=True)


def _publish_live(
    paths: Paths,
    settings: Settings,
    plan: PublishPlan,
    remote: Remote | None,
    shared: fb_posts.DbPost | None,
    *,
    yes: bool,
    allow_duplicate: bool,
) -> PostResult:
    page_id, token = settings.require_page()
    with GraphClient(token, settings.graph_api_version) as client:
        if not yes:
            _require_terminal("Add --yes to publish without a question.")
            page = client.check(page_id).page
            typer.echo(
                f"About to publish for real:\n\n{confirmation_text(plan.draft, page.name)}\n"
            )
            _confirm("Publish this?", "Cancelled. Nothing was sent.")
        try:
            if remote is not None and shared is not None:
                return publish_db_post(
                    plan,
                    shared,
                    client,
                    paths,
                    remote.db,
                    allow_duplicate=allow_duplicate,
                    on_step=_print_step,
                )
            return publish_live(
                plan,
                client,
                paths,
                History(paths.history),
                allow_duplicate=allow_duplicate,
                on_step=_print_step,
            )
        except DuplicateError as error:
            error.message += "\nTo publish it anyway, add --allow-duplicate."
            raise


@app.command("list")
def list_posts(
    scheduled: Annotated[
        bool, typer.Option("--scheduled", help="Show posts waiting to go out.")
    ] = False,
    limit: Annotated[int, typer.Option(min=1, max=100, help="How many posts to show.")] = 25,
    as_json: JsonOption = False,
    verbose: VerboseOption = False,
) -> None:
    """List recent posts on the Page, or the scheduled ones."""
    settings = load_settings(project_paths())
    page_id, token = settings.require_page()
    with GraphClient(token, settings.graph_api_version) as client:
        posts = client.posts(page_id, scheduled=scheduled, limit=limit)
    if as_json:
        items = [post.model_dump(mode="json") for post in posts]
        _print_json({"ok": True, "scheduled": scheduled, "posts": items})
        return
    if not posts:
        typer.echo("No scheduled posts." if scheduled else "No posts.")
        return
    for post in posts:
        when = post.scheduled_time if scheduled else post.created_time
        text = " ".join(post.message.split()) or "(no text)"
        counts = ""
        if post.reactions is not None:
            counts = f"  {post.reactions} reactions, {post.comments} comments, {post.shares} shares"
        typer.echo(f"{_local_time(when)}  {post.id}{counts}")
        typer.echo(f"  {text if len(text) <= 100 else text[:99] + '…'}")
        typer.echo(f"  {post.permalink}\n")


@app.command()
def delete(
    post_id: Annotated[str, typer.Argument(help="Post ID, as shown by `fbposter list`")],
    verbose: VerboseOption = False,
) -> None:
    """Delete a post from the Page. Always asks first."""
    paths = project_paths()
    settings = load_settings(paths)
    _, token = settings.require_page()
    require_post_id(post_id)
    _require_terminal("Deleting a post always needs a person to confirm it.")
    typer.echo(f"This deletes post {post_id} from Facebook. It cannot be undone.")
    _confirm("Delete it?", "Cancelled. Nothing was deleted.")
    with (
        _shared(paths, settings) as remote,
        GraphClient(token, settings.graph_api_version) as client,
    ):
        db = remote.db if remote else None
        warnings = delete_post(post_id, client, History(paths.history), db)
    typer.echo(f"Deleted {post_id}.")
    _print_warnings(warnings)


@app.command("generate")
def generate_command(
    count: Annotated[
        int, typer.Option(min=1, max=generate.MAX_POSTS, help="How many posts to make.")
    ] = 1,
    topic: Annotated[
        str,
        typer.Option(
            help="What to post about: a dish, an occasion, a language. An offer must be stated "
            "here, or come from --promotions, to be used."
        ),
    ] = "",
    post_format: Annotated[
        PostFormat,
        typer.Option(
            "--format",
            help="ai: an image drawn by AI from our menu photos. photo: a real menu photo with "
            "our headline. photos: 2 to 5 real photos. link: a link to one of our pages.",
        ),
    ] = PostFormat.AI,
    goal: Annotated[
        PostGoal,
        typer.Option(
            help="What the post asks people to do. auto lets Claude choose for each post."
        ),
    ] = PostGoal.AUTO,
    store: Annotated[
        str, typer.Option(help="Aim the posts at one store, by its name or suburb.")
    ] = "",
    promotions: Annotated[
        bool,
        typer.Option("--promotions", help="Let the posts mention the website's live promotions."),
    ] = False,
    pick: Annotated[
        bool,
        typer.Option(
            "--pick", help=f"Plan {generate.EXTRA_IDEAS} more ideas and ask which to make."
        ),
    ] = False,
    shape: Annotated[ImageShape, typer.Option(help="Shape of the image.")] = ImageShape.SQUARE,
    as_json: JsonOption = False,
) -> None:
    """Make new drafts from current trends and our menu. Never publishes them."""
    paths = project_paths()
    settings = load_settings(paths)
    options = generate.GenerateOptions(
        count=count,
        topic=topic,
        shape=shape.value,
        format=post_format.value,
        goal=goal.value,
        store=store,
        promotions=promotions,
    ).checked()
    if pick:
        if as_json:
            raise ConfirmationError("--pick asks which ideas to make, so it cannot use --json.")
        _require_terminal("Leave out --pick to make the ideas without a question.")
        planned = generate.run_plan(paths, settings, options, on_step=_print_step)
        chosen = _pick_ideas(planned, count)
        result = generate.run_make(paths, settings, planned, chosen, on_step=_print_step)
    else:
        result = generate.run(paths, settings, options, on_step=_print_step)
    if as_json:
        posts = [post.model_dump(mode="json") for post in result.posts]
        _print_json({"ok": True, "posts": posts, "warnings": result.warnings, "usd": result.usd})
        return
    for post in result.posts:
        fields = {
            "Draft": f"{post.name}.md",
            "Format": post.format,
            "Goal": post.goal,
            "Store": post.store,
            "Link": post.link,
            "Post at": _local_time(post.suggested_time) if post.suggested_time else "",
            "Based on": post.trend,
            "Source": post.trend_source,
            "Why": post.why,
            "Other openings": " / ".join(post.alt_openings),
        }
        _print_fields({label: value for label, value in fields.items() if value})
        _print_warnings(post.warnings)
        typer.echo()
    _print_warnings(result.warnings)
    typer.echo(f"Cost: about US${result.usd:.2f}. Nothing was published.")
    typer.echo("Look at the drafts in the desktop app: uv run fbposter-ui")


def _pick_ideas(planned: generate.Planned, count: int) -> list[int]:
    """Show the ideas and ask which to make. Returns their positions."""
    for number, idea in enumerate(planned.ideas, start=1):
        opening = next((line for line in idea.caption.splitlines() if line.strip()), "")
        typer.echo(f"{number}. {idea.topic}  [{idea.goal}]")
        _print_fields({"   Why": idea.why, "   Opens with": opening})
    _print_warnings(planned.warnings)
    typer.echo(f"Planning cost about US${planned.usd:.2f}.")
    default = " ".join(str(number) for number in range(1, min(count, len(planned.ideas)) + 1))
    answer = typer.prompt(
        f"Which to make? Up to {generate.MAX_POSTS} numbers, separated by spaces", default=default
    )
    chosen: list[int] = []
    for word in answer.replace(",", " ").split():
        if not word.isdigit() or not 1 <= int(word) <= len(planned.ideas):
            raise ConfigError(f"'{word}' is not one of the ideas. Nothing was made.")
        chosen.append(int(word) - 1)
    if not chosen:
        raise ConfirmationError("No idea was chosen. Nothing was made.")
    return list(dict.fromkeys(chosen))


@app.command("sources")
def sources_command(
    again: Annotated[
        bool, typer.Option("--refresh", help="Read the website again, even if read today.")
    ] = False,
    as_json: JsonOption = False,
) -> None:
    """Show what the generator knows: trends, web research, the website and the seeds. Free."""
    paths = project_paths()
    settings = load_settings(paths)
    with _shared(paths, settings) as remote:
        knowledge = what_is_known(paths, settings, again=again, on_step=_print_step, remote=remote)
    if as_json:
        shop = knowledge.shop
        _print_json(
            {
                "ok": True,
                "trends_at": knowledge.trends_at.isoformat() if knowledge.trends_at else None,
                "trend_sources": {
                    name: item.model_dump() for name, item in knowledge.trend_sources.items()
                },
                "research_day": knowledge.research_day or None,
                "event_pages": knowledge.event_pages,
                "website": shop.model_dump(mode="json", exclude={"dishes", "pages"})
                if shop
                else None,
                "menu_items": len(shop.menu()) if shop else 0,
                "catering_packs": len(shop.catering()) if shop else 0,
                "pages": len(shop.pages) if shop else 0,
                "described": knowledge.described,
                "playbook": knowledge.has_playbook,
                "database": knowledge.database,
                "warnings": knowledge.shop_warnings,
            }
        )
        return
    _print_fields(knowledge.rows())
    _print_warnings(knowledge.shop_warnings)


@app.command("costs")
def costs_command(
    days: Annotated[
        int, typer.Option("--days", min=1, max=366, help="How many days to add up.")
    ] = 7,
    as_json: JsonOption = False,
) -> None:
    """Show what Claude and Gemini cost, by step and by day. Free."""
    spent = spending(project_paths().costs, days=days)
    if as_json:
        _print_json(
            {
                "ok": True,
                "days": days,
                "usd": round(spent.usd, 4),
                "calls": spent.calls,
                "by_step": {step: round(usd, 4) for step, usd in spent.by_step.items()},
                "by_day": {day: round(usd, 4) for day, usd in spent.by_day.items()},
            }
        )
        return
    if not spent.calls:
        typer.echo(f"Nothing was spent in the last {days} days, or not since costs were logged.")
        return
    calls = f"{spent.calls} call{'s' if spent.calls != 1 else ''}"
    typer.echo(f"Spent in the last {days} days: about US${spent.usd:.2f}, in {calls}.\n")
    _print_fields({step: f"US${usd:.2f}" for step, usd in spent.by_step.items()})
    typer.echo("")
    _print_fields({day: f"US${usd:.2f}" for day, usd in spent.by_day.items()})


@seeds_app.command("update")
def seeds_update(
    everything: Annotated[
        bool, typer.Option("--all", help=f"All old posts, not only {DEFAULT_MONTHS} months.")
    ] = False,
    fetch: Annotated[
        bool, typer.Option("--fetch/--no-fetch", help="Get new posts from the Page first.")
    ] = True,
    limit: Annotated[
        int | None, typer.Option(min=0, help="Describe at most this many images now.")
    ] = None,
    playbook: Annotated[
        bool, typer.Option("--playbook", help="Write the style guide from old posts again.")
    ] = False,
    yes: YesOption = False,
    as_json: JsonOption = False,
    verbose: VerboseOption = False,
) -> None:
    """Fetch old posts, then let Claude describe the pictures that are new. Each one only once."""
    paths = project_paths()
    settings = load_settings(paths)
    if as_json and not yes:
        raise ConfirmationError("With --json, this also needs --yes. Nothing was sent to Claude.")
    if fetch:
        page_id, token = settings.require_page()
        months = None if everything else DEFAULT_MONTHS
        with (
            _shared(paths, settings) as remote,
            GraphClient(token, settings.graph_api_version) as client,
        ):
            fetched = fetch_old_posts(
                client, page_id, paths, months=months, on_step=_print_step, remote=remote
            )
        typer.echo(
            f"{fetched.posts} old posts saved ({fetched.new_posts} new), "
            f"{fetched.new_photos} new photos.",
            err=True,
        )
        if fetched.failed_photos:
            _print_warnings([f"{fetched.failed_photos} photos could not be saved. Run this again."])
    with _shared(paths, settings) as remote:
        library = seeds.scan(paths, settings, on_step=_print_step, remote=remote)
    plan = seeds.plan_update(library, settings, limit=limit, playbook=playbook)
    if plan.empty:
        result = seeds.UpdateResult(described=0, playbook=False, usd=0.0)
    else:
        settings.require_claude()
        typer.echo(plan.describe(), err=True)
        if not yes:
            _require_terminal("Add --yes to go ahead without a question.")
            _confirm("Go ahead?", "Cancelled. Nothing was sent to Claude.")
        result = seeds.run_update(paths, settings, plan, on_step=_print_step)
    if as_json:
        _print_json(
            {
                "ok": True,
                "described": result.described,
                "usd": result.usd,
                "warnings": list(result.problems),
            }
        )
        return
    typer.echo(result.describe())
    if result.described or result.playbook:
        typer.echo(f"Commit {paths.descriptions.parent}, so this never has to be paid for again.")


@seeds_app.command("status")
def seeds_status(as_json: JsonOption = False) -> None:
    """Show what is saved and described. Contacts neither Facebook nor Claude."""
    paths = project_paths()
    settings = load_settings(paths)
    with _shared(paths, settings) as remote:
        library = seeds.scan(paths, settings, remote=remote)
    numbers = {
        "posts": len(library.posts),
        "files": sum(len(picture.files) for picture in library.pictures),
        "pictures": len(library.pictures),
        "described": library.described,
        "skipped": library.skipped,
        "new": len(library.new),
        "playbook": library.has_playbook,
    }
    if as_json:
        _print_json({"ok": True, **numbers})
        return
    _print_fields(
        {
            "Old posts": str(numbers["posts"]),
            "Image files": f"{numbers['files']} ({numbers['pictures']} different pictures)",
            "Described": str(numbers["described"]),
            "Skipped": f"{numbers['skipped']} (unreadable, declined or made by fbposter)",
            "Not described yet": str(numbers["new"]),
            "Style guide": "written" if library.has_playbook else "not written yet",
        }
    )


@seeds_app.command("redo")
def seeds_redo(
    image: Annotated[str, typer.Argument(help="File name, Facebook photo ID or description ID.")],
    yes: YesOption = False,
) -> None:
    """Describe one picture again, for when Claude got it wrong."""
    paths = project_paths()
    settings = load_settings(paths)
    key = settings.require_claude()
    with _shared(paths, settings) as remote:
        settings = remote.models(settings) if remote else settings
        picture = seeds.find_picture(seeds.scan(paths, settings, remote=remote), image)
        if picture.record is not None and picture.record.description is not None:
            typer.echo(f"Now: {picture.record.description.model_dump_json(indent=2)}")
        if not yes:
            _require_terminal("Add --yes to go ahead without a question.")
            _confirm("Describe it again with Claude?", "Cancelled. Nothing was changed.")
        with Claude(key) as claude:
            record = seeds.describe_again(paths, settings, claude, image, remote=remote)
    if record.description is None:
        raise ClaudeError(f"There is no description: {record.skipped}.")
    typer.echo(f"New: {record.description.model_dump_json(indent=2)}")


@db_app.command("import")
def db_import(
    apply: Annotated[
        bool, typer.Option("--apply", help="Upload for real. Without it, only says what it would.")
    ] = False,
    as_json: JsonOption = False,
) -> None:
    """Copy the descriptions, drafts, publish log, old posts, trends and research kept in files
    into the shared database. Free. Adds only what is missing, so it can run again."""
    paths = project_paths()
    settings = load_settings(paths)
    database = mode(paths, settings)
    if apply and not database.on:
        raise ConfigError(f"The database is off ({database.reason}). Nothing was uploaded.")
    plan = dbimport.plan_import(paths, settings, on_step=_print_step)
    counts = plan.counts()
    if not apply:
        if as_json:
            _print_json({"ok": True, "applied": False, "would_send": counts, **_problems(plan)})
            return
        typer.echo("Nothing was uploaded. With --apply this would send, if not there yet:\n")
        _print_fields({dbimport.LABELS[key]: str(number) for key, number in counts.items()})
        _print_warnings(plan.problems)
        return
    remote = connect(paths, settings)
    if remote is None:
        raise ConfigError("The database could not be opened. Nothing was uploaded.")
    with remote:
        result = dbimport.apply_import(plan, remote, paths, on_step=_print_step)
    if as_json:
        _print_json(
            {
                "ok": True,
                "applied": True,
                "added": result.added,
                "kept": result.kept,
                "uploaded": result.uploaded,
                "warnings": result.problems,
            }
        )
        return
    typer.echo(f"Imported. {result.uploaded} pictures uploaded.\n")
    _print_fields(
        {
            dbimport.LABELS[key]: f"{number} added, {result.kept.get(key, 0)} already there"
            for key, number in result.added.items()
        }
    )
    _print_warnings(result.problems)


def _problems(plan: dbimport.ImportPlan) -> dict[str, list[str]]:
    return {"warnings": plan.problems}


@db_app.command("status")
def db_status(as_json: JsonOption = False) -> None:
    """Show whether the database is used, and how many rows each table has. Changes nothing."""
    paths = project_paths()
    settings = load_settings(paths)
    database = mode(paths, settings)
    counts: dict[str, Any] = {}
    remote = connect(paths, settings)
    if remote is not None:
        with remote:
            counts = dbimport.status(remote)
    if as_json:
        _print_json(
            {"ok": True, "database": {"on": database.on, "reason": database.reason}, **counts}
        )
        return
    fields = {"Database": database.line()}
    for key, value in counts.items():
        if isinstance(value, dict):
            text = ", ".join(f"{number} {name}" for name, number in value.items()) or "none"
            fields[key] = text
        else:
            fields[key] = str(value)
    _print_fields(fields)


@auth_app.command("setup")
def auth_setup(verbose: VerboseOption = False) -> None:
    """Turn a token from the Graph API Explorer into one that does not expire, and save it."""
    paths = project_paths()
    _require_terminal("Run it yourself in a terminal window.")
    saved = settings_or_defaults(paths)
    if saved.fb_page_id and saved.fb_page_token:
        typer.echo(f"A token for Page {saved.fb_page_id} is already saved.")
        _confirm("Replace it?", "Cancelled. Nothing was changed.")

    typer.echo("The App Secret and the token stay hidden as you paste them.")
    meta_app = _prompt_app(saved)
    token = _prompt_secret("Token from the Graph API Explorer (hidden): ", "FB_PAGE_TOKEN")

    try:
        pages = meta_app.pages(token)
    except FbPosterError as error:
        error.message += " Nothing was saved."
        raise
    typer.echo("\nYour Pages:")
    for number, page in enumerate(pages, start=1):
        note = "" if page.can_post else "  (your role cannot create posts)"
        typer.echo(f"  {number}. {page.name} ({page.id}){note}")
    page = _pick_page(pages)

    info = meta_app.inspect(page.token)
    save_env(paths.env_file, meta_app.env_values(page))
    typer.echo(f"\nSaved the app and the token for {page.name} to {paths.env_file}")
    _print_token_notes(info)
    typer.echo("Next: uv run fbposter check")


def _prompt_app(saved: Settings) -> auth.MetaApp:
    """Ask for the App ID and App Secret. Enter keeps the saved ones."""
    app_id = typer.prompt("App ID", default=saved.fb_app_id).strip()
    if not app_id.isascii() or not app_id.isdigit():
        raise ConfigError("The App ID is a number. Find it at the top of your app's dashboard.")
    if saved.fb_app_secret and app_id == saved.fb_app_id:
        label = "App Secret (hidden, press Enter to keep the saved one): "
        secret = _prompt_secret(label, "FB_APP_SECRET", saved.fb_app_secret)
    else:
        secret = _prompt_secret("App Secret (hidden): ", "FB_APP_SECRET")
    return auth.MetaApp(app_id, secret, saved.graph_api_version)


def _pick_page(pages: list[auth.PageAccount]) -> auth.PageAccount:
    while True:
        number = typer.prompt(
            "Which Page? Enter its number", type=int, default=1 if len(pages) == 1 else None
        )
        if 1 <= number <= len(pages):
            return pages[number - 1]
        typer.echo(f"Pick a number from 1 to {len(pages)}.")


def _print_token_notes(info: TokenInfo) -> None:
    typer.echo(f"Token: {info.summary()}" if info.available else "Token details: unavailable")
    for name in ("FB_APP_ID", "FB_APP_SECRET", "FB_PAGE_ID", "FB_PAGE_TOKEN"):
        if os.environ.get(name):
            typer.echo(f"Warning: the {name} environment variable overrides .env.", err=True)


def _prompt_secret(label: str, name: str, default: SecretStr | None = None) -> SecretStr:
    value = getpass.getpass(label).strip()
    if not value:
        if default is None:
            raise ConfigError("Nothing was entered. Nothing was saved.")
        return default
    require_clean({name: value})
    return SecretStr(value)


@contextmanager
def _shared(paths: Paths, settings: Settings) -> Iterator[Remote | None]:
    """The shared database in database mode, else None. Closed afterwards."""
    remote = connect(paths, settings)
    if remote is None:
        yield None
        return
    with remote:
        yield remote


def _require_terminal(hint: str) -> None:
    if not sys.stdin.isatty():
        raise ConfirmationError(f"This needs an answer, but there is no terminal to ask in. {hint}")


def _confirm(question: str, cancelled: str) -> None:
    if not typer.confirm(question, default=False):
        raise ConfirmationError(cancelled)


def _local_time(when: datetime | None) -> str:
    return f"{when.astimezone():%Y-%m-%d %H:%M}" if when else "(no time)       "


def _print_json(payload: dict[str, Any]) -> None:
    # ASCII escapes, so the output survives any Windows code page.
    print(json.dumps(payload, indent=2))


def _print_fields(fields: dict[str, str]) -> None:
    """Aligned label/value lines. Values are plain text, so a post may contain [brackets]."""
    table = Table.grid(padding=(0, 2))
    table.add_column(style="bold", no_wrap=True)
    table.add_column(overflow="fold")
    for label, value in fields.items():
        table.add_row(Text(label), Text(value))
    Console().print(table)


def _print_result(result: PostResult, *, hint: bool = False) -> None:
    when = describe_schedule(result.schedule) if result.schedule else "now"
    if result.outcome != "dry_run":
        fields = {"Draft": result.draft, "Post ID": result.post_id or "unknown"}
        if result.schedule:
            fields["Goes out"] = when
        if result.permalink:
            fields["Link"] = result.permalink
        if result.archived_to:
            fields["Moved to"] = str(result.archived_to)
        typer.echo("Scheduled." if result.schedule else "Published.")
        _print_fields(fields)
    else:
        typer.echo("Dry run. Nothing was sent.\n" if hint else "Preview. Nothing is sent.\n")
        _print_fields({"Draft": result.draft, "Type": result.type, "Publish": when})
        for number, request in enumerate(result.requests, start=1):
            typer.echo(f"\nRequest {number}: {request['method']} {request['path']}")
            fields = dict(request["data"])
            if "file" in request:
                fields[f"{request['file']['field']} (file)"] = request["file"]["path"]
            _print_fields(fields)
        if hint:
            typer.echo("\nTo publish it for real, add --live.")
    _print_warnings(result.warnings)


def _print_step(step: str) -> None:
    typer.echo(f"{step}...", err=True)


def _print_warnings(warnings: tuple[str, ...] | list[str]) -> None:
    for warning in warnings:
        typer.echo(f"Warning: {warning}", err=True)


def run(args: list[str]) -> int:
    """Run one command and return its exit code."""
    as_json = "--json" in args
    verbose = "--verbose" in args or "-v" in args
    try:
        app(args=args, prog_name="fbposter")
    except FbPosterError as error:
        if as_json:
            details = error.details(verbose=verbose)
            _print_json({"ok": False, "exit_code": error.exit_code, "error": details})
        else:
            typer.echo(f"Error: {error.message}", err=True)
            if verbose and isinstance(error, GraphApiError) and error.raw:
                typer.echo(f"Meta's error: {json.dumps(error.raw, indent=2)}", err=True)
        return error.exit_code
    except SystemExit as error:
        code = error.code if isinstance(error.code, int) else EXIT_OK
        # Typer exits with 2 for bad arguments, but here 2 means an API error. Our own API errors
        # never come through this path.
        if code == 2:
            code = EXIT_VALIDATION
            if as_json:
                details = {"kind": "usage", "message": "Invalid arguments. See stderr."}
                _print_json({"ok": False, "exit_code": code, "error": details})
        return code
    return EXIT_OK


def main() -> None:
    # Windows may default to a code page that cannot print Vietnamese or emoji.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(run(sys.argv[1:]))


if __name__ == "__main__":
    main()
