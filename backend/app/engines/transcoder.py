"""Probe a local video, then remux or transcode it with ffmpeg."""

import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.engines.proc import TranscodeError, new_output, run

# Keeps a crafted filename or playlist from making ffmpeg open a URL.
_PROTOCOLS = ["-protocol_whitelist", "file,crypto,data"]
# Only real media containers: a playlist disguised as a video could otherwise
# make ffmpeg read other files on this machine.
_FORMATS = [
    "-format_whitelist",
    "mov,matroska,avi,flv,asf,mpeg,mpegts,gif,mp3,wav,flac,ogg,aac,aiff",
]

# suffix -> (copyable video codecs, video encoder, copyable audio codecs, audio encoder)
# None means "copy anything".
_TARGETS = {
    ".mp4": ({"h264", "hevc", "av1"}, "libx264", {"aac", "mp3"}, "aac"),
    ".webm": ({"vp8", "vp9", "av1"}, "libvpx-vp9", {"opus", "vorbis"}, "libopus"),
    ".mkv": (None, None, None, None),
    ".mov": ({"h264", "hevc", "prores"}, "libx264", {"aac", "mp3", "pcm_s16le"}, "aac"),
}

# suffix -> (copyable audio codecs, audio encoder)
_AUDIO_TARGETS = {
    ".mp3": ({"mp3"}, "libmp3lame"),
    ".m4a": ({"aac", "alac"}, "aac"),
    ".wav": ({"pcm_s16le"}, "pcm_s16le"),
    ".flac": ({"flac"}, "flac"),
    ".ogg": ({"vorbis", "opus"}, "libvorbis"),
    ".opus": ({"opus"}, "libopus"),
    ".aac": ({"aac"}, "aac"),
    ".aiff": ({"pcm_s16be"}, "pcm_s16be"),
}

_GIF_FILTER = (
    "fps=12,scale='min(480,iw)':-2:flags=lanczos,"
    "split[a][b];[a]palettegen[p];[b][p]paletteuse"
)

VIDEO_OUTPUTS = {*_TARGETS, ".gif"}
AUDIO_OUTPUTS = set(_AUDIO_TARGETS)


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
        *_FORMATS,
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
    return _parse_probe(await run(_probe_args(src)))


def build_args(src: Path, dst: Path, info: MediaInfo) -> list[str]:
    """Full ffmpeg argv. Copy or encode is decided per stream."""
    suffix = dst.suffix.lower()
    if suffix in _AUDIO_TARGETS:
        if info.audio_codec is None:
            raise TranscodeError(f"no audio stream in {src.name}")
        audio_ok, audio_encoder = _AUDIO_TARGETS[suffix]
        codec = "copy" if info.audio_codec in audio_ok else audio_encoder
        output = ["-map", "0:a:0", "-c:a", codec]
    elif suffix in VIDEO_OUTPUTS:
        if info.video_codec is None:
            raise TranscodeError(f"no video stream in {src.name}")
        if suffix == ".gif":
            output = ["-map", "0:V:0", "-vf", _GIF_FILTER, "-c:v", "gif"]
        else:
            output = _video_args(suffix, info)
    else:
        raise ValueError(f"unsupported target: {suffix!r}")
    if suffix in {".mp4", ".mov", ".m4a"}:
        output += ["-movflags", "+faststart"]
    return [
        "ffmpeg",
        "-nostdin",
        "-n",
        "-v",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        *_PROTOCOLS,
        *_FORMATS,
        # Old MPEG files leave some timestamps out, which mkv refuses.
        "-fflags",
        "+genpts",
        "-i",
        f"file:{src}",
        *output,
        f"file:{dst}",
    ]


def _video_args(suffix: str, info: MediaInfo) -> list[str]:
    video_ok, video_encoder, audio_ok, audio_encoder = _TARGETS[suffix]
    copy_video = video_ok is None or info.video_codec in video_ok
    copy_audio = audio_ok is None or info.audio_codec in audio_ok
    # shortcut: first video and audio stream only, add -map options when
    # subtitles or multiple audio tracks matter.
    args = ["-map", "0:V:0", "-map", "0:a:0?"]
    args += ["-c:v", "copy" if copy_video else video_encoder]
    args += ["-c:a", "copy" if copy_audio else audio_encoder]
    if not copy_video:
        # Widely playable pixel format (GIF input decodes to one VP9 rejects);
        # it needs even dimensions.
        args += ["-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]
    return args


def parse_progress(line: str, duration: float | None) -> float | None:
    """Percentage (0-100) from one line of `-progress` output, else None."""
    key, _, value = line.strip().partition("=")
    if key != "out_time_us" or not duration:
        return None
    try:
        microseconds = int(value)
    except ValueError:  # "N/A" before the first frame
        return None
    return min(100.0, max(0.0, microseconds / 1_000_000 / duration * 100))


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

    def report(line: str) -> None:
        percent = parse_progress(line, info.duration)
        if percent is not None and on_progress:
            on_progress(percent)

    with new_output(dst):
        info = await probe(src)
        await run(build_args(src, dst, info), on_line=report)
        if on_progress:
            on_progress(100.0)
