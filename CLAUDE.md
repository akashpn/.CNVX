# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Current state

This repository is an early skeleton ("baseline node" commit) with no source code, build system, or tests yet. Tracked files:

- `cnvx` — a git **gitlink** (submodule pointer, mode 160000) to commit `c90cb31`, but there is **no `.gitmodules`** file, so it cannot be initialized and checks out as an empty directory. The actual application code presumably lives in that separate repository; add a `.gitmodules` entry (or replace the gitlink with real files) before expecting code here.
- `.env.local` — committed environment file defining `REDIS_URL` (the project expects a Redis backend). It contains a credential-bearing URL; don't echo its value, and consider moving it out of version control.
- `.vscode/settings.json` — only adds "cnvx" to the cSpell dictionary.

There are no build, lint, or test commands yet. Update this file once the codebase (e.g. `package.json`, source tree) exists.
