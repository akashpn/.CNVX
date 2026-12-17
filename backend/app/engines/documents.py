"""Convert documents: LibreOffice renders PDF, Pandoc rewrites text formats."""

import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from app.engines.proc import TranscodeError, new_output, run

_OFFICE_INPUTS = set(
    [".doc", ".docx", ".odt", ".rtf", ".txt", ".html", ".htm", ".csv", ".tsv"]
    + [".ppt", ".pptx", ".odp", ".xls", ".xlsx", ".ods"]
)
_VIA_DOCX = {".md", ".epub"}  # LibreOffice cannot read these, Pandoc can
PDF_INPUTS = _OFFICE_INPUTS | _VIA_DOCX
# Formats only LibreOffice can write (or, for .doc, only it can read).
_OFFICE_PAIRS = {
    (".doc", ".docx"),
    (".xls", ".xlsx"),
    (".ods", ".xlsx"),
    (".xls", ".csv"),
    (".xlsx", ".csv"),
    (".ods", ".csv"),
    (".ppt", ".pptx"),
    (".odp", ".pptx"),
}
# Comma, double quote, UTF-8: without this non-English text is mangled.
_CSV = "Text - txt - csv (StarCalc)"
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


def pairs() -> set[tuple[str, str]]:
    found = {(s, ".pdf") for s in PDF_INPUTS} | _OFFICE_PAIRS
    found |= {(s, t) for s in _READERS for t in _WRITERS}
    # Pandoc cannot read .doc, so it goes through .docx.
    found |= {(".doc", t) for t in _WRITERS}
    return found


def supports(source: str, target: str) -> bool:
    return (source, target) in pairs()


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


async def office(src: Path, to: str, work: Path, infilter: str | None = None) -> Path:
    """Convert src with LibreOffice, returning the new file inside work."""
    soffice = find_soffice()
    if not soffice:
        raise TranscodeError("LibreOffice is not installed")
    # A profile per run, so parallel conversions do not collide.
    args = [soffice, "--headless", "--norestore"]
    args += [f"-env:UserInstallation={(work / 'profile').as_uri()}"]
    if infilter:
        args += [f"--infilter={infilter}"]
    args += ["--convert-to", f"csv:{_CSV}:44,34,76" if to == "csv" else to]
    # shortcut: LibreOffice may load content linked from a document, sandbox it
    # (no network, no other files) before accepting uploads.
    await run(
        [*args, "--outdir", str(work / "out"), str(src.resolve())], timeout=_TIMEOUT
    )
    made = work / "out" / f"{src.stem}.{to}"
    if not made.is_file():  # soffice can exit 0 without converting
        raise TranscodeError(f"LibreOffice produced no {to} for {src.name}")
    return made


async def _through_office(src: Path, dst: Path) -> None:
    source, target = src.suffix.lower(), dst.suffix.lower()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        infilter = None
        if source in _VIA_DOCX:
            await _pandoc(src, work / "input.docx", "docx")
            src = work / "input.docx"
        elif source in {".csv", ".tsv"}:
            infilter = f"{_CSV}:{9 if source == '.tsv' else 44},34,76"
        if source == ".doc" and target != ".pdf":
            docx = await office(src, "docx", work)
            if target == ".docx":
                shutil.move(docx, dst)
            else:
                await _pandoc(docx, dst, _WRITERS[target])
            return
        shutil.move(await office(src, target[1:], work, infilter), dst)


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
        if source in _READERS and target in _WRITERS:
            await _pandoc(src, dst, _WRITERS[target])
        else:
            await _through_office(src, dst)
    if on_progress:
        on_progress(100.0)
