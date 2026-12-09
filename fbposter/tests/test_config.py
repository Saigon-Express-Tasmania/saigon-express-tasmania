from __future__ import annotations

import pytest

from conftest import PAGE_ID, TOKEN
from fbposter.core.config import Paths, load_settings, project_paths, read_env, save_env
from fbposter.core.errors import ConfigError


def test_defaults_are_safe(paths: Paths) -> None:
    settings = load_settings(paths)
    assert settings.dry_run is True
    assert settings.graph_api_version == "v26.0"
    assert settings.fb_page_token is None


def test_reads_env_file_and_hides_token(configured: Paths) -> None:
    settings = load_settings(configured)
    page_id, token = settings.require_page()
    assert page_id == PAGE_ID
    assert token.get_secret_value() == TOKEN
    assert TOKEN not in repr(settings)
    assert TOKEN not in str(settings.model_dump())


def test_missing_values_are_named(paths: Paths) -> None:
    paths.env_file.write_text("FB_PAGE_ID=123\nFB_PAGE_TOKEN=\n", encoding="utf-8")
    with pytest.raises(ConfigError, match=r"^FB_PAGE_TOKEN not set"):
        load_settings(paths).require_page()


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("FB_PAGE_ID=my-page", "FB_PAGE_ID"),
        ("GRAPH_API_VERSION=26", "GRAPH_API_VERSION"),
        ("DRY_RUN=maybe", "DRY_RUN"),
    ],
)
def test_invalid_values_are_explained(paths: Paths, line: str, expected: str) -> None:
    paths.env_file.write_text(line, encoding="utf-8")
    with pytest.raises(ConfigError, match=expected):
        load_settings(paths)


def test_bad_token_is_not_quoted_in_the_error(paths: Paths) -> None:
    paths.env_file.write_text(f'FB_PAGE_TOKEN="{TOKEN} extra"', encoding="utf-8")
    with pytest.raises(ConfigError) as caught:
        load_settings(paths)
    assert TOKEN not in str(caught.value)
    assert "FB_PAGE_TOKEN" in str(caught.value)


def test_home_does_not_depend_on_the_current_folder(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    monkeypatch.delenv("FBPOSTER_HOME")
    (tmp_path / ".env").write_text("FB_PAGE_ID=999", encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    home = project_paths().home
    assert home != tmp_path
    assert (home / "pyproject.toml").is_file()


def test_unknown_home_is_reported(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("FBPOSTER_HOME", str(tmp_path / "nope"))
    with pytest.raises(ConfigError, match="FBPOSTER_HOME"):
        project_paths()


def test_save_env_changes_only_the_named_values(paths: Paths) -> None:
    paths.env_file.write_text("# note\nA_KEY=old\nB_KEY=gone\nGRAPH_API_VERSION=26\n")
    save_env(paths.env_file, {"A_KEY": "new=|.-_/+", "B_KEY": "", "C_KEY": "added"})
    assert paths.env_file.read_text(encoding="utf-8").splitlines() == [
        "# note",
        "A_KEY=new=|.-_/+",
        "B_KEY=",
        "GRAPH_API_VERSION=26",
        "C_KEY=added",
    ]
    # An invalid value elsewhere in the file does not stop this one, unlike load_settings.
    assert read_env(paths.env_file) == {
        "A_KEY": "new=|.-_/+",
        "GRAPH_API_VERSION": "26",
        "C_KEY": "added",
    }


@pytest.mark.parametrize("value", ["a b", "a\nDRY_RUN=false", "chào", "'a'", "${HOME}x"])
def test_save_env_refuses_a_value_that_would_not_read_back(paths: Paths, value: str) -> None:
    paths.env_file.write_text("A_KEY=old\n")
    with pytest.raises(ConfigError, match="B_KEY") as caught:
        save_env(paths.env_file, {"A_KEY": "new", "B_KEY": value})
    assert value not in str(caught.value)
    assert paths.env_file.read_text() == "A_KEY=old\n"


def test_unreadable_env_file_is_explained(paths: Paths) -> None:
    paths.env_file.write_text(f"FB_PAGE_TOKEN={TOKEN}", encoding="utf-16")
    with pytest.raises(ConfigError, match="UTF-8"):
        read_env(paths.env_file)
