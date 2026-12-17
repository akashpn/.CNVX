import asyncio
import json
import subprocess
import sys
from pathlib import Path

import pytest

from app.engines import transcoder
from app.engines.transcoder import (
    MediaInfo,
    TranscodeError,
    build_args,
    convert,
    parse_progress,
    probe,
)


def make_clip(path: Path, vcodec="libx264", acodec="aac", seconds=1, size="128x72"):
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y"]
        + ["-f", "lavfi", "-i", f"testsrc=duration={seconds}:size={size}:rate=25"]
        + ["-f", "lavfi", "-i", f"sine=duration={seconds}"]
        + ["-c:v", vcodec, "-pix_fmt", "yuv420p", "-c:a", acodec, str(path)],
        check=True,
    )
    return path


def option(args, name):
    return args[args.index(name) + 1]


@pytest.mark.parametrize(
    "target, video, audio, expected_video, expected_audio",
    [
        ("o.mp4", "h264", "aac", "copy", "copy"),
        ("o.mp4", "h264", "opus", "copy", "aac"),
        ("o.mp4", "vp8", "aac", "libx264", "copy"),
        ("o.webm", "h264", "aac", "libvpx-vp9", "libopus"),
        ("o.MKV", "mpeg4", "flac", "copy", "copy"),
    ],
)
def test_build_args_codecs(target, video, audio, expected_video, expected_audio):
    args = build_args(Path("in.mov"), Path(target), MediaInfo(1.0, video, audio))
    assert option(args, "-c:v") == expected_video
    assert option(args, "-c:a") == expected_audio
    assert option(args, "-i") == "file:in.mov"
    assert args[-1] == f"file:{target}"


def test_build_args_rejects_unknown_suffix():
    with pytest.raises(ValueError):
        build_args(Path("a.mp4"), Path("b.exe"), MediaInfo(1.0, "h264", "aac"))


def test_parse_probe_skips_cover_art():
    output = json.dumps(
        {
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "disposition": {"attached_pic": 1},
                },
                {"codec_type": "audio", "codec_name": "mp3"},
            ],
            "format": {"duration": "2.5"},
        }
    )
    assert transcoder._parse_probe(output) == MediaInfo(2.5, None, "mp3")


@pytest.mark.parametrize(
    "line, duration, expected",
    [
        ("out_time_us=5000000\n", 10.0, 50.0),
        ("out_time_us=12000000", 10.0, 100.0),
        ("out_time_us=-20000", 10.0, 0.0),
        ("out_time_us=N/A", 10.0, None),
        ("out_time_us=5000000", None, None),
        ("frame=42", 10.0, None),
    ],
)
def test_parse_progress(line, duration, expected):
    assert parse_progress(line, duration) == expected


def test_probe(tmp_path):
    info = asyncio.run(probe(make_clip(tmp_path / "in.mp4")))
    assert (info.video_codec, info.audio_codec) == ("h264", "aac")
    assert info.duration == pytest.approx(1.0, abs=0.1)


@pytest.mark.parametrize(
    "target, codecs",
    [("out.mkv", ("h264", "aac")), ("out.webm", ("vp9", "opus"))],
)
def test_convert(tmp_path, target, codecs):
    src = make_clip(tmp_path / "in.mp4")
    dst = tmp_path / target
    seen = []

    async def run():
        await convert(src, dst, seen.append)
        return await probe(dst)

    info = asyncio.run(run())
    assert (info.video_codec, info.audio_codec) == codecs
    assert seen == sorted(seen)
    assert seen[-1] == 100.0


def test_corrupt_input_leaves_no_output(tmp_path):
    src = tmp_path / "bad.mp4"
    src.write_bytes(b"not a video")
    with pytest.raises(TranscodeError):
        asyncio.run(convert(src, tmp_path / "out.mkv"))
    assert not (tmp_path / "out.mkv").exists()


def test_failed_run_removes_partial_output(tmp_path, monkeypatch):
    src = make_clip(tmp_path / "in.mp4")
    dst = tmp_path / "out.mkv"
    # Stand-in for ffmpeg: writes dst, floods stderr, then fails.
    script = (
        "import sys; open(sys.argv[1], 'w').close();"
        "sys.stderr.write('x' * 1_000_000); sys.exit(1)"
    )
    monkeypatch.setattr(
        transcoder,
        "build_args",
        lambda *_: [sys.executable, "-c", script, str(dst)],
    )
    with pytest.raises(TranscodeError):
        asyncio.run(asyncio.wait_for(convert(src, dst), timeout=30))
    assert not dst.exists()


def test_existing_output_is_untouched(tmp_path):
    src = make_clip(tmp_path / "in.mp4")
    dst = tmp_path / "out.mkv"
    dst.write_text("keep me")
    with pytest.raises(FileExistsError):
        asyncio.run(convert(src, dst))
    assert dst.read_text() == "keep me"


def test_cancel_removes_partial_output(tmp_path):
    src = make_clip(tmp_path / "in.mp4", seconds=30, size="1280x720")
    dst = tmp_path / "out.webm"  # VP9 encode: slow enough to cancel midway

    async def run():
        started = asyncio.Event()
        task = asyncio.create_task(convert(src, dst, lambda _: started.set()))
        waiter = asyncio.create_task(started.wait())
        await asyncio.wait(
            {task, waiter}, timeout=30, return_when=asyncio.FIRST_COMPLETED
        )
        waiter.cancel()
        if task.done():
            task.result()  # surface the real error
            pytest.fail("finished before it could be cancelled")
        assert started.is_set(), "no progress reported within 30s"
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert not dst.exists()
