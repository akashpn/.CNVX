import asyncio
import sys
import zipfile

import pytest
from PIL import Image

from app.engines import documents, images, router, transcoder
from app.engines.proc import TranscodeError, run
from tests.test_transcoder import make_clip

needs_office = pytest.mark.skipif(
    not documents.find_soffice(), reason="LibreOffice is not installed"
)


def convert(src, dst):
    seen = []
    asyncio.run(router.convert(src, dst, seen.append))
    assert seen[-1] == 100.0
    assert dst.stat().st_size > 0
    return dst


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    return make_clip(tmp_path_factory.mktemp("clip") / "in.mp4")


@pytest.mark.parametrize(
    "suffix, video, audio",
    [
        (".mp4", "h264", "aac"),
        (".webm", "vp9", "opus"),
        (".mov", "h264", "aac"),
        (".gif", "gif", None),
        (".mp3", None, "mp3"),
        (".m4a", None, "aac"),
        (".wav", None, "pcm_s16le"),
        (".flac", None, "flac"),
        (".ogg", None, "vorbis"),
    ],
)
def test_video_to_every_target(tmp_path, clip, suffix, video, audio):
    dst = convert(clip, tmp_path / f"out{suffix}")
    info = asyncio.run(transcoder.probe(dst))
    assert (info.video_codec, info.audio_codec) == (video, audio)


@pytest.mark.parametrize("suffix", [".mp4", ".webm", ".mkv", ".mov"])
def test_gif_to_video(tmp_path, suffix):
    src = tmp_path / "in.gif"
    frames = [Image.new("RGB", (11, 9), c) for c in ("red", "blue")]
    frames[0].save(src, save_all=True, append_images=frames[1:], duration=200)
    dst = convert(src, tmp_path / f"out{suffix}")
    assert asyncio.run(transcoder.probe(dst)).video_codec


def test_audio_to_audio(tmp_path, clip):
    wav = convert(clip, tmp_path / "a.wav")
    dst = convert(wav, tmp_path / "a.mp3")
    assert asyncio.run(transcoder.probe(dst)).audio_codec == "mp3"


@pytest.mark.parametrize("suffix", sorted(images.OUTPUTS))
def test_image_to_every_target(tmp_path, suffix):
    src = tmp_path / "in.png"
    Image.new("RGBA", (40, 20), (255, 0, 0, 0)).save(src)
    dst = convert(src, tmp_path / f"out{suffix}")
    if suffix == ".pdf":
        assert dst.read_bytes().startswith(b"%PDF")
        return
    with Image.open(dst) as out:
        assert out.size == (40, 20)
        if suffix in {".jpg", ".jpeg", ".bmp"}:  # transparency goes to white
            assert min(out.convert("RGB").getpixel((0, 0))) > 250


def test_animation_is_kept_or_reduced_to_one_frame(tmp_path):
    src = tmp_path / "in.gif"
    frames = [Image.new("RGB", (10, 10), c) for c in ("red", "blue")]
    frames[0].save(src, save_all=True, append_images=frames[1:], duration=200)
    with Image.open(convert(src, tmp_path / "out.webp")) as out:
        assert out.n_frames == 2
    with Image.open(convert(src, tmp_path / "out.jpg")) as out:
        assert getattr(out, "n_frames", 1) == 1


def test_exif_rotation_is_applied(tmp_path):
    src = tmp_path / "in.jpg"
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees
    Image.new("RGB", (40, 20)).save(src, exif=exif)
    with Image.open(convert(src, tmp_path / "out.png")) as out:
        assert out.size == (20, 40)


@pytest.mark.parametrize("name", ["bad.png", "bad.docx"])
def test_corrupt_input_leaves_no_output(tmp_path, name):
    src = tmp_path / name
    src.write_bytes(b"not a real file")
    dst = tmp_path / ("out.jpg" if name == "bad.png" else "out.md")
    with pytest.raises(TranscodeError):
        asyncio.run(router.convert(src, dst))
    assert not dst.exists()


@pytest.mark.parametrize("target", [".docx", ".odt", ".html", ".epub", ".txt"])
def test_markdown_to_every_pandoc_target(tmp_path, target):
    src = tmp_path / "in.md"
    src.write_text("# Title\n\nhello world\n")
    dst = convert(src, tmp_path / f"out{target}")
    back = dst
    if target != ".txt":
        back = convert(dst, tmp_path / "back.md")
    assert "hello world" in back.read_text(encoding="utf-8")


def test_pandoc_does_not_embed_local_files(tmp_path):
    Image.new("RGB", (4, 4)).save(tmp_path / "secret.png")
    src = tmp_path / "in.md"
    src.write_text(f"![x]({(tmp_path / 'secret.png').as_posix()})\n")
    dst = convert(src, tmp_path / "out.docx")
    with zipfile.ZipFile(dst) as docx:
        assert not [n for n in docx.namelist() if n.startswith("word/media/")]


@needs_office
@pytest.mark.parametrize("name", ["in.md", "in.csv", "in.txt", "in.html"])
def test_office_to_pdf(tmp_path, name):
    src = tmp_path / name
    src.write_text("a,b\n1,2\n")
    dst = convert(src, tmp_path / "out.pdf")
    assert dst.read_bytes().startswith(b"%PDF")


@pytest.mark.parametrize(
    "source, target",
    [
        ("a.mp3", "b.mp4"),  # audio to video
        ("a.png", "b.mp4"),  # image to video
        ("a.mp4", "b.png"),  # video to image
        ("a.pdf", "b.mp3"),  # unrelated types
        ("a.docx", "b.mp3"),  # unrelated types
        ("a.exe", "b.pdf"),
    ],
)
def test_router_rejects(tmp_path, source, target):
    with pytest.raises(ValueError):
        router.engine_for(tmp_path / source, tmp_path / target)


@pytest.mark.parametrize("engine, name", [(images, "a.png"), (documents, "a.md")])
def test_existing_output_is_untouched(tmp_path, engine, name):
    src = tmp_path / name
    dst = tmp_path / ("out.jpg" if engine is images else "out.html")
    src.write_text("x")
    dst.write_text("keep me")
    with pytest.raises(FileExistsError):
        asyncio.run(engine.convert(src, dst))
    assert dst.read_text() == "keep me"


def test_timeout_kills_the_process():
    args = [sys.executable, "-c", "import time; time.sleep(30)"]
    with pytest.raises(TranscodeError, match="timed out"):
        asyncio.run(asyncio.wait_for(run(args, timeout=1), timeout=15))
