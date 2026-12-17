import asyncio

import pytest

from app.engines import extractor
from app.engines.proc import TranscodeError


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "--exec=calc",
        "http://127.0.0.1/a.mp4",
        "http://localhost:6379/",
        "http://192.168.1.1/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data",
    ],
)
def test_unsafe_links_are_rejected(tmp_path, url):
    with pytest.raises(ValueError):
        asyncio.run(extractor.extract(url, tmp_path / "out"))
    assert not (tmp_path / "out").exists()


@pytest.fixture
def fake(monkeypatch):
    """Skip DNS and the network; `tools` says what each downloader does."""
    tools = {}

    async def run(args, on_line=None, timeout=None):
        out = extractor.Path(args[args.index("-D" if "-D" in args else "-P") + 1])
        tool = args[2]
        for line in ("cnvx-progress= 40.0%", "cnvx-progress= 10.0%", "noise"):
            if on_line:
                on_line(line)
        (out / f"{tool}.bin").write_text("x")
        if tools[tool] == "fail":
            raise TranscodeError(f"{tool} failed")
        if tools[tool] == "empty":
            (out / f"{tool}.bin").unlink()

    async def allow(url):
        pass

    monkeypatch.setattr(extractor, "run", run)
    monkeypatch.setattr(extractor, "check_url", allow)
    return tools


@pytest.mark.parametrize("first", ["fail", "empty"])
def test_falls_back_to_ytdlp(tmp_path, fake, first):
    fake.update(gallery_dl=first, yt_dlp="ok")
    seen = []
    files = asyncio.run(extractor.extract("https://x", tmp_path / "o", seen.append))
    assert [f.name for f in files] == ["yt_dlp.bin"]  # no leftovers
    assert seen == [40.0, 100.0]


def test_facebook_uses_ytdlp_first(tmp_path, fake):
    fake.update(gallery_dl="ok", yt_dlp="ok")
    url = "https://www.facebook.com/x/videos/1"
    files = asyncio.run(extractor.extract(url, tmp_path / "o"))
    assert [f.name for f in files] == ["yt_dlp.bin"]


def test_total_failure_leaves_nothing(tmp_path, fake):
    fake.update(gallery_dl="fail", yt_dlp="fail")
    with pytest.raises(TranscodeError, match="yt_dlp failed"):
        asyncio.run(extractor.extract("https://x", tmp_path / "o"))
    assert not (tmp_path / "o").exists()
