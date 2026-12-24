
import cv2
import numpy as np

from functools import lru_cache
from PIL import Image, ImageDraw, ImageFont, ImageColor


ASCII_CHARS = " .:-=+*#%@"


@lru_cache(maxsize=16)
def load_font(font_size: int):
    """Cache fonts instead of loading them for every frame."""

    font_paths = [
        "/usr/share/fonts/dejavu-sans-mono-fonts/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    ]

    for path in font_paths:
        try:
            return ImageFont.truetype(path, font_size)
        except OSError:
            continue

    return ImageFont.load_default()


@lru_cache(maxsize=32)
def get_glyph_data(font_size: int, charset: str):
    """Cache rendered character masks for repeated use."""

    font = load_font(font_size)

    cell_width = max(1, int(font.getlength("A")))
    bbox = font.getbbox("A")
    cell_height = max(1, bbox[3] - bbox[1])

    masks = []

    for char in charset:
        glyph = Image.new(
            "L",
            (cell_width, cell_height),
            0
        )

        draw = ImageDraw.Draw(glyph)

        draw.text(
            (0, -bbox[1]),
            char,
            fill=255,
            font=font
        )

        masks.append(np.asarray(glyph).copy())

    return cell_width, cell_height, np.stack(masks)


def convert_frame(
    frame: np.ndarray,
    columns: int = 110,
    mode: str = "color",
    font_size: int = 10,
    background: str = "black",
    charset: str = ASCII_CHARS,
) -> Image.Image:
    """
    Convert an OpenCV BGR frame into an ASCII image.

    Preserves source aspect ratio and supports colour/BW output.
    Character masks and fonts are cached for faster processing.
    """

    if frame is None or frame.size == 0:
        raise ValueError("Invalid video frame.")

    if not 10 <= columns <= 400:
        raise ValueError("Columns must be between 10 and 400.")

    if not 5 <= font_size <= 32:
        raise ValueError("Font size must be between 5 and 32.")

    if mode not in ("color", "bw"):
        raise ValueError("Mode must be 'color' or 'bw'.")

    if len(charset) < 2:
        raise ValueError("Character set must contain at least 2 characters.")

    # Convert original frame to RGB.
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

    height, width = rgb.shape[:2]

    # Retrieve cached font dimensions and character masks.
    cell_width, cell_height, glyph_masks = get_glyph_data(
        font_size,
        charset
    )

    # Preserve original aspect ratio.
    rows = max(
        1,
        round(
            columns * height / width
            * cell_width / cell_height
        )
    )

    # Resize frame.
    small = cv2.resize(
        rgb,
        (columns, rows),
        interpolation=cv2.INTER_AREA
    )

    # Determine character from pixel brightness.
    gray = cv2.cvtColor(
        small,
        cv2.COLOR_RGB2GRAY
    )

    indices = np.rint(
        gray.astype(np.float32)
        * (len(charset) - 1) / 255
    ).astype(np.uint8)

    # Prepare output image.
    output_width = columns * cell_width
    output_height = rows * cell_height

    background_rgb = ImageColor.getrgb(background)

    output = np.empty(
        (output_height, output_width, 3),
        dtype=np.uint8
    )

    output[:] = background_rgb

    # Use original pixel colours or white for monochrome.
    if mode == "color":
        pixel_colors = small
    else:
        pixel_colors = np.full_like(
            small,
            255,
            dtype=np.uint8
        )

    # Render cached character masks.
    for y in range(rows):
        for x in range(columns):

            char_index = int(indices[y, x])

            if char_index == 0:
                continue

            mask = glyph_masks[char_index]

            if not np.any(mask):
                continue

            y1 = y * cell_height
            x1 = x * cell_width

            region = output[
                y1:y1 + cell_height,
                x1:x1 + cell_width
            ]

            alpha = mask.astype(np.uint16)[..., None]
            color = pixel_colors[y, x].astype(np.uint16)
            bg = np.asarray(background_rgb, dtype=np.uint16)

            region[:] = (
                (color * alpha + bg * (255 - alpha) + 127) // 255
            ).astype(np.uint8)

    return Image.fromarray(output, mode="RGB")
