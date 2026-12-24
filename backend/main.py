
import cv2
import shutil
import zipfile
import tempfile
import subprocess
import numpy as np

from pathlib import Path
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from processor import convert_frame


app = FastAPI(
    title="Ascii-Pixel API",
    description="Convert videos into ASCII animations.",
    version="1.1.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

MAX_UPLOAD_SIZE = 200 * 1024 * 1024

ALLOWED_EXTENSIONS = {
    ".mp4", ".mov", ".avi", ".mkv", ".webm"
}


def run_ffmpeg(command):
    result = subprocess.run(
        command,
        capture_output=True,
        text=True
    )

    if result.returncode != 0:
        raise RuntimeError(result.stderr[-2000:])

    return result


def has_audio(video_path):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-select_streams", "a",
            "-show_entries", "stream=codec_type",
            "-of", "csv=p=0",
            str(video_path)
        ],
        capture_output=True,
        text=True
    )

    return result.returncode == 0 and bool(result.stdout.strip())


def detect_vertical_crop(cap):
    """
    Detect horizontal black bars at the top and bottom.

    Samples multiple frames and calculates one stable crop
    for the entire video. This prevents crop flickering.
    """

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    if width <= 0 or height <= 0 or total_frames <= 0:
        return 0, height

    sample_count = min(30, total_frames)

    active_counts = np.zeros(height, dtype=np.int32)

    for i in range(sample_count):

        frame_number = int(
            i * (total_frames - 1) / max(1, sample_count - 1)
        )

        cap.set(cv2.CAP_PROP_POS_FRAMES, frame_number)

        success, frame = cap.read()

        if not success:
            continue

        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

        # Count visible pixels in each row.
        visible_ratio = np.mean(gray > 18, axis=1)

        active_rows = visible_ratio > 0.01

        active_counts += active_rows.astype(np.int32)

    # A row must contain visible content in at least
    # 15% of successfully sampled frames.
    required_samples = max(1, int(sample_count * 0.15))

    active_rows = np.where(active_counts >= required_samples)[0]

    if len(active_rows) == 0:
        return 0, height

    top = int(active_rows[0])
    bottom = int(active_rows[-1]) + 1

    # Avoid aggressive cropping.
    cropped_height = bottom - top

    if cropped_height < height * 0.35:
        return 0, height

    # Add padding around the detected content.
    padding = int(height * 0.015)

    top = max(0, top - padding)
    bottom = min(height, bottom + padding)

    # Do not crop when the detected borders are insignificant.
    if top < height * 0.02 and bottom > height * 0.98:
        return 0, height

    # Keep even dimensions for video encoding.
    if top % 2:
        top = max(0, top - 1)

    if bottom % 2:
        bottom = min(height, bottom - 1)

    return top, bottom


def encode_browser_video(input_path, output_path, audio_path=None):

    command = [
        "ffmpeg", "-y",
        "-i", str(input_path)
    ]

    if audio_path is not None:
        command.extend([
            "-i", str(audio_path),
            "-map", "0:v:0",
            "-map", "1:a:0"
        ])
    else:
        command.extend([
            "-map", "0:v:0",
            "-an"
        ])

    command.extend([
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    ])

    if audio_path is not None:
        command.extend([
            "-c:a", "aac",
            "-b:a", "192k",
            "-shortest"
        ])

    command.extend([
        "-movflags", "+faststart",
        str(output_path)
    ])

    run_ffmpeg(command)


@app.get("/")
def home():
    return {
        "message": "Ascii-Pixel API is running!",
        "status": "success"
    }


@app.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "Ascii-Pixel"
    }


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

    if not file.filename:
        raise HTTPException(400, "No filename provided.")

    extension = Path(file.filename).suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, "Unsupported video format.")

    if mode not in ("color", "bw"):
        raise HTTPException(400, "Invalid ASCII mode.")

    if not 10 <= columns <= 400:
        raise HTTPException(400, "Columns must be between 10 and 400.")

    if not 5 <= font_size <= 32:
        raise HTTPException(400, "Font size must be between 5 and 32.")

    if audio_mode not in ("original", "mute", "separate"):
        raise HTTPException(400, "Invalid audio mode.")

    if crop_mode not in ("original", "auto"):
        raise HTTPException(400, "Invalid crop mode.")

    if shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None:
        raise HTTPException(500, "FFmpeg and FFprobe are required.")

    temp_dir = tempfile.mkdtemp(prefix="ascii_pixel_")

    try:
        input_path = Path(temp_dir) / f"input{extension}"
        silent_path = Path(temp_dir) / "ascii_silent.mp4"
        output_path = Path(temp_dir) / "ascii_output.mp4"

        # Save uploaded video.
        total_size = 0

        with open(input_path, "wb") as destination:

            while True:
                chunk = await file.read(1024 * 1024)

                if not chunk:
                    break

                total_size += len(chunk)

                if total_size > MAX_UPLOAD_SIZE:
                    raise HTTPException(
                        413,
                        "Video exceeds the 200 MB upload limit."
                    )

                destination.write(chunk)

        await file.close()

        if total_size == 0:
            raise HTTPException(400, "Uploaded video is empty.")

        cap = cv2.VideoCapture(str(input_path))

        if not cap.isOpened():
            raise HTTPException(400, "Cannot open uploaded video.")

        fps = cap.get(cv2.CAP_PROP_FPS)

        if not 1 <= fps <= 120:
            fps = 30.0

        # Determine one crop for the entire video.
        if crop_mode == "auto":
            crop_top, crop_bottom = detect_vertical_crop(cap)
        else:
            original_height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            crop_top, crop_bottom = 0, original_height

        # Start processing from the first frame.
        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)

        ret, frame = cap.read()

        if not ret:
            cap.release()
            raise HTTPException(400, "Video contains no readable frames.")

        # Apply crop before ASCII conversion.
        frame = frame[crop_top:crop_bottom, :]

        first_image = convert_frame(
            frame,
            columns=columns,
            mode=mode,
            font_size=font_size,
            background=background
        )

        output_width, output_height = first_image.size

        fourcc = cv2.VideoWriter_fourcc(*"mp4v")

        writer = cv2.VideoWriter(
            str(silent_path),
            fourcc,
            fps,
            (output_width, output_height)
        )

        if not writer.isOpened():
            cap.release()
            raise RuntimeError("Could not create intermediate video.")

        try:
            # First frame has already been read.
            while ret:

                cropped_frame = frame

                ascii_image = convert_frame(
                    cropped_frame,
                    columns=columns,
                    mode=mode,
                    font_size=font_size,
                    background=background
                )

                frame_array = cv2.cvtColor(
                    np.asarray(ascii_image),
                    cv2.COLOR_RGB2BGR
                )

                writer.write(frame_array)

                ret, frame = cap.read()

                if ret:
                    frame = frame[crop_top:crop_bottom, :]

        finally:
            cap.release()
            writer.release()

        audio_exists = has_audio(input_path)

        if audio_mode == "original" and audio_exists:

            encode_browser_video(
                silent_path,
                output_path,
                audio_path=input_path
            )

        else:

            encode_browser_video(
                silent_path,
                output_path
            )

        if audio_mode == "separate":

            if not audio_exists:
                raise HTTPException(
                    400,
                    "The uploaded video does not contain audio."
                )

            audio_path = Path(temp_dir) / "original_audio.m4a"

            run_ffmpeg([
                "ffmpeg", "-y",
                "-i", str(input_path),
                "-vn",
                "-c:a", "aac",
                "-b:a", "192k",
                str(audio_path)
            ])

            zip_path = Path(temp_dir) / "ascii_result.zip"

            with zipfile.ZipFile(
                zip_path,
                "w",
                zipfile.ZIP_DEFLATED
            ) as archive:

                archive.write(output_path, "ascii_video.mp4")
                archive.write(audio_path, "original_audio.m4a")

            return FileResponse(
                zip_path,
                filename="ascii_result.zip",
                media_type="application/zip",
                background=BackgroundTask(
                    shutil.rmtree,
                    temp_dir,
                    ignore_errors=True
                )
            )

        return FileResponse(
            output_path,
            filename="ascii_video.mp4",
            media_type="video/mp4",
            background=BackgroundTask(
                shutil.rmtree,
                temp_dir,
                ignore_errors=True
            )
        )

    except HTTPException:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise

    except Exception as error:
        shutil.rmtree(temp_dir, ignore_errors=True)

        raise HTTPException(
            500,
            f"Video processing failed: {str(error)}"
        )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host="127.0.0.1",
        port=8000,
        reload=True
    )
