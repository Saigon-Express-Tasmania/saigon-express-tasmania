"""Cloudflare R2, where the website's CDN keeps its files. fbposter puts seed pictures and the
images of its posts there, so the admin can show them and Facebook can fetch them.

The keys never leave this module: errors name the bucket and the file, not the keys.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx
from dotenv import dotenv_values
from pydantic import SecretStr

from fbposter.core.config import Paths, Settings
from fbposter.core.errors import StorageError

DEFAULT_BUCKET = "saigon-express-tasmania"
# Seed pictures go there at most this size, as JPEG of this quality.
SEED_PIXELS = 1280
SEED_QUALITY = 85
MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
TIMEOUT = 60.0

# The admin keeps the same values under these names.
_ADMIN_NAMES = {
    "account_id": "VITE_R2_ACCOUNT_ID",
    "access_key_id": "VITE_R2_ACCESS_KEY_ID",
    "secret_access_key": "VITE_R2_SECRET_ACCESS_KEY",
    "bucket": "VITE_R2_BUCKET",
    "public_url": "VITE_R2_PUBLIC_URL",
}


def seed_key(seed_id: str) -> str:
    return f"facebook/seeds/{seed_id}.jpg"


def post_key(name: str, number: int = 1) -> str:
    """facebook/posts/<name>.jpg, then <name>.2.jpg and so on: the draft files' own names."""
    return f"facebook/posts/{name}.jpg" if number == 1 else f"facebook/posts/{name}.{number}.jpg"


@dataclass(frozen=True)
class R2Config:
    account_id: str
    access_key_id: SecretStr = field(repr=False)
    secret_access_key: SecretStr = field(repr=False)
    bucket: str
    public_url: str

    @property
    def endpoint(self) -> str:
        return f"https://{self.account_id}.r2.cloudflarestorage.com"

    def url(self, key: str) -> str:
        return f"{self.public_url.rstrip('/')}/{key.lstrip('/')}"


def r2_config(paths: Paths, settings: Settings) -> R2Config | None:
    """The R2 settings, or None when any is missing.

    R2_* come from fbposter's .env, and each missing one from the admin's VITE_R2_* in
    ../admin/.env or ../admin/.env.local. Only those files are read, not the environment.
    """
    admin: dict[str, str] = {}
    for file in paths.admin_env:
        admin |= _values(file)
    secret_id = settings.r2_access_key_id
    secret_key = settings.r2_secret_access_key
    found = {
        "account_id": settings.r2_account_id or admin.get(_ADMIN_NAMES["account_id"], ""),
        "access_key_id": secret_id.get_secret_value()
        if secret_id
        else admin.get(_ADMIN_NAMES["access_key_id"], ""),
        "secret_access_key": secret_key.get_secret_value()
        if secret_key
        else admin.get(_ADMIN_NAMES["secret_access_key"], ""),
        "bucket": settings.r2_bucket or admin.get(_ADMIN_NAMES["bucket"], "") or DEFAULT_BUCKET,
        "public_url": settings.r2_public_url or admin.get(_ADMIN_NAMES["public_url"], ""),
    }
    found = {name: value.strip() for name, value in found.items()}
    if not all(found.values()):
        return None
    if not all(
        re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", found[name]) for name in ("account_id", "bucket")
    ):
        raise StorageError("The R2 account ID or bucket name has unexpected characters.")
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]+)?(/\S*)?", found["public_url"]):
        raise StorageError("The R2 public address must be a https:// address. Check it.")
    for name in ("access_key_id", "secret_access_key"):
        if not re.fullmatch(r"[!-~]+", found[name]):
            raise StorageError("An R2 key contains spaces or unexpected characters.")
    return R2Config(
        account_id=found["account_id"],
        access_key_id=SecretStr(found["access_key_id"]),
        secret_access_key=SecretStr(found["secret_access_key"]),
        bucket=found["bucket"],
        public_url=found["public_url"].rstrip("/"),
    )


class Storage(Protocol):
    """What fbposter needs from R2. Tests use a fake with the same methods."""

    def upload(self, key: str, content: bytes, content_type: str = "image/jpeg") -> str:
        """Put a file there and return its public address."""
        ...

    def url(self, key: str) -> str: ...


class R2:
    """Uploads to one bucket. Only ever writes under facebook/."""

    def __init__(self, config: R2Config) -> None:
        self.config = config
        self._client: Any = None

    def url(self, key: str) -> str:
        return self.config.url(key)

    def upload(self, key: str, content: bytes, content_type: str = "image/jpeg") -> str:
        if not re.fullmatch(r"facebook/[a-z0-9/._-]+", key):
            raise StorageError(f"fbposter does not write to {key}.")
        import botocore.exceptions

        try:
            self._s3().put_object(
                Bucket=self.config.bucket,
                Key=key,
                Body=content,
                ContentType=content_type,
                CacheControl="public, max-age=31536000, immutable",
            )
        # The class name and R2's own code only: botocore's text can quote the request.
        except botocore.exceptions.ClientError as error:
            code = str((error.response.get("Error") or {}).get("Code") or "unknown")
            raise StorageError(f"R2 refused {key} ({code}). Check the R2 settings.") from None
        except botocore.exceptions.BotoCoreError as error:
            raise StorageError(
                f"Could not reach R2 to save {key} ({type(error).__name__})."
            ) from None
        return self.url(key)

    def _s3(self) -> Any:
        if self._client is None:
            import boto3
            from botocore.config import Config

            self._client = boto3.client(
                "s3",
                endpoint_url=self.config.endpoint,
                aws_access_key_id=self.config.access_key_id.get_secret_value(),
                aws_secret_access_key=self.config.secret_access_key.get_secret_value(),
                region_name="auto",
                config=Config(
                    signature_version="s3v4",
                    # R2 does not support every checksum the AWS libraries send by default.
                    request_checksum_calculation="when_required",
                    response_checksum_validation="when_required",
                    retries={"max_attempts": 3, "mode": "standard"},
                    connect_timeout=15,
                    read_timeout=TIMEOUT,
                ),
            )
        return self._client


def open_storage(config: R2Config) -> Storage:
    """Replaced in tests."""
    return R2(config)


def download(url: str, public_url: str = "") -> bytes | None:
    """A file from our CDN, with no key. None when it is not ours or cannot be had."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    ours = {urlsplit(public_url).hostname or ""} - {""}
    if parts.scheme != "https" or not (
        host in ours or host == "saigonexpress.com.au" or host.endswith(".saigonexpress.com.au")
    ):
        return None
    content = b""
    try:
        with (
            httpx.Client(timeout=TIMEOUT, follow_redirects=False) as http,
            http.stream("GET", url) as response,
        ):
            if response.status_code != 200:
                return None
            for chunk in response.iter_bytes():
                content += chunk
                if len(content) > MAX_DOWNLOAD_BYTES:
                    return None
    except httpx.HTTPError:
        return None
    return content


def _values(file: Path) -> dict[str, str]:
    try:
        if not file.is_file():
            return {}
        values = dotenv_values(file, encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return {}
    return {name: value for name, value in values.items() if value}
