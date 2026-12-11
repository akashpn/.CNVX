# CNVX

Web tool: paste a link (yt-dlp) to extract media, or upload a file to convert it (FFmpeg / Sharp / Pandoc). Name = convert + extract, written `.cnvx`. For regular people. Deploys to Railway.

Full build spec (API contracts, flows, security, Docker, build order, acceptance tests) is in `SPEC.md`. Read it before building or changing a feature. Follow its build order.

## Stack
Next.js 16 App Router, TypeScript strict, Tailwind v4, BullMQ + Redis, separate worker (`tsx`), CLIs on PATH: yt-dlp, ffmpeg, pandoc.

## Commands
- `npm run dev` and `npm run worker` (or `npm run dev:all`)
- `docker start redis` first, Redis down = silent hang
- `npm run lint`, `npx tsc --noEmit`, `npm run build`

## Rules
- API routes only validate and enqueue. All processing is in the worker.
- Real progress only (parse yt-dlp / ffmpeg output). No fake percentages.
- `spawn(cmd, args[])` only. Never `exec`, never `shell: true`, never concatenate user input into a command.
- Temp files in `path.join(os.tmpdir(), "cnvx", jobId)`. Never hardcode `/tmp` (dev is Windows). Delete after 60 min.
- Job ids are UUIDs, validate before any filesystem access. Download serves only the file recorded in the job result.
- Web and worker run in ONE container on Railway (they share the disk).

## Gotchas (already hit)
- Every ioredis/BullMQ connection needs `maxRetriesPerRequest: null`.
- One shared connection config from `REDIS_URL`. If status sticks at "processing" while the worker logs completed, the configs differ.
- Next.js 16: `params` is a Promise. No `.js` import extensions. Tailwind v4 uses `@import "tailwindcss"`.
- Project root is the folder with `package.json` (nested `cnvx`).

## Design
Minimal, intentional, not AI-slop. IBM Plex Mono only, bg `#0a0a0a`, text `#F5F5F0`, 3 readable greys, red for errors only. Square corners, 1px hairlines, no cards, no gradients, no emoji. Lowercase calm microcopy. Fade 150-200ms. One centered column, mobile first (375 / 768 / 1440). Never list supported sites in the UI. Wordmark is plain `.cnvx` text, no logo graphic.

## Working rules
- Verify by running it. Never say "fixed" without hitting the endpoint or opening the page.
- Give complete files when rewriting. Small scoped changes, no unrelated refactors.
- Find root causes, no swallowed errors or sleep-based fixes.
- No new dependencies without a reason.
- Commit after each build-order step passes.
- Ask before changing the stack, design rules, or single-container deploy.
