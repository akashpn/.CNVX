import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { api, download, upload, waitForJob } from "./helpers";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-pdf-"));

/** A valid PDF whose pages are each one solid colour (r, g, b from 0 to 1). Page size is 200 x 100 points. */
function makePdf(colors: Array<[number, number, number]>): string {
  const objs: string[] = [];
  const kids = colors.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${colors.length} >>`);
  colors.forEach(([r, g, b], i) => {
    const content = `${r} ${g} ${b} rg 0 0 200 100 re f`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents ${4 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const file = path.join(dir, `pdf-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(file, pdf, "latin1");
  return file;
}

async function convert(file: string, format: string, extra: Record<string, string> = {}, name?: string) {
  const r = await upload(file, format, extra, name);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const job = await waitForJob(r.json.jobId, 120_000);
  return { job, path: job.status === "done" ? await download(r.json.jobId, job.name) : "" };
}

/** Colour of the middle pixel of an image, as [r, g, b]. */
async function centre(input: string | Buffer): Promise<number[]> {
  const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}
const isRed = (c: number[]) => c[0]! > 200 && c[1]! < 60 && c[2]! < 60;
const isGreen = (c: number[]) => c[1]! > 150 && c[0]! < 60 && c[2]! < 60;
const isBlue = (c: number[]) => c[2]! > 200 && c[0]! < 60 && c[1]! < 60;

describe("capabilities", () => {
  it("a pdf can become jpg, png or webp", async () => {
    const outs = (await api("/api/capabilities")).json.convert.documentOutputs;
    expect(outs.pdf).toEqual(["jpg", "png", "webp"]);
  });
});

describe("pdf -> image", () => {
  it.each(["png", "jpg", "webp"])("a one-page pdf becomes a single %s with the right colours", async (fmt) => {
    const { job, path: out } = await convert(makePdf([[1, 0, 0]]), fmt);
    expect(job.name).toMatch(new RegExp(`\\.${fmt}$`));
    expect(isRed(await centre(out))).toBe(true); // red stays red: blue and red are not swapped
    const meta = await sharp(out).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(2, 1); // 200 x 100 points keeps its shape
  });

  it("a three-page pdf becomes one zip with a picture per page, in order", async () => {
    const { job, path: out } = await convert(makePdf([[1, 0, 0], [0, 1, 0], [0, 0, 1]]), "png");
    expect(job.name).toMatch(/\.zip$/);
    const files = unzipSync(new Uint8Array(fs.readFileSync(out)));
    const names = Object.keys(files).sort();
    expect(names).toHaveLength(3);
    expect(names.map((n) => n.replace(/^.*-page-/, ""))).toEqual(["001.png", "002.png", "003.png"]);
    const colours = await Promise.all(names.map((n) => centre(Buffer.from(files[n]!))));
    expect([isRed(colours[0]!), isGreen(colours[1]!), isBlue(colours[2]!)]).toEqual([true, true, true]);
  });

  it("serves a zip with the right type", async () => {
    const r = await upload(makePdf([[1, 0, 0], [0, 1, 0]]), "jpg");
    await waitForJob(r.json.jobId, 120_000);
    const res = await fetch(`${process.env.CNVX_URL ?? "http://localhost:3000"}/api/download/${r.json.jobId}`);
    expect(res.headers.get("content-type")).toBe("application/zip");
  });

  it("quality changes the jpg size", async () => {
    const big = makePdf([[0.2, 0.6, 0.9]]);
    const low = fs.statSync((await convert(big, "jpg", { quality: "10" })).path).size;
    const high = fs.statSync((await convert(big, "jpg", { quality: "95" })).path).size;
    expect(high).toBeGreaterThan(low);
  });

  it("a real pdf made by LibreOffice from a Word file renders as a letter-sized page", async () => {
    const docx = path.join(import.meta.dirname, "..", "fixtures", "office", "sample.docx");
    const first = await upload(docx, "pdf");
    const j1 = await waitForJob(first.json.jobId, 150_000);
    const pdf = await download(first.json.jobId, j1.name);
    const { path: img } = await convert(pdf, "png");
    const meta = await sharp(img).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(8.5 / 11, 1);
    const { data } = await sharp(img).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(data.some((v) => v < 100)).toBe(true); // there is dark text on it, not a blank page
  });
});

describe("bad pdfs", () => {
  it("more than 50 pages is refused politely", async () => {
    const { job } = await convert(makePdf(Array.from({ length: 51 }, () => [1, 1, 1] as [number, number, number])), "png");
    expect(job).toMatchObject({ status: "error", error: "this pdf has more than 50 pages. split it and try again." });
  });

  it("exactly 50 pages is fine", async () => {
    const { job } = await convert(makePdf(Array.from({ length: 50 }, () => [1, 1, 1] as [number, number, number])), "jpg");
    expect(job.status).toBe("done");
  });

  it("a damaged pdf says so", async () => {
    const f = path.join(dir, "broken.pdf");
    fs.writeFileSync(f, "%PDF-1.4\n" + "garbage ".repeat(200));
    expect((await convert(f, "png")).job).toMatchObject({ status: "error", error: "this pdf couldn't be opened. it may be damaged." });
  });

  it("text named .pdf is refused", async () => {
    const f = path.join(dir, "fake.pdf");
    fs.writeFileSync(f, "just some words");
    expect((await convert(f, "png")).job).toMatchObject({ status: "error", error: "this file doesn't look like what its extension says." });
  });

  it("a pdf named .png is not treated as an image", async () => {
    const r = await upload(makePdf([[1, 0, 0]]), "jpg", {}, "sneaky.png");
    if (r.status !== 202) return expect(r.json.error).toBeTruthy();
    expect((await waitForJob(r.json.jobId, 60_000)).status).toBe("error");
  });

  it("a pdf can only become images", async () => {
    for (const fmt of ["docx", "txt", "pdf", "gif"]) {
      const r = await upload(makePdf([[1, 0, 0]]), fmt);
      expect([r.status, r.json]).toEqual([400, { error: "that format isn't available for this file." }]);
    }
  });

  it("a password-protected pdf says so", async () => {
    const f = path.join(import.meta.dirname, "..", "fixtures", "office", "locked.pdf");
    if (!fs.existsSync(f)) return console.warn("skipped: no locked.pdf fixture");
    expect((await convert(f, "png")).job).toMatchObject({ status: "error", error: "this pdf is locked with a password." });
  });
});
