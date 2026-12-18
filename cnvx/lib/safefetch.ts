import http from "node:http";
import https from "node:https";
import type { Writable } from "node:stream";
import { AppError } from "./errors";
import { checkUrl, guardedLookup } from "./validate";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;

export interface Fetched {
  /** The address that finally answered, after redirects. */
  url: URL;
  contentType: string;
  body: Buffer;
}

/**
 * GET a user-supplied link without letting it reach private addresses: the host is
 * checked before each request, each redirect is checked again, and the connection
 * itself refuses blocked addresses (so a DNS trick can't swap one in).
 *
 * `maxBytesFor` gets the content type and returns the most bytes to accept for it,
 * or null to refuse that type, or 0 to look at the type and skip the body. The
 * download stops as soon as the limit is passed.
 */
export async function safeGet(raw: string, maxBytesFor: (contentType: string) => number | null, opts: GetOptions = {}): Promise<Fetched> {
  let current = await checkUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await once(current, maxBytesFor, opts);
    if (res.redirectTo) {
      current = await checkUrl(new URL(res.redirectTo, current).href);
      continue;
    }
    return { url: current, contentType: res.contentType, body: res.body };
  }
  throw new AppError("that link redirects too many times.");
}

export interface GetOptions {
  /** Write the body here as it arrives instead of keeping it in memory (large files). */
  sink?: Writable;
  /** Message when maxBytesFor refuses the content type. */
  refusal?: string;
}

interface Hop {
  redirectTo?: string;
  contentType: string;
  body: Buffer;
}

function once(url: URL, maxBytesFor: (contentType: string) => number | null, { sink, refusal = "there's no image at that link." }: GetOptions): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup,
        timeout: TIMEOUT_MS,
        headers: { "user-agent": "Mozilla/5.0 (compatible; cnvx)", accept: "*/*", "accept-encoding": "identity" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location) {
          res.destroy();
          return resolve({ redirectTo: location, contentType: "", body: Buffer.alloc(0) });
        }
        if (status < 200 || status >= 300) {
          res.destroy();
          return reject(new AppError("we couldn't open that link."));
        }
        const contentType = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        const limit = maxBytesFor(contentType);
        if (limit === null) {
          res.destroy();
          return reject(new AppError(refusal));
        }
        if (limit === 0) {
          res.destroy();
          return resolve({ contentType, body: Buffer.alloc(0) });
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > limit) {
          res.destroy();
          return reject(new AppError("this is larger than we allow."));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        if (sink) {
          sink.on("error", () => reject(new AppError("we couldn't open that link.")));
          res.pipe(sink);
        }
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            res.destroy();
            sink?.destroy();
            return reject(new AppError("this is larger than we allow."));
          }
          if (!sink) chunks.push(chunk);
        });
        res.on("end", () => {
          if (sink) sink.once("finish", () => resolve({ contentType, body: Buffer.alloc(0) }));
          else resolve({ contentType, body: Buffer.concat(chunks) });
        });
        res.on("error", () => reject(new AppError("we couldn't open that link.")));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "CNVX_BLOCKED" ? new AppError("that link can't be used.") : new AppError("we couldn't open that link.")),
    );
    req.end();
  });
}
