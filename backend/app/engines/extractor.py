"""Fetch the videos, GIFs and images behind a link."""

import asyncio
import ipaddress
import shutil
import sys
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

from app.engines.proc import TranscodeError, run

_MAX_ITEMS = 20  # a profile or playlist link must not download everything
_MAX_SIZE = "2G"
_TIMEOUT = 900
_PROGRESS = "cnvx-progress="
# gallery-dl saves these sites' video and audio as two separate files.
_YTDLP_FIRST = ("facebook.com", "fb.watch")


async def check_url(url: str) -> None:
    """Only public http(s) hosts, so a link cannot reach the local network."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("only http and https links are supported")
    # shortcut: checks the first host only, redirects are not re-checked. Block
    # private ranges at the network level before exposing this to other people.
    try:
        found = await asyncio.get_running_loop().getaddrinfo(parts.hostname, None)
    except OSError as error:
        raise ValueError(f"cannot resolve {parts.hostname}") from error
    if not all(ipaddress.ip_address(entry[4][0]).is_global for entry in found):
        raise ValueError("links to private or local addresses are not allowed")


def _gallery_args(url: str, out_dir: Path, cookies: Path | None) -> list[str]:
    args = [sys.executable, "-m", "gallery_dl", "--config-ignore"]
    args += ["-D", str(out_dir), "--range", f"1-{_MAX_ITEMS}"]
    args += ["--filesize-max", _MAX_SIZE]
    if cookies:
        args += ["--cookies", str(cookies)]
    return [*args, "--", url]


def _ytdlp_args(url: str, out_dir: Path, cookies: Path | None) -> list[str]:
    args = [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist"]
    args += ["--playlist-items", f"1:{_MAX_ITEMS}", "--max-filesize", _MAX_SIZE]
    args += ["--match-filters", "!is_live", "--js-runtimes", "node"]
    args += ["-S", "vcodec:h264,res,acodec:aac", "--restrict-filenames"]
    args += ["-P", str(out_dir), "-o", "%(id).80s.%(ext)s"]
    args += ["--newline", "--progress", "--progress-template"]
    args += [f"download:{_PROGRESS}%(progress._percent_str)s"]
    if cookies:
        args += ["--cookies", str(cookies)]
    return [*args, "--", url]


def _files(out_dir: Path) -> list[Path]:
    return sorted(p for p in out_dir.rglob("*") if p.is_file() and p.suffix != ".part")


async def extract(
    url: str,
    out_dir: Path,
    on_progress: Callable[[float], None] | None = None,
    cookies: Path | None = None,
) -> list[Path]:
    """Download the media at url into out_dir, which must not exist yet.

    cookies is a Netscape cookies.txt, for sites that require a login.
    """
    await check_url(url)
    out_dir.mkdir(parents=True)
    best = 0.0

    def report(line: str) -> None:
        nonlocal best
        _, found, value = line.partition(_PROGRESS)
        try:
            percent = float(value.strip().rstrip("%"))
        except ValueError:
            return
        # Video and audio download separately, so never report going backwards.
        if found and on_progress and percent > best:
            best = percent
            on_progress(percent)

    try:
        errors = []
        # gallery-dl first: it gets every image and video in a social post.
        # yt-dlp covers YouTube and the long tail of video sites.
        downloaders = [(_gallery_args, None), (_ytdlp_args, report)]
        host = urlsplit(url).hostname
        if any(host == d or host.endswith(f".{d}") for d in _YTDLP_FIRST):
            downloaders.reverse()
        for build, on_line in downloaders:
            try:
                await run(build(url, out_dir, cookies), on_line, timeout=_TIMEOUT)
            except TranscodeError as error:
                errors.append(str(error))
            else:
                if files := _files(out_dir):
                    if on_progress:
                        on_progress(100.0)
                    return files
            shutil.rmtree(out_dir)  # drop partial files before the next try
            out_dir.mkdir()
        raise TranscodeError("\n".join(errors) or f"no media found at {url}")
    except BaseException:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise
