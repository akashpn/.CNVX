"""Read a PDF: render its pages, pull out its text, or rebuild it as a docx."""

import asyncio
import io
import shutil
import tempfile
import threading
import zipfile
from collections.abc import Callable
from pathlib import Path

import pypdfium2
from PIL import Image

from app.engines import documents
from app.engines.proc import TranscodeError, new_output

_IMAGES = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}
_TIFF = {".tif", ".tiff"}
OUTPUTS = {*_IMAGES, *_TIFF, ".zip", ".txt", ".docx"}

_DPI = 150
_MAX_PAGES = 500
_LOCK = threading.Lock()  # PDFium is not thread-safe


def _render(page: pypdfium2.PdfPage) -> Image.Image:
    width, height = page.get_size()  # in points, 72 per inch
    if width * height * (_DPI / 72) ** 2 > Image.MAX_IMAGE_PIXELS:
        raise TranscodeError("PDF page is too large to render")
    return page.render(scale=_DPI / 72).to_pil().convert("RGB")


def _save(src: Path, dst: Path) -> None:
    suffix = dst.suffix.lower()
    with _LOCK, pypdfium2.PdfDocument(src) as pdf:
        if not 0 < len(pdf) <= _MAX_PAGES:
            raise TranscodeError(f"PDF must have 1 to {_MAX_PAGES} pages")
        if suffix == ".txt":
            text = "\n\n".join(p.get_textpage().get_text_range() for p in pdf)
            if not text.strip():
                raise TranscodeError("PDF has no text (a scan would need OCR)")
            dst.write_text(text, encoding="utf-8", newline="")
        elif suffix in _IMAGES:
            # One image cannot hold several pages: refuse rather than drop them.
            if len(pdf) > 1:
                raise TranscodeError("PDF has several pages, convert to .zip or .tiff")
            _render(pdf[0]).save(dst, _IMAGES[suffix])
        elif suffix == ".zip":
            with zipfile.ZipFile(dst, "w") as archive:
                for number, page in enumerate(pdf, 1):
                    buffer = io.BytesIO()
                    _render(page).save(buffer, "PNG")
                    archive.writestr(f"page-{number:03}.png", buffer.getvalue())
        else:
            # shortcut: all pages are held in memory, stream them if large
            # PDFs matter.
            first, *rest = [_render(page) for page in pdf]
            first.save(
                dst,
                "TIFF",
                save_all=True,
                append_images=rest,
                compression="tiff_deflate",
            )


async def _to_docx(src: Path, dst: Path) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        made = await documents.office(
            src, "docx", Path(tmp), infilter="writer_pdf_import"
        )
        shutil.move(made, dst)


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
        if suffix == ".docx":
            await _to_docx(src, dst)
        else:
            work = asyncio.create_task(asyncio.to_thread(_save, src, dst))
            try:
                await asyncio.shield(work)
            except asyncio.CancelledError:
                await asyncio.wait({work})  # let it finish writing before cleanup
                raise
            except (OSError, ValueError, pypdfium2.PdfiumError) as error:
                raise TranscodeError(f"PDF conversion failed: {error}") from error
    if on_progress:
        on_progress(100.0)
