"""Background jobs. Run with: uv run arq app.workers.tasks.WorkerSettings"""

import asyncio
import json
import logging
import shutil
import time
from collections.abc import Awaitable, Callable
from typing import Any, ClassVar

from arq.connections import RedisSettings
from arq.cron import cron
from redis.asyncio import Redis

from app import config, jobs
from app.engines import extractor, router
from app.engines.proc import TranscodeError

log = logging.getLogger(__name__)
_CLEANUP_GRACE = 900  # an upload in progress has a folder but no record yet


class Progress:
    """Hands engine progress to Redis without blocking the engine."""

    def __init__(self, redis: Redis, job_id: str) -> None:
        self.redis, self.job_id, self.last = redis, job_id, -1
        self.pending: set[asyncio.Task] = set()

    def __call__(self, percent: float) -> None:
        if int(percent) == self.last:
            return
        self.last = int(percent)
        task = asyncio.create_task(
            jobs.update(self.redis, self.job_id, progress=str(self.last))
        )
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    async def flush(self) -> None:
        await asyncio.gather(*self.pending, return_exceptions=True)


async def _run(
    ctx: dict[str, Any],
    job_id: str,
    work: Callable[[dict[str, str], Progress], Awaitable[list[str]]],
) -> None:
    redis = ctx["redis"]
    record = await jobs.get(redis, job_id)
    if record is None:
        return  # expired while it waited in the queue
    progress = Progress(redis, job_id)
    await jobs.update(redis, job_id, status="running")
    try:
        files = await work(record, progress)
    except (TranscodeError, ValueError, FileNotFoundError) as error:
        message = str(error).replace(str(config.WORKDIR), "")[-500:]
        await progress.flush()
        await jobs.finish(redis, job_id, status="failed", error=message)
    except asyncio.CancelledError:  # timed out, or the worker is stopping
        await jobs.finish(redis, job_id, status="failed", error="cancelled")
        raise
    except Exception:
        log.exception("job %s crashed", job_id)
        await progress.flush()
        await jobs.finish(redis, job_id, status="failed", error="internal error")
    else:
        await progress.flush()
        await jobs.finish(
            redis, job_id, status="done", progress="100", files=json.dumps(files)
        )


async def convert_job(ctx: dict[str, Any], job_id: str) -> None:
    async def work(record: dict[str, str], progress: Progress) -> list[str]:
        folder = jobs.job_dir(job_id)
        out = folder / "out"
        out.mkdir()
        try:
            await router.convert(
                folder / record["input"], out / record["output"], progress
            )
        finally:
            (folder / record["input"]).unlink(missing_ok=True)
        return [record["output"]]

    await _run(ctx, job_id, work)


async def extract_job(ctx: dict[str, Any], job_id: str) -> None:
    async def work(record: dict[str, str], progress: Progress) -> list[str]:
        out = jobs.job_dir(job_id) / "out"
        files = await extractor.extract(record["url"], out, progress)
        return [f.relative_to(out).as_posix() for f in files]

    await _run(ctx, job_id, work)


async def cleanup(ctx: dict[str, Any]) -> None:
    """Delete the folders of jobs whose record has expired."""
    if not config.WORKDIR.is_dir():
        return
    for folder in config.WORKDIR.iterdir():
        old = time.time() - folder.stat().st_mtime > _CLEANUP_GRACE
        if old and not await ctx["redis"].exists(jobs.key(folder.name)):
            shutil.rmtree(folder, ignore_errors=True)


class WorkerSettings:
    functions: ClassVar = [convert_job, extract_job]
    cron_jobs: ClassVar = [
        cron(cleanup, minute=set(range(0, 60, 10)), run_at_startup=True)
    ]
    redis_settings = RedisSettings.from_dsn(config.REDIS_URL)
    max_jobs = config.MAX_JOBS
    job_timeout = config.JOB_TIMEOUT
    max_tries = 1  # a failed conversion would fail again
