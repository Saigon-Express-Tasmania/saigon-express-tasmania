"""Turn any token from Meta's Graph API Explorer into a Page token that does not expire."""

from __future__ import annotations

from dataclasses import dataclass

from pydantic import SecretStr

from fbposter.core.config import DEFAULT_API_VERSION, Settings
from fbposter.core.errors import ConfigError, FbPosterError, GraphApiError
from fbposter.core.graph import GraphClient, missing_permission
from fbposter.core.models import CheckResult, TokenInfo


@dataclass(frozen=True)
class PageAccount:
    """A Page the user manages. The token is a SecretStr, so printing this is safe."""

    id: str
    name: str
    token: SecretStr
    can_post: bool = True


@dataclass(frozen=True)
class MetaApp:
    """The app in Meta's developer dashboard that the tokens are made for."""

    id: str
    secret: SecretStr
    version: str = DEFAULT_API_VERSION

    def pages(self, token: SecretStr) -> list[PageAccount]:
        """The Pages a user token can manage, each with a Page token that does not expire.

        A Page token is also accepted, as long as Meta agrees to extend it.
        """
        info = self.inspect(token)
        if info.missing_scopes:
            raise GraphApiError(missing_permission(info.missing_scopes))
        if info.is_page:
            return [self._lasting_page(token, info)]
        # A Page token only has no expiry date if the user token it comes from is long-lived.
        if not info.never_expires:
            token = self.exchange(token)
        pages = list_pages(token, self.version)
        if not pages:
            raise GraphApiError(_no_pages(info))
        return pages

    def inspect(self, token: SecretStr) -> TokenInfo:
        """Kind, expiry and permissions of a token. Raises if it is not valid."""
        app_token = SecretStr(f"{self.id}|{self.secret.get_secret_value()}")
        with GraphClient(app_token, self.version, self.secret, token) as client:
            try:
                return client.debug_token(token)
            except GraphApiError as error:
                # With an HTTP status, the app was refused. Without one, the token is invalid.
                if error.http_status and error.code in (101, 190):
                    error.message = (
                        "Facebook did not accept the App ID and App Secret. Copy both again from "
                        "your app's dashboard, under App settings > Basic."
                    )
                elif error.code == 100:
                    error.message += (
                        " If the token was made with another app, choose this app in the Graph API "
                        "Explorer and create a new one."
                    )
                raise

    def exchange(self, token: SecretStr) -> SecretStr:
        """Swap a short-lived token for a long-lived one. For a user token that is about 60 days."""
        with GraphClient(None, self.version, self.secret, token) as client:
            # Meta documents this call as a GET with the secret in the query string.
            body = client.get(
                "oauth/access_token",
                {
                    "grant_type": "fb_exchange_token",
                    "client_id": self.id,
                    "client_secret": self.secret.get_secret_value(),
                    "fb_exchange_token": token.get_secret_value(),
                },
            )
        result = body.get("access_token")
        if not isinstance(result, str) or not result:
            raise GraphApiError("Facebook did not return a long-lived token.")
        return SecretStr(result)

    def env_values(self, page: PageAccount) -> dict[str, str]:
        """What to save in .env for this Page."""
        return {
            "FB_APP_ID": self.id,
            "FB_APP_SECRET": self.secret.get_secret_value(),
            "FB_PAGE_ID": page.id,
            "FB_PAGE_TOKEN": page.token.get_secret_value(),
        }

    def _lasting_page(self, token: SecretStr, info: TokenInfo) -> PageAccount:
        if not info.never_expires:
            # Meta only documents this exchange for user tokens, so look at what came back.
            try:
                token = self.exchange(token)
                lasting = self.inspect(token).never_expires
            except GraphApiError:
                lasting = False
            if not lasting:
                raise GraphApiError(
                    "This is a short-lived Page token, and Facebook did not extend it. Choose a "
                    "user token in the Graph API Explorer instead, and paste that one."
                )
        with GraphClient(token, self.version) as client:
            page = client.me()
        return PageAccount(page.id, page.name, token)


def _no_pages(info: TokenInfo) -> str:
    """The token is valid and has the Page permissions, but it reaches no Page."""
    message = (
        "Facebook returned no Pages for this token. If you made it with your own login, create a "
        "new one and tick your Page when Facebook asks which ones to share. If it is a system "
        "user's, assign the Page to the system user itself: having it in the business portfolio "
        "is not enough."
    )
    # Meta requires it for system users. Developers report that a person's token needs it too, for
    # a Page they only reach through a portfolio.
    if "business_management" not in info.scopes:
        message += (
            " The token also does not have the business_management permission. A system user "
            "needs it, and you may need it too if you reach the Page through a business portfolio."
        )
    return message


def list_pages(user_token: SecretStr, version: str) -> list[PageAccount]:
    """Every Page this user token can manage, with a Page token for each."""
    pages: list[PageAccount] = []
    params = {"fields": "id,name,access_token,tasks", "limit": "100"}
    with GraphClient(user_token, version) as client:
        while True:
            body = client.get("me/accounts", params, action="accounts")
            for item in body.get("data") or []:
                if not item.get("access_token"):
                    continue
                pages.append(
                    PageAccount(
                        id=str(item["id"]),
                        name=str(item.get("name", "")),
                        token=SecretStr(item["access_token"]),
                        # Older answers leave `tasks` out, which is not a refusal.
                        can_post="tasks" not in item or "CREATE_CONTENT" in item["tasks"],
                    )
                )
            paging = body.get("paging") or {}
            after = (paging.get("cursors") or {}).get("after")
            # Follow the cursor, not the `next` link: that link contains the token.
            if not paging.get("next") or not after or after == params.get("after"):
                return pages
            params = {**params, "after": after}


def pick_page(pages: list[PageAccount], page_id: str) -> PageAccount:
    """The Page with this ID. Without an ID, the only Page there is."""
    found = [page for page in pages if page_id in ("", page.id)]
    if len(found) == 1:
        return found[0]
    names = ", ".join(f"{page.name} ({page.id})" for page in pages)
    if found:
        raise ConfigError(f"The token is for several Pages. Fill in the Page ID of one: {names}.")
    raise ConfigError(f"The token is not for Page {page_id}. It is for: {names}.")


def check_page(settings: Settings) -> CheckResult:
    """Confirm the saved token works, and find out when it expires."""
    page_id, token = settings.require_page()
    version = settings.graph_api_version
    with GraphClient(token, version) as client:
        result = client.check(page_id)
    if result.token.available or not (settings.fb_app_id and settings.fb_app_secret):
        return result
    # Meta may not let a Page token look itself up, but the app can always do it.
    try:
        info = MetaApp(settings.fb_app_id, settings.fb_app_secret, version).inspect(token)
    except FbPosterError:
        return result
    return result.model_copy(update={"token": info})
