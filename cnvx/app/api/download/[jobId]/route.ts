import fs from "node:fs";
import { Readable } from "node:stream";
import { AppError, MSG } from "../../../../lib/errors";
import { isInside, isUuid, jobDir } from "../../../../lib/files";
import { errorResponse } from "../../../../lib/http";
import { getQueue } from "../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  try {
    const { jobId } = await ctx.params;
    if (!isUuid(jobId)) throw new AppError(MSG.notFound, 404);

    const job = await getQueue().getJob(jobId);
    const result = job && (await job.getState()) === "completed" ? job.returnvalue : null;
    // Serve only the file the worker recorded, and only from inside this job's folder.
    if (!result || !isInside(jobDir(jobId), result.path)) throw new AppError(MSG.notFound, 404);

    let size: number;
    try {
      size = (await fs.promises.stat(result.path)).size;
    } catch {
      throw new AppError(MSG.notFound, 404); // expired and cleaned up
    }

    const file = fs.createReadStream(result.path);
    const ascii = result.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return new Response(Readable.toWeb(file) as ReadableStream, {
      headers: {
        "Content-Type": result.mime,
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(result.name)}`,
        "Cache-Control": "no-store",
        // if anything ever shows a downloaded .html or .svg inline, its scripts still can't run
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
