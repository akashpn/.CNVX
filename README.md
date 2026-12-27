# .cnvx

Convert + extract. Paste a link to save its video, audio, gif or pictures, or drop a file to convert it. No accounts, files are deleted after an hour.

Live at [cnvx.app](https://cnvx.app).

Next.js 16 (App Router, TypeScript strict, Tailwind v4), BullMQ + Redis, and a separate `tsx` worker that runs the tools: yt-dlp, gallery-dl, ffmpeg, Sharp, pdf-lib, PDFium, pandoc, LibreOffice, WeasyPrint. API routes only validate and queue. All processing happens in the worker, and progress is read from the tools' own output (no fake percentages).

## Run it locally

Needs Node 22+, Redis, and on your PATH: `yt-dlp`, `ffmpeg`, `ffprobe`. Optional (a missing tool just hides the formats it makes): `gallery-dl`, `pandoc`, `weasyprint`, LibreOffice.

```
docker start redis            # or any Redis on 127.0.0.1:6379
cd cnvx
npm ci
npm run dev:all               # web on :3000 and the worker
```

`GET /api/capabilities` reports what this machine can really do, and the UI shows only that.

Checks: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run test:e2e` (needs the server and worker running).

## Settings (environment)

`REDIS_URL`, `MAX_UPLOAD_MB` (100), `MAX_EXTRACT_MB` (200), `MAX_DISK_MB` (1200, all kept files together), `MAX_DURATION_MIN` (60), `FILE_TTL_MIN` (60), `WORKER_CONCURRENCY` (2), `RATE_LIMIT_PER_MIN` (10), `JOBS_PER_10_MIN` (6, jobs one visitor may start per 10 minutes; raise it when running the e2e suite), `COOKIES_FILE` (optional cookies.txt for sites that need a login), `GALLERY_DL_PATH` (if gallery-dl is not on PATH), `SOFFICE_PATH`, `PORT`.

## Deploy (Azure)

Web and worker share a disk, so they run in one container, as exactly one replica.

- `.github/workflows/build.yml` builds the image and pushes it to Azure Container Registry on every push to `main` that touches `cnvx/` (needs the `ACR_USERNAME` and `ACR_PASSWORD` repo secrets).
- The workflow only builds. To put a new image live, update the Azure Container App to the image tagged with that commit.
- Redis is Upstash; set `REDIS_URL` on the container app. `/api/health` is the health check.

The `Dockerfile` installs every tool, so it also runs on any other Docker host with a Redis (`railway.json` is there for Railway).

## Honest limits

- YouTube, Reddit and some other sites block datacenter IPs or ask for a login, so those links can fail on the live site while working from a home connection. `COOKIES_FILE` may help (untested).
- yt-dlp and gallery-dl are whatever was current when the image was built; rebuild the image to update them.
- Instagram and X posts often need a login to show more than a preview.
- yt-dlp and gallery-dl do their own fetching, so only the first address of a link is checked for those two. A redirect to a private address would get through them. Closing this needs a network rule on the host.
- The rate limit trusts the last `x-forwarded-for` entry, which assumes exactly one proxy in front.
- Links are fetched through a guard that refuses private addresses; uploads are checked by content, not just the file name.
- Only plain files on an allowlist (pdf, office documents, txt, csv, epub) can be saved from a file link. Executables and archives are refused.

## Docs

`SPEC.md` is the build spec, `docs/PROGRESS.md` the log, `docs/LEARNING.md` notes per slice.
