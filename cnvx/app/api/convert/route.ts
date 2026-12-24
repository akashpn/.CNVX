import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import busboy from "busboy";
import { config, MAX_CONCURRENT_UPLOADS } from "../../../lib/config";
import { AppError, MSG } from "../../../lib/errors";
import { ensureJobDir, extensionOf, jobDir, newJobId, sanitizeFilename } from "../../../lib/files";
import { errorResponse } from "../../../lib/http";
import { assertQueueCapacity, getQueue } from "../../../lib/queue";
import { enforceJobQuota, enforceRateLimit } from "../../../lib/ratelimit";
import { getCapabilities } from "../../../lib/capabilities";
import type { Category } from "../../../lib/types";
import { categoryForExtension, isAllowedOutput } from "../../../lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FIELD_BYTES = 64;

// Uploads being written right now. Caps how much disk in-flight uploads can claim.
let activeUploads = 0;

interface Upload {
  originalName: string;
  inputPath: string;
  category: Category;
}

/** Stream the multipart body to disk (never into memory) while enforcing the size cap. */
function receive(request: Request, dir: string): Promise<{ upload: Upload; fields: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    if (!request.body) return reject(new AppError("that request couldn't be read."));
    const maxBytes = config.maxUploadMb * 1024 * 1024;
    const fields: Record<string, string> = {};
    let upload: Upload | undefined;
    let writing: Promise<void> | undefined;
    let failure: Error | undefined;

    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: Object.fromEntries(request.headers),
        limits: { files: 1, fileSize: maxBytes, fields: 8, fieldSize: MAX_FIELD_BYTES, parts: 10 },
      });
    } catch {
      return reject(new AppError("that request couldn't be read."));
    }
    const fail = (err: Error) => {
      failure ??= err;
    };

    parser.on("field", (name, value) => {
      fields[name] = value;
    });
    parser.on("file", (_name, stream, info) => {
      const originalName = sanitizeFilename(info.filename ?? "");
      const category = categoryForExtension(extensionOf(originalName));
      if (!category || upload) {
        fail(new AppError(MSG.unsupportedFile));
        stream.resume();
        return;
      }
      // Stored under a fixed name; the user's file name never becomes a path.
      const inputPath = path.join(dir, `input.${extensionOf(originalName)}`);
      upload = { originalName, inputPath, category };
      stream.on("limit", () => fail(new AppError(MSG.tooLarge(config.maxUploadMb), 413)));
      writing = pipeline(stream, fs.createWriteStream(inputPath)).catch(fail);
    });
    parser.on("error", () => fail(new AppError("that upload couldn't be read.")));
    parser.on("close", () => {
      void (async () => {
        await writing;
        if (failure) return reject(failure);
        if (!upload) return reject(new AppError("choose a file to convert."));
        resolve({ upload, fields });
      })();
    });

    Readable.fromWeb(request.body as import("node:stream/web").ReadableStream<Uint8Array>)
      .on("error", () => fail(new AppError("that upload couldn't be read.")))
      .pipe(parser);
  });
}

export async function POST(request: Request): Promise<Response> {
  let jobId: string | undefined;
  let counted = false;
  try {
    await enforceRateLimit(request);
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      throw new AppError("that request couldn't be read.");
    }
    // Reject early on the declared size; the streaming limit below is the real guard.
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > (config.maxUploadMb + 1) * 1024 * 1024) {
      throw new AppError(MSG.tooLarge(config.maxUploadMb), 413);
    }
    await assertQueueCapacity();
    await enforceJobQuota(request);
    if (activeUploads >= MAX_CONCURRENT_UPLOADS) throw new AppError(MSG.busy, 503, 30);
    activeUploads++;
    counted = true;

    jobId = newJobId();
    const dir = await ensureJobDir(jobId);
    const { upload, fields } = await receive(request, dir);
    activeUploads--;
    counted = false;

    const format = fields.format;
    // only formats this machine can really produce (see /api/capabilities)
    const caps = (await getCapabilities()).convert;
    const isGif = upload.category === "image" && extensionOf(upload.originalName) === "gif";
    const offered = upload.category === "document" ? (caps.documentOutputs[extensionOf(upload.originalName)] ?? []) : isGif ? [...caps.formats.image, ...caps.gifToVideo] : caps.formats[upload.category];
    // a pdf can become jpg, which is not a "document" format, so documents are judged by their own list
    const known = typeof format === "string" && (upload.category === "document" || isAllowedOutput(upload.category, format) || (isGif && caps.gifToVideo.includes(format)));
    if (!known || !offered.includes(format)) {
      throw new AppError("that format isn't available for this file.");
    }

    let quality: number | undefined;
    if (fields.quality !== undefined && fields.quality !== "") {
      quality = Number(fields.quality);
      if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new AppError("that quality isn't available.");
    }

    await getQueue().add(
      "convert",
      { type: "convert", jobId, ...upload, format, quality },
      { jobId },
    );
    return Response.json({ jobId }, { status: 202 });
  } catch (err) {
    if (counted) activeUploads--;
    if (jobId) await fs.promises.rm(jobDir(jobId), { recursive: true, force: true });
    return errorResponse(err);
  }
}
