#!/usr/bin/env bash
# Production launcher: web and worker in one container (they share the disk).
# If either process exits, the container exits so Railway restarts it.
set -u

yt-dlp -U || true # keep the extractor current; offline or read-only installs just keep what they have

npx tsx worker/index.ts &
npx next start -p "${PORT:-3000}" &

wait -n
code=$?
echo "[start-all] a process exited (code $code), stopping" >&2
kill 0 2>/dev/null || true
exit "$code"
