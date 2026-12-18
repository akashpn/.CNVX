import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { cleanupOldFiles, ensureJobDir, newJobId, rootDir } from "../lib/files";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

it("removes only expired uuid job folders", async () => {
  const id = newJobId();
  const dir = await ensureJobDir(id);
  const stray = path.join(rootDir(), "not-a-job");
  fs.mkdirSync(stray, { recursive: true });
  made.push(dir, stray);

  await cleanupOldFiles(Date.now()); // other old folders may be lying around, so only check ours is kept
  expect(fs.existsSync(dir)).toBe(true);

  await cleanupOldFiles(Date.now() + 2 * 60 * 60 * 1000); // 2h later, past the 60 min TTL
  expect(fs.existsSync(dir)).toBe(false);
  expect(fs.existsSync(stray)).toBe(true); // not a uuid: never touched
});
