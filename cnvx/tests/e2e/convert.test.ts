import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { api, download, probe, sh, upload, waitForJob } from "./helpers";

// Small sample files are generated once with ffmpeg / sharp / pandoc.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-in-"));
const f = (name: string) => path.join(dir, name);
const ff = (...args: string[]) => sh("ffmpeg", ["-v", "error", "-y", ...args]);
const SRC_VIDEO = ["-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-shortest"];

let caps: { convert: { formats: Record<string, string[]>; extensions: Record<string, string[]> } };

beforeAll(async () => {
  caps = (await api("/api/capabilities")).json;
  await ff(...SRC_VIDEO, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", f("v.mp4"));
  await ff("-i", f("v.mp4"), "-c", "copy", f("v.mkv"));
  await ff("-i", f("v.mp4"), "-c", "copy", f("v.mov"));
  await ff("-i", f("v.mp4"), "-c", "copy", f("v.m4v"));
  await ff("-i", f("v.mp4"), "-c:v", "libvpx", "-c:a", "libvorbis", f("v.webm"));
  await ff("-i", f("v.mp4"), "-c:v", "mpeg4", "-c:a", "libmp3lame", f("v.avi"));
  await ff("-f", "lavfi", "-i", "sine=frequency=440:duration=2", f("a.wav"));
  for (const ext of ["mp3", "flac", "ogg", "m4a", "opus", "aac"]) await ff("-i", f("a.wav"), f(`a.${ext}`));
  await ff("-f", "lavfi", "-i", "testsrc=size=320x240", "-frames:v", "1", f("i.png"));
  for (const ext of ["jpg", "webp", "gif", "bmp", "tiff", "avif"]) await ff("-i", f("i.png"), f(`i.${ext}`));
  fs.writeFileSync(f("d.md"), "# Title\n\nHello **world**.\n\n- one\n- two\n");
  for (const ext of ["docx", "html", "epub", "odt", "rtf"]) await sh("pandoc", ["-s", f("d.md"), "-o", f(`d.${ext}`)]); // -s: a real rtf starts with {\\rtf1
  fs.copyFileSync(f("d.md"), f("d.txt"));
});

async function convert(file: string, format: string, extra: Record<string, string> = {}) {
  const r = await upload(f(file), format, extra);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const job = await waitForJob(r.json.jobId);
  expect(job.status, JSON.stringify(job)).toBe("done");
  expect(job.name).toBe(`${file.replace(/\.[^.]+$/, "")}.${format}`);
  return download(r.json.jobId, job.name);
}

const codecs = async (file: string) => (await probe(file)).streams.map((s) => s.codec_name);

describe("capabilities match what the machine can do", () => {
  it("offers pdf only if a pdf engine exists", () => {
    const hasPdf = caps.convert.formats.document!.includes("pdf");
    const hasWeasy = (() => { try { return !!execFileSync("weasyprint", ["--version"]); } catch { return false; } })();
    const hasLibreOffice = fs.existsSync(process.env.SOFFICE_PATH ?? "C:\\Program Files\\LibreOffice\\program\\soffice.exe");
    expect(hasPdf).toBe(hasWeasy || hasLibreOffice);
  });
});

describe("video -> every offered output", () => {
  const want: Record<string, string[]> = {
    mp4: ["h264", "aac"], mkv: ["h264", "aac"], webm: ["vp9", "opus"], mov: ["h264", "aac"],
    avi: ["mpeg4", "mp3"], gif: ["gif"], mp3: ["mp3"], aac: ["aac"], wav: ["pcm_s16le"],
    flac: ["flac"], ogg: ["vorbis"], m4a: ["aac"], opus: ["opus"],
  };
  it.each(Object.keys(want))("v.mp4 -> %s", async (fmt) => {
    expect((await codecs(await convert("v.mp4", fmt))).sort()).toEqual([...want[fmt]!].sort());
  });
  it("the matrix covers every output the server offers", () => {
    expect(Object.keys(want).sort()).toEqual([...caps.convert.formats.video!].sort());
  });
  it.each(["mkv", "mov", "m4v", "webm", "avi"])("accepts a .%s upload", async (ext) => {
    expect(await codecs(await convert(`v.${ext}`, "mp4"))).toContain("h264");
  });
});

describe("audio -> every offered output", () => {
  const want: Record<string, string> = { mp3: "mp3", aac: "aac", wav: "pcm_s16le", flac: "flac", ogg: "vorbis", m4a: "aac", opus: "opus" };
  it.each(Object.keys(want))("a.wav -> %s", async (fmt) => {
    expect(await codecs(await convert("a.wav", fmt))).toEqual([want[fmt]]);
  });
  it("the matrix covers every output the server offers", () => {
    expect(Object.keys(want).sort()).toEqual([...caps.convert.formats.audio!].sort());
  });
  it.each(["mp3", "flac", "ogg", "m4a", "opus", "aac"])("accepts a .%s upload", async (ext) => {
    expect(await codecs(await convert(`a.${ext}`, "wav"))).toEqual(["pcm_s16le"]);
  });
});

describe("image -> every offered output", () => {
  const want: Record<string, string> = { jpg: "jpeg", png: "png", webp: "webp", avif: "heif", gif: "gif", tiff: "tiff", bmp: "bmp" };
  it.each(Object.keys(want))("i.png -> %s", async (fmt) => {
    const out = await convert("i.png", fmt);
    if (fmt === "bmp") { // sharp cannot read bmp, so ask ffprobe
      const s = (await probe(out)).streams[0]!;
      return expect([s.codec_name, s.width, s.height]).toEqual(["bmp", 320, 240]);
    }
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe(want[fmt]);
    expect([meta.width, meta.height]).toEqual([320, 240]);
  });
  it("the matrix covers every output the server offers", () => {
    expect([...Object.keys(want), "pdf"].sort()).toEqual([...caps.convert.formats.image!].sort());
  });
  it("i.png -> pdf is a real pdf", async () => {
    expect(fs.readFileSync(await convert("i.png", "pdf")).subarray(0, 5).toString()).toBe("%PDF-");
  });
  it("i.gif -> mp4 is a playable video", async () => {
    expect(await codecs(await convert("i.gif", "mp4"))).toEqual(["h264"]);
  });
  it.each(["jpg", "webp", "gif", "bmp", "tiff", "avif"])("accepts a .%s upload", async (ext) => {
    expect((await sharp(await convert(`i.${ext}`, "png")).metadata()).format).toBe("png");
  });
  it("transparent png -> jpg is flattened onto white, not black", async () => {
    await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toFile(f("clear.png"));
    const { data } = await sharp(await convert("clear.png", "jpg")).raw().toBuffer({ resolveWithObject: true });
    expect([...data.slice(0, 3)].every((v) => v >= 250)).toBe(true); // fully transparent -> white
  });
  it("applies EXIF rotation", async () => {
    await sharp({ create: { width: 40, height: 20, channels: 3, background: "blue" } }).jpeg().withMetadata({ orientation: 6 }).toFile(f("rot.jpg"));
    const meta = await sharp(await convert("rot.jpg", "png")).metadata();
    expect([meta.width, meta.height]).toEqual([20, 40]); // orientation 6 = turned on its side
  });
});

describe("document -> every offered output", () => {
  const text = (p: string) => fs.readFileSync(p, "utf8");
  it("d.md -> txt / html / md keep the words", async () => {
    for (const fmt of ["txt", "html", "md"]) expect(text(await convert("d.md", fmt))).toContain("Hello");
  });
  it.each(["docx", "epub"])("d.md -> %s is a valid zip containing the words", async (fmt) => {
    const out = await convert("d.md", fmt);
    expect(fs.readFileSync(out).subarray(0, 2).toString()).toBe("PK");
    expect(await sh("pandoc", [out, "-t", "plain"])).toContain("Hello world");
  });
  it("the matrix covers every output the server offers", () => {
    expect([...caps.convert.formats.document!].sort()).toEqual(["docx", "epub", "html", "md", "pdf", "rtf", "txt"]); // pdf comes from LibreOffice
  });
  it.each(["docx", "html", "txt", "epub", "odt", "rtf"])("accepts a .%s upload", async (ext) => {
    expect(text(await convert(`d.${ext}`, "txt"))).toContain("Hello");
  });
});

describe("bad uploads are refused with a friendly message", () => {
  beforeAll(() => {
    fs.writeFileSync(f("fake.mp4"), "this is just text");
    fs.copyFileSync(f("i.png"), f("pic-as-video.mp4"));
    fs.copyFileSync(f("v.mp4"), f("video-as-image.png"));
    fs.copyFileSync(f("i.png"), f("pic-as-doc.md"));
    fs.writeFileSync(f("junk.png"), Buffer.alloc(5000, 7));
    fs.writeFileSync(f("tool.exe"), "MZ");
    fs.writeFileSync(f("empty.wav"), "");
    fs.writeFileSync(f("trunc.mp4"), fs.readFileSync(f("v.mp4")).subarray(0, 3000));
  });
  const mismatch = "this file doesn't look like what its extension says.";
  it.each([
    ["text named .mp4", "fake.mp4", "webm"],
    ["png named .mp4", "pic-as-video.mp4", "webm"],
    ["video named .png", "video-as-image.png", "jpg"],
    ["random bytes named .png", "junk.png", "jpg"],
    ["truncated mp4", "trunc.mp4", "webm"],
    ["empty .wav", "empty.wav", "mp3"],
  ])("%s", async (_n, file, fmt) => {
    const r = await upload(f(file), fmt);
    if (r.status !== 202) return expect(r.json.error).toBeTruthy();
    expect((await waitForJob(r.json.jobId)).error).toBe(mismatch);
  });
  it("png named .md is not turned into a document", async () => {
    const r = await upload(f("pic-as-doc.md"), "txt");
    if (r.status === 202) {
      const job = await waitForJob(r.json.jobId);
      if (job.status === "done") expect(fs.readFileSync(await download(r.json.jobId, job.name), "utf8")).not.toContain("PNG");
    }
  });
  it("blocked extension", async () => {
    const r = await upload(f("tool.exe"), "mp4");
    expect([r.status, r.json]).toEqual([400, { error: "this file type isn't supported." }]);
  });
  it.each([["exe", "v.mp4"], ["mp3", "i.png"], ["mp4", "a.wav"], ["", "v.mp4"]])("output format %j for %s", async (fmt, file) => {
    const r = await upload(f(file), fmt);
    expect([r.status, r.json]).toEqual([400, { error: "that format isn't available for this file." }]);
  });
  it("bad quality", async () => {
    for (const q of ["0", "101", "abc", "1.5"]) {
      expect((await upload(f("i.png"), "jpg", { quality: q })).json).toEqual({ error: "that quality isn't available." });
    }
  });
  it("no file", async () => {
    const form = new FormData();
    form.set("format", "mp4");
    expect((await api("/api/convert", { method: "POST", body: form })).json).toEqual({ error: "choose a file to convert." });
  });
  it("not multipart", async () => {
    const r = await api("/api/convert", { method: "POST", body: "x=1" });
    expect([r.status, r.json]).toEqual([400, { error: "that request couldn't be read." }]);
  });
  it("file over the size limit (413)", async () => {
    const big = f("huge.wav");
    fs.writeFileSync(big, Buffer.alloc(101 * 1024 * 1024));
    const r = await upload(big, "mp3");
    fs.rmSync(big);
    expect([r.status, r.json]).toEqual([413, { error: "this file is too large. the limit is 100 mb." }]);
  });
  it("a traversal file name stays inside the job folder", async () => {
    const r = await upload(f("v.mp4"), "webm", {}, "../../../escape.mp4");
    const job = await waitForJob(r.json.jobId);
    expect(job.status).toBe("done");
    expect(job.name).toBe("escape.webm");
    for (const p of [path.join(os.tmpdir(), "escape.mp4"), path.join(os.tmpdir(), "..", "escape.mp4")]) expect(fs.existsSync(p)).toBe(false);
  });
});

describe("conversion progress", () => {
  it("is real: climbs gradually and ends at 100", async () => {
    await ff("-f", "lavfi", "-i", "testsrc2=duration=30:size=1280x720:rate=30", "-c:v", "libx264", f("long.mp4"));
    const r = await upload(f("long.mp4"), "webm");
    const job = await waitForJob(r.json.jobId);
    const nums = job.progress.filter((p: number | null): p is number => typeof p === "number");
    expect(nums.length).toBeGreaterThan(5);
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
    expect(nums.some((n: number) => n > 10 && n < 90)).toBe(true);
    expect(nums.at(-1)).toBe(100);
  });
});
