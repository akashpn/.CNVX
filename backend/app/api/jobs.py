"""Submit conversion and extraction jobs, check on them, download results."""

import asyncio
import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Annotated, Literal

from arq import ArqRedis
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app import config, jobs
from app.engines import extractor
from app.engines import router as engines

api = APIRouter(prefix="/jobs")


def pool(request: Request) -> ArqRedis:
    return request.app.state.pool


Pool = Annotated[ArqRedis, Depends(pool)]


class Job(BaseModel):
    id: str
    kind: Literal["convert", "extract"]
    status: Literal["queued", "running", "done", "failed"]
    progress: int
    error: str | None = None
    files: list[str] = []


class ExtractIn(BaseModel):
    url: str = Field(max_length=2048)


def _view(job_id: str, record: dict[str, str]) -> Job:
    return Job(
        id=job_id,
        kind=record["kind"],
        status=record["status"],
        progress=int(record["progress"]),
        error=record.get("error"),
        files=json.loads(record.get("files", "[]")),
    )


async def _enqueue(redis: ArqRedis, job_id: str, function: str, **fields: str) -> Job:
    try:
        await jobs.create(redis, job_id, **fields)
        await redis.enqueue_job(function, job_id, _job_id=job_id)
    except Exception:  # noqa: BLE001 - whatever failed, undo and report 503
        shutil.rmtree(jobs.job_dir(job_id), ignore_errors=True)
        await redis.delete(jobs.key(job_id))
        raise HTTPException(503, "job queue unavailable") from None
    return _view(job_id, await jobs.get(redis, job_id))


def _safe_stem(name: str) -> str:
    return re.sub(r"[^\w.-]", "_", Path(name).stem)[:80].strip("._") or "file"


@api.post("/convert", status_code=202)
async def convert(
    redis: Pool,
    file: Annotated[UploadFile, File()],
    target: Annotated[str, Form()],
) -> Job:
    """Upload a file and the format to turn it into, such as "mp4"."""
    source = Path(file.filename or "").suffix.lower()
    target = "." + target.lower().lstrip(".")
    try:
        engines.engine_for(Path(f"a{source}"), Path(f"a{target}"))
    except ValueError as error:
        raise HTTPException(422, str(error)) from None

    job_id = uuid.uuid4().hex
    folder = jobs.job_dir(job_id)
    folder.mkdir(parents=True)
    # The client's file name is never used as a path, only to name the download.
    received = 0
    try:
        with (folder / f"input{source}").open("wb") as out:
            while chunk := await file.read(1 << 20):
                received += len(chunk)
                if received > config.MAX_UPLOAD:
                    raise HTTPException(413, "file too large")
                out.write(chunk)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return await _enqueue(
        redis,
        job_id,
        "convert_job",
        kind="convert",
        input=f"input{source}",
        output=f"{_safe_stem(file.filename or '')}{target}",
    )


@api.post("/extract", status_code=202)
async def extract(redis: Pool, body: ExtractIn) -> Job:
    """Fetch the videos, GIFs and images behind a link."""
    try:
        await extractor.check_url(body.url)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    job_id = uuid.uuid4().hex
    return await _enqueue(redis, job_id, "extract_job", kind="extract", url=body.url)


async def _record(redis: ArqRedis, job_id: str) -> dict[str, str]:
    record = await jobs.get(redis, job_id) if jobs.JOB_ID.match(job_id) else None
    if record is None:
        raise HTTPException(404, "no such job")
    return record


@api.get("/{job_id}")
async def status(redis: Pool, job_id: str) -> Job:
    return _view(job_id, await _record(redis, job_id))


async def _events(redis: ArqRedis, job_id: str):
    last = None
    while record := await jobs.get(redis, job_id):
        job = _view(job_id, record)
        if job != last:
            last = job
            yield f"data: {job.model_dump_json()}\n\n"
        if job.status in ("done", "failed"):
            return
        await asyncio.sleep(
            0.5
        )  # shortcut: polls Redis, switch to pub/sub if many viewers


@api.get("/{job_id}/events")
async def events(redis: Pool, job_id: str) -> StreamingResponse:
    """Live progress as server-sent events; ends when the job is done or failed."""
    await _record(redis, job_id)
    return StreamingResponse(
        _events(redis, job_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@api.get("/{job_id}/files/{name:path}")
async def download(redis: Pool, job_id: str, name: str) -> FileResponse:
    record = await _record(redis, job_id)
    # Only names the worker recorded, which also rules out "../" tricks.
    if name not in json.loads(record.get("files", "[]")):
        raise HTTPException(404, "no such file")
    return FileResponse(
        jobs.job_dir(job_id) / "out" / name,
        filename=Path(name).name,  # sent as an attachment, never shown inline
        headers={"X-Content-Type-Options": "nosniff"},
    )
