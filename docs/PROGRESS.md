# CNVX progress log

CNVX (`.cnvx`, convert + extract) is a self-hosted web tool. Paste a link to pull video, audio or a picture out of it, or upload a file to convert it. Built with Next.js 16, TypeScript (strict), BullMQ + Redis, and a separate `tsx` worker that runs ffmpeg, yt-dlp, pandoc, Sharp, LibreOffice and PDFium.

The API routes only validate input and queue a job. All heavy work happens in the worker, with real progress read from the tools' own output.

## Where it stands (2026-12-18)

The whole backend works and is tested. The UI has not been started.

| Check | Result |
|---|---|
| Unit tests (`npm test`) | 117 passing |
| End-to-end tests (`npm run test:e2e`, real server, worker, Redis, real files) | 177 passing |
| `tsc --noEmit`, `eslint` | clean |

## What it can do

**Extract from a link**
- Video (mp4) and audio (mp3, m4a, opus, wav, flac) from sites yt-dlp supports, and from plain file links.
- Pictures (jpg, png, webp) from a direct image link or from a page's preview image (og:image).
- A link only offers what it has: a video link never offers pictures, an audio link offers audio only.
- Real progress, cancel, and plain-language errors (private, removed, too long, blocked).

**Convert an uploaded file**
- Video: mp4, mkv, webm, mov, avi, gif, plus audio-only outputs.
- Audio: mp3, aac, wav, flac, ogg, m4a, opus.
- Images: jpg, png, webp, avif, gif, tiff, bmp. iPhone HEIC photos are accepted. EXIF rotation is honoured and transparency is flattened onto white for jpg.
- Documents: docx, txt, html, epub, md through pandoc.
- Word, PowerPoint, Excel and OpenDocument files (doc, docx, odt, rtf, txt, ppt, pptx, odp, xls, xlsx, ods) to PDF through headless LibreOffice.
- PDF to jpg, png or webp. One page gives one image, several pages give a zip (up to 50 pages).

## Security and robustness

- Links that point at private addresses (localhost, 10.x, 169.254.169.254 and so on) are refused. Every redirect hop and every picture address is checked again, and the connection itself refuses blocked addresses, so a DNS trick cannot swap one in.
- Uploads are checked by their contents (file headers, ffprobe), not their names. A text file called `.mp4`, a PNG called `.mp4`, or an exe is refused.
- Size, duration, pixel and page limits. Path traversal is blocked. Job ids are UUIDs.
- `spawn` with argument arrays only. No shell is ever involved.
- Per-IP rate limit in Redis with `Retry-After`. Health check that times out instead of hanging when Redis is down. Temp files are deleted after the TTL.

## How it was built

Built one step at a time, in the order of `SPEC.md`: foundation, worker, extract, convert, health and limits, then the extras (video-link rules, Office to PDF, HEIC, PDF to image, pictures from links). Each step was run for real and tested before moving on, and every step is in `docs/LEARNING.md` with the concepts it covers.

Real bugs found by testing, each fixed and covered by a test:
- A `.webp` or `.gif` conversion failed on Windows because the image library kept the input file open (`EBUSY`).
- The status route could show "something went wrong" instead of the real error. It loaded a job and then read its state later, and the job could fail in between. A unit test reproduces the race.
- A plain `.mp4` link was reported as having no video. yt-dlp also treats a `.json` or `.pdf` link as "a direct video", so a file's real content type now decides.
- A missing YouTube video showed a vague error because the pattern did not match yt-dlp's wording.
- A PNG renamed `.mp4` was accepted as a video.
- A red/blue channel swap I added to the PDF renderer was caught by a test using solid red, green and blue pages.

## Known gaps

- No UI yet. That is the next step.
- PDF output from md, html or epub needs `weasyprint`, which is not installed.
- Not verified: portrait phone HEIC rotation, private videos, Instagram posts (they often need a login), sites other than YouTube, documents with macros or remote content, and the Docker image (not built yet).
- YouTube may block a hosted server's address. A `COOKIES_FILE` setting exists for that and has not been tested.

## Next

UI (React, Tailwind v4, IBM Plex Mono), driven by `GET /api/capabilities` and `POST /api/probe` so it only shows what a file or link can really become. After that: responsive and accessibility pass, Docker and Railway deploy, README.
