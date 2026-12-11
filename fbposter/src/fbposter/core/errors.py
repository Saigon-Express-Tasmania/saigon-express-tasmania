"""Errors the CLI and UI show to the user. Messages must never contain a token."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from fbposter.core.models import Issue

EXIT_OK = 0
EXIT_VALIDATION = 1
EXIT_API = 2


class FbPosterError(Exception):
    """Base class. `kind` is the stable name used in --json output."""

    kind = "error"
    exit_code = EXIT_VALIDATION

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message

    def __str__(self) -> str:
        # `message` can gain context on the way up, so do not use the original arguments.
        return self.message

    def details(self, *, verbose: bool = False) -> dict[str, Any]:
        return {"kind": self.kind, "message": self.message}


class ConfigError(FbPosterError):
    kind = "config"


class HistoryError(FbPosterError):
    kind = "history"


class SeedError(FbPosterError):
    """The saved descriptions cannot be read, or an image is not among them."""

    kind = "seeds"


class ConfirmationError(FbPosterError):
    """The action needs a yes that was not, or could not be, given."""

    kind = "confirmation_required"


class StoppedError(FbPosterError):
    """The user pressed Stop."""

    kind = "stopped"


class DraftError(FbPosterError):
    kind = "validation"

    def __init__(self, message: str, issues: list[Issue] | None = None) -> None:
        super().__init__(message)
        self.issues = issues or []

    def details(self, *, verbose: bool = False) -> dict[str, Any]:
        issues = [issue.model_dump(mode="json") for issue in self.issues]
        return {**super().details(verbose=verbose), "issues": issues}


class DuplicateError(FbPosterError):
    """History says this draft was, or may have been, posted already."""

    kind = "duplicate"


class BusyError(FbPosterError):
    """Another window or command is publishing."""

    kind = "busy"


class ClaudeError(FbPosterError):
    """Claude could not be reached, or gave no usable answer."""

    kind = "claude"
    exit_code = EXIT_API


class DeclinedError(ClaudeError):
    """Claude refused this one request. Asking again will not help."""

    kind = "declined"


class AnswerError(ClaudeError):
    """Claude answered, but not in the shape we asked for."""

    kind = "answer"


class ImageError(FbPosterError):
    """Gemini could not be reached, or drew nothing."""

    kind = "image"
    exit_code = EXIT_API


class ImageRefusedError(ImageError):
    """Gemini answered without an image. Another try, or another brief, may work."""

    kind = "image_refused"


class ShopError(FbPosterError):
    """The website's database or its pages could not be read."""

    kind = "shop"
    exit_code = EXIT_API


class DatabaseError(FbPosterError):
    """The database that fbposter shares with the admin could not be read or written."""

    kind = "database"
    exit_code = EXIT_API


class StorageError(FbPosterError):
    """A picture could not be put on, or fetched from, the CDN's storage (Cloudflare R2)."""

    kind = "storage"
    exit_code = EXIT_API


class NetworkError(FbPosterError):
    """The request failed and nothing changed on the Page."""

    kind = "network"
    exit_code = EXIT_API


class GraphApiError(FbPosterError):
    """Meta answered with an error. `raw` is Meta's error object, already redacted."""

    kind = "api"
    exit_code = EXIT_API

    def __init__(
        self,
        message: str,
        *,
        code: int | None = None,
        subcode: int | None = None,
        http_status: int | None = None,
        raw: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.subcode = subcode
        self.http_status = http_status
        self.raw = raw or {}

    def details(self, *, verbose: bool = False) -> dict[str, Any]:
        result = {
            **super().details(verbose=verbose),
            "code": self.code,
            "subcode": self.subcode,
            "http_status": self.http_status,
        }
        if verbose:
            result["raw"] = self.raw
        return result


class OutcomeUnknownError(GraphApiError):
    """A write was sent but no clear answer came back: it may or may not have happened."""

    kind = "outcome_unknown"
