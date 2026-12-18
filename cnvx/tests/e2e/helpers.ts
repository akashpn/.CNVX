import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BASE = process.env.CNVX_URL ?? "http://localhost:3000";

// Responses are parsed JSON of many shapes; tests read fields off it directly.
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function api(pathname: string, init?: RequestInit): Promise<{ status: number; json: any; res: Response }> {
  const res = await fetch(BASE + pathname, init);
  const text = await res.clone().text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* binary download */ }
  return { status: res.status, json, res };
}

/* eslint-enable @typescript-eslint/no-explicit-any */
export const postJson = (p: string, body: unknown) =>
  api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function upload(file: string, format: string, extra: Record<string, string> = {}, filename?: string) {
  const form = new FormData();
  form.set("format", format);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  form.set("file", new Blob([fs.readFileSync(file)]), filename ?? path.basename(file));
  return api("/api/convert", { method: "POST", body: form });
}

/** Poll /api/status until the job is done or failed. Returns every progress value seen. */
export async function waitForJob(jobId: string, timeoutMs = 90_000) {
  const progress: Array<number | null> = [];
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const { json } = await api(`/api/status/${jobId}`);
    progress.push(json.progress ?? null);
    if (json.status === "done" || json.status === "error") return { ...json, progress };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("job did not finish in time");
}

/** Download a finished job into a temp file and return its path. */
export async function download(jobId: string, name: string): Promise<string> {
  const res = await fetch(`${BASE}/api/download/${jobId}`);
  if (res.status !== 200) throw new Error(`download failed: ${res.status}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-e2e-"));
  const file = path.join(dir, path.basename(name));
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

export function sh(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args);
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}`))));
  });
}

/** Codec names, dimensions and duration of a media file, via ffprobe. */
export async function probe(file: string) {
  const j = JSON.parse(await sh("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]));
  return {
    streams: (j.streams ?? []) as Array<{ codec_type: string; codec_name: string; width?: number; height?: number }>,
    duration: Number(j.format?.duration),
  };
}
