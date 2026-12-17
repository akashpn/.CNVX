"""Probe a local video, then remux or transcode it with ffmpeg."""

import asyncio  # noqa: F401  (used by your TODOs)
import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

# Keeps a crafted filename or playlist from making ffmpeg open a URL.
_PROTOCOLS = ["-protocol_whitelist", "file,crypto,data"]

# suffix -> (copyable video codecs, video encoder, copyable audio codecs, audio encoder)
# None means "copy anything".
_TARGETS = {
    ".mp4": ({"h264", "hevc", "av1"}, "libx264", {"aac", "mp3"}, "aac"),
    ".webm": ({"vp8", "vp9", "av1"}, "libvpx-vp9", {"opus", "vorbis"}, "libopus"),
    ".mkv": (None, None, None, None),
}


class TranscodeError(Exception):
    """ffprobe or ffmpeg failed. The message carries the end of stderr."""


@dataclass(frozen=True)
class MediaInfo:
    duration: float | None
    video_codec: str | None
    audio_codec: str | None


def _probe_args(src: Path) -> list[str]:
    return [
        "ffprobe",
        "-v",
        "error",
        *_PROTOCOLS,
        "-of",
        "json",
        "-show_entries",
        "format=duration:stream=codec_type,codec_name:stream_disposition=attached_pic",
        f"file:{src}",
    ]


def _parse_probe(output: str) -> MediaInfo:
    data = json.loads(output)
    codecs: dict[str, str] = {}
    for stream in data.get("streams", []):
        if stream.get("disposition", {}).get("attached_pic"):
            continue  # cover art, not a video track
        codecs.setdefault(stream.get("codec_type"), stream.get("codec_name"))
    duration = data.get("format", {}).get("duration")
    return MediaInfo(
        duration=None if duration in (None, "N/A") else float(duration),
        video_codec=codecs.get("video"),
        audio_codec=codecs.get("audio"),
    )


async def probe(src: Path) -> MediaInfo:
    # TODO(you): run _probe_args(src) without blocking the event loop.
    #   - asyncio.create_subprocess_exec(*args, stdout=PIPE, stderr=PIPE)
    #   - await proc.communicate()
    #   - non-zero returncode: raise TranscodeError with the end of stderr
    #   - otherwise return _parse_probe(stdout.decode())
    raise NotImplementedError("probe")


def build_args(src: Path, dst: Path, info: MediaInfo) -> list[str]:
    """Full ffmpeg argv. Copy or encode is decided per stream."""
    suffix = dst.suffix.lower()
    if suffix not in _TARGETS:
        raise ValueError(f"unsupported target: {suffix!r}")
    video_ok, video_encoder, audio_ok, audio_encoder = _TARGETS[suffix]

    copy_video = video_ok is None or info.video_codec in video_ok
    copy_audio = audio_ok is None or info.audio_codec in audio_ok
    args = [
        "ffmpeg",
        "-nostdin",
        "-n",
        "-v",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
    ]
    # shortcut: first video and audio stream only, add -map options when
    # subtitles or multiple audio tracks matter.
    args += [*_PROTOCOLS, "-i", f"file:{src}", "-map", "0:V:0?", "-map", "0:a:0?"]
    args += ["-c:v", "copy" if copy_video else video_encoder]
    args += ["-c:a", "copy" if copy_audio else audio_encoder]
    if not copy_video and video_encoder == "libx264":
        # libx264 with yuv420p needs even dimensions.
        args += ["-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]
    if suffix == ".mp4":
        args += ["-movflags", "+faststart"]
    return [*args, f"file:{dst}"]


def parse_progress(line: str, duration: float | None) -> float | None:
    """Percentage (0-100) from one line of `-progress` output, else None."""
    # TODO(you): lines look like "key=value".
    #   - only "out_time_us" matters; its value is in MICROseconds
    #   - the value can be "N/A", and slightly negative at the start
    #   - no duration (None or 0): no percentage
    #   - clamp to 0..100
    raise NotImplementedError("parse_progress")


async def _run_ffmpeg(
    args: list[str],
    dst: Path,
    duration: float | None,
    on_progress: Callable[[float], None] | None,
) -> None:
    # TODO(you):
    #   1. start the process with stdout=PIPE, stderr=PIPE
    #   2. read stderr concurrently (asyncio.create_task(proc.stderr.read())),
    #      or a full stderr pipe will stall ffmpeg while you read stdout
    #   3. `async for raw in proc.stdout:` -> parse_progress -> on_progress
    #   4. await proc.wait(); non-zero: raise TranscodeError with the stderr tail
    #   5. on success only, report 100.0
    #   6. on ANY exit that is not success, including CancelledError:
    #      kill the process if still running, await it, then
    #      dst.unlink(missing_ok=True) (Windows can't delete an open file)
    raise NotImplementedError("_run_ffmpeg")


async def convert(
    src: Path,
    dst: Path,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    """Write src to dst, in the container named by dst's suffix.

    on_progress runs on the event loop, so it must not block.
    """
    if not src.is_file():
        raise FileNotFoundError(src)
    # Checked up front so that cleanup can never delete someone else's file.
    if dst.exists():
        raise FileExistsError(dst)
    info = await probe(src)
    if info.video_codec is None and info.audio_codec is None:
        raise TranscodeError(f"no audio or video stream in {src.name}")
    await _run_ffmpeg(build_args(src, dst, info), dst, info.duration, on_progress)
