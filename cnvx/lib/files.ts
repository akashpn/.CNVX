import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config, TMP_DIR_NAME } from "./config";
import { AppError } from "./errors";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function newJobId(): string {
  return randomUUID();
}

export function rootDir(): string {
  return path.join(os.tmpdir(), TMP_DIR_NAME);
}

/** Path of a job's directory. Throws on anything that is not a UUID. */
export function jobDir(jobId: string): string {
  if (!isUuid(jobId)) throw new Error("invalid job id");
  return path.join(rootDir(), jobId);
}

export async function ensureJobDir(jobId: string): Promise<string> {
  const dir = jobDir(jobId);
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

/** True only if `target` resolves to a path inside `dir`. */
export function isInside(dir: string, target: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Join a file name onto a job dir, refusing anything that escapes it. */
export function safeJoin(jobId: string, name: string): string {
  const dir = jobDir(jobId);
  const full = path.join(dir, name);
  if (!isInside(dir, full)) throw new Error("path escapes job dir");
  return full;
}

/**
 * Reduce an untrusted file name to a safe one: no directories, no control
 * or reserved characters, bounded length. Always returns a non-empty name.
 */
export function sanitizeFilename(name: string, fallback = "file"): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  if (cleaned === "") return fallback;
  const ext = path.extname(cleaned);
  const stem = cleaned.slice(0, cleaned.length - ext.length);
  return stem.slice(0, 150) + ext.slice(0, 16);
}

/** Lowercase extension without the dot, or "". */
export function extensionOf(name: string): string {
  return path.extname(name).replace(/^\./, "").toLowerCase();
}

/** Bytes used by the files under a folder (0 if it is not there). Files may vanish while we look. */
export async function dirSize(dir: string): Promise<number> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  const sizes = await Promise.all(
    entries.filter((e) => e.isFile()).map((e) => fs.promises.stat(path.join(e.parentPath, e.name)).then((s) => s.size, () => 0)),
  );
  return sizes.reduce((a, b) => a + b, 0);
}

/** Refuse new work while the kept files already take up the space we allow. */
export async function assertDiskRoom(): Promise<void> {
  if ((await dirSize(rootDir())) > config.maxDiskMb * 1024 * 1024) throw new AppError("we're out of room right now. try again in a few minutes.", 503, 300);
}

/** Delete job dirs older than FILE_TTL_MIN. Returns how many were removed. */
export async function cleanupOldFiles(now = Date.now()): Promise<number> {
  const root = rootDir();
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  const cutoff = now - config.fileTtlMin * 60 * 1000;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !isUuid(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const stat = await fs.promises.stat(dir);
    if (stat.mtimeMs < cutoff) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}
