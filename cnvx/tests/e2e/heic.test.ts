import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { api, download, upload, waitForJob } from "./helpers";

// Real HEIC files are downloaded once (they are third-party photos, so they are not kept in the repo).
const SAMPLES = {
  // an ordinary single-picture HEIC from the libheif project
  plain: { url: "https://github.com/strukturag/libheif/raw/master/examples/example.heic", size: [1280, 854] },
  // a real phone photo: stored as 48 tiles of 512x512 that must be stitched back together
  grid: { url: "https://github.com/tigranbs/test-heic-images/raw/master/image1.heic", size: [3992, 2992] },
} as const;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-heic-"));
const have: Record<string, string | null> = {};

beforeAll(async () => {
  for (const [name, s] of Object.entries(SAMPLES)) {
    try {
      const res = await fetch(s.url);
      if (!res.ok) throw new Error(String(res.status));
      have[name] = path.join(dir, `${name}.heic`);
      fs.writeFileSync(have[name], Buffer.from(await res.arrayBuffer()));
    } catch {
      have[name] = null; // offline: those tests are skipped, not failed
    }
  }
});

async function convert(file: string, format: string) {
  const r = await upload(file, format);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const job = await waitForJob(r.json.jobId, 120_000);
  expect(job.status, JSON.stringify(job)).toBe("done");
  return download(r.json.jobId, job.name);
}

describe("capabilities", () => {
  it("heic and heif are accepted image types", async () => {
    const ext = (await api("/api/capabilities")).json.convert.extensions.image as string[];
    expect(ext).toEqual(expect.arrayContaining(["heic", "heif"]));
  });
});

describe.each(Object.entries(SAMPLES))("%s heic", (name, sample) => {
  it.each(["jpg", "png", "webp"])("-> %s keeps the full size", async (fmt) => {
    if (!have[name]) return console.warn(`skipped: could not download ${name} sample`);
    const meta = await sharp(await convert(have[name]!, fmt)).metadata();
    expect([meta.width, meta.height]).toEqual([...sample.size]);
  });
});

describe("bad heic uploads", () => {
  const mismatch = "this file doesn't look like what its extension says.";
  it.each([
    ["text named .heic", Buffer.from("not an image")],
    ["random bytes named .heic", Buffer.alloc(3000, 9)],
    ["a png named .heic", null],
  ])("%s", async (_n, bytes) => {
    const file = path.join(dir, "bad.heic");
    fs.writeFileSync(file, bytes ?? (await sharp({ create: { width: 10, height: 10, channels: 3, background: "red" } }).png().toBuffer()));
    const r = await upload(file, "jpg");
    if (r.status !== 202) return expect(r.json.error).toBeTruthy();
    expect((await waitForJob(r.json.jobId, 60_000)).error).toBe(mismatch);
  });

  it("a real heic saved with a .jpg name is still converted", async () => {
    if (!have.plain) return;
    const file = path.join(dir, "really-heic.jpg");
    fs.copyFileSync(have.plain, file);
    const meta = await sharp(await convert(file, "png")).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", 1280, 854]);
  });
});
