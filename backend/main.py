import logging
import shutil
import subprocess
import tempfile
import threading
import zipfile
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import ImageColor
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from processor import convert_frame

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("ascii_pixel")

app = FastAPI(
    title="Ascii-Pixel API",
    description="Convert videos into ASCII animations.",
    version="1.3.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "https://ascii-pixel-theta.vercel.app",
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

MAX_UPLOAD_SIZE = 200 * 1024 * 1024
MAX_VIDEO_SECONDS = 60
MAX_VIDEO_FRAMES = 1800
MAX_FRAME_PIXELS = 1920 * 1080
MAX_OUTPUT_PIXELS = 3840 * 2160
FFMPEG_TIMEOUT_SECONDS = 180
ALLOWED_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
conversion_lock = threading.Lock()


def run_command(command, timeout=FFMPEG_TIMEOUT_SECONDS):
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=timeout, check=False
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"{command[0]} exceeded {timeout} seconds.") from exc
    if result.returncode != 0:
        raise RuntimeError(f"{command[0]} failed: {result.stderr[-3000:]}")
    return result.stdout


def has_audio(video_path):
    output = run_command(
        [
            "ffprobe", "-v", "error", "-select_streams", "a",
            "-show_entries", "stream=codec_type", "-of", "csv=p=0",
            str(video_path),
        ],
        timeout=30,
    )
    return bool(output.strip())


def detect_vertical_crop(cap):
    """Find a stable top/bottom crop from sampled frames."""
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if height <= 0 or total <= 0:
        return 0, max(0, height)

    active = np.zeros(height, dtype=np.int32)
    samples = 0
    for number in np.linspace(0, total - 1, min(24, total), dtype=int):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(number))
        success, frame = cap.read()
        if not success or frame.shape[0] != height:
            continue
        samples += 1
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        active += np.mean(gray > 18, axis=1) > 0.01

    rows = np.flatnonzero(active >= max(1, int(samples * 0.15)))
    if samples == 0 or rows.size == 0:
        return 0, height
    top, bottom = int(rows[0]), int(rows[-1]) + 1
    if bottom - top < height * 0.35:
        return 0, height
    padding = int(height * 0.015)
    top, bottom = max(0, top - padding), min(height, bottom + padding)
    if top < height * 0.02 and bottom > height * 0.98:
        return 0, height
    return top - top % 2, bottom - bottom % 2


def encode_browser_video(input_path, output_path, audio_path=None):
    command = ["ffmpeg", "-y", "-i", str(input_path)]
    if audio_path:
        command += ["-i", str(audio_path), "-map", "0:v:0", "-map", "1:a:0"]
        command += ["-c:a", "aac", "-b:a", "128k", "-shortest"]
    else:
        command += ["-map", "0:v:0", "-an"]
    command += [
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-movflags", "+faststart", str(output_path),
    ]
    run_command(command)


def render_silent_video(cap, silent_path, crop_mode, **style):
    fps = float(cap.get(cv2.CAP_PROP_FPS))
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if width <= 0 or height <= 0:
        raise HTTPException(400, "Could not read video dimensions.")
    if width * height > MAX_FRAME_PIXELS:
        raise HTTPException(413, "Maximum supported resolution is 1920×1080.")
    if not 1 <= fps <= 240:
        fps = 30.0

    too_long = HTTPException(
        413,
        f"Video is too long. The limit is {MAX_VIDEO_SECONDS} seconds "
        f"or {MAX_VIDEO_FRAMES} frames.",
    )
    frame_limit = min(MAX_VIDEO_FRAMES, int(fps * MAX_VIDEO_SECONDS) + 1)
    if total > frame_limit:
        raise too_long

    top, bottom = (
        detect_vertical_crop(cap) if crop_mode == "auto" else (0, height)
    )
    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
    writer = None
    count = 0
    try:
        while True:
            success, frame = cap.read()
            if not success:
                break
            count += 1
            # Some files report a wrong frame count, so check again here.
            if count > frame_limit:
                raise too_long
            image = convert_frame(frame[top:bottom], **style)
            if writer is None:
                if image.width * image.height > MAX_OUTPUT_PIXELS:
                    raise HTTPException(
                        413, "Output is too large. Lower the columns or font size."
                    )
                writer = cv2.VideoWriter(
                    str(silent_path), cv2.VideoWriter_fourcc(*"mp4v"),
                    fps, image.size,
                )
                if not writer.isOpened():
                    raise RuntimeError("Could not create intermediate video.")
            writer.write(cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR))
    finally:
        if writer is not None:
            writer.release()

    if count == 0:
        raise HTTPException(400, "Video contains no readable frames.")
    logger.info(
        "Converted %s frames at %.2f FPS; columns=%s mode=%s",
        count, fps, style["columns"], style["mode"],
    )


def process_video(input_path, temp_dir, audio_mode, crop_mode, style):
    """Blocking worker, run in FastAPI's thread pool."""
    silent_path = temp_dir / "ascii_silent.mp4"
    output_path = temp_dir / "ascii_output.mp4"
    cap = cv2.VideoCapture(str(input_path))
    try:
        if not cap.isOpened():
            raise HTTPException(400, "Cannot open uploaded video.")
        audio_exists = has_audio(input_path)
        if audio_mode == "separate" and not audio_exists:
            raise HTTPException(400, "The uploaded video does not contain audio.")
        render_silent_video(cap, silent_path, crop_mode, **style)
    finally:
        cap.release()

    keep_audio = audio_mode == "original" and audio_exists
    encode_browser_video(
        silent_path, output_path, input_path if keep_audio else None
    )
    if audio_mode != "separate":
        return output_path, "ascii_video.mp4", "video/mp4"

    audio_path = temp_dir / "original_audio.m4a"
    run_command([
        "ffmpeg", "-y", "-i", str(input_path), "-vn",
        "-c:a", "aac", "-b:a", "128k", str(audio_path),
    ])
    zip_path = temp_dir / "ascii_result.zip"
    # MP4 and M4A are already compressed, so just store them.
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as archive:
        archive.write(output_path, "ascii_video.mp4")
        archive.write(audio_path, "original_audio.m4a")
    return zip_path, "ascii_result.zip", "application/zip"


@app.get("/")
def home():
    return {"message": "Ascii-Pixel API is running!", "status": "success"}


@app.get("/health")
def health():
    return {"status": "healthy", "service": "Ascii-Pixel"}


@app.post("/api/convert")
async def convert_video(
    file: UploadFile = File(...),
    mode: str = Form("color"),
    columns: int = Form(110),
    font_size: int = Form(10),
    background: str = Form("black"),
    audio_mode: str = Form("original"),
    crop_mode: str = Form("original"),
):
    extension = Path(file.filename or "").suffix.lower()
    checks = (
        (extension in ALLOWED_EXTENSIONS, "Unsupported video format."),
        (mode in ("color", "bw"), "Invalid ASCII mode."),
        (10 <= columns <= 400, "Columns must be between 10 and 400."),
        (5 <= font_size <= 32, "Font size must be between 5 and 32."),
        (audio_mode in ("original", "mute", "separate"), "Invalid audio mode."),
        (crop_mode in ("original", "auto"), "Invalid crop mode."),
    )
    for valid, message in checks:
        if not valid:
            raise HTTPException(400, message)
    try:
        ImageColor.getrgb(background)
    except ValueError as exc:
        raise HTTPException(400, "Invalid background colour.") from exc
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise HTTPException(500, "FFmpeg and FFprobe are required on the server.")
    if not conversion_lock.acquire(blocking=False):
        raise HTTPException(
            503, "Another video is being converted. Please try again shortly."
        )

    temp_dir = None
    succeeded = False
    try:
        temp_dir = Path(tempfile.mkdtemp(prefix="ascii_pixel_"))
        input_path = temp_dir / f"input{extension}"
        size = 0
        with input_path.open("wb") as destination:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_SIZE:
                    raise HTTPException(413, "Video exceeds the 200 MB limit.")
                destination.write(chunk)
        if size == 0:
            raise HTTPException(400, "Uploaded video is empty.")

        style = {
            "mode": mode, "columns": columns,
            "font_size": font_size, "background": background,
        }
        path, filename, media_type = await run_in_threadpool(
            process_video, input_path, temp_dir, audio_mode, crop_mode, style
        )
        response = FileResponse(
            path, filename=filename, media_type=media_type,
            background=BackgroundTask(shutil.rmtree, temp_dir, ignore_errors=True),
        )
        succeeded = True
        return response
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Conversion failed")
        raise HTTPException(
            500, "Video conversion failed on the server. Check the server logs."
        ) from error
    finally:
        if temp_dir and not succeeded:
            shutil.rmtree(temp_dir, ignore_errors=True)
        conversion_lock.release()
        await file.close()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
