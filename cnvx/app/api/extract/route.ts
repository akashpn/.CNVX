import { AppError, MSG } from "../../../lib/errors";
import { EXTRACT_FORMATS, QUALITIES } from "../../../lib/formats";
import { errorResponse, readJsonObject } from "../../../lib/http";
import { assertQueueCapacity, getQueue } from "../../../lib/queue";
import { probeUrl } from "../../../lib/probe";
import { enforceJobQuota, enforceRateLimit } from "../../../lib/ratelimit";
import { assertDiskRoom, newJobId } from "../../../lib/files";
import type { ExtractKind } from "../../../lib/types";
import { validateUrl } from "../../../lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS: readonly ExtractKind[] = ["video", "audio", "image", "gif", "file"];

export async function POST(request: Request): Promise<Response> {
  try {
    await enforceRateLimit(request);
    const body = await readJsonObject(request);
    const url = await validateUrl(body.url);

    const kind = KINDS.find((k) => k === body.kind);
    if (!kind) throw new AppError("pick what to save from this link.");

    const formats = EXTRACT_FORMATS[kind];
    const format = body.format === undefined ? formats[0] : formats.find((f) => f === body.format);
    if (!format) throw new AppError(MSG.unsupportedFile);

    const quality = body.quality === undefined ? "best" : QUALITIES.find((q) => q === body.quality);
    if (!quality) throw new AppError("that quality isn't available.");

    // Refuse what the link does not have (video from an audio-only link) before downloading anything.
    // If the probe itself fails, queue anyway and let the worker report the real reason.
    // Images are different: there is no worker-side fallback, so the link must be a picture (or have one).
    // Our own plain-language errors ("we couldn't find media at that link") go straight to the user.
    const info = await probeUrl(url).catch((e) => {
      if (e instanceof AppError) throw e;
      return null;
    });
    // Pictures, gifs and plain files have no worker-side fallback either, so the probe must have offered them.
    if ((kind === "image" || kind === "file" || kind === "gif") && !info?.kinds.includes(kind)) {
      throw new AppError(
        kind === "image" ? (info ? "this link is a video, so there are no pictures to save. try video or audio." : "there's no image at that link.")
          : kind === "gif" ? "this link can't be saved as a gif."
          : "there's no file at that link.",
      );
    }
    if (info && (kind === "video" || kind === "audio") && !info.kinds.includes(kind)) {
      throw new AppError(kind === "video" ? "this link has no video. try audio instead." : "this link has no audio.");
    }

    // the user cancelled while we were checking the link: don't start a job nobody will collect
    if (request.signal.aborted) return new Response(null, { status: 499 });

    await assertQueueCapacity();
    await assertDiskRoom();
    await enforceJobQuota(request);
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
