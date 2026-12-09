from __future__ import annotations

import httpx
import pytest
import respx
from pydantic import SecretStr

from conftest import API, JPEG, NOW, PAGE_ID, TOKEN
from fbposter.core.archive import fetch_old_posts, load_posts, photo_file
from fbposter.core.config import Paths
from fbposter.core.errors import GraphApiError, SeedError
from fbposter.core.graph import GraphClient

POSTS = f"{API}/{PAGE_ID}/published_posts"
CDN = "https://scontent-syd2-1.xx.fbcdn.net"


def photo(photo_id: str, host: str = CDN) -> dict:
    return {
        "media_type": "photo",
        "target": {"id": photo_id},
        "media": {"image": {"src": f"{host}/{photo_id}.jpg?oh=1", "width": 900, "height": 900}},
    }


def post(number: int, *attachments: dict, when: str = "2026-11-01T01:02:03+0000", **more) -> dict:
    return {
        "id": f"{PAGE_ID}_{number}",
        "message": f"Post {number}",
        "created_time": when,
        "permalink_url": f"https://www.facebook.com/{number}",
        "reactions": {"data": [], "summary": {"total_count": number * 10}},
        "attachments": {"data": list(attachments)},
        **more,
    }


def answer(*posts: dict, after: str | None = None) -> httpx.Response:
    paging = {}
    if after:
        link = f"{POSTS}?access_token={TOKEN}&fields=id&limit=50&after={after}"
        paging = {"cursors": {"after": after}, "next": link}
    return httpx.Response(200, json={"data": list(posts), "paging": paging})


def mock_photos() -> respx.Route:
    return respx.get(url__startswith=CDN).mock(
        return_value=httpx.Response(200, content=JPEG, headers={"content-type": "image/jpeg"})
    )


@pytest.fixture
def client(token: SecretStr):
    with GraphClient(token, "v26.0") as client:
        yield client


@respx.mock
def test_saves_posts_and_photos_once(client: GraphClient, paths: Paths) -> None:
    album = {
        "media_type": "album",
        "target": {"id": "900"},
        "subattachments": {"data": [photo("11"), photo("12")]},
    }
    shared = post(3, photo("13"), status_type="shared_story")
    video = {"media_type": "video", "target": {"id": "14"}, "media": {"image": {"src": CDN}}}
    pages = [
        answer(post(5, album, shares={"count": 4}), after="CURSOR"),
        answer(post(4, photo("15"), video), shared),
    ]
    listing = respx.get(POSTS).mock(side_effect=[*pages, *pages])
    photos = mock_photos()

    result = fetch_old_posts(client, PAGE_ID, paths, now=NOW)
    assert (result.posts, result.new_posts, result.new_photos) == (3, 3, 3)
    saved = load_posts(paths)
    assert [item.photos for item in saved if item.photos] == [("11", "12"), ("15",)]
    assert next(item for item in saved if item.shares).reactions == 50
    assert photo_file(paths, "11").read_bytes() == JPEG

    # The second time, the list is read again but no photo is.
    again = fetch_old_posts(client, PAGE_ID, paths, now=NOW)
    assert (again.new_posts, again.new_photos) == (0, 0)
    assert photos.call_count == 3
    assert listing.calls[1].request.url.params["after"] == "CURSOR"


@respx.mock
def test_the_token_stays_in_the_header_and_with_facebook(client: GraphClient, paths: Paths) -> None:
    respx.get(POSTS).mock(side_effect=[answer(post(2, photo("1")), after="C"), answer(post(1))])
    photos = mock_photos()
    fetch_old_posts(client, PAGE_ID, paths, now=NOW)
    for call in respx.calls:
        assert TOKEN not in str(call.request.url)
    assert TOKEN not in str(photos.calls[0].request.headers)
    for file in paths.data.rglob("*"):
        assert file.is_dir() or TOKEN.encode() not in file.read_bytes()


@respx.mock
def test_stops_at_the_oldest_month(client: GraphClient, paths: Paths) -> None:
    old = post(1, when="2020-01-01T00:00:00+0000")
    listing = respx.get(POSTS).mock(side_effect=lambda request: answer(post(2), old, after="C"))
    assert fetch_old_posts(client, PAGE_ID, paths, now=NOW).posts == 1
    assert listing.call_count == 1

    listing.mock(side_effect=[answer(post(2), old)])
    assert fetch_old_posts(client, PAGE_ID, paths, now=NOW, months=None).posts == 2


@respx.mock
def test_asks_for_less_when_the_answer_is_too_long(client: GraphClient, paths: Paths) -> None:
    error = {"code": 1, "message": "Please reduce the amount of data you're asking for"}
    too_long = httpx.Response(500, json={"error": error})
    listing = respx.get(POSTS).mock(side_effect=[too_long, answer(post(1))])
    assert fetch_old_posts(client, PAGE_ID, paths, now=NOW).posts == 1
    assert [call.request.url.params["limit"] for call in listing.calls] == ["50", "25"]

    listing.mock(side_effect=lambda request: too_long)
    with pytest.raises(GraphApiError):
        fetch_old_posts(client, PAGE_ID, paths, now=NOW)


@respx.mock
def test_photos_only_come_from_facebook(client: GraphClient, paths: Paths) -> None:
    strange = [photo("1", "https://evil.example"), photo("2", "http://a.fbcdn.net")]
    respx.get(POSTS).mock(return_value=answer(post(1, *strange, photo("../../3"), photo("4"))))
    page = httpx.Response(200, text="<html>", headers={"content-type": "text/html"})
    respx.get(url__startswith=CDN).mock(return_value=page)
    result = fetch_old_posts(client, PAGE_ID, paths, now=NOW)
    assert (result.new_photos, result.failed_photos) == (0, 3)
    assert not list(paths.data.rglob("*.jpg"))


def test_a_damaged_archive_is_reported(paths: Paths) -> None:
    paths.archive_posts.parent.mkdir(parents=True)
    paths.archive_posts.write_text("{broken\n", encoding="utf-8")
    with pytest.raises(SeedError, match="fetch the old posts again"):
        load_posts(paths)
