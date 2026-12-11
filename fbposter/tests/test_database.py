"""Database mode: the shared fb_* tables and R2, faked. Nothing here reaches the network."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
import respx
from pydantic import SecretStr

from conftest import (
    API,
    DESCRIPTION,
    NOW,
    PAGE_ID,
    TOKEN,
    Studio,
    picture,
)
from fakedb import CDN_URL, DB_KEY, DB_PUBLIC_KEY, DB_URL, FakeRest, FakeStorage
from fbposter.core import dbimport, r2
from fbposter.core import posts as fb_posts
from fbposter.core.claude import Claude, Cost
from fbposter.core.config import Paths, load_settings
from fbposter.core.db import Remote, connect, mode, stored_text
from fbposter.core.errors import (
    DatabaseError,
    DraftError,
    DuplicateError,
    HistoryError,
    OutcomeUnknownError,
)
from fbposter.core.generate import GeneratedPost, generate_posts
from fbposter.core.graph import GraphClient
from fbposter.core.imagegen import Gemini
from fbposter.core.images import look_at, open_image, to_jpeg
from fbposter.core.models import OldPost
from fbposter.core.publisher import build_plan, publish_db_post
from fbposter.core.seeds import load_records, scan, seed_picture
from fbposter.core.trends import event_pages

FEED = f"{API}/{PAGE_ID}/feed"


@pytest.fixture
def web() -> Iterator[respx.MockRouter]:
    with respx.mock(assert_all_called=False) as router:
        yield router


@pytest.fixture
def rest(web: respx.MockRouter) -> FakeRest:
    return FakeRest(web)


@pytest.fixture
def storage() -> FakeStorage:
    return FakeStorage()


@pytest.fixture
def remote(rest: FakeRest, storage: FakeStorage) -> Iterator[Remote]:
    with rest.remote(storage) as opened:
        yield opened


def shared_mode(paths: Paths, *, r2_in_env: bool = True) -> None:
    lines = [
        f"SUPABASE_URL={DB_URL}",
        f"SUPABASE_PUBLISHABLE_KEY={DB_PUBLIC_KEY}",
        f"SUPABASE_SERVICE_ROLE_KEY={DB_KEY}",
    ]
    if r2_in_env:
        lines += [
            "R2_ACCOUNT_ID=account0123",
            "R2_ACCESS_KEY_ID=access0123",
            "R2_SECRET_ACCESS_KEY=secret0123",
            "R2_BUCKET=bucket-test",
            f"R2_PUBLIC_URL={CDN_URL}/",
        ]
    with paths.env_file.open("a", encoding="utf-8") as file:
        file.write("\n".join(lines) + "\n")


def jpeg(number: int, size: tuple[int, int] = (600, 600)) -> bytes:
    return to_jpeg(picture(number, size))


# The contract with the admin


def test_digest_is_the_same_as_the_admins() -> None:
    expected = hashlib.sha256(b"photo\n\nab,cd\nHi\nthere").hexdigest()
    assert fb_posts.post_digest("photo", None, ["ab", "cd"], "Hi\nthere") == expected


def test_an_image_without_a_hash_counts_by_its_address() -> None:
    post = fb_posts.DbPost(
        id="1",
        name="mine",
        status="draft",
        post_type="photo",
        caption="Hi ",
        images=[{"url": f"{CDN_URL}/a.jpg"}],
    )
    text = f"photo\n\n{CDN_URL}/a.jpg\nHi "
    assert post.digest == hashlib.sha256(text.encode()).hexdigest()


def test_r2_keys() -> None:
    assert r2.seed_key("0123456789") == "facebook/seeds/0123456789.jpg"
    assert r2.post_key("auto-x") == "facebook/posts/auto-x.jpg"
    assert r2.post_key("auto-x", 2) == "facebook/posts/auto-x.2.jpg"


# The client


def test_every_page_of_rows_is_read(rest: FakeRest, remote: Remote) -> None:
    for number in range(1500):
        rest.add("fb_archive_posts", id=f"{number:05d}")
    rows = remote.db.select("fb_archive_posts", columns="id", order="id")
    assert [row["id"] for row in rows] == [f"{number:05d}" for number in range(1500)]
    offsets = [params["offset"] for params, _ in rest.sent("GET", "fb_archive_posts")]
    assert offsets == ["0", "1000"]
    assert len(remote.db.select("fb_archive_posts", order="id", limit=3)) == 3


def test_upsert_merges_or_keeps(rest: FakeRest, remote: Remote) -> None:
    remote.db.upsert("fb_config", {"key": "playbook", "value": "a"}, on_conflict="key")
    remote.db.upsert("fb_config", {"key": "playbook", "value": "b"}, on_conflict="key")
    assert [row["value"] for row in rest.tables["fb_config"]] == ["b"]
    params, body = rest.sent("POST", "fb_config")[-1]
    assert params == {"on_conflict": "key", "columns": "key,value"}
    assert body == [{"key": "playbook", "value": "b"}]
    assert rest.prefers[-1][2] == "resolution=merge-duplicates,missing=default,return=minimal"

    remote.db.upsert(
        "fb_config", {"key": "playbook", "value": "c"}, on_conflict="key", ignore_duplicates=True
    )
    assert [row["value"] for row in rest.tables["fb_config"]] == ["b"]
    assert rest.prefers[-1][2].startswith("resolution=ignore-duplicates")


def test_only_one_publisher_can_claim_a_post(rest: FakeRest, remote: Remote) -> None:
    rest.add("fb_posts", name="auto-x", post_type="text", caption="Hi")
    post = fb_posts.find(remote.db, "auto-x")
    assert post is not None
    claimed = fb_posts.claim(remote.db, post)
    assert claimed is not None and claimed.status == "publishing"
    params, body = rest.sent("PATCH", "fb_posts")[0]
    assert params["status"] == "in.(draft,failed)"
    assert params["updated_at"] == f"eq.{post.updated_at.isoformat()}"
    assert body == {"status": "publishing"}
    assert rest.prefers[-1][2] == "return=representation"
    # Taken: the second one gets nothing.
    assert fb_posts.claim(remote.db, post) is None


def test_a_post_changed_since_it_was_read_cannot_be_claimed(rest: FakeRest, remote: Remote) -> None:
    rest.add("fb_posts", name="auto-x", post_type="text", caption="Hi")
    post = fb_posts.find(remote.db, "auto-x")
    assert post is not None
    remote.db.update("fb_posts", {"id": f"eq.{post.id}"}, {"caption": "Changed"})
    assert fb_posts.claim(remote.db, post) is None
    assert rest.tables["fb_posts"][0]["status"] == "draft"


def test_the_key_never_shows_in_an_error(rest: FakeRest, remote: Remote) -> None:
    rest.fail("GET", "fb_posts", httpx.Response(401, json={"message": f"bad key {DB_KEY}"}))
    with pytest.raises(DatabaseError, match="refused the key") as caught:
        fb_posts.find(remote.db, "auto-x")
    assert DB_KEY not in caught.value.message

    rest.fail("GET", "fb_posts", httpx.ConnectError(f"cannot reach {DB_KEY}"))
    with pytest.raises(DatabaseError, match=r"Could not reach the database \(ConnectError\)") as e:
        fb_posts.find(remote.db, "auto-x")
    assert DB_KEY not in e.value.message


def test_tables_that_are_not_there_yet(web: respx.MockRouter) -> None:
    rest = FakeRest(web, tables=())
    with (
        rest.remote() as remote,
        pytest.raises(DatabaseError, match=r"no fb_posts yet\. Push the Facebook posts migration"),
    ):
        fb_posts.find(remote.db, "auto-x")


def test_sales_come_from_the_database_function(rest: FakeRest, remote: Remote) -> None:
    rest.rpcs["fb_product_sales"] = lambda args: {
        "orders_counted": 7,
        "products": [{"product_id": 11, "sold_30": 2, "sold_90": 5, "requested_90": 1}],
    }
    assert remote.db.rpc("fb_product_sales", {"p_days": 90})["orders_counted"] == 7
    assert rest.sent("POST", "rpc/fb_product_sales")[0][1] == {"p_days": 90}


def test_sales_totals_come_from_the_database_in_database_mode(paths: Paths) -> None:
    from conftest import Website, connect_website
    from fbposter.core.shop import shop_data

    connect_website(paths)
    with respx.mock(assert_all_called=False) as web:
        site, rest = Website(web), FakeRest(web)
        rest.rpcs["fb_product_sales"] = lambda args: {
            "orders_counted": 9,
            "products": [{"product_id": 11, "sold_30": 2, "sold_90": 5, "requested_90": 1}],
        }
        with rest.remote() as remote:
            shop, warnings = shop_data(paths, load_settings(paths), now=NOW, remote=remote)
    assert warnings == []
    assert shop is not None and shop.orders_counted == 9
    sales = {dish.id: (dish.sold_30, dish.sold_90, dish.requested_90) for dish in shop.dishes}
    assert sales[11] == (2, 5, 1) and sales[12] == (0, 0, 0)
    assert rest.sent("POST", "rpc/fb_product_sales")[0][1] == {"p_days": 90, "p_recent_days": 30}
    # No order is read at all.
    assert not [table for table, _, _ in site.queries if table in ("orders", "order_items")]


# The mode


def test_files_are_used_without_the_database_settings(paths: Paths) -> None:
    settings = load_settings(paths)
    assert not mode(paths, settings).on
    assert connect(paths, settings) is None


def test_database_mode_with_the_admins_r2_settings(paths: Paths) -> None:
    shared_mode(paths, r2_in_env=False)
    settings = load_settings(paths)
    assert not mode(paths, settings).on
    admin = paths.site / "admin"
    admin.mkdir()
    (admin / ".env.local").write_text(
        "VITE_R2_ACCOUNT_ID=account0123\nVITE_R2_ACCESS_KEY_ID=access0123\n"
        "VITE_R2_SECRET_ACCESS_KEY=secret0123\nVITE_R2_BUCKET=bucket-test\n"
        f"VITE_R2_PUBLIC_URL={CDN_URL}\n",
        encoding="utf-8",
    )
    found = mode(paths, settings)
    assert found.on
    assert "db.test" in found.reason and "bucket-test" in found.reason
    assert "secret0123" not in found.line()
    config = r2.r2_config(paths, settings)
    assert config is not None and config.endpoint == "https://account0123.r2.cloudflarestorage.com"

    with paths.env_file.open("a", encoding="utf-8") as file:
        file.write("FBPOSTER_DATABASE=off\n")
    assert not mode(paths, load_settings(paths)).on


def test_connect_opens_the_database_and_r2(
    paths: Paths, storage: FakeStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    shared_mode(paths)
    monkeypatch.setattr(r2, "open_storage", lambda config: storage)
    remote = connect(paths, load_settings(paths))
    assert remote is not None
    with remote:
        assert remote.storage is storage
        assert remote.public_url == CDN_URL


# Reading from the database, with the files as fallback


def test_the_admins_texts_come_first(paths: Paths, rest: FakeRest, remote: Remote) -> None:
    paths.playbook.parent.mkdir(parents=True, exist_ok=True)
    paths.playbook.write_text("From the file", encoding="utf-8")
    paths.facebook_brief.parent.mkdir(parents=True, exist_ok=True)
    paths.facebook_brief.write_text("Brief from the file", encoding="utf-8")
    rest.add("fb_config", key="playbook", value="From the admin")
    rest.add("fb_config", key="facebook_brief", value="  ")
    rest.add("fb_config", key="event_pages", value="https://events.test/a\nnot a page\n")
    assert stored_text(remote, "playbook", paths.playbook) == "From the admin"
    assert stored_text(remote, "facebook_brief", paths.facebook_brief) == "Brief from the file"
    assert stored_text(None, "playbook", paths.playbook) == "From the file"
    assert event_pages(paths, remote) == ["https://events.test/a"]
    # Read once per run.
    assert len(rest.sent("GET", "fb_config")) == 1


def test_models_set_in_the_admin_win(paths: Paths, rest: FakeRest, remote: Remote) -> None:
    rest.add("fb_config", key="check_model", value="claude-sonnet-5-5")
    rest.add("fb_config", key="seed_model", value="")
    settings = remote.models(load_settings(paths))
    assert settings.check_model == "claude-sonnet-5-5"
    assert settings.seed_model == load_settings(paths).seed_model


def record_line(content: bytes, name: str, **description: object) -> dict:
    sha = hashlib.sha256(content).hexdigest()
    look = look_at(open_image(content))
    return {
        "id": sha[:10],
        "name": name,
        "sha256": sha,
        "look": {"thumbnail": look.thumbnail, "width": look.width, "height": look.height},
        "at": NOW.isoformat(),
        "model": "claude-haiku-5-5",
        "description": {**DESCRIPTION, **description},
    }


def test_descriptions_in_the_database_are_used(
    paths: Paths, posters: Path, rest: FakeRest, remote: Remote, web: respx.MockRouter
) -> None:
    mine = jpeg(1)
    (posters / "mine.jpg").write_bytes(mine)
    line = record_line(mine, "mine.jpg")
    paths.descriptions.parent.mkdir(parents=True, exist_ok=True)
    paths.descriptions.write_text(json.dumps(line) + "\n", encoding="utf-8")
    theirs = jpeg(2)
    other = record_line(theirs, "upload.jpg", shows="A bowl of pho")
    rest.add(
        "fb_seed_pictures",
        **{key: value for key, value in other.items() if key != "at"},
        described_at=NOW.isoformat(),
        source="upload",
        image_url=f"{CDN_URL}/facebook/seeds/{other['id']}.jpg",
    )
    waiting = record_line(jpeg(3), "waiting.jpg")
    rest.add("fb_seed_pictures", **{**waiting, "description": None}, source="upload")

    records = load_records(paths, remote)
    assert set(records) == {line["id"], other["id"]}
    library = scan(paths, load_settings(paths), remote=remote)
    seeds = {seed.id: seed for seed in library.seeds()}
    assert set(seeds) == {line["id"], other["id"]}
    shared = seeds[other["id"]]
    assert shared.description.shows == "A bowl of pho"
    assert shared.path == paths.seed_cache / f"{other['id']}.jpg"

    download = web.get(shared.url).mock(return_value=httpx.Response(200, content=theirs))
    assert seed_picture(paths, shared) == shared.path
    assert shared.path.read_bytes() == theirs
    # Downloaded once.
    assert seed_picture(paths, shared) == shared.path
    assert download.call_count == 1
    # Nothing was written to the paid-for file.
    assert paths.descriptions.read_text(encoding="utf-8") == json.dumps(line) + "\n"


def test_old_posts_come_from_the_database(paths: Paths, rest: FakeRest, remote: Remote) -> None:
    from fbposter.core.archive import load_posts

    rest.add("fb_archive_posts", id="1_2", message="Hello", created_time=NOW.isoformat())
    [post] = load_posts(paths, remote)
    assert post.message == "Hello" and post.permalink == "https://www.facebook.com/1_2"


def test_trends_are_shared(
    paths: Paths, rest: FakeRest, remote: Remote, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fbposter.core import trends

    item = {"term": "pho near me", "source": "google_suggest", "region": "AU", "growth": 10}
    rest.add(
        "fb_trend_snapshots",
        generated_at=(NOW - timedelta(hours=2)).isoformat(),
        origin="edge",
        items=[item],
    )
    found, warnings = trends.search_trends(paths, now=NOW, remote=remote)
    assert [trend.term for trend in found] == ["pho near me"] and warnings == []

    # A day old: the keyword tool runs, and its result is shared.
    def run_tool(paths: Paths) -> None:
        paths.trends.parent.mkdir(parents=True, exist_ok=True)
        fresh = {"generated_at": NOW.isoformat(), "sources": {}, "items": [{**item, "growth": 50}]}
        paths.trends.write_text(json.dumps(fresh), encoding="utf-8")

    monkeypatch.setattr(trends, "_run_tool", run_tool)
    found, _ = trends.search_trends(paths, now=NOW + timedelta(days=1), remote=remote)
    assert found[0].growth == 50
    newest = max(rest.tables["fb_trend_snapshots"], key=lambda row: row["generated_at"])
    assert newest["origin"] == "keyword-tool" and newest["items"][0]["growth"] == 50


# Generating


def generate(studio: Studio, remote: Remote | None) -> object:
    settings = load_settings(studio.paths)
    cost = Cost(studio.paths.costs)
    with (
        Claude(settings.require_claude(), cost=cost) as claude,
        Gemini(settings.require_gemini(), settings.gemini_image_model, cost=cost) as gemini,
    ):
        return generate_posts(studio.paths, settings, claude, gemini, now=NOW, remote=remote)


def test_generated_drafts_go_to_the_database(studio: Studio) -> None:
    rest, storage = FakeRest(studio.web), FakeStorage()
    rest.add("fb_config", key="facebook_brief", value="From the admin: three emoji at most.")
    with rest.remote(storage) as remote:
        result = generate(studio, remote)
    [post] = result.posts
    [row] = rest.tables["fb_posts"]
    assert row["name"] == post.name
    assert (row["status"], row["origin"], row["post_type"]) == ("draft", "fbposter", "photo")
    assert row["caption"] == post.caption.strip()
    assert row["link"] is None
    [image] = row["images"]
    key = f"facebook/posts/{post.name}.jpg"
    assert image["path"] == key and image["url"] == f"{CDN_URL}/{key}"
    assert image["made_by_ai"] is True
    assert image["sha256"] == hashlib.sha256(storage.files[key][0]).hexdigest()
    assert image["look"]["width"] == image["width"]
    assert GeneratedPost.model_validate(row["generated"]).name == post.name
    assert row["generated"]["usd"] == post.usd > 0
    # In the database only.
    assert not (studio.paths.drafts / f"{post.name}.md").exists()
    assert not (studio.paths.generated / f"{post.name}.json").exists()
    assert "From the admin: three emoji at most." in studio.asked("posts")[0]["system"]
    [research] = rest.tables["fb_web_research"]
    assert research["day"] == "2026-12-07" and "Notes from the web" in research["notes"]

    # The next plan knows it.
    with rest.remote(storage) as remote:
        generate(studio, remote)
    assert f"generated 07 Dec: {post.topic}" in studio.plan_text()
    names = [row["name"] for row in rest.tables["fb_posts"]]
    assert len(set(names)) == 2


def test_a_draft_the_database_refuses_is_kept_as_files(studio: Studio) -> None:
    rest = FakeRest(studio.web)
    rest.fail("POST", "fb_posts", httpx.Response(500, json={"message": "down"}))
    with rest.remote() as remote:
        result = generate(studio, remote)
    [post] = result.posts
    assert (studio.paths.drafts / f"{post.name}.md").is_file()
    assert (studio.paths.generated / f"{post.name}.json").is_file()
    assert any("saved on this computer only" in warning for warning in result.warnings)


# Publishing a post of the database


class Publish:
    def __init__(self, paths: Paths, rest: FakeRest, remote: Remote) -> None:
        self.paths, self.rest, self.remote = paths, rest, remote

    def add(self, **row: object) -> fb_posts.DbPost:
        row = {"name": "auto-2026-12-07-hello", "post_type": "text", "caption": "Hello", **row}
        name = str(row["name"])
        self.rest.add("fb_posts", **row)
        post = fb_posts.find(self.remote.db, name)
        assert post is not None
        return post

    def __call__(self, post: fb_posts.DbPost, **options: object) -> object:
        plan = build_plan(fb_posts.ready_draft(post, now=NOW), PAGE_ID)
        with GraphClient(SecretStr(TOKEN), "v26.0") as client:
            return publish_db_post(
                plan, post, client, self.paths, self.remote.db, clock=lambda: NOW, **options
            )

    @property
    def row(self) -> dict:
        return self.rest.tables["fb_posts"][0]

    @property
    def events(self) -> list[str]:
        return [row["event"] for row in self.rest.tables["fb_publish_events"]]


@pytest.fixture
def publish(paths: Paths, rest: FakeRest, remote: Remote) -> Publish:
    return Publish(paths, rest, remote)


def test_publishing_a_database_post(publish: Publish, web: respx.MockRouter) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add(caption="Hello\n")
    result = publish(post)
    assert result.post_id == "1_2"
    assert feed.calls[0].request.content.decode() == "message=Hello%0A"
    row = publish.row
    assert row["status"] == "published"
    assert row["fb_post_id"] == "1_2"
    assert row["permalink"] == "https://www.facebook.com/1_2"
    assert row["published_caption"] == "Hello\n"
    assert row["published_at"] == NOW.isoformat()
    attempt, published = publish.rest.tables["fb_publish_events"]
    assert (attempt["event"], published["event"]) == ("attempt", "published")
    assert attempt["attempt_id"] == published["attempt_id"]
    assert uuid.UUID(attempt["attempt_id"])
    for event in (attempt, published):
        assert event["post_id"] == post.id and event["post_name"] == post.name
        assert event["digest"] == post.digest and event["origin"] == "fbposter"
    assert published["fb_post_id"] == "1_2"
    with pytest.raises(DraftError, match="It is published"):
        publish(post)


def test_a_scheduled_post_has_no_publish_time_yet(publish: Publish, web: respx.MockRouter) -> None:
    web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add(schedule_at=(NOW + timedelta(days=1)).isoformat())
    publish(post)
    assert publish.row["status"] == "scheduled" and publish.row["published_at"] is None


def test_a_post_someone_else_claimed_is_not_sent(publish: Publish, web: respx.MockRouter) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add()
    publish.rest.fail("PATCH", "fb_posts", httpx.Response(200, json=[]))
    with pytest.raises(DraftError, match="being published by someone else"):
        publish(post)
    publish.row["status"] = "publishing"
    with pytest.raises(DraftError, match="It is publishing"):
        publish(post)
    assert feed.call_count == 0
    assert publish.events == []


def test_a_post_changed_after_review_is_not_sent(publish: Publish, web: respx.MockRouter) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add()
    publish.row["caption"] = "Hello, changed in the admin"
    with pytest.raises(DraftError, match="changed after you reviewed it"):
        publish(post)
    assert feed.call_count == 0


def test_the_same_content_is_not_published_twice(publish: Publish, web: respx.MockRouter) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "3_4"}))
    post = publish.add()
    publish.rest.add(
        "fb_publish_events",
        attempt_id=str(uuid.uuid4()),
        event="published",
        digest=post.digest,
        fb_post_id="1_2",
        permalink="https://www.facebook.com/1_2",
        post_name="another-post",
    )
    with pytest.raises(DuplicateError, match="already published"):
        publish(post)
    # Deleted from the Page since: it may go out again.
    publish.rest.add(
        "fb_publish_events", attempt_id=str(uuid.uuid4()), event="deleted", fb_post_id="1_2"
    )
    assert publish(post).post_id == "3_4"
    assert feed.call_count == 1


def test_an_unclear_try_of_the_same_post_blocks_another(
    publish: Publish, web: respx.MockRouter
) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add()
    # Logged by name only, with other text: a fixed typo does not make it safe.
    publish.rest.add(
        "fb_publish_events",
        attempt_id=str(uuid.uuid4()),
        event="attempt",
        digest="0" * 64,
        post_name=post.name,
    )
    with pytest.raises(DuplicateError, match="no clear result"):
        publish(post)
    assert feed.call_count == 0
    assert publish(post, allow_duplicate=True).post_id == "1_2"


def test_a_lost_answer_leaves_the_post_unknown(publish: Publish, web: respx.MockRouter) -> None:
    feed = web.post(FEED).mock(
        side_effect=[httpx.ReadTimeout("x"), httpx.Response(200, json={"id": "1_2"})]
    )
    post = publish.add()
    with pytest.raises(OutcomeUnknownError, match="may or may not be on the Page"):
        publish(post)
    assert publish.row["status"] == "unknown"
    assert publish.events == ["attempt", "unknown"]
    unknown = publish.rest.tables["fb_publish_events"][1]
    assert "may or may not" in unknown["error"]

    with pytest.raises(DraftError, match="no clear result"):
        publish(post)
    assert feed.call_count == 1
    assert publish(post, allow_duplicate=True).post_id == "1_2"
    assert publish.row["status"] == "published"


def test_a_refused_post_can_be_tried_again(publish: Publish, web: respx.MockRouter) -> None:
    error = {"error": {"message": "No", "code": 100}}
    web.post(FEED).mock(
        side_effect=[httpx.Response(400, json=error), httpx.Response(200, json={"id": "1_2"})]
    )
    post = publish.add()
    with pytest.raises(Exception, match="No"):
        publish(post)
    assert publish.row["status"] == "failed"
    post = fb_posts.find(publish.remote.db, post.name)
    assert publish(post).post_id == "1_2"
    assert publish.events == ["attempt", "failed", "attempt", "published"]


def test_nothing_is_sent_if_the_log_cannot_be_written(
    publish: Publish, web: respx.MockRouter
) -> None:
    feed = web.post(FEED).mock(return_value=httpx.Response(200, json={"id": "1_2"}))
    post = publish.add(status="failed")
    publish.rest.fail("POST", "fb_publish_events", httpx.Response(500, json={"message": "x"}))
    with pytest.raises(HistoryError, match="nothing was sent"):
        publish(post)
    assert feed.call_count == 0
    # Back to how it was.
    assert publish.row["status"] == "failed"


# Import


def write_home(paths: Paths, posters: Path) -> dict[str, object]:
    """A home with one of everything that `db import` copies."""
    paths.descriptions.parent.mkdir(parents=True, exist_ok=True)
    poster, person = jpeg(1, (1600, 1200)), jpeg(2)
    (posters / "poster.jpg").write_bytes(poster)
    (posters / "person.jpg").write_bytes(person)
    lines = [
        record_line(poster, "poster.jpg", shows="An old description"),
        record_line(poster, "poster.jpg"),
        record_line(person, "person.jpg", has_people=True),
        {
            "id": "abcdef0123",
            "name": "made.jpg",
            "sha256": "abcdef0123" + "0" * 54,
            "at": NOW.isoformat(),
            "skipped": "made by fbposter",
        },
    ]
    paths.descriptions.write_text("".join(json.dumps(line) + "\n" for line in lines), "utf-8")

    old = OldPost(id="1_1", message="Old post", created_time=NOW, permalink="https://fb.test/1")
    paths.archive_posts.parent.mkdir(parents=True, exist_ok=True)
    paths.archive_posts.write_text(old.model_dump_json() + "\n", encoding="utf-8")
    paths.playbook.write_text("The playbook", encoding="utf-8")
    paths.facebook_brief.parent.mkdir(parents=True, exist_ok=True)
    paths.facebook_brief.write_text("The brief", encoding="utf-8")
    paths.event_pages.write_text("https://events.test/a\n", encoding="utf-8")

    paths.generated.mkdir(parents=True)
    paths.rejected.mkdir(parents=True)
    paths.published.mkdir(parents=True)
    images = paths.drafts / "images"

    def generated(name: str, **more: object) -> None:
        info = GeneratedPost(
            name=name, created_at=NOW, topic=name, trend="t", caption="Text", **more
        )
        (paths.generated / f"{name}.json").write_text(info.model_dump_json(), "utf-8")

    draft, sent, rejected = "auto-2026-12-06-draft", "auto-2026-12-05-sent", "auto-2026-12-04-no"
    for name, folder in ((draft, images), (sent, images), (rejected, paths.rejected)):
        generated(name, reject_reason="Too sweet" if name == rejected else "")
        (folder / f"{name}.jpg").write_bytes(jpeg(len(name)))
    front = "---\ntype: photo\nimages: [images/{name}.jpg]\n---\n{body}\n"
    (paths.drafts / f"{draft}.md").write_text(front.format(name=draft, body="Waiting"), "utf-8")
    (paths.published / f"{sent}--1_2.md").write_text(front.format(name=sent, body="Sent"), "utf-8")
    (paths.rejected / f"{rejected}.md").write_text(front.format(name=rejected, body="No"), "utf-8")
    (paths.drafts / "mine.md").write_text("---\ntype: text\n---\nBy hand\n", "utf-8")

    attempt = uuid.uuid4().hex
    events = [
        {"event": "attempt", "at": NOW.isoformat(), "attempt_id": attempt, "draft": f"{sent}.md"},
        {
            "event": "published",
            "at": NOW.isoformat(),
            "attempt_id": attempt,
            "draft": f"{sent}.md",
            "type": "photo",
            "post_id": "1_2",
            "permalink": "https://www.facebook.com/1_2",
        },
    ]
    paths.history.write_text("".join(json.dumps(item) + "\n" for item in events), "utf-8")

    paths.trends.parent.mkdir(parents=True, exist_ok=True)
    newest = {"generated_at": NOW.isoformat(), "sources": {}, "items": []}
    older = {**newest, "generated_at": (NOW - timedelta(days=2)).isoformat()}
    paths.trends.write_text(json.dumps(newest), "utf-8")
    (paths.trends.parent / "2026-12-07.json").write_text(json.dumps(newest), "utf-8")
    (paths.trends.parent / "2026-12-05.json").write_text(json.dumps(older), "utf-8")
    ideas = {"day": "2026-12-07", "notes": "Markets on Saturday", "sources": []}
    paths.ideas.write_text(json.dumps(ideas), "utf-8")
    return {"draft": draft, "sent": sent, "rejected": rejected, "poster": lines[1]}


def test_import_dry_run_counts_what_it_would_send(paths: Paths, posters: Path) -> None:
    write_home(paths, posters)
    plan = dbimport.plan_import(paths, load_settings(paths))
    assert plan.counts() == {
        "seed_pictures": 3,
        "seed_images": 1,
        "archive_posts": 1,
        "config": 3,
        "posts": 3,
        "post_images": 3,
        "publish_events": 2,
        "trend_snapshots": 2,
        "web_research": 1,
    }
    assert plan.problems == []


def test_import_copies_everything_once(
    paths: Paths, posters: Path, rest: FakeRest, storage: FakeStorage, remote: Remote
) -> None:
    home = write_home(paths, posters)
    rest.add("fb_config", key="facebook_brief", value="Edited in the admin")
    before = paths.descriptions.read_bytes()
    plan = dbimport.plan_import(paths, load_settings(paths))
    result = dbimport.apply_import(plan, remote, paths)
    assert result.added == {
        "config": 2,
        "seed_pictures": 3,
        "archive_posts": 1,
        "posts": 3,
        "publish_events": 2,
        "trend_snapshots": 2,
        "web_research": 1,
    }
    assert result.uploaded == 4

    poster = home["poster"]
    seeds = {row["id"]: row for row in rest.tables["fb_seed_pictures"]}
    shared = seeds[poster["id"]]
    assert shared["description"]["shows"] == DESCRIPTION["shows"]
    assert shared["image_path"] == f"facebook/seeds/{poster['id']}.jpg"
    assert shared["image_url"] == f"{CDN_URL}/facebook/seeds/{poster['id']}.jpg"
    assert (shared["width"], shared["height"], shared["source"]) == (1280, 960, "poster")
    content, kind = storage.files[shared["image_path"]]
    assert kind == "image/jpeg" and content[:2] == b"\xff\xd8"
    people = [
        row for row in seeds.values() if row["description"] and row["description"]["has_people"]
    ]
    assert people[0]["image_url"] is None
    assert seeds["abcdef0123"]["skipped"] == "made by fbposter"

    config = {row["key"]: row["value"] for row in rest.tables["fb_config"]}
    assert config == {
        "facebook_brief": "Edited in the admin",
        "playbook": "The playbook",
        "event_pages": "https://events.test/a\n",
    }

    posts = {row["name"]: row for row in rest.tables["fb_posts"]}
    assert "mine" not in posts
    draft = posts[home["draft"]]
    assert (draft["status"], draft["caption"], draft["post_type"]) == ("draft", "Waiting", "photo")
    key = f"facebook/posts/{home['draft']}.jpg"
    assert draft["images"][0]["path"] == key
    assert storage.files[key][0] == (paths.drafts / "images" / f"{home['draft']}.jpg").read_bytes()
    sent = posts[home["sent"]]
    assert sent["status"] == "published"
    assert (sent["fb_post_id"], sent["published_caption"]) == ("1_2", "Sent")
    assert sent["permalink"] == "https://www.facebook.com/1_2"
    assert sent["published_at"] == NOW.isoformat()
    rejected = posts[home["rejected"]]
    assert (rejected["status"], rejected["reject_reason"]) == ("rejected", "Too sweet")

    events = rest.tables["fb_publish_events"]
    sent_post = fb_posts.find(remote.db, home["sent"])
    assert [event["event"] for event in events] == ["attempt", "published"]
    for event in events:
        assert event["origin"] == "import" and event["post_id"] == sent_post.id
        assert event["digest"] == sent_post.digest
        assert uuid.UUID(event["attempt_id"])
    snapshots = rest.tables["fb_trend_snapshots"]
    assert sorted(row["origin"] for row in snapshots) == ["import", "import"]
    assert rest.tables["fb_web_research"][0]["notes"] == "Markets on Saturday"

    # Again: nothing new, nothing uploaded twice, nothing changed.
    tables = json.dumps(rest.tables, sort_keys=True, default=str)
    uploads = dict(storage.files)
    again = dbimport.apply_import(dbimport.plan_import(paths, load_settings(paths)), remote, paths)
    assert set(again.added.values()) == {0}
    assert again.uploaded == 0
    assert storage.files == uploads
    assert json.dumps(rest.tables, sort_keys=True, default=str) == tables
    assert paths.descriptions.read_bytes() == before


def test_publishing_an_imported_post_again_is_refused(
    paths: Paths, posters: Path, rest: FakeRest, remote: Remote, web: respx.MockRouter
) -> None:
    home = write_home(paths, posters)
    dbimport.apply_import(dbimport.plan_import(paths, load_settings(paths)), remote, paths)
    sent = fb_posts.find(remote.db, home["sent"])
    copy = rest.add(
        "fb_posts",
        name="copy",
        post_type=sent.post_type.value,
        caption=sent.caption,
        images=[image.model_dump() for image in sent.images],
    )
    publish = Publish(paths, rest, remote)
    with pytest.raises(DuplicateError, match="already published"):
        publish(fb_posts.find(remote.db, copy["name"]))


def test_import_needs_the_database_to_apply(paths: Paths) -> None:
    from fbposter.cli import run

    assert run(["db", "import", "--apply"]) == 1


def test_import_dry_run_on_the_command_line(
    paths: Paths, posters: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    from fbposter.cli import run

    write_home(paths, posters)
    assert run(["db", "import", "--json"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["applied"] is False and printed["would_send"]["posts"] == 3


def test_status_counts_rows(
    paths: Paths,
    rest: FakeRest,
    storage: FakeStorage,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    from fbposter.cli import run

    shared_mode(paths)
    monkeypatch.setattr(r2, "open_storage", lambda config: storage)
    rest.add("fb_posts", name="a", status="draft")
    rest.add("fb_posts", name="b", status="published")
    assert run(["db", "status", "--json"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["database"]["on"] is True
    assert printed["fb_posts"] == 2
    assert printed["posts_by_status"] == {"draft": 1, "published": 1}
    # Reads only.
    assert all(method in ("GET", "HEAD") for method, *_ in rest.requests)


def test_publish_finds_a_database_draft_by_name(
    paths: Paths,
    rest: FakeRest,
    storage: FakeStorage,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    from fbposter.cli import run

    shared_mode(paths)
    monkeypatch.setattr(r2, "open_storage", lambda config: storage)
    with paths.env_file.open("a", encoding="utf-8") as file:
        file.write(f"FB_PAGE_ID={PAGE_ID}\nFB_PAGE_TOKEN={TOKEN}\n")
    rest.add("fb_posts", name="auto-2026-12-07-hello", post_type="text", caption="Hi there")
    assert run(["publish", "auto-2026-12-07-hello", "--json"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["outcome"] == "dry_run"
    assert printed["requests"][0]["data"] == {"message": "Hi there"}
    # A file is still found when the database has no such draft.
    (paths.drafts / "mine.md").write_text("---\ntype: text\n---\nBy hand\n", "utf-8")
    assert run(["preview", "mine"]) == 0
    assert run(["publish", "nothing-here", "--json"]) == 1


def test_the_drafts_list_shows_the_database(paths: Paths, rest: FakeRest, remote: Remote) -> None:
    from fbposter.core.history import History

    rest.add("fb_posts", name="auto-2026-12-07-a", post_type="text", caption="Waiting")
    rest.add("fb_posts", name="auto-2026-12-06-b", post_type="text", status="published")
    rest.add("fb_posts", name="auto-2026-12-05-c", post_type="text", status="rejected")
    (paths.drafts / "mine.md").write_text("---\ntype: text\n---\nBy hand\n", "utf-8")
    (paths.drafts / "auto-2026-12-07-a.md").write_text("---\ntype: text\n---\nOld copy\n", "utf-8")
    (paths.drafts / "auto-2026-12-01-x.md").write_text(
        "---\ntype: text\n---\nNot shared\n", "utf-8"
    )
    entries = fb_posts.list_shared(paths, History(paths.history), remote.db, now=NOW)
    names = [(entry.path.name, str(entry.status), entry.post is not None) for entry in entries]
    assert names == [
        ("auto-2026-12-07-a", "draft", True),
        ("auto-2026-12-01-x.md", "draft", False),
        ("mine.md", "draft", False),
        ("auto-2026-12-06-b", "published", True),
    ]


def test_changes_to_a_waiting_draft(paths: Paths, rest: FakeRest, remote: Remote) -> None:
    rest.add(
        "fb_posts",
        name="auto-x",
        post_type="text",
        caption="Old",
        generated={"name": "auto-x", "warnings": ["About the image", "About the text"]},
    )
    post = fb_posts.find(remote.db, "auto-x")
    changed = fb_posts.set_caption(remote.db, post, "New", ["About the image"])
    assert changed.caption == "New"
    assert changed.generated == {"name": "auto-x", "warnings": ["About the image"]}
    when = NOW + timedelta(days=1)
    assert fb_posts.set_schedule(remote.db, changed, when, now=NOW).schedule_at == when
    rejected = fb_posts.reject(remote.db, changed, "  Too   sweet ", now=NOW)
    assert (rejected.status, rejected.reject_reason) == ("rejected", "Too sweet")
    with pytest.raises(DraftError, match="no longer a draft"):
        fb_posts.set_caption(remote.db, rejected, "Again", [])


def test_deleting_a_post_is_logged_in_the_database(
    paths: Paths, rest: FakeRest, remote: Remote, web: respx.MockRouter
) -> None:
    from fbposter.core.history import History
    from fbposter.core.publisher import delete_post

    web.delete(f"{API}/1_2").mock(return_value=httpx.Response(200, json={"success": True}))
    rest.add("fb_posts", name="sent", post_type="text", status="published", fb_post_id="1_2")
    rest.add("fb_archive_posts", id="1_2", message="Sent")
    with GraphClient(SecretStr(TOKEN), "v26.0") as client:
        assert delete_post("1_2", client, History(paths.history), remote.db) == []
    [event] = rest.tables["fb_publish_events"]
    assert (event["event"], event["fb_post_id"], event["post_name"]) == ("deleted", "1_2", "sent")
    assert rest.tables["fb_posts"][0]["status"] == "deleted"
    assert rest.tables["fb_archive_posts"] == []
