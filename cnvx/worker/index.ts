import fs from "node:fs";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { CANCEL_CHANNEL, CANCEL_KEY_PREFIX, CLEANUP_INTERVAL_MS, config, QUEUE_NAME } from "../lib/config";
import { AppError, toStoredFailure } from "../lib/errors";
import { cleanupOldFiles, jobDir } from "../lib/files";
import { getRedis, redisConnection } from "../lib/redis";
import { detectTools } from "../lib/tools";
import type { ConvertJobData, ExtractJobData, JobData, JobResult } from "../lib/types";
import { convert } from "./convert";
import { extract } from "./extract";

const log = (msg: string) => console.log(`[worker] ${msg}`);

// Running jobs by id, so a cancel message can abort the right process.
const running = new Map<string, AbortController>();

async function processJob(job: Job<JobData, JobResult>): Promise<JobResult> {
  const data = job.data;
  const controller = new AbortController();
  running.set(data.jobId, controller);
  try {
    // A cancel that arrived before this job was registered left only the flag.
    if (await getRedis().exists(CANCEL_KEY_PREFIX + data.jobId)) controller.abort();
    switch (data.type) {
      case "extract":
        return await extract(job as Job<ExtractJobData, JobResult>, controller.signal, log);
      case "convert":
        return await convert(job as Job<ConvertJobData, JobResult>, controller.signal, log);
    }
  } catch (err) {
    await fs.promises.rm(jobDir(data.jobId), { recursive: true, force: true });
    if (controller.signal.aborted) throw toStoredFailure(new AppError("cancelled."));
    // Raw tool output stays in the worker log; only friendly text is stored on the job.
    log(`job ${data.jobId} error: ${err instanceof Error ? err.message.split("\n").slice(-3).join(" | ") : String(err)}`);
    throw toStoredFailure(err);
  } finally {
    running.delete(data.jobId);
  }
}

function listenForCancels(): Redis {
  const subscriber = new Redis(redisConnection);
  subscriber.on("message", (_channel, jobId) => running.get(jobId)?.abort());
  void subscriber.subscribe(CANCEL_CHANNEL);
  return subscriber;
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

  const subscriber = listenForCancels();
  const worker = new Worker<JobData, JobResult>(QUEUE_NAME, processJob, {
    connection: redisConnection,
    concurrency: config.workerConcurrency,
    // Fewer idle round trips: Upstash's free plan counts every Redis command.
    drainDelay: 30,
    stalledInterval: 60_000,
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
    subscriber.disconnect();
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
