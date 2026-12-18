import asyncio
import io
import json
import os
import shutil
import threading
import time

import pytest
from arq.connections import ArqRedis
from arq.worker import create_worker
from fastapi.testclient import TestClient
from PIL import Image

from app import config, jobs
from app.engines import extractor
from app.main import app
from app.workers.tasks import WorkerSettings, cleanup

pytestmark = pytest.mark.usefixtures("clean_redis")


@pytest.fixture(autouse=True)
def empty_workdir():
    shutil.rmtree(config.WORKDIR, ignore_errors=True)
    config.WORKDIR.mkdir(parents=True)


@pytest.fixture
def client():
    with TestClient(app) as client:
        yield client


def run_worker():
    """Process everything queued, then stop."""

    async def go():  # the worker must be built inside the running loop
        worker = create_worker(WorkerSettings, burst=True, handle_signals=False)
        await worker.async_run()

    asyncio.run(go())


def png(size=(40, 20)):
    buffer = io.BytesIO()
    Image.new("RGB", size, "red").save(buffer, "PNG")
    return buffer.getvalue()


def test_convert_roundtrip(client):
    response = client.post(
        "/jobs/convert",
        files={"file": ("My Photo.png", png())},
        data={"target": "jpg"},
    )
    assert response.status_code == 202
    job = response.json()
    assert (job["status"], job["progress"], job["kind"]) == ("queued", 0, "convert")

    run_worker()
    job = client.get(f"/jobs/{job['id']}").json()
    assert (job["status"], job["progress"], job["error"]) == ("done", 100, None)
    assert job["files"] == ["My_Photo.jpg"]
    download = client.get(f"/jobs/{job['id']}/files/My_Photo.jpg")
    assert "attachment" in download.headers["content-disposition"]
    assert Image.open(io.BytesIO(download.content)).size == (40, 20)
    # The upload is not kept once it has been converted.
    assert not list(jobs.job_dir(job["id"]).glob("input*"))


def test_failed_conversion_reports_a_clean_error(client):
    response = client.post(
        "/jobs/convert",
        files={"file": ("bad.png", b"not an image")},
        data={"target": ".jpg"},
    )
    run_worker()
    job = client.get(f"/jobs/{response.json()['id']}").json()
    assert job["status"] == "failed"
    assert job["error"] and str(config.WORKDIR) not in job["error"]
    assert job["files"] == []


@pytest.mark.parametrize(
    "name, target",
    [
        ("a.png", "mp4"),
        ("a.exe", "png"),
        ("noext", "png"),
        ("a.png", "../x"),
        ("a.png", ""),
    ],
)
def test_unsupported_conversion_is_rejected(client, name, target):
    response = client.post(
        "/jobs/convert", files={"file": (name, png())}, data={"target": target}
    )
    assert response.status_code == 422
    assert not list(config.WORKDIR.glob("*"))  # nothing left behind


def test_oversized_upload_is_refused_and_removed(client, monkeypatch):
    monkeypatch.setattr(config, "MAX_UPLOAD", 1000)
    response = client.post(
        "/jobs/convert", files={"file": ("a.png", b"x" * 5000)}, data={"target": "jpg"}
    )
    assert response.status_code == 413
    assert not list(config.WORKDIR.glob("*"))


def test_extract_roundtrip(client, monkeypatch):
    async def fake(url, out_dir, on_progress=None, cookies=None):
        (out_dir / "sub").mkdir(parents=True)
        (out_dir / "sub" / "a.mp4").write_bytes(b"video")
        on_progress(50.0)
        return [out_dir / "sub" / "a.mp4"]

    async def allow(url):
        pass

    monkeypatch.setattr(extractor, "extract", fake)
    monkeypatch.setattr(extractor, "check_url", allow)
    job = client.post("/jobs/extract", json={"url": "https://example.com/v"}).json()
    run_worker()
    job = client.get(f"/jobs/{job['id']}").json()
    assert (job["status"], job["files"]) == ("done", ["sub/a.mp4"])
    assert client.get(f"/jobs/{job['id']}/files/sub/a.mp4").content == b"video"


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:6379/", "file:///etc/passwd", "http://[::1]/"]
)
def test_extract_rejects_unsafe_links(client, url):
    assert client.post("/jobs/extract", json={"url": url}).status_code == 422


def test_downloads_cannot_escape_the_job(client):
    job = client.post(
        "/jobs/convert", files={"file": ("a.png", png())}, data={"target": "jpg"}
    ).json()
    run_worker()
    secret = config.WORKDIR / "secret.txt"
    secret.write_text("secret")
    for path in (
        "../../secret.txt",
        "..%2F..%2Fsecret.txt",
        "a.jpg/../../x",
        "nope.jpg",
    ):
        assert client.get(f"/jobs/{job['id']}/files/{path}").status_code == 404
    for bad_id in ("..", "x" * 32, "A" * 32):
        assert client.get(f"/jobs/{bad_id}").status_code == 404
    assert client.get("/jobs/" + "0" * 32).status_code == 404


def test_cleanup_removes_only_expired_jobs(clean_redis):
    kept, expired, fresh = (config.WORKDIR / n for n in ("a" * 32, "b" * 32, "c" * 32))
    for folder in (kept, expired, fresh):
        folder.mkdir(parents=True)
    old = time.time() - 3600
    for folder in (kept, expired):
        os.utime(folder, (old, old))
    clean_redis.hset(jobs.key(kept.name), "status", "done")

    async def go():
        await cleanup({"redis": ArqRedis.from_url(config.REDIS_URL)})

    asyncio.run(go())
    assert kept.exists() and fresh.exists() and not expired.exists()
    shutil.rmtree(kept), shutil.rmtree(fresh)


def _stream(client, job_id):
    with client.stream("GET", f"/jobs/{job_id}/events") as response:
        assert response.headers["content-type"].startswith("text/event-stream")
        return [
            json.loads(line[6:])
            for line in response.iter_lines()
            if line.startswith("data: ")
        ]


def test_events_stream_follows_a_job_to_the_end(client):
    job_id = client.post(
        "/jobs/convert", files={"file": ("a.png", png())}, data={"target": "jpg"}
    ).json()["id"]
    threading.Timer(1, run_worker).start()  # finishes while the stream is open
    events = _stream(client, job_id)
    assert events[0]["status"] == "queued"
    assert (events[-1]["status"], events[-1]["progress"]) == ("done", 100)
    assert events[-1]["files"] == ["a.jpg"]


def test_events_for_a_finished_job_send_it_once_and_close(client):
    job_id = client.post(
        "/jobs/convert", files={"file": ("a.png", png())}, data={"target": "jpg"}
    ).json()["id"]
    run_worker()
    assert [e["status"] for e in _stream(client, job_id)] == ["done"]


def test_events_for_unknown_job(client):
    assert client.get("/jobs/nope/events").status_code == 404
    assert client.get(f"/jobs/{'0' * 32}/events").status_code == 404
