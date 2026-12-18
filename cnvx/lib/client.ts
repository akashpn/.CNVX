// Browser-side helpers. Only type imports from the server code, so nothing server-side is bundled.
import type { Capabilities } from "./capabilities";
import type { Category, ExtractKind, ProbeResult, StatusResponse } from "./types";

export type { Capabilities, ProbeResult };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const FALLBACK = "something went wrong. try again.";
const errorText = (body: unknown) => {
  const msg = (body as { error?: unknown } | null)?.error;
  return typeof msg === "string" ? msg : FALLBACK;
};

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(errorText(body), res.status);
  return body as T;
}

const post = (url: string, body: unknown, signal?: AbortSignal) =>
  getJson<{ jobId: string }>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });

/** Queue a link job. Quality only applies to video. */
export const startExtract = (url: string, kind: ExtractKind, format: string, quality: string, signal: AbortSignal) =>
  post("/api/extract", { url, kind, format, ...(kind === "video" ? { quality } : {}) }, signal).then((r) => r.jobId);

export const getStatus = (jobId: string, signal: AbortSignal) => getJson<StatusResponse>(`/api/status/${jobId}`, { signal, cache: "no-store" });

export const cancelJob = (jobId: string) => fetch(`/api/status/${jobId}`, { method: "DELETE" }).catch(() => undefined); // best effort: the files expire anyway

/** Upload a file to convert. XHR, not fetch, because only XHR reports real upload progress. */
export function startConvert(file: File, format: string, onProgress: (pct: number) => void, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/convert");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress((e.loaded / e.total) * 100);
    xhr.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not json */ }
      const id = (body as { jobId?: unknown } | null)?.jobId;
      if (xhr.status >= 200 && xhr.status < 300 && typeof id === "string") resolve(id);
      else reject(new ApiError(errorText(body), xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("the upload didn't finish. check your connection and try again.", 0));
    signal.addEventListener("abort", () => { xhr.abort(); reject(new DOMException("aborted", "AbortError")); });
    const form = new FormData();
    form.set("format", format);
    form.set("file", file);
    xhr.send(form);
  });
}

export const fetchCapabilities = () => getJson<Capabilities>("/api/capabilities");

export const probe = (url: string, signal: AbortSignal) =>
  getJson<ProbeResult>("/api/probe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal,
  });

/** A link from pasted or typed text, or null. Accepts "example.com/x" and adds https. */
export function asUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const candidate = /^https?:\/\//i.test(t) ? t : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) ? `https://${t}` : null;
  if (!candidate) return null;
  try {
    return new URL(candidate).href;
  } catch {
    return null;
  }
}

const SAME: Record<string, string> = { jpeg: "jpg", tif: "tiff", htm: "html" };

/** What a picked file can become on this machine, or null if we can't read that type. */
export function fileOptions(caps: Capabilities, name: string): { category: Category; ext: string; outputs: string[] } | null {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const category = (Object.keys(caps.convert.extensions) as Category[]).find((c) => caps.convert.extensions[c].includes(ext));
  if (!category) return null;
  const own = SAME[ext] ?? ext;
  const all = category === "document" ? (caps.convert.documentOutputs[ext] ?? []) : ext === "gif" ? [...caps.convert.formats.image, ...caps.convert.gifToVideo] : caps.convert.formats[category];
  return { category, ext, outputs: all.filter((f) => f !== own) };
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kb`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} mb`;
}

export function formatDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function ttlText(min: number): string {
  if (min === 60) return "an hour";
  return min % 60 === 0 ? `${min / 60} hours` : `${min} minutes`;
}

/** Unlocks on its own when the backend starts offering gif or file extraction. */
export function linkCapabilities(caps: Capabilities): string[] {
  const f = caps.extract.formats as Record<string, readonly string[] | undefined>;
  return ["video", "gif", "image", "audio", "file"].filter((k) => (f[k]?.length ?? 0) > 0);
}

export function fileCapabilities(caps: Capabilities): string[] {
  const c = caps.convert.formats;
  const doc = Object.values(caps.convert.documentOutputs).some((o) => o.length > 0);
  return [
    c.video.some((f) => !["mp3", "aac", "wav", "flac", "ogg", "m4a", "opus", "gif"].includes(f)) && "video",
    c.video.includes("gif") && "gif",
    c.image.length > 0 && "image",
    c.audio.length > 0 && "audio",
    doc && "doc",
  ].filter((x): x is string => !!x);
}
