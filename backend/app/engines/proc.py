"""Run a CLI converter without a shell, and never leave a partial output behind."""

import asyncio
import os
import signal
import subprocess
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path


class TranscodeError(Exception):
    """A converter failed. The message carries the end of stderr."""


@contextmanager
def new_output(dst: Path) -> Iterator[None]:
    """Refuse to overwrite dst; delete it on any failure, cancellation included."""
    # Checked first so that cleanup can never delete someone else's file.
    if dst.exists():
        raise FileExistsError(dst)
    try:
        yield
    except BaseException:
        dst.unlink(missing_ok=True)
        raise


def _kill_tree(pid: int) -> None:
    # soffice starts a child process, so killing only the parent is not enough.
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(pid)], check=False, capture_output=True
        )
    else:
        os.killpg(pid, signal.SIGKILL)


async def run(
    args: list[str],
    on_line: Callable[[str], None] | None = None,
    timeout: float | None = None,
) -> str:
    """Return stdout, or "" when on_line consumes it line by line."""
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    # Drained concurrently: a full stderr pipe would stall the child.
    stderr = asyncio.create_task(proc.stderr.read())
    try:
        async with asyncio.timeout(timeout):
            output = b""
            if on_line:
                async for raw in proc.stdout:
                    on_line(raw.decode(errors="replace"))
            else:
                output = await proc.stdout.read()
            errors = await stderr
            await proc.wait()
    except TimeoutError:
        raise TranscodeError(f"{Path(args[0]).name} timed out") from None
    finally:
        if proc.returncode is None:
            _kill_tree(proc.pid)
            # Windows cannot delete a file the process still has open.
            await proc.wait()
        stderr.cancel()
    if proc.returncode != 0:
        tail = errors.decode(errors="replace")[-2000:]
        raise TranscodeError(f"{Path(args[0]).name} failed: {tail}")
    return output.decode(errors="replace")
