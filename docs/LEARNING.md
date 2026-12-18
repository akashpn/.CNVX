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
