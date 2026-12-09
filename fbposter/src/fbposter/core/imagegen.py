"""Drawing images with Google's Gemini, and finishing them with our real logo."""

from __future__ import annotations

import base64
import time
from pathlib import Path
from types import TracebackType
from typing import Any, Literal

import httpx
from PIL import Image, ImageFilter
from pydantic import SecretStr

from fbposter.core.claude import Cost
from fbposter.core.drafts import MAX_IMAGE_BYTES
from fbposter.core.errors import ImageError, ImageRefusedError
from fbposter.core.images import UnreadableImage, jpeg_under, open_image, to_jpeg

BASE_URL = "https://generativelanguage.googleapis.com/v1/models"
# US dollars for one 2K image.
PRICES = {
    "gemini-3-pro-image": 0.134,
    "gemini-nano-banana-2.1": 0.0504,
}
ASPECT = {"square": "1:1", "portrait": "4:5"}

Shape = Literal["square", "portrait"]
Corner = Literal["top left", "top right", "bottom left", "bottom right"]

LOGO_WIDTH = 0.24
LOGO_MARGIN = 0.035
# The shadow under the logo: its darkness out of 255, and its offset and blur as parts of the
# logo's width.
LOGO_SHADOW = 120
LOGO_SHADOW_OFFSET = 0.012
LOGO_SHADOW_BLUR = 0.025

# The international label for pictures made by AI. Facebook reads it.
AI_LABEL = b"""<x:xmpmeta xmlns:x="adobe:ns:meta/">\
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\
<rdf:Description rdf:about="" \
xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" \
Iptc4xmpExt:DigitalSourceType=\
"http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>\
</rdf:RDF></x:xmpmeta>"""


def image_price(model: str) -> float:
    return PRICES.get(model, PRICES["gemini-3-pro-image"])


class Gemini:
    """One connection to the Gemini API. Use it as a context manager."""

    def __init__(self, key: SecretStr, model: str, *, cost: Cost | None = None) -> None:
        self.model = model
        self.cost = cost or Cost()
        self._http = httpx.Client(
            headers={"x-goog-api-key": key.get_secret_value()},
            timeout=httpx.Timeout(240.0, connect=15.0),
        )

    def __enter__(self) -> Gemini:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self._http.close()

    def check(self) -> None:
        """Find out, for free, whether the key and the model work."""
        self._send("GET", self.model)

    def draw(
        self, brief: str, references: list[tuple[str, Image.Image]], shape: Shape
    ) -> Image.Image:
        """One new image. Each reference is a picture with a sentence that says what it is for."""
        parts: list[dict[str, Any]] = [{"text": brief}]
        for label, picture in references:
            data = base64.b64encode(to_jpeg(picture, quality=90)).decode()
            parts += [{"text": label}, {"inlineData": {"mimeType": "image/jpeg", "data": data}}]
        body = self._send(
            "POST",
            f"{self.model}:generateContent",
            {
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": {
                    "responseModalities": ["TEXT", "IMAGE"],
                    "imageConfig": {"aspectRatio": ASPECT[shape], "imageSize": "2K"},
                },
            },
        )
        image = _find_image(body)
        self.cost.add(image_price(self.model), step="drawing", model=self.model)
        return image

    def _send(self, method: str, path: str, request: dict[str, Any] | None = None) -> dict:
        for wait in (5, 20, None):
            try:
                response = self._http.request(method, f"{BASE_URL}/{path}", json=request)
            # The class name only: httpx errors can quote header values.
            except httpx.TimeoutException:
                raise ImageError("Gemini did not answer in time. Try again.") from None
            except httpx.HTTPError:
                raise ImageError(
                    "Could not connect to Gemini. Check your internet connection."
                ) from None
            if response.status_code not in (429, 500, 503) or wait is None:
                break
            time.sleep(wait)
        try:
            body = response.json()
        except ValueError:
            body = None
        if response.is_success and isinstance(body, dict):
            return body
        raise _explain(response.status_code, body)


def _find_image(body: dict[str, Any]) -> Image.Image:
    candidates = body.get("candidates") or [{}]
    parts = (candidates[0].get("content") or {}).get("parts") or []
    # Gemini also sends the sketches it made on the way, marked as thoughts.
    found = [part["inlineData"]["data"] for part in parts if _is_result(part)]
    if not found:
        feedback = (body.get("promptFeedback") or {}).get("blockReason")
        reason = feedback or candidates[0].get("finishReason") or "no reason given"
        raise ImageRefusedError(f"Gemini did not draw this image ({reason}).")
    try:
        return open_image(base64.b64decode(found[-1]))
    except (UnreadableImage, ValueError):
        raise ImageError("Gemini sent an image this app cannot read. Try again.") from None


def _is_result(part: dict[str, Any]) -> bool:
    kind = (part.get("inlineData") or {}).get("mimeType", "")
    return kind.startswith("image/") and not part.get("thought")


def _explain(status: int, body: Any) -> ImageError:
    error = body.get("error") if isinstance(body, dict) else None
    detail = str(error.get("message") or "") if isinstance(error, dict) else ""
    if status in (401, 403) or "API key" in detail:
        return ImageError("Gemini rejected the API key. Check GEMINI_API_KEY in File > Settings.")
    if status == 404:
        return ImageError(f"Gemini does not know the model. Check GEMINI_IMAGE_MODEL. {detail}")
    if status == 429:
        return ImageError(
            "Gemini refused the request because of a limit. Its image models need a key with "
            "billing turned on. If it is on, wait a minute and try again."
        )
    if status >= 500:
        return ImageError("Gemini is not available right now. Try again in a few minutes.")
    return ImageError(f"Gemini refused the request: {detail or f'HTTP {status}'}")


def add_logo(image: Image.Image, logo_file: Path, corner: Corner) -> Image.Image:
    """Put our real logo in a corner. Drawn logos come out misspelled."""
    with Image.open(logo_file) as file:
        logo = file.convert("RGBA")
    width = round(image.width * LOGO_WIDTH)
    logo = logo.resize((width, round(logo.height * width / logo.width)), Image.Resampling.LANCZOS)
    margin = round(image.width * LOGO_MARGIN)
    left = margin if "left" in corner else image.width - logo.width - margin
    top = margin if "top" in corner else image.height - logo.height - margin
    result = image.convert("RGBA")
    # A soft shadow in the logo's own shape lifts it off a busy or red background, with no
    # panel behind it.
    shade = Image.new("RGBA", logo.size, (0, 0, 0, 255))
    shade.putalpha(logo.getchannel("A").point(lambda value: value * LOGO_SHADOW // 255))
    layer = Image.new("RGBA", result.size, (0, 0, 0, 0))
    offset = max(1, round(width * LOGO_SHADOW_OFFSET))
    layer.paste(shade, (left + offset, top + offset))
    layer = layer.filter(ImageFilter.GaussianBlur(max(1, round(width * LOGO_SHADOW_BLUR))))
    result.alpha_composite(layer)
    result.alpha_composite(logo, (left, top))
    return result.convert("RGB")


def final_jpeg(image: Image.Image, *, made_by_ai: bool = True) -> bytes:
    """Small enough for Facebook, and marked as made by AI when it was. Real photos are not."""
    content = jpeg_under(image, MAX_IMAGE_BYTES, xmp=AI_LABEL if made_by_ai else None)
    if content is None:
        raise ImageError("The image is too large for Facebook.")
    return content
