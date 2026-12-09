"""Posts made from our real menu photos: cut to the post's shape, a headline band and our logo.

Nothing here is drawn by AI, so these images carry no AI label.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from fbposter.core.imagegen import Corner, Shape, add_logo

SIZES: dict[Shape, tuple[int, int]] = {"square": (1080, 1080), "portrait": (1080, 1350)}
# Our colours, from the brief.
RED = (200, 16, 46)
GOLD = (232, 160, 32)
WARM_WHITE = (250, 248, 244)
# A photo is cut to the shape when that loses at most this much of it. Otherwise it is shown
# whole, on warm white.
MAX_CUT = 0.22
BAND_SHARE = 0.2
MARGIN = 0.06
FONT_FILE = "BeVietnamPro-Bold.ttf"
# Used when brand/fonts/ is missing. Each has Vietnamese letters.
SYSTEM_FONTS = (
    Path("C:/Windows/Fonts/segoeuib.ttf"),
    Path("C:/Windows/Fonts/arialbd.ttf"),
    Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
)


def compose(
    photo: Image.Image,
    shape: Shape,
    words: list[str],
    *,
    logo_file: Path,
    corner: Corner,
    fonts: Path,
) -> Image.Image:
    """One finished post image. With words, a red band holds them, away from the logo's side."""
    width, height = SIZES[shape]
    lines = [" ".join(line.split()) for line in words if line.strip()][:2]
    band_at_top = "bottom" in corner
    band = round(height * BAND_SHARE) if lines else 0
    canvas = Image.new("RGB", (width, height), WARM_WHITE)
    picture = _fit(photo, (width, height - band))
    canvas.paste(picture, (0, band if band_at_top else 0))
    if lines:
        top = 0 if band_at_top else height - band
        _band(canvas, (0, top, width, top + band), lines, fonts)
    return add_logo(canvas, logo_file, corner)


def font_file(fonts: Path) -> Path | None:
    """Our typeface, or a bold one the computer has."""
    for path in (fonts / FONT_FILE, *SYSTEM_FONTS):
        if path.is_file():
            return path
    return None


def _fit(photo: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Cut to the size when little is lost, else the whole photo on warm white."""
    width, height = size
    ratio = photo.width / photo.height
    target = width / height
    kept = min(ratio, target) / max(ratio, target)
    if 1 - kept <= MAX_CUT:
        scale = max(width / photo.width, height / photo.height)
        resized = photo.resize(
            (max(width, round(photo.width * scale)), max(height, round(photo.height * scale))),
            Image.Resampling.LANCZOS,
        )
        left = (resized.width - width) // 2
        top = (resized.height - height) // 2
        return resized.crop((left, top, left + width, top + height))
    scale = min(width / photo.width, height / photo.height)
    resized = photo.resize(
        (round(photo.width * scale), round(photo.height * scale)), Image.Resampling.LANCZOS
    )
    canvas = Image.new("RGB", size, WARM_WHITE)
    canvas.paste(resized, ((width - resized.width) // 2, (height - resized.height) // 2))
    return canvas


def _band(
    canvas: Image.Image, box: tuple[int, int, int, int], lines: list[str], fonts: Path
) -> None:
    left, top, right, bottom = box
    draw = ImageDraw.Draw(canvas)
    draw.rectangle(box, fill=RED)
    room = (right - left) * (1 - 2 * MARGIN)
    height = bottom - top
    # The headline is large and white; a second line is smaller and gold.
    shares = (0.42, 0.24) if len(lines) > 1 else (0.5,)
    sizes = [
        _font(fonts, round(height * share), line, room)
        for line, share in zip(lines, shares, strict=False)
    ]
    heights = [_text_height(font) for font in sizes]
    gap = round(height * 0.06)
    y = top + (height - sum(heights) - gap * (len(lines) - 1)) / 2
    for line, font, line_height, colour in zip(
        lines, sizes, heights, (WARM_WHITE, GOLD), strict=False
    ):
        draw.text(((left + right) / 2, y), line, font=font, fill=colour, anchor="ma")
        y += line_height + gap


def _font(
    fonts: Path, size: int, text: str, room: float
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """The largest size up to `size` at which the text fits the room."""
    path = font_file(fonts)
    while True:
        font = ImageFont.truetype(str(path), size) if path else ImageFont.load_default(size=size)
        if font.getlength(text) <= room or size <= 18:
            return font
        size = max(18, int(size * min(0.95, room / font.getlength(text))))


def _text_height(font: ImageFont.FreeTypeFont | ImageFont.ImageFont) -> int:
    """From the ascender line, where the text is anchored, to the lowest descender."""
    if isinstance(font, ImageFont.FreeTypeFont):
        return sum(font.getmetrics())
    return round(font.getbbox("Ay")[3])
