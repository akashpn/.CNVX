import fs from "node:fs";
import { CANCEL_CHANNEL, CANCEL_KEY_PREFIX, JOB_RETENTION_SECONDS } from "../../../../lib/config";
import { AppError, MSG, readStoredFailure } from "../../../../lib/errors";
import { isUuid, jobDir } from "../../../../lib/files";
import { errorResponse } from "../../../../lib/http";
import { getQueue } from "../../../../lib/queue";
import { getRedis } from "../../../../lib/redis";
import type { JobProgress, Stage, StatusResponse } from "../../../../lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ jobId: string }> };

async function findJob(params: Ctx["params"]) {
  const { jobId } = await params;
  if (!isUuid(jobId)) throw new AppError(MSG.notFound, 404);
  const job = await getQueue().getJob(jobId);
  if (!job) throw new AppError(MSG.notFound, 404);
  return job;
}

function readProgress(value: unknown): JobProgress {
  if (typeof value === "object" && value !== null) {
    const { pct, stage } = value as Partial<JobProgress>;
    return { pct: typeof pct === "number" ? pct : null, stage: stage ?? "fetching" };
  }
  return { pct: null, stage: "fetching" };
}

export async function GET(_request: Request, ctx: Ctx): Promise<Response> {
  try {
    const job = await findJob(ctx.params);
    const state = await job.getState();

    let body: StatusResponse;
    if (state === "completed" && job.returnvalue) {
      body = {
        status: "done",
        progress: 100,
        stage: "finishing",
        downloadUrl: `/api/download/${job.id}`,
        name: job.returnvalue.name,
        size: job.returnvalue.size,
      };
    } else if (state === "failed") {
      // The job was loaded before it failed, so it may not have its reason yet. Read it again.
      const reason = job.failedReason || (await getQueue().getJob(job.id!))?.failedReason;
      body = { status: "error", progress: null, stage: "finishing", error: readStoredFailure(reason) };
    } else if (state === "active") {
      const { pct, stage } = readProgress(job.progress);
      body = { status: "processing", progress: pct, stage };
    } else {
      const queued: Stage = "queued";
      body = { status: "processing", progress: null, stage: queued };
    }
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Cancel: stop a running job, drop a waiting one, and delete its files. */
export async function DELETE(_request: Request, ctx: Ctx): Promise<Response> {
  try {
    const job = await findJob(ctx.params);
    const id = job.id as string;
    const redis = getRedis();
    // The flag covers a job the worker is just picking up: it checks the flag
    // after it registers, so a cancel can't fall between the two.
    await redis.set(CANCEL_KEY_PREFIX + id, "1", "EX", JOB_RETENTION_SECONDS);
    const state = await job.getState();
    let removed = false;
    if (state !== "active") {
      try {
        await job.remove();
        removed = true;
      } catch {
        // the worker locked it between our check and the remove: it is running now
      }
    }
    if (removed) {
      await fs.promises.rm(jobDir(id), { recursive: true, force: true });
    } else {
      // The worker owns the process; it kills it and cleans the folder.
      await redis.publish(CANCEL_CHANNEL, id);
    }
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
