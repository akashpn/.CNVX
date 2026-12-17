"""Convert images with Pillow."""

import asyncio
from collections.abc import Callable
from pathlib import Path

from PIL import Image, ImageOps, ImageSequence
from pillow_heif import register_heif_opener

from app.engines.proc import TranscodeError, new_output

_FORMATS = {
    ".png": "PNG",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".webp": "WEBP",
    ".gif": "GIF",
    ".bmp": "BMP",
    ".tif": "TIFF",
    ".tiff": "TIFF",
    ".avif": "AVIF",
}
register_heif_opener()  # iPhone photos

# Read only: nobody needs more HEIC or ICO files made.
_READ_ONLY = {".heic": "HEIF", ".heif": "HEIF", ".ico": "ICO"}
INPUTS = {*_FORMATS, *_READ_ONLY}
OUTPUTS = {*_FORMATS, ".pdf"}

_MULTI_FRAME = {"PNG", "WEBP", "GIF", "TIFF", "AVIF", "PDF"}
_OPAQUE = {"JPEG", "BMP", "PDF"}


def _prepare(frame: Image.Image, target: str) -> Image.Image:
    frame = ImageOps.exif_transpose(frame.copy())
    if target in _OPAQUE and frame.has_transparency_data:
        rgba = frame.convert("RGBA")
        white = Image.new("RGBA", rgba.size, "white")
        return Image.alpha_composite(white, rgba).convert("RGB")
    if frame.mode in ("RGB", "RGBA", "L"):
        return frame
    return frame.convert("RGBA" if frame.has_transparency_data else "RGB")


def _save(src: Path, dst: Path, target: str) -> None:
    # Only these decoders: Pillow can otherwise hand EPS files to Ghostscript.
    with Image.open(
        src, formats=sorted({*_FORMATS.values(), *_READ_ONLY.values()})
    ) as image:
        count = getattr(image, "n_frames", 1)
        # MPO is a phone JPEG whose extra "frames" are not animation.
        if target not in _MULTI_FRAME or image.format == "MPO":
            count = 1
        if image.width * image.height * count > Image.MAX_IMAGE_PIXELS:
            raise TranscodeError(f"image too large: {src.name}")
        frames, durations = [], []
        for index, frame in enumerate(ImageSequence.Iterator(image)):
            if index == count:
                break
            frame.load()  # WebP only fills in the duration on load
            durations.append(frame.info.get("duration"))
            frames.append(_prepare(frame, target))
        options = {}
        if len(frames) > 1:
            options.update(save_all=True, append_images=frames[1:])
            if all(d is not None for d in durations):
                options["duration"] = durations
            if "loop" in image.info:
                options["loop"] = image.info["loop"]
        frames[0].save(dst, target, **options)


async def convert(
    src: Path,
    dst: Path,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    suffix = dst.suffix.lower()
    if suffix not in OUTPUTS:
        raise ValueError(f"unsupported target: {suffix!r}")
    if not src.is_file():
        raise FileNotFoundError(src)
    with new_output(dst):
        # shortcut: a thread cannot be cancelled midway, use a process if
        # huge images need to be interruptible.
        work = asyncio.create_task(
            asyncio.to_thread(_save, src, dst, _FORMATS.get(suffix, "PDF"))
        )
        try:
            await asyncio.shield(work)
        except asyncio.CancelledError:
            await asyncio.wait({work})  # let it finish writing before cleanup
            raise
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise TranscodeError(f"image conversion failed: {error}") from error
    if on_progress:
        on_progress(100.0)
