# Learning log

## Foundation checks (config, files, validate)
Built: Vitest and 40 tests for the code that guards the public site: the private-IP block list, URL rejection, job-id and path checks, filename cleanup, upload allowlists.
Concepts: SSRF (making our server fetch internal addresses), path traversal, allowlist vs blocklist.
Why this way: file types and output formats are allowlists (only known-good passes) because a blocklist always misses something.
Question: a user pastes http://evil.com that redirects to http://169.254.169.254. Why isn't checking the first URL enough?

## Worker skeleton and cleanup
Built: ran the real worker against Redis. It checks yt-dlp, ffmpeg, ffprobe and pandoc on start (weasyprint is missing, so PDF output waits). A queued job reached the worker and failed with a friendly message, not a stack trace. Added a test that the cleanup sweep deletes only expired uuid folders.
Concepts: queue vs worker (the web route only enqueues), TTL cleanup, failing loudly when Redis is down.
Why this way: the worker pings Redis with a 5s timeout and exits, because with maxRetriesPerRequest: null a dead Redis would hang silently forever.
Question: why do the API routes only enqueue and leave all the ffmpeg/yt-dlp work to the worker?

## Extract pipeline
Built: ran probe, extract (video, audio, thumbnail), status and download against a real public video. Outputs checked with ffprobe (h264+aac mp4, mp3, jpeg). Progress was read from yt-dlp output; cancel killed the download and removed its folder. Testing found a bug: "This video is unavailable" showed the generic error, fixed and pinned with tests.
Concepts: polling a job's status, AbortController to cancel a child process, mapping tool errors to friendly text.
Why this way: errors are matched against yt-dlp's wording with a regex list, so users never see raw tool output.
Question: the status route returns progress: null while fetching, not 0. Why is that more honest for the UI?

## Convert pipeline
Built: uploaded a video, audio, image and document and converted them to 27 format pairs with curl; opened every output with ffprobe, Sharp or its text. Progress on a 40s 720p video climbed 0 to 96 from ffmpeg output. Testing found a bug: a PNG renamed .mp4 was accepted as a video. Now rejected, since a still picture has no duration.
Concepts: streaming uploads to disk, sniffing file contents (ffprobe) instead of trusting the extension, flattening alpha onto white for jpg.
Why this way: the upload is saved as input.<ext>, never under the user's file name, so a name like ../../x cannot escape the job folder.
Question: why is checking a file's extension alone not enough to decide what it is?

## Worker runner tests
Built: tests for worker/run.ts, the one function that starts ffmpeg, yt-dlp and pandoc. It covers success, failure text, a missing program, timeout, cancel, and that arguments never go through a shell.
Concepts: spawn with an argument array vs exec with a string, killing a whole process tree, AbortController.
Why this way: spawn(cmd, args[]) means "; rm -rf" in a file name is just text. A shell would run it as a command.
Question: why must a cancel kill the whole process tree, not just the first process?

## Convert end-to-end tests
Built: 78 tests that upload real files to the running server. Video to all 13 outputs, audio to 7, images to 7, documents to 5, plus every accepted input type, EXIF rotation, transparent png to jpg, disguised and broken files, size limit, path traversal, and real progress. Run with npm run test:e2e (needs the web server, worker and Redis).
Found a bug: converting .webp or .gif failed on Windows (EBUSY). Sharp kept the input file open, so deleting it failed. sharp.cache(false) fixes it. Linux allows this, so it would not have shown up on Railway.
Concepts: end-to-end vs unit tests, file handles and locking, why tests check the output file and not just the status.
Why this way: every test opens the result (ffprobe, Sharp, pandoc), because "status: done" only proves the worker thought it worked.
Question: what is the difference between a unit test and an end-to-end test, and why do we keep them in separate npm commands?

## Health, limits and security
Built: tests for the health route (answers 503 in under 2s when Redis is down, never hangs), capabilities, security headers, and the rate limiter against real Redis. A fake network checks the redirect guard: a public link that redirects to 169.254.169.254, a private hostname, or loops is refused hop by hop. Live check: request 11 in a minute got 429 with Retry-After.
Concepts: SSRF through redirects, fixed-window rate limiting with a Redis counter that expires, why a health check must time out.
Why this way: the redirect test fakes the network. Public test sites like httpbin refuse to redirect to private addresses, and a fake is repeatable and offline.
Question: why does the rate limiter use the first address in x-forwarded-for, and what could go wrong if the server were not behind a trusted proxy?

## Video links offer video and audio only
Built: the probe now returns kinds (what a link can give). A video link offers video and audio, an audio-only link offers audio, and image is refused for video links. The extract route checks this before downloading anything.
Found a bug: a bare video file link (a plain .mp4) was reported as having no video and no audio, because yt-dlp lists no codecs for plain files. The probe now falls back to the file extension. Also, asking for video from an mp3 link downloaded the whole file and then failed with a vague error. Now it is refused up front.
Concepts: validating against the real content of a link before doing expensive work, failing early.
Why this way: the route runs the probe and rejects, so the rule holds for direct API calls too, not just the buttons the UI shows.
Question: if the probe fails (site slow or unsupported), the route still queues the job. Why not reject the request instead?

## Office files to PDF (LibreOffice)
Built: Word, PowerPoint, Excel and OpenDocument files (doc, docx, odt, rtf, txt, ppt, pptx, odp, xls, xlsx, ods) now convert to PDF with headless LibreOffice. Slides, sheets and old .doc can only become PDF. 26 tests use real sample files in tests/fixtures/office.
Found a trap: soffice --version prints nothing and hung for 89 seconds on Windows (it is a GUI program), so the check looks for the file instead.
Concepts: shelling out to a heavy tool safely (private profile folder per job, one at a time), checking file type by its first bytes (zip "PK" for modern Office, an OLE header for the old binary formats).
Why this way: pandoc cannot read slides or spreadsheets and drops layout. LibreOffice is the one free tool that renders Office files faithfully.
Question: LibreOffice can run on one file at a time here. What would you change if 1,000 people used this at once?

## HEIC photos, and a race in the status route
Built: iPhone HEIC/HEIF photos now convert to jpg, png, webp and the rest. ffmpeg decodes them (including phone photos stored as a grid of 48 tiles, stitched to 3992x2992), then Sharp saves the result. The file type is decided by its first bytes, so a HEIC saved as .jpg still works. The picture size is checked before decoding, so a huge fake HEIC cannot use up memory.
Found a bug through a flaky test: the status route loaded a job, then asked for its state a moment later. If the job failed in between, the user saw "something went wrong" instead of the real reason, and the page stops asking once it sees an error. It now re-reads the job. A unit test with a fake queue reproduces the race.
Concepts: race conditions between two reads, flaky tests as signals, trusting file contents over file names.
Why this way: ffmpeg was already installed and already reads HEIC, so no new dependency was needed. Sharp's prebuilt libvips has no HEVC decoder (patent-encumbered).
Question: why is a test that passes 9 times out of 10 more dangerous than one that always fails?

## PDF to images
Built: a PDF can now become jpg, png or webp. One page gives one image; several pages give a zip with a picture per page, numbered in order. Up to 50 pages. Password-protected and damaged PDFs get clear messages.
Concepts: WebAssembly (PDFium compiled so it runs inside Node with nothing to install, and sandboxed), zipping with fflate, raw pixel buffers (width x height x 4 channels).
Why this way: Windows has no PDF renderer installed, and the Docker box would need a different tool than my laptop. A WASM build behaves the same everywhere.
Caught by a test: I first added a red/blue channel swap I thought PDFium needed. Solid red, green and blue test pages showed red coming out blue, so I removed it. Test with known colours, not a picture that merely looks fine.
Question: why store the images in the zip uncompressed (level 0) instead of compressing them?

## Pictures from links
Built: a link can now give a picture: a direct image address, or a page with one (Wikipedia, Instagram, Pinterest and most sites publish a "preview image" in an og:image tag, used for link cards). A link that has video or audio never offers pictures. Output is jpg, png or webp.
Concepts: og:image (Open Graph), SSRF again (every fetch and every redirect is checked, and the connection itself refuses private addresses), stopping a download at a size limit, deciding by content type and not by file name.
Found along the way: yt-dlp calls every plain file link "a direct video", even a .png, .json or .pdf, so a JSON file was offered as "video and audio". The link's real content type now decides.
Honest limits: sites that block automated visitors (Reddit, Unsplash) give a plain "can't fetch" message. Instagram posts often need a login, so we get the small public preview or nothing.
Question: why must the checks happen again on the redirect and on the og:image address, and not only on the first link?

## UI slice 6a: shell, idle, probing, options
Built: the page. A logo that types through real extensions then locks on .cnvx, an idle screen, paste/drop anywhere, link probing, and an options screen that reads what this machine can do from /api/capabilities.
Concepts: a client component holding a small stage machine, window event listeners cleaned up in an effect, container query units (cqw) so the logo can move with transform only.
Why this way: the capability line and format chips come from the server, not a hard-coded list, so a missing tool hides its formats and a new backend format shows up with no UI change.
Question: why is the thumbnail a plain img with no-referrer and not next/image?

## UI slice 6b: start, progress, done, error, cancel (plus backend gaps)
Built: the start button, a real upload bar (XHR), polling the job with cleanup, cancel (DELETE), a done screen with download, errors with "try again". Backend: gif from clips, mkv/webm, plain file links, multi-picture posts as a zip (gallery-dl lists, we download), image to pdf, svg in, animated gif/webp kept, stream-copy, rtf.
Concepts: why upload progress needs XHR (fetch can't report it), an effect that owns one timer and one AbortController and cleans both, copying streams (-c copy) vs re-encoding.
Bug caught live: after a finished job, starting a new one polled the OLD job id and showed the old result. Fix: clear the job id before queueing.
Why this way: gallery-dl only lists addresses; we download them ourselves so the private-address guard still covers every fetch.
Question: why is it safe that the file-link allowlist is by content type and not by the file name in the link?

## UI slice 6c: settings and the full UI check
Built: a settings panel (default video quality, video format, audio format) saved in localStorage; a whole-UI audit run in real Chrome at 375, 768 and 1440.
Concepts: useSyncExternalStore (reading localStorage without a setState-in-effect and without a server/client mismatch), a fallback in memory when storage is blocked, automated tap-target and contrast checks.
Checked: no overflow and no control under 44px in any state, greys at 4.78:1 or better, focus ring, one polite live region per screen, reduced motion stops the logo cycle, drag overlay and drop, settings survive a reload, no console errors.
Question: why do saved settings only fill in defaults and never override what the user just picked?

## Docker, README, gif to video, livelier logo
Built: a Dockerfile (ffmpeg, pandoc, LibreOffice, yt-dlp, gallery-dl, weasyprint), railway.json, README; a gif can now become mp4 or webm; the logo types its extensions and keeps cycling while a job runs.
Found: this machine reports "reduce motion" to browsers, so the logo looked frozen. Reduced-motion users now get one slow swap instead of nothing. Also a Windows line-ending bug (CRLF in start-all.sh) that only showed up inside Linux; fixed with .gitattributes.
Question: why can VP9 not encode a gif's RGB frames directly, and what does -pix_fmt yuv420p change?

## Speed and size
Measured first: a link took 4.7s extra because the page and the extract route both asked the site (now cached 10 min); webm took 30s for a 30s clip (VP9 "good" mode; now realtime mode, 6s, about 9% bigger); "best" video meant 4K VP9, which is 5x the size and gets re-encoded for mp4 (now capped at 1080p h264, no re-encode). yt-dlp also fetches 4 pieces at once.
Question: why does capping the height make the download faster and not just smaller?

## Hardening pass (audit fixes)

- Built: gallery-dl only for post sites, memory cap on galleries, spoof-proof client ip, ffmpeg demuxer list, locked-down LibreOffice, sandboxed downloads, non-root container, HEIC in Docker (heif-convert).
- Concepts: trusting only the proxy's x-forwarded-for entry; allowlisting parsers, not just protocols; a test is only proof if it fails without the fix.
- Why: a demuxer allowlist over per-extension rules, one line that also covers files whose name lies.
- Question: why is the FIRST x-forwarded-for value the wrong one to rate-limit on?

## Screen layouts and pre-deploy check
- Built: fits 320px phones to 2560px monitors, sideways phones included; Docker image tested end to end.
- Concepts: rem scaling from the root font size, `max-height` and `pointer: coarse` media queries.
- Why: growing the root font size, not CSS `zoom`, because `zoom` also scales `dvh` heights and causes scrolling.
- Question: why does the link box use 16px text on touch screens but 14px on a laptop?

## Deploy to Azure (cnvx.app)
Built: GitHub Actions builds the image into Azure Container Registry; Container Apps runs it as one replica with Upstash Redis; cnvx.app has a managed certificate. Also: gif for links with unknown length, per-visitor job cap, CSP/HSTS, Redis password hidden from child tools.
Concepts: container registry vs running app, DNS A/CNAME/TXT records, why datacenter IPs get blocked by YouTube.
Why this way: Actions builds the image because student accounts block Azure's own cloud builds; the alternative was building locally and pushing.
Question: why must this app stay at one replica, and what would you change to run two?

## Hardening after audit (2026-12-28)
Built: cancelled uploads free their slot, disk and link-check limits, a filtering proxy for yt-dlp/gallery-dl, mp4 naming, size/length messages, tests in CI.
Concepts: a stream that is cancelled may never end by itself; a semaphore (only N at once); SSRF (a server tricked into calling its own private addresses).
Why a proxy, not more URL checks: the downloader follows links we never see, so the check has to sit on the connection.
Question: why does the proxy check numeric addresses separately from the DNS lookup?
