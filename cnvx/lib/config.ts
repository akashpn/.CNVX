// The only file that reads process.env.

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function str(name: string): string | undefined {
  const raw = process.env[name];
  return raw && raw.trim() !== "" ? raw : undefined;
}

export const config = {
  redisUrl: str("REDIS_URL") ?? "redis://127.0.0.1:6379",
  maxUploadMb: int("MAX_UPLOAD_MB", 100),
  maxExtractMb: int("MAX_EXTRACT_MB", 200),
  maxDiskMb: int("MAX_DISK_MB", 1200), // all job files together; the live disk is 2 GB
  maxDurationMin: int("MAX_DURATION_MIN", 60),
  fileTtlMin: int("FILE_TTL_MIN", 60),
  workerConcurrency: int("WORKER_CONCURRENCY", 2),
  rateLimitPerMin: int("RATE_LIMIT_PER_MIN", 10),
  jobsPer10Min: int("JOBS_PER_10_MIN", 6),
  cookiesFile: str("COOKIES_FILE"),
  galleryDlPath: str("GALLERY_DL_PATH") ?? "gallery-dl",
  port: int("PORT", 3000),
} as const;

// Constants that are not environment-tunable.
export const QUEUE_NAME = "cnvx";
export const TMP_DIR_NAME = "cnvx";
export const JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const PROBE_TIMEOUT_MS = 20 * 1000;
export const MAX_WAITING_JOBS = 50;
export const MAX_CONCURRENT_UPLOADS = 4;
export const MAX_URL_LENGTH = 2048;
export const JOB_RETENTION_SECONDS = 3600;
export const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
export const CANCEL_CHANNEL = "cnvx:cancel";
export const CANCEL_KEY_PREFIX = "cnvx:cancelled:";
