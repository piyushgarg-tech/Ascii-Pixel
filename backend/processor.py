from functools import lru_cache

import cv2
import numpy as np
from PIL import Image, ImageColor, ImageDraw, ImageFont

ASCII_CHARS = " .:-=+*#%@"

FONT_PATHS = (
    "/usr/share/fonts/dejavu-sans-mono-fonts/DejaVuSansMono.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "DejaVuSansMono.ttf",
    "consola.ttf",
)


@lru_cache(maxsize=16)
def load_font(font_size: int):
    """Load a monospaced font, with a Pillow fallback."""
    for path in FONT_PATHS:
        try:
            return ImageFont.truetype(path, font_size)
        except OSError:
            continue
    return ImageFont.load_default(size=font_size)


@lru_cache(maxsize=32)
def get_glyph_data(font_size: int, charset: str):
    """Return cell size, glyph masks and a brightness-to-glyph table."""
    font = load_font(font_size)
    ascent, descent = font.getmetrics()
    cell_width = max(1, round(font.getlength("M")))
    cell_height = max(1, ascent + descent)

    masks = []
    for char in charset:
        glyph = Image.new("L", (cell_width, cell_height), 0)
        ImageDraw.Draw(glyph).text((0, 0), char, fill=255, font=font)
        masks.append(np.asarray(glyph, dtype=np.uint8))
    masks = np.stack(masks)

    # Scale densities to 0..1 so the whole character set gets used.
    density = masks.mean(axis=(1, 2))
    density = density / max(float(density.max()), 1.0)

    # 0.9 gamma lifts mid-tones a little.
    levels = np.power(np.linspace(0, 1, 256), 0.9)
    lookup = np.abs(levels[:, None] - density[None, :]).argmin(axis=1)
    return cell_width, cell_height, masks, lookup


def convert_frame(
    frame: np.ndarray,
    columns: int = 110,
    mode: str = "color",
    font_size: int = 10,
    background: str = "black",
    charset: str = ASCII_CHARS,
) -> Image.Image:
    """Convert a BGR video frame into a rendered ASCII image."""
    if frame is None or frame.size == 0 or frame.ndim != 3 or frame.shape[2] != 3:
        raise ValueError("Frame must be a non-empty three-channel BGR image.")
    if not 10 <= columns <= 400:
        raise ValueError("Columns must be between 10 and 400.")
    if not 5 <= font_size <= 32:
        raise ValueError("Font size must be between 5 and 32.")
    if mode not in ("color", "bw"):
        raise ValueError("Mode must be 'color' or 'bw'.")
    if not 2 <= len(charset) <= 256:
        raise ValueError("Character set must contain 2 to 256 characters.")

    bg = np.array(ImageColor.getrgb(background)[:3], dtype=np.uint16)
    height, width = frame.shape[:2]
    cell_width, cell_height, masks, lookup = get_glyph_data(font_size, charset)
    rows = max(1, round(columns * height / width * cell_width / cell_height))

    small = cv2.resize(
        frame,
        (columns, rows),
        interpolation=cv2.INTER_AREA if width > columns else cv2.INTER_LINEAR,
    )
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    # On dark canvases bright areas need more ink. On light ones, less.
    light_canvas = float(bg @ (0.299, 0.587, 0.114)) > 140
    indices = lookup[255 - gray if light_canvas else gray]
    alpha = masks[indices].astype(np.uint16)[..., None]

    if mode == "color":
        ink = cv2.cvtColor(small, cv2.COLOR_BGR2RGB).astype(np.uint16)
    else:
        ink = np.full(small.shape, 0 if light_canvas else 255, dtype=np.uint16)

    rendered = (ink[:, :, None, None, :] * alpha + bg * (255 - alpha) + 127) // 255
    rendered = rendered.astype(np.uint8).transpose(0, 2, 1, 3, 4)
    return Image.fromarray(
        rendered.reshape(rows * cell_height, columns * cell_width, 3)
    )
