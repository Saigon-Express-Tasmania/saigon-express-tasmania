"""Posts made from the website's menu: each format, links, promotions, stores and learning."""

from __future__ import annotations

import json
from datetime import datetime, timedelta

import pytest
from PIL import Image

from conftest import IDEA, NOW, SITE, Studio, Website
from fbposter import cli
from fbposter.core import generate as module
from fbposter.core.claude import Cost
from fbposter.core.config import load_settings
from fbposter.core.drafts import load_draft
from fbposter.core.errors import ConfigError
from fbposter.core.generate import (
    GenerateOptions,
    caption_warnings,
    load_info,
    reject_draft,
    text_warnings,
)
from fbposter.core.shop import load_shop
from fbposter.core.trends import MAX_PER_SOURCE, Trend, trim_trends

PHO = {
    **IDEA,
    "topic": "Pho weather",
    "goal": "menu",
    "product_ids": [11, 12],
    "caption": "Cold snap? Pho fixes that. 🍜\n\nOrder a Pho Bo at saigonexpress.com.au/menu/pho-bo"
    "\n\n#SaigonExpress #Hobart",
    "image_words": ["Pho weather"],
    "image_brief": "",
}
PLATTER = {
    **IDEA,
    "topic": "Office lunch",
    "goal": "catering",
    "product_ids": [31],
    "link": "/catering/party-platter",
    "caption": "Friday office lunch, sorted.\n\nOrder a Party platter for the team.\n\n"
    "#SaigonExpress #HobartCatering",
    "image_words": [],
    "image_brief": "",
}


def draft_of(studio: Studio, name: str):
    return load_draft(studio.paths.drafts / f"{name}.md", studio.paths, now=NOW)


def no_gemini(studio: Studio) -> bool:
    return not studio.gemini.called and not studio.model.called


# Formats


def test_a_real_photo_with_our_headline(studio: Studio, website: Website) -> None:
    studio.ideas = [PHO]
    [post] = studio.generate(format="photo").posts
    draft = draft_of(studio, post.name)
    assert draft.type == "photo"
    with Image.open(draft.images[0].path) as image:
        assert image.size == (1080, 1080)
        assert b"trainedAlgorithmicMedia" not in image.info.get("xmp", b"")
    assert no_gemini(studio)
    assert (post.format, post.goal, post.product_ids) == ("photo", "menu", [11, 12])
    # No link was planned, so the main dish's page is used.
    assert post.link == f"{SITE}/menu/pho-bo"
    assert (post.image_model, post.warnings) == ("", [])
    assert len(post.images) == 1
    [check] = studio.asked("problems")
    task = check["messages"][0]["content"][-1]["text"]
    # A single photo: only the main dish.
    assert "real photo from our menu, of Pho Bo, with words" in task
    text = studio.plan_text()
    for part in (
        "11 | Pho Bo | Noodles | popular | sold 1 in 30 days, 4 in 90 | has photo | /menu/pho-bo",
        "12 | Banh Mi Thit | Rolls | sold 0 in 30 days, 0 in 90 | 4 more asked for | has photo",
        "Catering packs, best sellers first:\n31 | Party platter",
        "SGE North Hobart | North Hobart | /stores/north-hobart | orders: "
        "https://northhobart.orders.example.com",
        "saigonexpress.com.au/stores/north-hobart",
        "real menu photo of the first dish",
    ):
        assert part in text, part
    for absent in ("<promotions>", "<dish_pictures>", "/member/login", "Secret new dish"):
        assert absent not in text, absent


def test_several_photos_and_a_reason_to_reject(studio: Studio, website: Website) -> None:
    # Rice paper rolls have no photo on the website.
    studio.ideas = [{**PHO, "product_ids": [11, 13, 12]}]
    [post] = studio.generate(format="photos").posts
    images = studio.paths.drafts / "images"
    files = [images / f"{post.name}.jpg", images / f"{post.name}.2.jpg"]
    draft = draft_of(studio, post.name)
    assert draft.type == "photos"
    assert [image.path for image in draft.images] == [file.resolve() for file in files]
    assert len(post.images) == 2
    assert no_gemini(studio)

    path = studio.paths.drafts / f"{post.name}.md"
    reject_draft(studio.paths, path, "  Too dark,\n and pho was last week ")
    assert not any(file.exists() for file in files)
    assert sorted(file.name for file in studio.paths.rejected.iterdir()) == sorted(
        [path.name, *(file.name for file in files)]
    )
    assert load_info(studio.paths, path).reject_reason == "Too dark, and pho was last week"
    studio.generate(format="photos")
    text = studio.plan_text()
    assert (
        "REJECTED by the owner 07 Dec: Pho weather (summer picnics). The owner's reason: " in text
    )
    assert "dishes shown in the last 30 days: Pho Bo, Rice paper rolls, Banh Mi Thit" in text


def test_a_link_post_is_tagged_for_the_statistics(studio: Studio, website: Website) -> None:
    studio.ideas = [PLATTER]
    [post] = studio.generate(format="link").posts
    draft = draft_of(studio, post.name)
    assert (draft.type, draft.images) == ("link", ())
    assert draft.link == (
        f"{SITE}/catering/party-platter?utm_source=facebook&utm_medium=social&utm_campaign={post.name}"
    )
    assert "utm_" not in draft.message
    assert post.link == f"{SITE}/catering/party-platter"
    assert (post.warnings, post.images) == ([], [])
    assert no_gemini(studio)
    assert studio.asked("problems") == []


def test_a_link_the_website_does_not_have(studio: Studio, website: Website) -> None:
    made_up = "https://saigonexpress.com.au/menu/made-up"
    studio.ideas = [
        {
            **PHO,
            "product_ids": [12],
            "link": made_up,
            "caption": "Grab a roll: saigonexpress.com.au/menu/made-up\n\n#SaigonExpress #Hobart",
        }
    ]
    [post] = studio.generate(format="link").posts
    assert post.link == f"{SITE}/menu/banh-mi-thit"
    assert post.warnings == [
        f"Claude's link {made_up} is not a page of our website; {SITE}/menu/banh-mi-thit is kept "
        "instead.",
        "The text links to a page our website does not have: saigonexpress.com.au/menu/made-up",
    ]


def test_one_store(studio: Studio, website: Website) -> None:
    studio.ideas = [{**PHO, "link": ""}]
    [post] = studio.generate(format="link", goal="menu", store=" sorell ").posts
    assert post.store == "Saigon Express Sorell"
    # Its ordering site is not ours, so it gets no tags.
    assert draft_of(studio, post.name).link == "https://sorell.orders.example.com"
    assert (
        "<one_store>\nSaigon Express Sorell | Sorell | /stores/sorell | orders: "
        "https://sorell.orders.example.com\n</one_store>"
    ) in studio.plan_text()
    assert "Every post's `goal` is menu" in studio.plan_text()
    with pytest.raises(
        ConfigError, match="The stores are: SGE North Hobart, Saigon Express Sorell"
    ):
        studio.generate(store="Launceston")


def test_promotions_only_when_ticked(studio: Studio, website: Website) -> None:
    studio.ideas = [{**PHO, "caption": f"{PHO['caption']}\n\n$2 off pho every Tuesday."}]
    [post] = studio.generate(format="photo").posts
    assert "Pho Tuesday" not in studio.plan_text()
    assert any("an offer or price you did not give: $2" in item for item in post.warnings)

    [post] = studio.generate(format="photo", promotions=True).posts
    text = studio.plan_text()
    assert (
        "<promotions>\nPho Tuesday | $2 off pho | Every Tuesday | ends 2026-12-31 | /menu\n"
        "</promotions>"
    ) in text
    assert "Spring deal" not in text
    assert not [item for item in post.warnings if "offer" in item]

    for row in website.tables["promotions"]:
        row["expires_at"] = "2026-12-01T00:00:00Z"
    result = studio.generate(format="photo", promotions=True)
    # The website was read today already.
    assert "Pho Tuesday" in studio.plan_text()
    studio.paths.shop.unlink()
    result = studio.generate(format="photo", promotions=True)
    assert "No promotion is live on the website, so none was mentioned." in result.warnings


def test_menu_photos_guide_the_drawing(studio: Studio, website: Website) -> None:
    studio.ideas = [{**IDEA, "product_ids": [11]}]
    [post] = studio.generate().posts
    parts = studio.drawing()
    labels = [part["text"] for part in parts if "text" in part]
    assert any(
        "from our menu: this is what our Pho Bo really looks like" in item for item in labels
    )
    assert sum("inlineData" in part for part in parts) == 1
    assert not [item for item in post.warnings if "No photo of this dish" in item]


def test_real_photos_need_the_website(studio: Studio) -> None:
    studio.ideas = [PHO]
    with pytest.raises(ConfigError, match="need the menu photos from the website"):
        studio.generate(format="photo")
    assert no_gemini(studio)


def test_only_drawing_needs_gemini(studio: Studio) -> None:
    settings = load_settings(studio.paths).model_copy(update={"gemini_api_key": None})
    with module._gemini(settings, GenerateOptions(format="link"), Cost()) as gemini:
        assert gemini is None
    with pytest.raises(ConfigError, match="GEMINI_API_KEY"):
        module._gemini(settings, GenerateOptions(format="ai"), Cost())


def test_options_are_checked() -> None:
    assert GenerateOptions(topic=" a  b ", store=" x ").checked().topic == "a b"
    for wrong in ({"count": 6}, {"format": "video"}, {"goal": "fame"}, {"shape": "wide"}):
        with pytest.raises(ConfigError):
            GenerateOptions(**wrong).checked()


# What the owner did


def test_owner_edits_are_learnt_from(studio: Studio) -> None:
    [post] = studio.generate().posts
    published = studio.paths.published / f"{post.name}--1_2.md"
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text("---\ntype: text\n---\nBeach lunch, sorted.\n\n#SaigonExpress", "utf-8")
    studio.generate()
    text = studio.plan_text()
    assert f"<owner_edits>\nWritten:\n{IDEA['caption']}\n\nWhat the owner published:\n" in text
    assert "Beach lunch, sorted." in text


def test_old_records_still_load(studio: Studio) -> None:
    [post] = studio.generate().posts
    record = studio.paths.generated / f"{post.name}.json"
    data = json.loads(record.read_text(encoding="utf-8"))
    data["image"] = data.pop("images")[0]
    for name in ("format", "goal", "caption", "link", "product_ids", "suggested_time"):
        data.pop(name)
    record.write_text(json.dumps(data), encoding="utf-8")
    old = load_info(studio.paths, studio.paths.drafts / f"{post.name}.md")
    assert (old.format, len(old.all_images())) == ("ai", 1)


def test_suggested_time() -> None:
    now = NOW.astimezone(module.ZONE)
    assert module._suggested_time("2026-12-08 10:30", now) == datetime(
        2026, 12, 8, 10, 30, tzinfo=module.ZONE
    )
    later = (now + timedelta(days=15)).strftime("%Y-%m-%d %H:%M")
    for text in ("2026-12-07 11:10", later, "tomorrow", ""):
        assert module._suggested_time(text, now) is None


# The words


GOOD = "Cold snap? Pho fixes that.\n\nOrder at saigonexpress.com.au/menu\n\n#SaigonExpress #Hobart"


@pytest.mark.parametrize(
    ("caption", "goal", "expected"),
    [
        (GOOD, "menu", []),
        ("Tag a friend who needs pho.\n\n#SaigonExpress #Pho", "engage", []),
        (f"{'Very ' * 20}long first line\n\n{GOOD}", "menu", ["The first line is 115"]),
        (f"Saigon Express has pho.\n{GOOD}", "menu", ["starts with our name"]),
        (
            "Pho is here.\n\nsaigonexpress.com.au/menu #SaigonExpress #Hobart",
            "menu",
            ["ask people"],
        ),
        ("Order pho today. #SaigonExpress #Hobart", "catering", ["no link"]),
        ("Order pho at saigonexpress.com.au #SaigonExpress", "menu", ["1 hashtags"]),
        ("Order pho at saigonexpress.com.au #Pho #Hobart", "menu", ["#SaigonExpress is missing"]),
    ],
)
def test_what_a_post_that_sells_needs(caption: str, goal: str, expected: list[str]) -> None:
    warnings = caption_warnings(caption, goal)
    assert len(warnings) == len(expected)
    for warning, part in zip(warnings, expected, strict=True):
        assert part in warning


def test_a_link_card_needs_no_link_in_the_text() -> None:
    assert caption_warnings("Order today. #SaigonExpress #Hobart", "menu", link_card=True) == []


def test_links_in_the_text(studio: Studio, website: Website) -> None:
    studio.ideas = [PHO]
    studio.generate(format="photo")
    shop = load_shop(studio.paths)
    assert text_warnings("saigonexpress.com.au/menu/pho-bo and /vi/menu", [], "", shop) == []
    assert text_warnings("Order at sorell.orders.example.com", [], "", shop) == []
    [warning] = text_warnings("www.saigonexpress.com.au/menu/nope.", [], "", shop)
    assert warning.endswith("does not have: saigonexpress.com.au/menu/nope")
    [warning] = text_warnings("ubereats.com/saigon", [], "", shop)
    assert "another website: ubereats.com" in warning


# Trends


def test_trends_are_trimmed() -> None:
    def trend(term: str, source: str, **more: object) -> Trend:
        return Trend(term=term, source=source, **more)

    items = [
        trend("Election results", "wikipedia", region="AU"),
        trend("Pho", "wikipedia", region="Global", growth=50),
        trend("banh mi near me", "google_suggest"),
        trend("Banh  Mi near me", "bing_suggest"),
        *(trend(f"term {number}", "google_trends") for number in range(30)),
        trend("rising", "google_trends", growth=300),
        trend("big", "google_trends", volume=5000),
    ]
    kept = trim_trends(items)
    assert [item.term for item in kept if item.source != "google_trends"] == [
        "Pho",
        "banh mi near me",
    ]
    google = [item.term for item in kept if item.source == "google_trends"]
    assert len(google) == MAX_PER_SOURCE
    assert google[:3] == ["rising", "big", "term 0"]


def test_the_research_reads_the_forecast_and_event_pages(studio: Studio) -> None:
    studio.paths.event_pages.parent.mkdir(parents=True, exist_ok=True)
    studio.paths.event_pages.write_text(
        "# Pages\nhttps://www.discovertasmania.com.au/whats-on/\nnot a page\n"
        "https://farmgatemarket.com.au/\n",
        encoding="utf-8",
    )
    studio.generate()
    [search] = [request for request in studio.claude.requests if "tools" in request]
    tools = {tool["name"]: tool for tool in search["tools"]}
    assert tools["web_fetch"]["allowed_domains"] == [
        "farmgatemarket.com.au",
        "www.bom.gov.au",
        "www.discovertasmania.com.au",
    ]
    assert tools["web_fetch"]["max_uses"] == 3
    assert tools["web_search"]["max_uses"] == 8
    # Many searches each send all that was found so far: a cheaper model, and the cache.
    assert search["model"] == "claude-sonnet-5-5"
    assert search["cache_control"] == {"type": "ephemeral"}
    question = json.dumps(search["messages"])
    assert "bom.gov.au" in question
    assert "farmgatemarket.com.au" in question


# The command line


def test_command_with_a_format(studio: Studio, website: Website, capsys) -> None:
    studio.ideas = [PHO]
    assert cli.run(["generate", "--format", "photo", "--goal", "menu"]) == 0
    output = capsys.readouterr().out
    for part in ("Format", "photo", "Goal", "menu", f"{SITE}/menu/pho-bo", "Beach lunch, sorted."):
        assert part in output, part
    assert no_gemini(studio)
    assert cli.run(["generate", "--format", "video"]) == 1
    assert cli.run(["generate", "--store", "Launceston"]) == 1
    assert "No store is called 'Launceston'" in capsys.readouterr().err


def test_command_ideas_first(
    studio: Studio, website: Website, capsys, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert cli.run(["generate", "--pick", "--json"]) == 1
    assert cli.run(["generate", "--pick"]) == 1
    assert "no terminal" in capsys.readouterr().err
    assert studio.claude.requests == []

    studio.ideas = [PHO, PLATTER]
    questions = []
    monkeypatch.setattr(cli.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(cli.typer, "prompt", lambda text, default: questions.append(default) or "2")
    assert cli.run(["generate", "--pick", "--format", "link"]) == 0
    output = capsys.readouterr().out
    assert "1. Pho weather  [menu]" in output
    assert "2. Office lunch  [catering]" in output
    assert questions == ["1"]
    assert [path.name for path in studio.paths.drafts.glob("auto-*.md")] == [
        next(iter(studio.paths.drafts.glob("auto-*office-lunch.md"))).name
    ]
    assert len(studio.asked("posts")) == 1

    monkeypatch.setattr(cli.typer, "prompt", lambda text, default: "9")
    assert cli.run(["generate", "--pick", "--format", "link"]) == 1
    assert "'9' is not one of the ideas. Nothing was made." in capsys.readouterr().err


def test_command_sources(studio: Studio, website: Website, capsys) -> None:
    assert cli.run(["sources"]) == 0
    output = capsys.readouterr().out
    for part in (
        "Search trends",
        "Menu",
        "3 items, 2 with photos",
        "1 packs",
        "Stores",
        "SGE North Hobart",
        "orders in the last 90 days",
        "Style guide",
    ):
        assert part in output, part
    count = len(website.queries)
    assert cli.run(["sources", "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert (data["menu_items"], data["catering_packs"], data["pages"]) == (3, 1, 13)
    assert "dishes" not in data["website"]
    assert len(website.queries) == count
    assert cli.run(["sources", "--refresh", "--json"]) == 0
    assert len(website.queries) > count
    assert studio.claude.requests == []


def test_command_costs(studio: Studio, capsys) -> None:
    assert cli.run(["costs"]) == 0
    assert "Nothing was spent" in capsys.readouterr().out
    assert cli.run(["generate", "--json"]) == 0
    capsys.readouterr()
    assert cli.run(["costs"]) == 0
    output = capsys.readouterr().out
    for part in ("in the last 7 days", "4 calls", "web research", "planning", "drawing"):
        assert part in output, part
    assert cli.run(["costs", "--days", "30", "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["calls"] == 4
    assert data["usd"] == pytest.approx(0.003 + 2 * 0.006 + 0.134, abs=0.001)
    assert set(data["by_step"]) == {"web research", "planning", "drawing", "image check"}
