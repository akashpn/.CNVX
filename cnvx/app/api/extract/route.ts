import { AppError, MSG } from "../../../lib/errors";
import { EXTRACT_FORMATS, QUALITIES } from "../../../lib/formats";
import { errorResponse, readJsonObject } from "../../../lib/http";
import { assertQueueCapacity, getQueue } from "../../../lib/queue";
import { probeUrl } from "../../../lib/probe";
import { enforceRateLimit } from "../../../lib/ratelimit";
import { newJobId } from "../../../lib/files";
import type { ExtractKind } from "../../../lib/types";
import { validateUrl } from "../../../lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Images are not offered for video links. Links that are images come later.
const KINDS: readonly ExtractKind[] = ["video", "audio"];

export async function POST(request: Request): Promise<Response> {
  try {
    await enforceRateLimit(request);
    const body = await readJsonObject(request);
    const url = await validateUrl(body.url);

    const kind = KINDS.find((k) => k === body.kind);
    if (!kind) throw new AppError("pick video or audio.");

    const formats = EXTRACT_FORMATS[kind];
    const format = body.format === undefined ? formats[0] : formats.find((f) => f === body.format);
    if (!format) throw new AppError(MSG.unsupportedFile);

    const quality = body.quality === undefined ? "best" : QUALITIES.find((q) => q === body.quality);
    if (!quality) throw new AppError("that quality isn't available.");

    // Refuse what the link does not have (video from an audio-only link) before downloading anything.
    // If the probe itself fails, queue anyway and let the worker report the real reason.
    const info = await probeUrl(url).catch(() => null);
    if (info && !info.kinds.includes(kind)) {
      throw new AppError(kind === "video" ? "this link has no video. try audio instead." : "this link has no audio.");
    }

    await assertQueueCapacity();
    const jobId = newJobId();
    await getQueue().add(
      "extract",
      { type: "extract", jobId, url: url.href, kind, quality, format },
      { jobId },
    );
    return Response.json({ jobId }, { status: 202 });
  } catch (err) {
    return errorResponse(err);
  }
}
