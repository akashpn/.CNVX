import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { api, download, upload, waitForJob } from "./helpers";

// Real Word / PowerPoint / Excel / OpenDocument files, kept small in tests/fixtures/office.
const fx = (name: string) => path.join(import.meta.dirname, "..", "fixtures", "office", name);
const OFFICE = ["docx", "doc", "odt", "rtf", "pptx", "ppt", "odp", "xlsx", "xls", "ods", "txt"];

/** Number of pages in a PDF, counted from its page objects. */
const pages = (file: string) => (fs.readFileSync(file, "latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

async function toPdf(file: string, as = path.basename(file)) {
  const r = await upload(file, "pdf", {}, as);
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const job = await waitForJob(r.json.jobId, 150_000);
  expect(job.status, JSON.stringify(job)).toBe("done");
  return { job, file: await download(r.json.jobId, job.name) };
}

describe("capabilities", () => {
  it("offers pdf for every office type, and only pdf for slides and sheets", async () => {
    const outs = (await api("/api/capabilities")).json.convert.documentOutputs as Record<string, string[]>;
    for (const ext of ["ppt", "pptx", "odp", "xls", "xlsx", "ods"]) expect(outs[ext]).toEqual(["pdf"]);
    expect(outs.doc).toEqual(["pdf", "docx", "txt"]);
    for (const ext of ["docx", "odt", "rtf", "txt"]) expect(outs[ext]).toContain("pdf");
  });
});

describe("office -> pdf", () => {
  it.each(OFFICE)("sample.%s becomes a real pdf", async (ext) => {
    const { job, file } = await toPdf(fx(`sample.${ext}`));
    expect(job.name).toBe("sample.pdf");
    const bytes = fs.readFileSync(file);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1000);
    expect(pages(file)).toBeGreaterThanOrEqual(1);
  });

  it("a spreadsheet and a slide deck each produce pages", async () => {
    expect(pages((await toPdf(fx("sample.pptx"))).file)).toBeGreaterThanOrEqual(2); // two slides
    expect(pages((await toPdf(fx("sample.xlsx"))).file)).toBeGreaterThanOrEqual(1);
  });

  it("three files at once all finish (LibreOffice takes turns)", async () => {
    const results = await Promise.all(["sample.docx", "sample.xlsx", "sample.pptx"].map((n) => toPdf(fx(n))));
    for (const r of results) expect(fs.readFileSync(r.file).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("the pdf is served with the right type", async () => {
    const r = await upload(fx("sample.docx"), "pdf");
    await waitForJob(r.json.jobId, 150_000);
    const res = await fetch(`${process.env.CNVX_URL ?? "http://localhost:3000"}/api/download/${r.json.jobId}`);
    expect(res.headers.get("content-type")).toBe("application/pdf");
  });
});

describe("office files and the other outputs", () => {
  it("docx still converts to txt with pandoc", async () => {
    const r = await upload(fx("sample.docx"), "txt");
    const job = await waitForJob(r.json.jobId);
    expect(fs.readFileSync(await download(r.json.jobId, job.name), "utf8")).toContain("Hello CNVX");
  });
  it.each([["pptx", "docx"], ["xlsx", "txt"], ["doc", "html"], ["ppt", "md"]])("%s -> %s is not offered", async (ext, fmt) => {
    const r = await upload(fx(`sample.${ext}`), fmt);
    expect([r.status, r.json]).toEqual([400, { error: "that format isn't available for this file." }]);
  });
});

describe("disguised and broken office files", () => {
  const mismatch = "this file doesn't look like what its extension says.";
  it.each([
    ["a docx named .xls", "sample.docx", "bad.xls"],
    ["an xlsx named .doc", "sample.xlsx", "bad.doc"],
    ["an old .ppt named .pptx", "sample.ppt", "bad.pptx"],
    ["text named .pptx", "sample.txt", "bad.pptx"],
    ["a pdf-looking text named .docx", "sample.txt", "bad.docx"],
  ])("%s", async (_n, src, as) => {
    const r = await upload(fx(src), "pdf", {}, as);
    if (r.status !== 202) return expect(r.json.error).toBeTruthy();
    expect((await waitForJob(r.json.jobId, 60_000)).error).toBe(mismatch);
  });

  it("a zip with a .docx name but no document inside fails with a friendly message", async () => {
    const tmp = path.join(import.meta.dirname, "..", "fixtures", "office", ".junk.docx");
    fs.writeFileSync(tmp, Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(2000, 1)]));
    try {
      const r = await upload(tmp, "pdf");
      const job = await waitForJob(r.json.jobId, 150_000);
      expect(job.status).toBe("error");
      expect(job.error).toMatch(/^[a-z]/); // plain friendly text, no stack trace
      expect(job.error).not.toMatch(/soffice|libreoffice|exception|at /i);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});
