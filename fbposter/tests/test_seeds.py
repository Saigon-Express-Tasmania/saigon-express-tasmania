from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import httpx2
import pytest

from conftest import CLAUDE_KEY, DESCRIPTION, FakeClaude, asks_for, picture
from fbposter import cli
from fbposter.core import seeds
from fbposter.core.config import Paths, load_settings
from fbposter.core.errors import BusyError, ClaudeError, SeedError, StoppedError
from fbposter.core.history import only_one
from fbposter.core.images import facebook_photo_id, look_at, open_image, to_jpeg
from fbposter.core.models import OldPost

pytestmark = pytest.mark.usefixtures("ready")


@pytest.fixture(autouse=True)
def describes(claude_api: FakeClaude) -> FakeClaude:
    """Claude describes every image the same way, and writes a style guide."""

    def answer(request: dict) -> dict:
        if "guide" in asks_for(request):
            return {"guide": "## Voice\nFriendly.", "best_posts": ["1_2", "1_1", "nonsense"]}
        return DESCRIPTION

    claude_api.answer = answer
    return claude_api


def update(paths: Paths, *, limit: int | None = None, on_step=lambda step: None) -> int:
    settings = load_settings(paths)
    plan = seeds.plan_update(seeds.scan(paths, settings), settings, limit=limit)
    return seeds.run_update(paths, settings, plan, on_step=on_step).described


def new_images(paths: Paths) -> int:
    return len(seeds.scan(paths, load_settings(paths)).new)


def save(folder: Path, number: int, name: str = "", **options: object) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (name or f"poster {number}.png")
    picture(number).save(path, **options)
    return path


def save_posts(paths: Paths, *posts: OldPost) -> None:
    paths.archive_posts.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(f"{post.model_dump_json()}\n" for post in posts)
    paths.archive_posts.write_text(text, encoding="utf-8")


# Cheap


def test_the_request_is_small(paths: Paths, posters: Path, claude_api: FakeClaude) -> None:
    save(paths.archive_images, 1, "77.jpg")
    post = OldPost(id="1_1", message="Crispy pork! " * 100, permalink="", photos=("77",))
    save_posts(paths, post)
    paths.playbook.parent.mkdir()
    paths.playbook.write_text("done", encoding="utf-8")
    assert update(paths) == 1
    [request] = claude_api.requests
    assert request["model"] == "claude-haiku-5-5"
    assert request["output_config"]["effort"] == "low"
    assert "system" not in request
    image, instructions, hint = request["messages"][0]["content"]
    assert image["source"]["media_type"] == "image/jpeg"
    sent = open_image(base64.b64decode(image["source"]["data"]))
    assert sent.size == (756, 756)
    assert len(instructions["text"]) < 250
    assert len(hint["text"]) < 400
    assert "Crispy pork!" in hint["text"]


# Never twice


def test_nothing_is_sent_twice(paths: Paths, posters: Path, claude_api: FakeClaude) -> None:
    for number in range(5):
        save(posters, number)
    assert update(paths) == 5
    assert len(claude_api.requests) == 5
    assert update(paths) == 0
    # Not even when everything but the descriptions is gone, as on a new computer.
    paths.seed_index.unlink()
    assert update(paths) == 0
    assert len(claude_api.requests) == 5


def test_copies_count_as_the_same_picture(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    original = save(posters, 1)
    save(posters, 2)
    assert update(paths) == 2

    original.rename(posters / "renamed.png")
    # Facebook returns a smaller, re-compressed version under another name.
    small = picture(1).resize((600, 600))
    paths.archive_images.mkdir(parents=True)
    (paths.archive_images / "123.jpg").write_bytes(to_jpeg(small, quality=50))
    (posters / "sub").mkdir()
    (posters / "sub" / "copy.webp").write_bytes(b"")
    picture(2).save(posters / "sub" / "copy.webp", quality=60)
    assert new_images(paths) == 0
    assert update(paths) == 0
    assert len(claude_api.requests) == 2


def test_the_same_new_picture_is_described_once(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    save(posters, 1, "a.png")
    save(posters, 1, "b.jpg", quality=60)
    assert update(paths) == 1
    assert len(claude_api.requests) == 1


def test_the_facebook_photo_number_is_enough(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    name = "488_1210855284069625_596_n.jpg"
    assert facebook_photo_id(name) == "1210855284069625"
    assert facebook_photo_id("IMG_7581.JPG") is None
    save(posters, 1, name)
    update(paths)
    # Cropped by Facebook, so it looks different.
    save(paths.archive_images, 9, "1210855284069625.jpg")
    assert update(paths) == 0
    assert len(claude_api.requests) == 1


def test_a_new_prompt_or_model_starts_nothing(
    paths: Paths, posters: Path, claude_api: FakeClaude, monkeypatch: pytest.MonkeyPatch
) -> None:
    save(posters, 1)
    update(paths)
    monkeypatch.setattr(seeds, "INSTRUCTIONS", "Something else entirely")
    monkeypatch.setenv("SEED_MODEL", "claude-opus-5-5")
    assert update(paths) == 0
    assert len(claude_api.requests) == 1


def test_declined_and_unreadable_images_are_not_tried_again(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    (posters / "broken.jpg").write_bytes(b"\xff\xd8\xff not really")
    save(posters, 1)
    claude_api.answer = lambda request: {"content": [], "stop_reason": "refusal"}
    update(paths)
    reasons = {record.skipped for record in seeds.load_records(paths).values()}
    assert reasons == {"not a readable image", "Claude declined to describe it"}
    assert len(claude_api.requests) == 1
    update(paths)
    assert len(claude_api.requests) == 1


def test_an_unusable_answer_is_asked_for_once_more(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    save(posters, 1)
    claude_api.answer = lambda request: "nonsense"
    update(paths)
    update(paths)
    assert len(claude_api.requests) == 2


def test_a_failure_half_way_keeps_what_was_paid_for(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    for number in range(8):
        save(posters, number)
    error = {"type": "error", "error": {"type": "x", "message": "Your credit balance is too low"}}

    def answer(request: dict) -> object:
        paid = len(claude_api.requests) <= 3
        return DESCRIPTION if paid else httpx2.Response(400, json=error)

    claude_api.answer = answer
    with pytest.raises(ClaudeError, match=r"credit has run out.*3 images were described.*5 are"):
        update(paths)
    claude_api.answer = lambda request: DESCRIPTION
    claude_api.requests.clear()
    assert update(paths) == 5
    assert len(claude_api.requests) == 5
    assert len(seeds.load_records(paths)) == 8


def test_stopping_keeps_every_answer_that_arrived(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    for number in range(12):
        save(posters, number)

    def stop(step: str) -> None:
        if step.startswith("Describing images: 2"):
            raise StoppedError("Stopped")

    with pytest.raises(StoppedError):
        update(paths, on_step=stop)
    described = len(seeds.load_records(paths))
    assert described == len(claude_api.requests)
    assert 2 <= described < 12
    update(paths)
    assert len(claude_api.requests) == 12


def test_two_runs_at_once(paths: Paths, posters: Path, claude_api: FakeClaude) -> None:
    save(posters, 1)
    with only_one(paths.ai_lock, "busy"), pytest.raises(BusyError):
        update(paths)
    assert claude_api.requests == []


def test_a_damaged_line_is_an_error_not_a_second_payment(paths: Paths, posters: Path) -> None:
    save(posters, 1)
    update(paths)
    with paths.descriptions.open("a", encoding="utf-8") as file:
        file.write("<<<<<<< HEAD\n")
    with pytest.raises(SeedError, match=r"Line 2 of .* is damaged"):
        update(paths)


def test_our_own_generated_pictures_are_not_seeds(
    paths: Paths, posters: Path, claude_api: FakeClaude
) -> None:
    look = look_at(picture(1))
    image = {"sha256": "0" * 64, "look": vars(look)}
    paths.generated.mkdir(parents=True)
    (paths.generated / "auto-1.json").write_text(json.dumps({"image": image}), encoding="utf-8")
    # It comes back from the Page, re-compressed.
    save(paths.archive_images, 1, "55.jpg", quality=50)
    assert update(paths) == 0
    # Still known after data/generated is gone.
    (paths.generated / "auto-1.json").unlink()
    library = seeds.scan(paths, load_settings(paths))
    assert library.new == []
    assert library.seeds() == []
    assert claude_api.requests == []


# What the descriptions are used for


def test_seeds_know_how_their_posts_did(paths: Paths, posters: Path) -> None:
    save(posters, 1, "488_1210855284069625_596_n.jpg")
    save_posts(
        paths,
        OldPost(id="1_1", message="a", permalink="", reactions=7, photos=("1210855284069625",)),
        OldPost(id="1_2", message="b", permalink="", reactions=90, photos=("1210855284069625",)),
    )
    update(paths)
    [seed] = seeds.scan(paths, load_settings(paths)).seeds()
    assert seed.reactions == 90
    assert seed.description.dishes == ["banh mi"]
    assert seed.path.parent == posters.resolve()


def test_playbook(paths: Paths, posters: Path, claude_api: FakeClaude) -> None:
    long = "A post that is long enough to learn something from, number"
    posts = [
        OldPost(id="1_1", message=f"{long} one", permalink="", reactions=5),
        OldPost(id="1_2", message=f"{long} two", permalink="", reactions=50),
        OldPost(id="1_3", message=f"{long}  TWO", permalink="", reactions=3),
        OldPost(id="1_4", message="Yum", permalink=""),
    ]
    save_posts(paths, *posts)
    update(paths)
    [request] = claude_api.requests
    assert request["model"] == "claude-opus-5-5"
    listing = request["messages"][0]["content"][0]["text"]
    assert "[1_1]" in listing
    assert "[1_3]" not in listing
    assert "[1_4]" not in listing
    text = paths.playbook.read_text(encoding="utf-8")
    assert "## Voice" in text
    # Copied from the post itself, best first.
    assert text.index(f"{long} two") < text.index(f"{long} one")

    paths.playbook.write_text("My own edits", encoding="utf-8")
    update(paths)
    assert paths.playbook.read_text(encoding="utf-8") == "My own edits"
    assert len(claude_api.requests) == 1


# Commands


def run(capsys: pytest.CaptureFixture[str], *args: str) -> tuple[int, str]:
    code = cli.run(["seeds", *args])
    captured = capsys.readouterr()
    return code, captured.out + captured.err


def test_update_asks_first(
    paths: Paths,
    posters: Path,
    claude_api: FakeClaude,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for number in range(3):
        save(posters, number)
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    code, text = run(capsys, "update", "--no-fetch")
    assert code == 1
    assert "describe 3 new images. Estimated cost: less than US$0.01" in text
    assert claude_api.requests == []

    code, text = run(capsys, "update", "--no-fetch", "--limit", "1", "--yes")
    assert code == 0
    assert "1 image described" in text
    assert len(claude_api.requests) == 1
    assert cli.run(["seeds", "update", "--no-fetch", "--yes", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["described"] == 2

    code, text = run(capsys, "update", "--no-fetch")
    assert code == 0
    assert "nothing was new" in text
    assert len(claude_api.requests) == 3


def test_status_and_redo(
    paths: Paths, posters: Path, claude_api: FakeClaude, capsys: pytest.CaptureFixture[str]
) -> None:
    save(posters, 1, "menu.png")
    update(paths)
    claude_api.answer = lambda request: {**DESCRIPTION, "dishes": ["pho"]}
    code, text = run(capsys, "redo", "MENU.png", "--yes")
    assert code == 0
    assert "pho" in text
    [record] = seeds.load_records(paths).values()
    assert record.description.dishes == ["pho"]
    assert len(paths.descriptions.read_text(encoding="utf-8").splitlines()) == 2
    assert new_images(paths) == 0

    code, text = run(capsys, "redo", "other.png", "--yes")
    assert code == 1
    assert "No image called other.png" in text
    code, text = run(capsys, "status", "--json")
    assert json.loads(text) == {
        "ok": True,
        "posts": 0,
        "files": 1,
        "pictures": 1,
        "described": 1,
        "skipped": 0,
        "new": 0,
        "playbook": False,
    }


def test_the_key_is_never_saved_with_the_descriptions(paths: Paths, posters: Path) -> None:
    save(posters, 1)
    update(paths)
    assert CLAUDE_KEY not in paths.descriptions.read_text(encoding="utf-8")
