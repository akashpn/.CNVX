import { Worker, type Job } from "bullmq";
import { CLEANUP_INTERVAL_MS, config, QUEUE_NAME } from "../lib/config";
import { cleanupOldFiles } from "../lib/files";
import { getRedis, redisConnection } from "../lib/redis";
import { detectTools } from "../lib/tools";
import type { JobData, JobResult } from "../lib/types";

const log = (msg: string) => console.log(`[worker] ${msg}`);

async function processJob(job: Job<JobData, JobResult>): Promise<JobResult> {
  // Handlers arrive with build steps 3 (extract) and 4 (convert).
  throw new Error(`no handler for "${job.data.type}" jobs yet`);
}

async function requireRedis(): Promise<void> {
  // With maxRetriesPerRequest: null a dead Redis hangs forever, so fail loudly.
  const redis = getRedis();
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("timed out")), 5000),
  );
  try {
    await Promise.race([redis.ping(), timeout]);
  } catch (err) {
    log(`cannot reach redis at ${redisConnection.host}:${redisConnection.port} (${(err as Error).message}). start it first.`);
    process.exit(1);
  }
}

async function sweep(): Promise<void> {
  try {
    const removed = await cleanupOldFiles();
    if (removed > 0) log(`cleanup removed ${removed} expired job folder(s)`);
  } catch (err) {
    log(`cleanup failed: ${(err as Error).message}`);
  }
}

async function main(): Promise<void> {
  await requireRedis();

  for (const t of await detectTools()) {
    log(t.available ? `${t.name} ok (${t.version ?? "unknown version"})` : `${t.name} MISSING`);
  }

  await sweep();
  const sweepTimer = setInterval(sweep, CLEANUP_INTERVAL_MS);

  const worker = new Worker<JobData, JobResult>(QUEUE_NAME, processJob, {
    connection: redisConnection,
    concurrency: config.workerConcurrency,
  });
  // Job ids only. URLs and file contents are never logged.
  worker.on("completed", (job) => log(`job ${job.id} completed`));
  worker.on("failed", (job, err) => log(`job ${job?.id} failed: ${err.message.split("\n")[0]}`));
  worker.on("error", (err) => log(`worker error: ${err.message}`));
  log(`ready, concurrency ${config.workerConcurrency}`);

  const shutdown = async (signal: string) => {
    log(`${signal} received, shutting down`);
    clearInterval(sweepTimer);
    await worker.close();
    getRedis().disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: Error) => {
  log(`fatal: ${err.message}`);
  process.exit(1);
});
