"""One entry point: pick the engine from the two file suffixes."""

from collections.abc import Callable
from pathlib import Path
from types import ModuleType

from app.engines import documents, images, pdf, transcoder

_VIDEO_INPUTS = set(
    [".mp4", ".webm", ".mkv", ".mov", ".avi", ".m4v"]
    + [".flv", ".wmv", ".mpg", ".mpeg", ".3gp", ".ts"]
)
_AUDIO_INPUTS = {
    ".mp3",
    ".m4a",
    ".wav",
    ".flac",
    ".ogg",
    ".opus",
    ".aac",
    ".aiff",
    ".wma",
}


def engine_for(src: Path, dst: Path) -> ModuleType:
    source, target = src.suffix.lower(), dst.suffix.lower()
    av_outputs = transcoder.VIDEO_OUTPUTS | transcoder.AUDIO_OUTPUTS
    if source in _VIDEO_INPUTS and target in av_outputs:
        return transcoder
    if source == ".gif" and target in transcoder.VIDEO_OUTPUTS - {".gif"}:
        return transcoder
    if source in _AUDIO_INPUTS and target in transcoder.AUDIO_OUTPUTS:
        return transcoder
    if source in images.INPUTS and target in images.OUTPUTS:
        return images
    if source == ".pdf" and target in pdf.OUTPUTS:
        return pdf
    if documents.supports(source, target):
        return documents
    raise ValueError(f"unsupported conversion: {source!r} to {target!r}")


async def convert(
    src: Path,
    dst: Path,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    await engine_for(src, dst).convert(src, dst, on_progress)
