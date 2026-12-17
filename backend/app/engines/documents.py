"""Convert documents: LibreOffice renders PDF, Pandoc rewrites text formats."""

import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from app.engines.proc import TranscodeError, new_output, run

_PDF_INPUTS = {
    ".doc",
    ".docx",
    ".odt",
    ".rtf",
    ".txt",
    ".md",
    ".html",
    ".htm",
    ".ppt",
    ".pptx",
    ".odp",
    ".xls",
    ".xlsx",
    ".ods",
    ".csv",
}
_READERS = {
    ".docx": "docx",
    ".odt": "odt",
    ".rtf": "rtf",
    ".md": "markdown",
    ".html": "html",
    ".htm": "html",
    ".epub": "epub",
    ".txt": "markdown",
}
_WRITERS = {
    ".docx": "docx",
    ".odt": "odt",
    ".md": "markdown",
    ".html": "html",
    ".epub": "epub",
    ".txt": "plain",
}
_TIMEOUT = 120


def supports(source: str, target: str) -> bool:
    if target == ".pdf":
        return source in _PDF_INPUTS
    return source in _READERS and target in _WRITERS


def find_soffice() -> str | None:
    found = shutil.which("soffice")
    if found:
        return found
    for root in (r"C:\Program Files", r"C:\Program Files (x86)"):
        candidate = Path(root, "LibreOffice", "program", "soffice.exe")
        if candidate.is_file():
            return str(candidate)
    return None


async def _pandoc(src: Path, dst: Path, writer: str) -> None:
    # --sandbox stops a document from pulling in local files or URLs.
    await run(
        ["pandoc", "--sandbox", "--standalone"]
        + ["-f", _READERS[src.suffix.lower()], "-t", writer]
        + ["-o", str(dst.resolve()), str(src.resolve())],
        timeout=_TIMEOUT,
    )


async def _office_pdf(src: Path, dst: Path) -> None:
    soffice = find_soffice()
    if not soffice:
        raise TranscodeError("LibreOffice is not installed")
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        if src.suffix.lower() == ".md":
            await _pandoc(src, work / "input.docx", "docx")
            src = work / "input.docx"
        # A profile per run, so parallel conversions do not collide.
        # shortcut: LibreOffice may load content linked from a document, sandbox
        # it (no network, no other files) before accepting uploads.
        await run(
            [soffice, "--headless", "--norestore"]
            + [f"-env:UserInstallation={(work / 'profile').as_uri()}"]
            + ["--convert-to", "pdf", "--outdir", str(work / "out")]
            + [str(src.resolve())],
            timeout=_TIMEOUT,
        )
        made = work / "out" / f"{src.stem}.pdf"
        if not made.is_file():  # soffice can exit 0 without converting
            raise TranscodeError(f"LibreOffice produced no PDF for {src.name}")
        shutil.move(made, dst)


async def convert(
    src: Path,
    dst: Path,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    source, target = src.suffix.lower(), dst.suffix.lower()
    if not supports(source, target):
        raise ValueError(f"unsupported conversion: {source!r} to {target!r}")
    if not src.is_file():
        raise FileNotFoundError(src)
    with new_output(dst):
        if target == ".pdf":
            await _office_pdf(src, dst)
        else:
            await _pandoc(src, dst, _WRITERS[target])
    if on_progress:
        on_progress(100.0)
