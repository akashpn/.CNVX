"""Job records in Redis, and the folder each job works in."""

import re
from pathlib import Path

from redis.asyncio import Redis

from app import config

JOB_ID = re.compile(r"^[0-9a-f]{32}$")  # also what keeps a URL out of other folders


def key(job_id: str) -> str:
    return f"cnvx:job:{job_id}"


def job_dir(job_id: str) -> Path:
    return config.WORKDIR / job_id


async def create(redis: Redis, job_id: str, **fields: str) -> None:
    await redis.hset(
        key(job_id), mapping={"status": "queued", "progress": "0", **fields}
    )
    # Dropped if the worker never picks it up; reset when it finishes.
    await redis.expire(key(job_id), config.JOB_TTL + config.JOB_TIMEOUT)


async def get(redis: Redis, job_id: str) -> dict[str, str] | None:
    raw = await redis.hgetall(key(job_id))
    return {k.decode(): v.decode() for k, v in raw.items()} or None


async def update(redis: Redis, job_id: str, **fields: str) -> None:
    await redis.hset(key(job_id), mapping=fields)


async def finish(redis: Redis, job_id: str, **fields: str) -> None:
    await update(redis, job_id, **fields)
    await redis.expire(key(job_id), config.JOB_TTL)
