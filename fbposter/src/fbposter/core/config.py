"""Settings (.env) and the folders the app works in."""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from io import StringIO
from pathlib import Path

from dotenv import dotenv_values
from pydantic import SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from fbposter.core.errors import ConfigError

DEFAULT_API_VERSION = "v26.0"
# Plans, writes and checks posts.
DEFAULT_CLAUDE_MODEL = "claude-opus-5-5"
# Describes old images, each one once. A tenth of a US dollar covers a few hundred.
DEFAULT_SEED_MODEL = "claude-haiku-5-5"
# The day's web research: many searches, each sending all that was found so far again.
DEFAULT_RESEARCH_MODEL = "claude-sonnet-5-5"
DEFAULT_IMAGE_MODEL = "gemini-3-pro-image"


@dataclass(frozen=True)
class Paths:
    """Every file location, derived from one project folder."""

    home: Path

    @property
    def env_file(self) -> Path:
        return self.home / ".env"

    @property
    def drafts(self) -> Path:
        return self.home / "drafts"

    @property
    def published(self) -> Path:
        return self.drafts / "published"

    @property
    def data(self) -> Path:
        return self.home / "data"

    @property
    def history(self) -> Path:
        return self.data / "history.jsonl"

    @property
    def lock(self) -> Path:
        return self.data / "publish.lock"

    # Old posts, saved from the Page

    @property
    def archive_posts(self) -> Path:
        return self.data / "archive" / "posts.jsonl"

    @property
    def archive_images(self) -> Path:
        return self.data / "archive" / "images"

    # What we know about old images and posts. In git, because it cost money to make.

    @property
    def descriptions(self) -> Path:
        return self.home / "seeds" / "descriptions.jsonl"

    @property
    def playbook(self) -> Path:
        return self.home / "seeds" / "playbook.md"

    @property
    def seed_index(self) -> Path:
        """Which file is which description. Can be rebuilt at any time without Claude."""
        return self.data / "seed-index.json"

    @property
    def costs(self) -> Path:
        """What each call to Claude and Gemini cost, one line per call."""
        return self.data / "costs.jsonl"

    @property
    def ai_lock(self) -> Path:
        """Held while something that costs money runs, so it cannot run twice at once."""
        return self.data / "ai.lock"

    # Generated posts

    @property
    def generated(self) -> Path:
        return self.data / "generated"

    @property
    def rejected(self) -> Path:
        return self.data / "rejected"

    @property
    def ideas(self) -> Path:
        """The day's web research."""
        return self.data / "web-ideas.json"

    @property
    def shop(self) -> Path:
        """What the website sells, as read on the day: menu, promotions, stores and pages."""
        return self.data / "shop.json"

    @property
    def shop_images(self) -> Path:
        """Photos of dishes from the website, saved the first time a post uses them."""
        return self.data / "shop" / "images"

    @property
    def facebook_brief(self) -> Path:
        return self.home / "brand" / "facebook-brief.md"

    @property
    def event_pages(self) -> Path:
        """Pages the daily web research reads for local events. One address per line."""
        return self.home / "brand" / "event-pages.txt"

    @property
    def fonts(self) -> Path:
        return self.home / "brand" / "fonts"

    @property
    def logo(self) -> Path:
        return self.home / "brand" / "logo.png"

    # The website project this folder sits in

    @property
    def site(self) -> Path:
        return self.home.parent

    @property
    def brand_brief(self) -> Path:
        return self.site / "scripts" / "blog-brand-brief.md"

    @property
    def keyword_tool(self) -> Path:
        return self.site / "scripts" / "seo-keywords.mjs"

    @property
    def trends(self) -> Path:
        return self.site / "refs" / "seo-trends" / "latest.json"

    @property
    def site_env(self) -> Path:
        """The website's own settings. Only its public database address and key are read."""
        return self.site / ".env.local"

    @property
    def admin_env(self) -> tuple[Path, ...]:
        """The admin's settings, in the order Vite reads them: a later file wins.

        Only its R2 storage settings are read, when fbposter's .env has none."""
        admin = self.site / "admin"
        return (admin / ".env", admin / ".env.local")

    @property
    def seed_cache(self) -> Path:
        """Seed pictures that are only in the database, downloaded the first time one is drawn
        from."""
        return self.data / "seed-cache"

    @property
    def trend_files(self) -> Path:
        """The keyword tool's dated copies of its results."""
        return self.trends.parent


def project_paths() -> Paths:
    """The fbposter folder, whatever the current directory is.

    The current directory is deliberately not used: this project sits inside another one that has
    its own `.env`.
    """
    override = os.environ.get("FBPOSTER_HOME")
    if override:
        home = Path(override).expanduser().resolve()
        if not home.is_dir():
            raise ConfigError(f"FBPOSTER_HOME points to a folder that does not exist: {home}")
        return Paths(home)
    home = Path(__file__).resolve().parents[3]
    if not (home / "pyproject.toml").is_file():
        raise ConfigError(
            "Cannot find the fbposter project folder. Set FBPOSTER_HOME to the folder that "
            "holds your drafts/ and .env."
        )
    return Paths(home)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        extra="ignore",
        env_ignore_empty=True,
        # Pydantic prints the rejected input by default, which could be the token.
        hide_input_in_errors=True,
    )

    # Only used to get a Page token that does not expire, and to look up its details.
    fb_app_id: str | None = None
    fb_app_secret: SecretStr | None = None
    fb_page_id: str | None = None
    fb_page_token: SecretStr | None = None
    graph_api_version: str = DEFAULT_API_VERSION
    dry_run: bool = True

    anthropic_api_key: SecretStr | None = None
    gemini_api_key: SecretStr | None = None
    claude_model: str = DEFAULT_CLAUDE_MODEL
    seed_model: str = DEFAULT_SEED_MODEL
    research_model: str = DEFAULT_RESEARCH_MODEL
    gemini_image_model: str = DEFAULT_IMAGE_MODEL
    # Relative to the fbposter folder.
    seed_images_dir: str = "../refs/POSTER FB INSTA SAIGON"

    # The website's database, read for the menu, promotions and stores. When these two are empty,
    # the public values in the website's .env.local are used.
    supabase_url: str | None = None
    supabase_publishable_key: str | None = None
    # Sales totals, and the database mode below. It can read and change everything in the
    # database.
    supabase_service_role_key: SecretStr | None = None

    # Cloudflare R2, where the CDN's files are. When these are empty, the admin's VITE_R2_ values
    # (../admin/.env, ../admin/.env.local) are used.
    r2_account_id: str | None = None
    r2_access_key_id: SecretStr | None = None
    r2_secret_access_key: SecretStr | None = None
    r2_bucket: str | None = None
    r2_public_url: str | None = None
    # "off" keeps everything in local files even when the database and R2 are set up.
    fbposter_database: str | None = None
    # The model that checks images. Empty: CLAUDE_MODEL. The database's fb_config can set it too.
    check_model: str | None = None

    @field_validator("fb_app_id", "fb_page_id")
    @classmethod
    def _id_is_numeric(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[0-9]+", value):
            raise ValueError("must be the numeric ID, digits only")
        return value

    @field_validator(
        "fb_app_secret",
        "fb_page_token",
        "anthropic_api_key",
        "gemini_api_key",
        "supabase_service_role_key",
        "r2_access_key_id",
        "r2_secret_access_key",
    )
    @classmethod
    def _token_is_one_word(cls, value: SecretStr | None) -> SecretStr | None:
        # A stray space or line break would make the HTTP library quote the token in its error.
        if value is not None and not re.fullmatch(r"[!-~]+", value.get_secret_value()):
            raise ValueError("contains spaces or unexpected characters; paste it again")
        return value

    @field_validator("supabase_publishable_key")
    @classmethod
    def _key_is_one_word(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[!-~]+", value):
            raise ValueError("contains spaces or unexpected characters; paste it again")
        return value

    @field_validator("r2_account_id", "r2_bucket")
    @classmethod
    def _plain_name(cls, value: str | None) -> str | None:
        # Both become part of a web address.
        if value is not None and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", value):
            raise ValueError("must be letters, digits, dots and dashes only")
        return value

    @field_validator("r2_public_url")
    @classmethod
    def _public_address(cls, value: str | None) -> str | None:
        address = r"https://[A-Za-z0-9.-]+(:[0-9]+)?(/\S*)?"
        if value is not None and not re.fullmatch(address, value):
            raise ValueError("must look like https://cdn.example.com")
        return value.rstrip("/") if value else value

    @field_validator("fbposter_database")
    @classmethod
    def _on_or_off(cls, value: str | None) -> str | None:
        if value is not None and value.strip().lower() not in ("on", "off"):
            raise ValueError("must be on or off")
        return value.strip().lower() if value else value

    @field_validator("check_model")
    @classmethod
    def _optional_model_name(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", value):
            raise ValueError("must be a model name such as claude-opus-5-5")
        return value

    @field_validator("supabase_url")
    @classmethod
    def _database_address(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?/?", value):
            raise ValueError("must look like https://abcdefgh.supabase.co")
        return value.rstrip("/") if value else value

    @field_validator("claude_model", "seed_model", "research_model", "gemini_image_model")
    @classmethod
    def _model_name(cls, value: str) -> str:
        # It becomes part of a web address.
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", value):
            raise ValueError("must be a model name such as claude-opus-5-5")
        return value

    @field_validator("graph_api_version")
    @classmethod
    def _version_format(cls, value: str) -> str:
        if not re.fullmatch(r"v[0-9]+\.[0-9]+", value):
            raise ValueError("must look like v26.0")
        return value

    def require_page(self) -> tuple[str, SecretStr]:
        """Page ID and token, or a message that says which one is missing."""
        missing = [
            name
            for name, value in (
                ("FB_PAGE_ID", self.fb_page_id),
                ("FB_PAGE_TOKEN", self.fb_page_token),
            )
            if not value
        ]
        if self.fb_page_id is None or self.fb_page_token is None or missing:
            raise ConfigError(
                f"{' and '.join(missing)} not set. Run `uv run fbposter auth setup`, "
                "or use File > Settings in the desktop app."
            )
        return self.fb_page_id, self.fb_page_token

    def require_claude(self) -> SecretStr:
        if self.anthropic_api_key is None:
            raise ConfigError(
                "The Claude API key (ANTHROPIC_API_KEY) is not set. Add it under File > Settings "
                "in the desktop app, or in .env."
            )
        return self.anthropic_api_key

    def require_gemini(self) -> SecretStr:
        if self.gemini_api_key is None:
            raise ConfigError(
                "The Gemini API key (GEMINI_API_KEY) is not set. It is needed to draw images. Add "
                "it under File > Settings in the desktop app, or in .env."
            )
        return self.gemini_api_key


def load_settings(paths: Paths) -> Settings:
    try:
        return Settings(_env_file=paths.env_file, _env_file_encoding="utf-8-sig")
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(str(part) for part in item['loc']).upper()}: {item['msg']}"
            for item in error.errors(include_input=False, include_url=False, include_context=False)
        )
        raise ConfigError(f"Invalid settings. {problems}") from None


def settings_or_defaults(paths: Paths) -> Settings:
    """For where the user is about to replace a saved value, so a damaged one must not matter."""
    try:
        return load_settings(paths)
    except ConfigError:
        return Settings.model_construct()


def read_env(env_file: Path) -> dict[str, str]:
    """The values saved in .env. Unlike load_settings, it also works when one of them is invalid."""
    values = dotenv_values(stream=StringIO(_env_text(env_file)))
    return {name: value for name, value in values.items() if value}


def require_clean(values: Mapping[str, str]) -> None:
    """Refuse a value that .env or a web request cannot hold, such as one pasted with a space."""
    for name, value in values.items():
        # It must also read back unchanged: quotes and ${...} have a meaning in .env files.
        saved = dotenv_values(stream=StringIO(f"{name}={value}")).get(name)
        if not re.fullmatch(r"[!-~]*", value) or saved != value:
            raise ConfigError(
                f"{name} contains spaces or unexpected characters. Nothing was saved."
            )


def save_env(env_file: Path, values: Mapping[str, str]) -> None:
    """Set these values in .env and leave every other line as it is. "" removes a value."""
    require_clean(values)
    source = env_file if env_file.exists() else env_file.with_name(".env.example")
    result: list[str] = []
    written: set[str] = set()
    for line in _env_text(source).splitlines():
        match = re.match(r"\s*(?:export\s+)?(\w+)\s*=", line)
        name = match.group(1) if match else ""
        if name not in values:
            result.append(line)
        elif name not in written:
            written.add(name)
            result.append(f"{name}={values[name]}")
    result += [f"{name}={value}" for name, value in values.items() if name not in written]
    # Written next to .env under a name .gitignore also covers, then swapped in as one step.
    temporary = env_file.with_name(".env.tmp")
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as file:
            file.write("\n".join(result) + "\n")
        os.replace(temporary, env_file)
    except OSError as error:
        temporary.unlink(missing_ok=True)
        raise ConfigError(f"Could not write {env_file}: {error.strerror}") from None


def _env_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8-sig") if path.exists() else ""
    except OSError as error:
        raise ConfigError(f"Could not read {path}: {error.strerror}") from None
    except UnicodeDecodeError:
        raise ConfigError(f"Could not read {path}: save it as UTF-8 text.") from None
