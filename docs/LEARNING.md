# Learning log

## Foundation checks (config, files, validate)
Built: Vitest and 40 tests for the code that guards the public site: the private-IP block list, URL rejection, job-id and path checks, filename cleanup, upload allowlists.
Concepts: SSRF (making our server fetch internal addresses), path traversal, allowlist vs blocklist.
Why this way: file types and output formats are allowlists (only known-good passes) because a blocklist always misses something.
Question: a user pastes http://evil.com that redirects to http://169.254.169.254. Why isn't checking the first URL enough?
