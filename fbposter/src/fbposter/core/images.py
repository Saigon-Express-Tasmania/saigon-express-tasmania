"""Opening, shrinking and comparing images."""

from __future__ import annotations

import base64
import io
import re
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff")

# Two images are the same picture when no cell of their 16x16 grey thumbnails differs by more than
# this (out of 255). Measured on the 343 seed posters: a re-compressed, smaller copy differed by 7
# at most, and two different designs by 19 at least.
SAME_PICTURE = 10
_CELLS = 16
_SAME_SHAPE = 0.03


class UnreadableImage(Exception):
    """The file is damaged or not an image."""


@dataclass(frozen=True)
class Look:
    """What a picture looks like, small enough to store: survives resizing and re-compression."""

    thumbnail: str
    width: int
    height: int

    def same_as(self, other: Look) -> bool:
        if abs(self.width * other.height / (self.height * other.width) - 1) > _SAME_SHAPE:
            return False
        pairs = zip(self._cells(), other._cells(), strict=True)
        return all(abs(one - two) <= SAME_PICTURE for one, two in pairs)

    def _cells(self) -> bytes:
        return base64.b64decode(self.thumbnail)


def open_image(source: Path | bytes) -> Image.Image:
    """The picture as RGB, turned the right way up, on white where it was see-through."""
    try:
        with Image.open(io.BytesIO(source) if isinstance(source, bytes) else source) as file:
            image = ImageOps.exif_transpose(file)
            if image.has_transparency_data:
                image = image.convert("RGBA")
                image = Image.alpha_composite(Image.new("RGBA", image.size, "white"), image)
            return image.convert("RGB")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise UnreadableImage from None


def look_at(image: Image.Image) -> Look:
    small = image.convert("L").resize((_CELLS, _CELLS), Image.Resampling.BOX)
    return Look(base64.b64encode(small.tobytes()).decode(), image.width, image.height)


def shrink(image: Image.Image, longest: int) -> Image.Image:
    """A copy whose longest side is at most `longest` pixels."""
    copy = image.copy()
    copy.thumbnail((longest, longest), Image.Resampling.LANCZOS)
    return copy


def to_jpeg(image: Image.Image, *, quality: int = 85) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def jpeg_under(image: Image.Image, limit: int, *, xmp: bytes | None = None) -> bytes | None:
    """The best JPEG of at most `limit` bytes, or None when even a poor one is larger."""
    extra = {"xmp": xmp} if xmp else {}
    for quality in (93, 88, 80, 70, 55):
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=quality, optimize=True, subsampling=0, **extra)
        if buffer.tell() <= limit:
            return buffer.getvalue()
    return None


def facebook_photo_id(name: str) -> str | None:
    """Facebook names its files <number>_<photo ID>_<number>_n.jpg."""
    match = re.match(r"\d+_(\d{10,})_\d+_[a-z]\b", name)
    return match.group(1) if match else None
