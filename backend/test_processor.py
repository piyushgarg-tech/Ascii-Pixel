from pathlib import Path

import cv2

from processor import convert_frame

BACKEND = Path(__file__).resolve().parent
VIDEO = BACKEND.parent / "python-reference" / "eye.mp4"


def main():
    video = cv2.VideoCapture(str(VIDEO))
    try:
        success, frame = video.read()
    finally:
        video.release()

    if not success:
        raise SystemExit(f"Could not read video: {VIDEO}")

    for mode, name in (("color", "test_colour.png"), ("bw", "test_bw.png")):
        image = convert_frame(frame, columns=110, mode=mode)
        image.save(BACKEND / name)
        print(f"Saved {name} ({image.width}x{image.height})")


if __name__ == "__main__":
    main()
