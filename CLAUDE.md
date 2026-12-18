# CNVX

## WHY
Self-hosted, zero-bloat media extraction (URLs) and local file conversion engine. Decouples HTTP ingestion from CPU-heavy `ffmpeg`/`yt-dlp` execution using async queues and live SSE telemetry.

## WHAT (Stack & Structure)
- `backend/` — Python 3.12+, FastAPI, Pydantic v2, Taskiq/ARQ, `ffmpeg`/`ffprobe`/`yt-dlp`/`gallery-dl`/`Pillow`/`pypdfium2`/Pandoc/LibreOffice
- `backend/app/engines/` — Standalone async CLI wrappers & preset profiles
- `backend/app/workers/` — Redis-backed background job consumers
- `backend/app/api/` — HTTP routes & SSE progress streams
- `frontend/` — Vite, React, TypeScript, Tailwind CSS (Slice 4)
- `tmp/cnvx/{job_id}/` — Ephemeral media workspace (TTL-cleaned)

## HOW (Quiet Commands)
- Backend test: `pytest -q --tb=short`
- Single test: `pytest -q --tb=short <path>`
- Lint & format: `ruff check --quiet . && ruff format --quiet .`
- Redis (needed by the API, worker and API tests): `docker run -d --name cnvx-redis -p 127.0.0.1:6379:6379 redis:7`
- Backend dev (Slice 2+): `uv run uvicorn app.main:app --reload` and, in another terminal, `uv run arq app.workers.tasks.WorkerSettings` (inside `backend/`)
- Frontend dev (Slice 4): `npm run dev` (inside `frontend/`)

## Guardrails
- **Vertical slices only:** Complete and verify Slice 1 (`engines/`) → Slice 2 (FastAPI + Redis queue) → Slice 3 (SSE) → Slice 4 (UI) in order. Do not scaffold future slices early.
- **No shell injection:** Always use `asyncio.create_subprocess_exec` with argument lists. Never use `shell=True`.
- **Context hygiene:** Delegate broad codebase searches or verbose log analysis to a subagent and return only a concise summary.
- **Verify before done:** Run `pytest -q --tb=short` or a concrete CLI/curl check before marking any task complete.
- **Secrets & local files:** Never commit `.env` or `CLAUDE.local.md`.