"""Thin Graph API client: sends requests, maps errors to plain messages, hides tokens."""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime
from types import TracebackType
from typing import Any
from urllib.parse import parse_qsl, urlsplit

import httpx
from pydantic import SecretStr

from fbposter.core.errors import (
    ConfigError,
    DraftError,
    GraphApiError,
    NetworkError,
    OutcomeUnknownError,
)
from fbposter.core.models import (
    CheckResult,
    GraphCall,
    OldPost,
    PageInfo,
    PagePost,
    TokenInfo,
    post_permalink,
)

# Photo ID -> web address
Photos = dict[str, str]

BASE_URL = "https://graph.facebook.com"
TIMEOUT = httpx.Timeout(30.0, connect=10.0, read=90.0, write=90.0)
REQUIRED_SCOPES = ("pages_show_list", "pages_read_engagement", "pages_manage_posts")
# Counts only: no names or comment texts.
ENGAGEMENT = "shares,reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)"

# httpx logs full URLs at INFO level, and some of Meta's URLs have to carry a token.
for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).setLevel(logging.WARNING)

REDACTED = "[hidden]"
_SECRET_PATTERNS = (
    # key=value and "key": "value", for every parameter that can hold a secret
    re.compile(
        r"((?:access_token|input_token|fb_exchange_token|client_secret|appsecret_proof)"
        r"[\"']?\s*[=:]\s*[\"']?)[^\s&\"',}]+",
        re.IGNORECASE,
    ),
    re.compile(r"(Bearer\s+)[^\s\"',}]+", re.IGNORECASE),
    # Facebook tokens start with EAA; app tokens are "<app id>|<secret>"
    re.compile(r"()\bEAA[0-9A-Za-z_-]{12,}"),
    re.compile(r"()\b[0-9]{6,}\|[0-9A-Za-z_-]{12,}"),
)


def redact(value: Any, *secrets: str) -> Any:
    """Remove tokens from text, or from every string inside a dict or list."""
    if isinstance(value, dict):
        return {key: redact(item, *secrets) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [redact(item, *secrets) for item in value]
    if not isinstance(value, str):
        return value
    for secret in secrets:
        if secret:
            value = value.replace(secret, REDACTED)
    for pattern in _SECRET_PATTERNS:
        value = pattern.sub(lambda match: match.group(1) + REDACTED, value)
    return value


_TOKEN_SUBCODES = {
    458: "the app was removed from your Facebook account",
    459: "Facebook wants you to log in and confirm your account first",
    460: "the Facebook password was changed",
    463: "it has expired",
    464: "the Facebook account is not confirmed",
    467: "it is no longer valid",
    492: "the person who created it no longer has a role on the Page",
}
_PERMISSION_FOR = {
    "publish": "pages_manage_posts",
    "delete": "pages_manage_posts",
    "read": "pages_read_engagement",
    "accounts": "pages_show_list",
}


_USE_TOKEN = (
    "paste it under File > Settings in the desktop app, or run `uv run fbposter auth setup`."
)


def missing_permission(names: Iterable[str]) -> str:
    """Name the permissions and say how to get a token that has them."""
    return (
        f"The token is missing a permission: {', '.join(names)}. Add it to the use case in your "
        f"Meta app's dashboard, create a new user token with it ticked, then {_USE_TOKEN}"
    )


def explain_error(code: int | None, subcode: int | None, meta_message: str, action: str) -> str:
    """A plain sentence for a Meta error code. `action` is a key of _PERMISSION_FOR."""
    if code == 190:
        reason = _TOKEN_SUBCODES.get(subcode or 0, "it is invalid or has expired")
        return (
            f"Facebook rejected the access token: {reason}. Create a new user token in the Graph "
            f"API Explorer, then {_USE_TOKEN}"
        )
    named = list(dict.fromkeys(re.findall(r"\bpages_[a-z_]+\b", meta_message)))
    # Code 100 is mostly a bad value, but Meta also uses it when reading a Page is not allowed.
    if code == 10 or (code is not None and 200 <= code <= 299) or (code == 100 and named):
        names = named or [_PERMISSION_FOR.get(action, "pages_manage_posts")]
        return f"{missing_permission(names)} Also check that you have full access to the Page."
    if code == 368:
        return (
            "Facebook has temporarily blocked this action because it looked like spam or broke a "
            "policy. Wait before trying again, and check the Page's Support Inbox."
        )
    if code == 100:
        return f"Facebook rejected a value in the request: {meta_message}"
    if code in (4, 17, 32, 613):
        return "Too many requests to Facebook. Wait a while, then try again."
    if code == 506:
        return "Facebook refused a duplicate: this is identical to the Page's last post."
    if code == 324:
        return "Facebook could not read the image. Check the file, or that its URL is public."
    return f"Facebook returned an error: {meta_message}"


def require_post_id(post_id: str) -> None:
    """Stop anything else from becoming part of a DELETE address."""
    if not re.fullmatch(r"[0-9]+(_[0-9]+)?", post_id):
        raise DraftError(f"Not a valid post ID: {post_id}. It looks like 1234567890_987654321.")


class GraphClient:
    """One connection to the Graph API. Use it as a context manager, one per task or thread.

    The token travels in the Authorization header, so it is never part of a URL.
    """

    def __init__(self, token: SecretStr | None, version: str, *secrets: SecretStr) -> None:
        self._token = token
        self._secrets = [item.get_secret_value() for item in (token, *secrets) if item]
        headers = {"Authorization": f"Bearer {token.get_secret_value()}"} if token else {}
        self.version = version
        self._http = httpx.Client(
            base_url=f"{BASE_URL}/{version}/",
            headers=headers,
            timeout=TIMEOUT,
            follow_redirects=False,
        )

    def __enter__(self) -> GraphClient:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self._http.close()

    # Reading

    def me(self) -> PageInfo:
        data = self.get("me", {"fields": "id,name"})
        return PageInfo(id=str(data.get("id", "")), name=str(data.get("name", "")))

    def check(self, page_id: str) -> CheckResult:
        """Confirm the token works and belongs to the configured Page."""
        page = self.me()
        if page.id != page_id:
            raise ConfigError(
                f"The token belongs to '{page.name}' ({page.id}), but FB_PAGE_ID is {page_id}. It "
                "may be a user token or another Page's. Fill in the App ID and App Secret under "
                "File > Settings in the desktop app, or run `uv run fbposter auth setup`."
            )
        return CheckResult(page=page, token=self.token_info(), api_version=self.version)

    def token_info(self) -> TokenInfo:
        """Expiry and permissions of this client's own token, when Meta allows it.

        Meta documents /debug_token for app and developer tokens, so a Page token may be refused.
        That says nothing about whether the token works for posting.
        """
        if self._token is None:
            return TokenInfo(available=False)
        try:
            return self.debug_token(self._token)
        except (GraphApiError, NetworkError):
            return TokenInfo(available=False)

    def debug_token(self, token: SecretStr) -> TokenInfo:
        """Kind, expiry and permissions of any token. Raises if it is not valid."""
        data = self.get("debug_token", {"input_token": token.get_secret_value()}).get("data")
        if not isinstance(data, dict):
            data = {}
        if not data.get("is_valid"):
            error = data.get("error")
            raw = self._clean(error) if isinstance(error, dict) else {}
            subcode = _as_int(raw.get("subcode"))
            message = explain_error(190, subcode, "", "read")
            raise GraphApiError(message, code=190, subcode=subcode, raw=raw)
        scopes = tuple(str(scope) for scope in data.get("scopes") or ())
        expires_at = data.get("expires_at")
        return TokenInfo(
            available=True,
            # `profile_id` is the documented sign of a Page token. Meta also sends `type`.
            is_page=data.get("type") == "PAGE" or bool(data.get("profile_id")),
            expires_at=_from_unix(expires_at),
            never_expires=expires_at == 0,
            data_access_expires_at=_from_unix(data.get("data_access_expires_at")),
            scopes=scopes,
            missing_scopes=tuple(item for item in REQUIRED_SCOPES if item not in scopes),
        )

    def posts(self, page_id: str, *, scheduled: bool = False, limit: int = 25) -> list[PagePost]:
        edge = "scheduled_posts" if scheduled else "published_posts"
        fields = "id,message,created_time,permalink_url"
        if scheduled:
            fields += ",scheduled_publish_time"
        else:
            fields += f",{ENGAGEMENT}"
        body = self.get(f"{page_id}/{edge}", {"fields": fields, "limit": str(limit)})
        # body["paging"] is ignored on purpose: its links contain the token.
        return [_page_post(item) for item in body.get("data") or []]

    def old_posts(self, page_id: str, *, page_size: int = 50) -> Iterator[tuple[OldPost, Photos]]:
        """Every post Meta returns, newest first, each with the addresses of its photos."""
        fields = (
            f"id,message,created_time,permalink_url,status_type,{ENGAGEMENT},"
            "attachments{media_type,media,target,subattachments{media_type,type,media,target}}"
        )
        cursor: dict[str, str] = {}
        while True:
            params = {"fields": fields, "limit": str(page_size), **cursor}
            try:
                body = self.get(f"{page_id}/published_posts", params)
            except GraphApiError as error:
                # Code 1 is also how Meta says that the answer would be too long.
                if error.code == 1 and page_size > 10:
                    page_size //= 2
                    continue
                raise
            for item in body.get("data") or []:
                photos = _photos(item)
                yield _old_post(item, photos), photos
            following = _next_cursor(body.get("paging"))
            if following is None or following == cursor:
                return
            cursor = following

    # Writing

    def execute(self, call: GraphCall) -> dict[str, Any]:
        """Send one write request. Never retried, because a repeat could post twice."""
        files = None
        if call.file is not None:
            try:
                files = {"source": (call.file.name, call.file.read_bytes())}
            except OSError as error:
                raise DraftError(f"Cannot read {call.file}: {error.strerror}") from None
        return self._send(call.method, call.path, action="publish", data=call.data, files=files)

    def delete(self, post_id: str) -> None:
        require_post_id(post_id)
        body = self._send("DELETE", post_id, action="delete")
        if body.get("success") is not True:
            raise OutcomeUnknownError(
                "Facebook did not confirm the deletion. Check `fbposter list`.",
                raw=self._clean(body),
            )

    # Transport

    def get(self, path: str, params: dict[str, str], *, action: str = "read") -> dict[str, Any]:
        return self._send("GET", path, action=action, params=params)

    def _send(self, method: str, path: str, *, action: str, **kwargs: Any) -> dict[str, Any]:
        writing = method != "GET"
        try:
            response = self._http.request(method, path, **kwargs)
        # `from None` and the class name only: httpx errors can quote URLs and header values.
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as error:
            raise NetworkError(
                f"Could not connect to Facebook ({type(error).__name__}). Nothing was sent. "
                "Check your internet connection."
            ) from None
        except httpx.HTTPError as error:
            name = type(error).__name__
            if writing:
                raise OutcomeUnknownError(
                    f"The connection to Facebook failed before it answered ({name})."
                ) from None
            raise NetworkError(f"Facebook did not answer properly ({name}). Try again.") from None

        try:
            body = response.json()
        except ValueError:
            body = None
        if response.is_success and isinstance(body, dict) and "error" not in body:
            return body
        raise self._error(response.status_code, body, action=action, writing=writing)

    def _error(self, status: int, body: Any, *, action: str, writing: bool) -> GraphApiError:
        raw = body.get("error") if isinstance(body, dict) else None
        if not isinstance(raw, dict):
            message = f"Facebook sent an answer this app cannot read (HTTP {status})."
            # A clear 4xx means the request was refused. Anything else leaves a write in doubt.
            unclear = writing and not 400 <= status < 500
            error_class = OutcomeUnknownError if unclear else GraphApiError
            return error_class(message, http_status=status)
        raw = self._clean(raw)
        code, subcode = _as_int(raw.get("code")), _as_int(raw.get("error_subcode"))
        meta_message = str(raw.get("error_user_msg") or raw.get("message") or "no details given")
        # Codes 1 and 2 are "unknown error" and "service unavailable".
        unclear = writing and (status >= 500 or code in (1, 2))
        error_class = OutcomeUnknownError if unclear else GraphApiError
        return error_class(
            explain_error(code, subcode, meta_message, action),
            code=code,
            subcode=subcode,
            http_status=status,
            raw=raw,
        )

    def _clean(self, value: Any) -> Any:
        return redact(value, *self._secrets)


def _page_post(item: dict[str, Any]) -> PagePost:
    post_id = str(item["id"])
    counted = any(key in item for key in ("reactions", "comments", "shares"))
    return PagePost(
        id=post_id,
        message=item.get("message") or "",
        created_time=_parse_time(item.get("created_time")),
        scheduled_time=_parse_time(item.get("scheduled_publish_time")),
        permalink=item.get("permalink_url") or post_permalink(post_id),
        reactions=_total(item, "reactions") if counted else None,
        comments=_total(item, "comments") if counted else None,
        shares=_count(item.get("shares")) if counted else None,
    )


def _total(item: dict[str, Any], key: str) -> int:
    """The total_count of a summary, such as reactions.limit(0).summary(total_count)."""
    return _count(((item.get(key) or {}).get("summary") or {}).get("total_count"))


def _count(value: Any) -> int:
    if isinstance(value, dict):
        value = value.get("count")
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _next_cursor(paging: Any) -> dict[str, str] | None:
    """Where the next page starts, or None on the last page.

    Meta's own "next" link is never used as it is, because it contains the token.
    """
    link = paging.get("next") if isinstance(paging, dict) else None
    if not isinstance(link, str):
        return None
    wanted = ("after", "until", "__paging_token")
    return {key: value for key, value in parse_qsl(urlsplit(link).query) if key in wanted} or None


def _photos(item: dict[str, Any]) -> Photos:
    """Photo ID -> address of its largest version, for the Page's own photos."""
    # A shared post or link shows somebody else's picture.
    if item.get("status_type") == "shared_story":
        return {}
    photos = {}
    for attachment in _data(item, "attachments"):
        for part in (attachment, *_data(attachment, "subattachments")):
            if "photo" not in (part.get("media_type"), part.get("type")):
                continue
            photo_id = str((part.get("target") or {}).get("id") or "")
            source = ((part.get("media") or {}).get("image") or {}).get("src")
            # The ID becomes a file name.
            if re.fullmatch(r"[0-9]+", photo_id) and isinstance(source, str):
                photos[photo_id] = source
    return photos


def _data(item: dict[str, Any], key: str) -> list[dict[str, Any]]:
    return (item.get(key) or {}).get("data") or []


def _old_post(item: dict[str, Any], photos: Photos) -> OldPost:
    post = _page_post(item)
    return OldPost(
        id=post.id,
        message=post.message,
        created_time=post.created_time,
        permalink=post.permalink,
        reactions=post.reactions or 0,
        comments=post.comments or 0,
        shares=post.shares or 0,
        photos=tuple(photos),
    )


def _parse_time(value: Any) -> datetime | None:
    """Meta uses both unix seconds and ISO text such as 2026-12-07T01:02:03+0000."""
    if isinstance(value, int) or (isinstance(value, str) and value.isdigit()):
        return _from_unix(int(value))
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value)
        except ValueError:
            return None
    return None


def _from_unix(value: Any) -> datetime | None:
    number = _as_int(value)
    return datetime.fromtimestamp(number, UTC) if number else None


def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None
