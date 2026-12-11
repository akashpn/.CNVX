import { Queue } from "bullmq";
import { JOB_RETENTION_SECONDS, MAX_WAITING_JOBS, QUEUE_NAME } from "./config";
import { AppError, MSG } from "./errors";
import { redisConnection } from "./redis";
import type { JobData, JobResult } from "./types";

// The one Queue instance. Web routes and the worker both import the same
// connection options from ./redis, so job state is always read from the same place.
const globalForQueue = globalThis as unknown as {
  __cnvxQueue?: Queue<JobData, JobResult>;
};

export function getQueue(): Queue<JobData, JobResult> {
  const queue = globalForQueue.__cnvxQueue ?? new Queue<JobData, JobResult>(QUEUE_NAME, {
    connection: redisConnection,
    defaultJobOptions: {
      attempts: 1, // media jobs are not safely retryable
      removeOnComplete: { age: JOB_RETENTION_SECONDS },
      removeOnFail: { age: JOB_RETENTION_SECONDS },
    },
  });
  globalForQueue.__cnvxQueue = queue;
  return queue;
}

/** Refuse new work when too many jobs are already waiting. */
export async function assertQueueCapacity(): Promise<void> {
  if ((await getQueue().getWaitingCount()) >= MAX_WAITING_JOBS) {
    throw new AppError(MSG.busy, 503, 60);
  }
}
