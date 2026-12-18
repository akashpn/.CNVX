import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { MAX_URL_LENGTH } from "./config";
import { AppError, MSG } from "./errors";
import type { Category } from "./types";

// ---------- URL + SSRF guard ----------

function ipv4ToInts(ip: string): number[] | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isBlockedIPv4(ip: string): boolean {
  const p = ipv4ToInts(ip);
  if (!p) return true;
  const [a, b] = p as [number, number, number, number];
  return (
    a === 0 || // "this" network
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    a === 127 ||
    (a === 169 && b === 254) || // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // IETF protocol assignments
    a >= 224 // multicast + reserved + broadcast
  );
}

/** Expand an IPv6 address to 8 numeric groups, or null if malformed. */
function expandIPv6(ip: string): number[] | null {
  let addr = ip.split("%")[0] ?? ip; // drop zone id
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4ToInts(tail);
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] !== undefined && halves[1] !== "" ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...rest].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

function isBlockedIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge by the embedded v4
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isBlockedIPv4(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIPv4(ip);
  if (family === 6) return isBlockedIPv6(ip);
  return true;
}

/** Static checks plus a DNS check of one URL. Does not follow redirects. */
export async function checkUrl(raw: unknown): Promise<URL> {
  if (typeof raw !== "string") throw new AppError(MSG.badUrl);
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > MAX_URL_LENGTH) throw new AppError(MSG.badUrl);

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppError(MSG.badUrl);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new AppError(MSG.badUrl);
  if (url.username !== "" || url.password !== "") throw new AppError(MSG.badUrl);

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "" || host.toLowerCase() === "localhost" || host.toLowerCase().endsWith(".localhost")) {
    throw new AppError(MSG.blockedUrl);
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new AppError(MSG.blockedUrl);
    return url;
  }

  let addresses: { address: string }[];
  try {
    addresses = await dns.promises.lookup(host, { all: true });
  } catch {
    throw new AppError(MSG.badUrl);
  }
  if (addresses.length === 0 || addresses.some((a) => isBlockedIp(a.address))) {
    throw new AppError(MSG.blockedUrl);
  }
  return url;
}

// ---------- redirects ----------

const MAX_REDIRECTS = 5;
const HOP_TIMEOUT_MS = 5000;

/** DNS lookup for our own requests: refuses blocked addresses at connect time, so a rebinding host can't swap in a private one. */
export const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const bad = addresses.some((a) => isBlockedIp(a.address));
    if (bad || addresses.length === 0) {
      return callback(Object.assign(new Error("blocked address"), { code: "CNVX_BLOCKED" }), "", 4);
    }
    const first = addresses[0]!;
    if (options.all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
    callback(null, first.address, first.family);
  });
};

function fetchHop(url: URL): Promise<{ status: number; location: string | undefined }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(
      url,
      { method: "GET", lookup: guardedLookup, timeout: HOP_TIMEOUT_MS, headers: { "user-agent": "Mozilla/5.0 (compatible; cnvx)", range: "bytes=0-0" } },
      (res) => {
        res.destroy(); // headers are all we need
        resolve({ status: res.statusCode ?? 0, location: res.headers.location });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * Validate a user-supplied URL, then walk its redirects and validate every hop
 * the same way, so a public link can't bounce to a private address. The
 * original URL is returned; yt-dlp still gets what the user pasted.
 * Throws AppError with a friendly message on anything unsafe.
 */
export async function validateUrl(raw: unknown): Promise<URL> {
  const original = await checkUrl(raw);
  let current = original;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: { status: number; location: string | undefined };
    try {
      res = await fetchHop(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "CNVX_BLOCKED") throw new AppError(MSG.blockedUrl);
      return original; // unreachable or slow: yt-dlp reports that in its own words
    }
    if (res.status < 300 || res.status >= 400 || !res.location) return original;
    current = await checkUrl(new URL(res.location, current).href);
  }
  throw new AppError(MSG.badUrl); // redirect loop
}

// ---------- upload allowlists ----------

export const EXTENSIONS: Record<Category, readonly string[]> = {
  video: ["mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "wmv", "mpg", "mpeg", "3gp"],
  audio: ["mp3", "aac", "wav", "flac", "ogg", "m4a", "opus", "wma", "aiff"],
  image: ["jpg", "jpeg", "png", "webp", "avif", "gif", "tif", "tiff", "bmp", "heic", "heif", "svg"],
  document: ["docx", "md", "html", "htm", "txt", "epub", "odt", "rtf", "doc", "ppt", "pptx", "odp", "xls", "xlsx", "ods", "pdf"],
};

/** Category for an allowed extension, or null (executables, archives, anything else). */
export function categoryForExtension(ext: string): Category | null {
  const e = ext.toLowerCase();
  for (const category of Object.keys(EXTENSIONS) as Category[]) {
    if (EXTENSIONS[category].includes(e)) return category;
  }
  return null;
}

export const OUTPUT_FORMATS: Record<Category, readonly string[]> = {
  video: ["mp4", "mkv", "webm", "mov", "avi", "gif", "mp3", "aac", "wav", "flac", "ogg", "m4a", "opus"],
  audio: ["mp3", "aac", "wav", "flac", "ogg", "m4a", "opus"],
  image: ["jpg", "png", "webp", "avif", "gif", "tiff", "bmp", "pdf"],
  document: ["pdf", "docx", "txt", "html", "epub", "md", "rtf"],
};

export function isAllowedOutput(category: Category, format: unknown): format is string {
  return typeof format === "string" && OUTPUT_FORMATS[category].includes(format);
}
