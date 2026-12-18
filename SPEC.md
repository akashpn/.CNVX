# CNVX build spec

Web tool that converts and extracts media. Name = convert + extract, written `.cnvx` (like a file extension).

- **Extract:** paste a link (YouTube, Instagram, TikTok, Twitter/X, Facebook, Reddit, SoundCloud, anything yt-dlp supports) and get the video, audio or image.
- **Convert:** drop or pick a local file and convert it to another format (video, audio, image, document).

Audience is regular people, not developers. It must be fast, obvious, and work first try. Public site, deployed on Railway.

## Definition of done
The build is finished only when ALL of these pass, verified by actually running them, not by reading code:
1. Paste a public video URL, the site auto-detects it, extract as video (mp4), audio (mp3) and image (thumbnail). Each downloads and plays.
2. Upload a video, audio, image and document. Convert each to 2 different formats. Each downloads and opens.
3. Progress bar shows REAL progress (yt-dlp and ffmpeg output), never faked.
4. Bad input fails with a clear human error (private video, bad URL, unsupported file, too large, rate limited). Never a stack trace, never a stuck spinner.
5. Works at 375px, 768px and 1440px. No horizontal scroll.
6. `docker build` succeeds and the container runs web + worker + yt-dlp + ffmpeg + pandoc with only a Redis URL provided.
7. `npm run build` and `npm run lint` and `npx tsc --noEmit` all pass with zero errors.
8. Temp files are deleted after the TTL. Nothing is stored permanently.

## Stack
- Next.js 16 (App Router), React, TypeScript (strict), Tailwind v4
- BullMQ + Redis (ioredis)
- Separate worker process (`worker/index.ts`, run with `tsx`)
- CLI tools on PATH: yt-dlp, ffmpeg, ffprobe, pandoc
- Sharp for images
- No database. Redis for job state and rate limits, OS temp dir for files.
- No auth, no accounts, no analytics beyond a plain page-view counter if ever needed.

## Commands
- `npm run dev`: Next.js server
- `npm run worker`: worker (`tsx worker/index.ts`). Must run next to dev.
- `npm run dev:all`: both at once (use `concurrently`)
- `npm run build` / `npm run start`: production web
- `npm run start:all`: production web + worker in one container (see Deployment)
- `npm run lint`, `npx tsc --noEmit`
- Redis locally: `docker start redis` (or `docker run -d --name redis -p 6379:6379 redis:7`). Open Docker Desktop first on Windows.

## Environment variables
All read in `lib/config.ts` only, with defaults. Nothing else touches `process.env`.

| var | default | meaning |
|---|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection |
| `MAX_UPLOAD_MB` | `100` | upload limit for convert |
| `MAX_EXTRACT_MB` | `500` | yt-dlp `--max-filesize` |
| `MAX_DURATION_MIN` | `60` | reject longer videos |
| `FILE_TTL_MIN` | `60` | temp file lifetime |
| `WORKER_CONCURRENCY` | `2` | parallel jobs |
| `RATE_LIMIT_PER_MIN` | `10` | job creations per IP per minute |
| `COOKIES_FILE` | unset | optional yt-dlp cookies.txt path for sites that need login |
| `PORT` | `3000` | web port |

## Project structure
```
app/
  layout.tsx            IBM Plex Mono, metadata, viewport
  page.tsx              the whole UI (split into components/)
  globals.css
  api/
    probe/route.ts      POST {url} -> metadata + what can be extracted
    extract/route.ts    POST {url, kind, quality?, format?} -> {jobId}
    convert/route.ts    POST multipart {file, format, quality?} -> {jobId}
    status/[jobId]/route.ts   GET -> {status, progress, stage, downloadUrl?, error?}
    download/[jobId]/route.ts GET -> streams the output file
    capabilities/route.ts     GET -> formats actually available on this machine
components/             UI pieces (Input, Options, Progress, Done, Error, Settings)
lib/
  config.ts             env + constants
  redis.ts              single Redis connection options + shared client
  queue.ts              BullMQ Queue instance (one place)
  files.ts              job dirs, safe paths, cleanup, sanitize filenames
  validate.ts           URL validation, SSRF guard, ext/mime allowlists
  ratelimit.ts          Redis fixed-window limiter
  formats.ts            format tables, mime types, ffmpeg/sharp/pandoc arg builders
  errors.ts             map raw tool errors to friendly messages
  types.ts              shared types (JobData, JobResult, StatusResponse)
worker/
  index.ts              Worker + cleanup interval + startup checks
  extract.ts            yt-dlp runner
  convert.ts            ffmpeg / sharp / pandoc runners
  run.ts                spawn helper with timeout + line streaming
scripts/start-all.sh    prod launcher
Dockerfile
railway.json
```

## Architecture rules
- API routes never do heavy work. They validate, enqueue, return `{jobId}` immediately.
- Worker does all processing. It reports real progress via `job.updateProgress({ pct, stage })`.
- Job ids are `crypto.randomUUID()`. Validate with a UUID regex in `status` and `download` before touching the filesystem (path traversal guard).
- Every external process is started with `spawn(cmd, argsArray)`, never `exec`, never `shell: true`. User input is never concatenated into a command string.
- Output is written to `path.join(os.tmpdir(), "cnvx", jobId)`. Never hardcode `/tmp` (dev is on Windows).
- The worker returns `{ path, name, mime, size }`. `download` streams that exact file (`fs.createReadStream` via a web `ReadableStream`), sets `Content-Type`, `Content-Length`, and `Content-Disposition: attachment; filename*=UTF-8''<encoded>`. Do not guess "first file in the dir".
- Next.js 16: `params` is a Promise, `await` it.
- Route files that touch Redis/fs export `export const runtime = "nodejs"` and `export const dynamic = "force-dynamic"`.
- No fake progress. The UI shows exactly what status returns. If progress is unknown, show an indeterminate 1px line and the stage text.
- BullMQ defaults: `removeOnComplete: { age: 3600 }`, `removeOnFail: { age: 3600 }`, `attempts: 1` (media jobs are not safely retryable), job timeout enforced in `run.ts` (10 min).

## Redis / BullMQ (hit before, do not repeat)
- Every connection needs `maxRetriesPerRequest: null`.
- Parse `REDIS_URL` once in `lib/redis.ts`, export plain connection options used by Queue, Worker and the limiter. One source of truth.
- The status route must read the job from the shared `lib/queue.ts` Queue built from that same config. If a job shows stuck at "processing" while the worker logs it completed, the connection config differs between web and worker. Fix the config, do not work around it.
- Status mapping: `completed` -> `done`, `failed` -> `error` (with friendly message from `lib/errors.ts`), `active/waiting/delayed` -> `processing` (waiting means `stage: "queued"`).

## Extract flow (yt-dlp)
- A link offers only what it has. yt-dlp decides video and audio; a link that has video never offers images. If yt-dlp finds no media, the link may be a picture or a page with one: `lib/imagelink.ts` fetches it with the private-address protections of `lib/safefetch.ts` (every hop re-checked, size capped) and reads the page's og:image / twitter:image. Output jpg, png or webp via sharp. Plain file links are only treated as media if their content type says so (a .json or .pdf is refused).
1. `POST /api/probe {url}`: validate URL, rate limit, run `yt-dlp -J --no-playlist --skip-download <url>` with a 20s timeout. Return `{ title, thumbnail, duration, uploader, hasVideo, hasAudio, source }`. This powers auto-detect, so the user never picks "video/audio/image" blindly: show title + thumbnail, then offer **video**, **audio**, **image** (thumbnail) buttons.
2. `POST /api/extract {url, kind: "video"|"audio"|"image", quality, format}` enqueues.
3. Worker commands (always `--no-playlist --newline --no-warnings`, output template `%(title).150B [%(id)s].%(ext)s`, `--restrict-filenames`, `--max-filesize`, `--match-filter "duration<=N"`):
   - video: `-f "bv*[height<=Q]+ba/b[height<=Q]/b" --merge-output-format mp4` (fallback to remux via ffmpeg if codec not mp4-safe)
   - audio: `-x --audio-format <mp3|m4a|opus|wav|flac> --audio-quality 0`
   - image: download thumbnail (`--skip-download --write-thumbnail --convert-thumbnails jpg`) and for sites with real images (Instagram photo posts, Reddit images, Twitter images) let yt-dlp fetch them directly, fall back to gallery handling if yt-dlp returns image entries
4. Parse stdout lines like `[download]  42.3% of ...` for `pct`. Stage labels: `queued`, `fetching`, `downloading`, `processing`, `finishing`.
5. If `COOKIES_FILE` is set and exists, add `--cookies`.
6. Map known failures to friendly text: private/login required, age restricted, geo blocked, removed, unsupported URL, rate limited by site, too long, too large.

## Convert flow
- Detect category from file extension AND magic via `ffprobe`/Sharp metadata, not just browser MIME. Reject if it does not match an allowed category.
- `POST /api/convert` multipart. Stream the upload to disk in the job dir (do not buffer the whole file in memory), enforce `MAX_UPLOAD_MB` while streaming. Original filename is sanitized (`lib/files.ts`), never used as a path directly.
- Video to: mp4, mkv, webm, mov, avi, gif. Also audio-only extraction: mp3, aac, wav, flac, ogg, m4a, opus.
  - ffmpeg with `-progress pipe:1 -nostats`, compute pct from `out_time_us` / probed duration.
  - Sensible defaults: mp4 = libx264 crf 23 + aac, `-movflags +faststart`, `-pix_fmt yuv420p`. webm = libvpx-vp9 + opus. gif = palettegen/paletteuse, 12fps, 480px wide max.
- Audio to: mp3, aac, wav, flac, ogg, m4a, opus. mp3 `-q:a 2`.
- Image to: jpg, png, webp, avif, gif, tiff, bmp via Sharp. Honor EXIF rotation (`.rotate()`). Flatten transparency to white when going to jpg. Quality param maps to Sharp `quality`.
- PDF to images (jpg, png, webp): rendered in-process with PDFium compiled to WebAssembly (`@hyzyla/pdfium`, nothing to install). One page gives one image, several pages give one zip (`fflate`). Up to 50 pages, long side about 2000px. Password-protected PDFs are refused with a clear message.
- Office to PDF (doc, docx, odt, rtf, txt, ppt, pptx, odp, xls, xlsx, ods) via headless LibreOffice (`soffice --convert-to pdf`), one at a time, private profile per job. Slides, sheets and old .doc can only become PDF. The Docker image must install LibreOffice (writer, impress, calc). Locally the Windows path is found automatically; set SOFFICE_PATH to override.
- Document to: pdf, docx, txt, html, epub, md via Pandoc. Inputs: docx, md, html, txt, epub, odt, rtf. PDF output needs an engine: use `--pdf-engine=weasyprint` in Docker. On machines without an engine, `capabilities` must hide pdf output instead of failing.
- Output name: `<original-basename>.<newext>`.
- `GET /api/capabilities` checks at startup (cached) which binaries and engines exist (`yt-dlp --version`, `ffmpeg -version`, `pandoc --version`, weasyprint) and which formats are therefore offered. The UI renders only formats returned there.

## Security (public site, treat all input as hostile)
- URL validation: only `http:` / `https:`, max length 2048, no credentials in URL. Resolve the hostname and reject loopback, private, link-local, and metadata ranges (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, ::1, fc00::/7, fe80::/10). Re-check after redirects is handled by yt-dlp so also pass `--no-playlist` and a `--socket-timeout 15`.
- Rate limit job creation and probe per IP in Redis (fixed window, `RATE_LIMIT_PER_MIN`). Return 429 with `Retry-After`. Get IP from `x-forwarded-for` first hop (Railway sits behind a proxy).
- Upload allowlist by extension, size cap, and content sniff. No executables, no archives.
- Download route only serves files from a job dir that exists, by validated UUID, and only the file recorded in the job result.
- Concurrency cap protects the box: `WORKER_CONCURRENCY`, plus a queue length cap (reject new jobs with a friendly "busy, try again in a minute" when waiting > 50).
- Hard wall-clock timeout per job (10 min), kill the process tree on timeout.
- No logging of full URLs beyond the hostname in prod logs. Never log file contents.
- Security headers via `next.config`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.

## Cleanup
- Worker process runs `cleanupOldFiles()` every 5 min: delete job dirs under `os.tmpdir()/cnvx` older than `FILE_TTL_MIN`. Also runs once at startup.
- After a successful download the file stays until TTL (users re-click). Never keep anything longer.
- UI states the rule plainly in one line: files are deleted after an hour.

## Frontend behavior
Stages: `idle`, `probing`, `options`, `processing`, `done`, `error`.
- Single input. Paste a URL anywhere on the page to start (global paste listener). Drag a file anywhere on the page to start (full-page drop zone with overlay). A small "choose file" link also works.
- URL path: on valid URL, auto-probe, show title + thumbnail + duration, then the three actions (video / audio / image) with a compact quality + format picker pre-filled from settings.
- File path: show filename, size, detected type, then format chips from `capabilities`.
- Processing: 1px progress line, stage text (`queued`, `downloading`, `converting`...), cancel button (`DELETE /api/status/[jobId]` removes the job and kills the process).
- Done: single download button, file name + size, "new" to reset. Auto-trigger nothing, the user clicks.
- Error: message + "try again". Keep the user's input so retry is one click.
- Polling: every 700ms while active, back off to 2s after 60s, stop on done/error/unmount. Clean up intervals.
- Keyboard: Enter submits, Esc goes back/resets.
- Settings (small gear, panel, saved to `localStorage` in try/catch): default video quality (best, 1080, 720, 480), default video format, default audio format. Applies as defaults only.
- Accessibility: real buttons and labels, visible focus ring, `aria-live="polite"` on status text, respects `prefers-reduced-motion`.
- Page title and meta description set. OG image optional.

## Design direction
Restraint is the whole look. It must feel designed by one person with taste, not assembled from a template. Reference: Linear, Vercel, cobalt.tools, a good terminal.
- Palette: bg `#0a0a0a`, text and accent `#F5F5F0`. Three greys for hierarchy, all readable (>= 4.5:1 on bg). Red only for errors. No second accent.
- Type: IBM Plex Mono only. Two main sizes plus one small label size. Lowercase UI copy.
- Layout: one centered column (max ~520px), lots of space, one primary action per screen, 4px grid.
- Lines over boxes: 1px hairlines, no cards, no panels. Only the primary button is filled.
- Square corners everywhere. No border radius.
- Motion: 150-200ms ease-out, opacity/transform only, fade between stages. No spinners, no bounce.
- Wordmark: plain `.cnvx` text in IBM Plex Mono, medium weight, top left. No logo graphic for now.
- Tagline under the input, clearly readable: `convert anything. extract everything.`
- Do NOT list supported sites anywhere in the UI. It feels cheap.
- No gradients, no glass, no glow, no emoji, no centered hero with feature cards, no "AI" language.
- Microcopy is short and calm: no exclamation marks. Errors say what happened and what to do next.
- Responsive from 375px up. Tap targets >= 44px. Test at 375, 768, 1440.

## Deployment (Railway)
Web and worker must share a filesystem (worker writes files, web serves downloads, and uploads go web -> worker). Railway services do not share disks, so run BOTH in ONE container.
- `Dockerfile` (node:22-bookworm-slim): install `ffmpeg`, `pandoc`, `python3`, `python3-pip`, `weasyprint` deps, and `yt-dlp` (pip install, with `--break-system-packages`) or the standalone binary. `npm ci`, `npm run build`, expose `$PORT`, `CMD ["bash", "scripts/start-all.sh"]`.
- `scripts/start-all.sh`: `yt-dlp -U || true`, then start the worker in the background and `next start -p $PORT` in the foreground. If either process exits, exit the container so Railway restarts it (use `wait -n`).
- `railway.json`: builder DOCKERFILE, healthcheck path `/api/health`, restart on failure.
- Add `app/api/health/route.ts` returning `{ ok: true }` plus Redis ping.
- Railway setup: add the Redis plugin, set `REDIS_URL` from it, deploy the repo. That is all.
- Known limits to state in the README: YouTube and some sites may block datacenter IPs. `COOKIES_FILE` is the escape hatch. Keep yt-dlp updated (rebuild or the `-U` on boot).
- `.dockerignore`: node_modules, .next, .git.

## Windows dev gotchas
- Use `path` and `os.tmpdir()`, never hardcoded separators or `/tmp`.
- `spawn` with the bare binary name works if it is on PATH. Do not use `shell: true`.
- Project root is the folder containing `package.json` (the nested `cnvx` folder). Run commands there.
- Next.js app code: no `.js` extensions in imports. Worker (run by tsx) can use extensionless imports too.
- Tailwind v4: `@import "tailwindcss";` in `globals.css`. No `@tailwind` directives, no `tailwind.config.js` needed.
- Redis must be running or everything hangs silently. Check it first.

## Build order (do each, verify, then move on)
1. Config, redis, queue, files, validate, errors, types.
2. Worker skeleton with `run.ts` and cleanup. Log startup binary checks.
3. Extract pipeline end to end (probe, extract, status, download) tested from `curl` first.
4. Convert pipeline end to end for all four categories, tested from `curl`.
5. Capabilities + health + rate limiting + security checks.
6. Frontend: input, auto-detect, options, real progress, done, error, settings.
7. Responsive + a11y pass at 375 / 768 / 1440.
8. Dockerfile, start script, railway.json. Run `docker build` and `docker run` locally against a Redis container, repeat the definition-of-done tests inside the container.
9. README with setup, env table, deploy steps, known limits.

## Working rules for Claude Code
- Verify by running. After each step actually hit the endpoint or open the page. Do not say "fixed" without running it.
- Give complete files when rewriting a file. Keep changes small and scoped. Do not refactor unrelated code.
- Strict TypeScript, no `any` unless justified in a comment. No unused code or dead files.
- Do not add dependencies without a reason. Prefer the platform and the CLI tools already listed.
- When something fails, find the root cause. Do not paper over it with retries, sleeps or try/catch that swallows errors.
- Commit in small steps with clear messages once each build-order step passes.
- Ask before changing the design rules, the stack, or the single-container deployment decision.
