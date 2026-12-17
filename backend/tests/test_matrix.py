"""Every input type to every output type it claims, checked for real content."""

import asyncio
import subprocess
import zipfile

import pypdfium2
import pytest
from PIL import Image

from app.engines import documents, images, pdf, router, transcoder
from app.engines.proc import TranscodeError

MARKER = "café ₹500 naïve"
VIDEO = sorted(router._VIDEO_INPUTS)
AUDIO = sorted(router._AUDIO_INPUTS)
IMAGES = sorted(images.INPUTS)


def pairs():
    av = transcoder.VIDEO_OUTPUTS | transcoder.AUDIO_OUTPUTS
    groups = [
        (VIDEO, av),
        (AUDIO, transcoder.AUDIO_OUTPUTS),
        (IMAGES, images.OUTPUTS),
        ([".pdf"], pdf.OUTPUTS),
    ]
    found = {(s, t) for sources, targets in groups for s in sources for t in targets}
    return sorted(found | documents.pairs())


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def office(src, suffix, out_dir):
    """Let LibreOffice author the binary formats nothing else can write."""
    subprocess.run(
        [documents.find_soffice(), "--headless", "--convert-to", suffix[1:]]
        + ["--outdir", str(out_dir), str(src)],
        check=True,
        capture_output=True,
    )


@pytest.fixture(scope="session")
def samples(tmp_path_factory):
    d = tmp_path_factory.mktemp("samples")
    video = ["-f", "lavfi", "-i", "testsrc=duration=1:size=128x72:rate=25"]
    audio = ["-f", "lavfi", "-i", "sine=duration=1"]
    for ext in VIDEO:
        codecs = ["-c:v", "libx264", "-c:a", "aac"] if ext == ".3gp" else []
        ffmpeg(*video, *audio, *codecs, d / f"in{ext}")
    for ext in AUDIO:
        ffmpeg(*audio, d / f"in{ext}")
    for ext in IMAGES:
        Image.new("RGB", (32, 24), "red").save(d / f"in{ext}")

    (d / "in.tsv").write_text(f"{MARKER}\t2\n", encoding="utf-8")
    md = d / "in.md"
    md.write_text(f"# Title\n\n{MARKER}\n", encoding="utf-8")
    (d / "in.txt").write_text(f"{MARKER}\n", encoding="utf-8")
    (d / "in.csv").write_text(f"{MARKER},2\n", encoding="utf-8")
    html = (
        f'<html><head><meta charset="utf-8"></head><body><p>{MARKER}</p></body></html>'
    )
    (d / "in.html").write_text(html, encoding="utf-8")
    (d / "in.htm").write_text(html, encoding="utf-8")
    for ext in (".docx", ".odt", ".rtf", ".epub", ".pptx"):
        subprocess.run(["pandoc", str(md), "-s", "-o", str(d / f"in{ext}")], check=True)
    office(d / "in.docx", ".doc", d)
    office(d / "in.pptx", ".ppt", d)
    office(d / "in.pptx", ".odp", d)
    sheet = d / "sheet"
    sheet.mkdir()
    (sheet / "in.csv").write_text(f"{MARKER},2\n", encoding="utf-8-sig")
    for ext in (".xlsx", ".xls", ".ods"):
        office(sheet / "in.csv", ext, d)
    # A one-page PDF with real text, made from the Word sample.
    office(d / "in.docx", ".pdf", d)
    return d


def text_of(path):
    if path.suffix == ".pdf":
        pdf = pypdfium2.PdfDocument(path)
        return " ".join(page.get_textpage().get_text_range() for page in pdf)
    if path.suffix in {".docx", ".odt", ".epub"}:
        back = path.with_name("back.txt")
        subprocess.run(
            ["pandoc", str(path), "-t", "plain", "-o", str(back)], check=True
        )
        return back.read_text(encoding="utf-8")
    if path.suffix in {".xlsx", ".pptx"}:  # text lives in XML parts
        with zipfile.ZipFile(path) as z:
            return " ".join(
                z.read(n).decode() for n in z.namelist() if n.endswith(".xml")
            )
    return path.read_text(encoding="utf-8-sig")


@pytest.mark.parametrize("source, target", pairs())
def test_pair(tmp_path, samples, source, target):
    dst = tmp_path / f"out{target}"
    asyncio.run(router.convert(samples / f"in{source}", dst))

    if (
        target in {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"}
        and source == ".pdf"
    ):
        with Image.open(dst) as image:
            assert image.width > 1000  # a letter or A4 page at 150 dpi
    elif target == ".zip":
        with zipfile.ZipFile(dst) as z:
            assert z.namelist() == ["page-001.png"]
    elif source == ".pdf" or (source, target) in documents.pairs():
        # Word by word: PDF text extraction can reorder the rupee sign.
        if (source, target) == (".pdf", ".docx"):
            # LibreOffice puts the text in boxes, which Pandoc skips.
            with zipfile.ZipFile(dst) as z:
                text = z.read("word/document.xml").decode()
        else:
            text = text_of(dst)
        assert all(
            part in text for part in ("caf\u00e9", "500", "na\u00efve", "\u20b9")
        )
    elif target == ".pdf":
        assert len(pypdfium2.PdfDocument(dst)) == 1
    elif source in IMAGES:
        with Image.open(dst) as image:
            assert image.size == ((24, 18) if source == ".ico" else (32, 24))
    else:
        info = asyncio.run(transcoder.probe(dst))
        if target in transcoder.AUDIO_OUTPUTS:
            assert info.audio_codec
        else:
            assert info.video_codec
            # Sound must survive, except in GIF which cannot hold any.
            assert bool(info.audio_codec) == (target != ".gif" and source != ".gif")


def test_disguised_playlist_is_refused(tmp_path):
    ffmpeg("-f", "lavfi", "-i", "sine=duration=1", tmp_path / "secret.ts")
    src = tmp_path / "video.mp4"
    src.write_text(
        "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nsecret.ts\n#EXT-X-ENDLIST\n"
    )
    with pytest.raises(TranscodeError):
        asyncio.run(router.convert(src, tmp_path / "out.wav"))


def test_multi_page_pdf(tmp_path):
    pages = [Image.new("RGB", (100, 100), c) for c in ("red", "blue")]
    src = tmp_path / "in.pdf"
    pages[0].save(src, save_all=True, append_images=pages[1:])
    with pytest.raises(TranscodeError, match="several pages"):
        asyncio.run(router.convert(src, tmp_path / "out.png"))
    assert not (tmp_path / "out.png").exists()
    asyncio.run(router.convert(src, tmp_path / "out.zip"))
    with zipfile.ZipFile(tmp_path / "out.zip") as z:
        assert len(z.namelist()) == 2
    asyncio.run(router.convert(src, tmp_path / "out.tiff"))
    with Image.open(tmp_path / "out.tiff") as tiff:
        assert tiff.n_frames == 2
