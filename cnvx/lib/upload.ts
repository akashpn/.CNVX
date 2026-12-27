import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import busboy from "busboy";
import { config } from "./config";
import { AppError, MSG } from "./errors";
import { extensionOf, sanitizeFilename } from "./files";
import type { Category } from "./types";
import { categoryForExtension } from "./validate";

const MAX_FIELD_BYTES = 64;

interface Upload {
  originalName: string;
  inputPath: string;
  category: Category;
}

/** Stream the multipart body to disk (never into memory) while enforcing the size cap. */
export function receive(request: Request, dir: string): Promise<{ upload: Upload; fields: Record<string, string> }> {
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

    // A cancelled upload neither ends nor fails by itself: without this its slot is never freed.
    const source = Readable.fromWeb(request.body as import("node:stream/web").ReadableStream<Uint8Array>);
    const cancel = () => source.destroy(new Error("cancelled"));
    request.signal.addEventListener("abort", cancel, { once: true });
    if (request.signal.aborted) cancel();
    pipeline(source, parser).catch(async () => {
      await writing;
      reject(failure ?? new AppError("that upload couldn't be read."));
    });
  });
}
