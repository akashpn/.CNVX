import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { AppError, MSG } from "../lib/errors";
import { findSoffice } from "../lib/tools";
import { ensureJobDir, extensionOf, isInside, jobDir, sanitizeFilename } from "../lib/files";
import { copyArgs, ffmpegOutputArgs, GIF_VIDEO_OUTPUTS, isAudioFormat, LIBREOFFICE_PDF_INPUTS, OFFICE_ONLY, PDF_IMAGE_FORMATS, pandocArgs } from "../lib/formats";
import type { Category, ConvertJobData, JobProgress, JobResult } from "../lib/types";
import { assertDuration, ffprobe, INPUT_GUARD, runFfmpeg, type Probe } from "./ffmpeg";
import { officeToPdf } from "./office";
import { pdfToImages } from "./pdf";
import { run } from "./run";
import { describeFile, progressReporter } from "./shared";

// Windows will not delete a file another handle has open. libvips keeps input
// files open in its cache, which broke deleting input.webp / input.gif after a convert.
sharp.cache(false);

type Report = (p: JobProgress) => void;

// Decoded size limit: a small file can claim enormous dimensions.
const MAX_PIXELS = 100_000_000;
const SVG_DPI = 150; // a vector has no size of its own; this gives a sharp raster

const SAFE_FILTER = path.join(import.meta.dirname, "pandoc-safe.lua");

// ---------- content sniffing: trust bytes, not the extension ----------

async function head(file: string, bytes: number): Promise<Buffer> {
  const handle = await fs.promises.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function sniffDocument(file: string, ext: string): Promise<void> {
  const buf = await head(file, 8192);
  const isPdf = buf.subarray(0, 1024).toString("latin1").includes("%PDF-");
  const isZip = buf.subarray(0, 2).toString("latin1") === "PK";
  const isOle = buf.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1"; // old binary Office files
  const ok =
    ["docx", "epub", "odt", "pptx", "xlsx", "odp", "ods"].includes(ext)
      ? isZip // these are all zip containers
      : ext === "pdf"
        ? isPdf
        : ["doc", "ppt", "xls"].includes(ext)
        ? isOle
        : ext === "rtf"
        ? buf.subarray(0, 5).toString("latin1") === "{\\rtf"
        : !buf.includes(0); // md / txt / html are text
  if (!ok) throw new AppError(MSG.fileMismatch);
}

/** Brands that mark an HEIF file (iPhone photos are "heic"). */
const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"];

/** Width x height of an HEIC picture, read before decoding it. Photos are stored as a grid of tiles, so take the largest size listed. */
async function heicPixels(file: string, signal: AbortSignal): Promise<number> {
  const { stdout } = await run({
    cmd: "ffprobe",
    args: [...INPUT_GUARD, "-v", "error", "-show_entries", "stream=width,height:stream_group=index,type:stream_group_components", "-of", "default=nw=1", file],
    timeoutMs: 30_000,
    signal,
  });
  const sizes = (key: string) => [...stdout.matchAll(new RegExp(`^${key}=(\\d+)$`, "gm"))].map((m) => Number(m[1]));
  return Math.max(0, ...sizes("width")) * Math.max(0, ...sizes("height"));
}

/** True if the file's own header says HEIC, whatever its name says. */
async function isHeicContent(file: string): Promise<boolean> {
  const buf = await head(file, 12);
  return buf.subarray(4, 8).toString("latin1") === "ftyp" && HEIF_BRANDS.includes(buf.subarray(8, 12).toString("latin1"));
}

async function sniffImage(file: string, ext: string, signal: AbortSignal): Promise<void> {
  // Go by the content: a HEIC photo saved as .jpg is still HEIC, and a .heic that is not HEIC is refused.
  const heic = await isHeicContent(file);
  if ((ext === "heic" || ext === "heif") && !heic) throw new AppError(MSG.fileMismatch);
  if (heic) {
    const pixels = await heicPixels(file, signal).catch(() => 0);
    if (pixels === 0) throw new AppError(MSG.fileMismatch); // ffprobe could not read a picture in it
    if (pixels > MAX_PIXELS) throw new AppError("this image is too large to process.");
    return;
  }
  if (ext === "bmp") {
    // sharp cannot read bmp; ffprobe can
    const probe = await ffprobe(file, signal).catch(() => null);
    if (probe?.videoCodec !== "bmp") throw new AppError(MSG.fileMismatch);
    return;
  }
  if (ext === "svg" && !(await head(file, 4096)).toString("utf8").includes("<svg")) throw new AppError(MSG.fileMismatch);
  try {
    await sharp(file, { limitInputPixels: MAX_PIXELS, ...(ext === "svg" ? { density: SVG_DPI } : {}) }).metadata();
  } catch (err) {
    if (/pixel limit/i.test((err as Error).message)) throw new AppError("this image is too large to process.");
    throw new AppError(MSG.fileMismatch);
  }
}

/** Returns the probe for audio/video so the caller does not probe twice. */
async function sniff(d: ConvertJobData, signal: AbortSignal): Promise<Probe | null> {
  const ext = extensionOf(d.inputPath);
  switch (d.category) {
    case "document":
      await sniffDocument(d.inputPath, ext);
      return null;
    case "image":
      await sniffImage(d.inputPath, ext, signal);
      return null;
    case "audio":
    case "video": {
      const probe = await ffprobe(d.inputPath, signal).catch((err) => {
        if (signal.aborted) throw err;
        throw new AppError(MSG.fileMismatch);
      });
      // video needs a picture unless only its sound is being kept
      const needsVideo = d.category === "video" && !isAudioFormat(d.format);
      if (needsVideo ? !probe.hasVideo : !probe.hasAudio) throw new AppError(MSG.fileMismatch);
      // a still picture renamed .mp4 has a "video" stream but no duration
      if (needsVideo && probe.duration === null) throw new AppError(MSG.fileMismatch);
      assertDuration(probe);
      return probe;
    }
  }
}

// ---------- runners ----------

async function convertMedia(d: ConvertJobData, probe: Probe, output: string, report: Report, signal: AbortSignal) {
  await runFfmpeg({
    input: d.inputPath,
    // copy the streams when they already fit the target container (fast, no quality loss)
    outputArgs: (probe.hasVideo && copyArgs(d.format, probe.videoCodec, probe.audioCodec)) || ffmpegOutputArgs(d.format),
    output,
    duration: probe.duration,
    report,
    signal,
  });
}

/** Sharp has no bmp codec, so bmp goes through ffmpeg on the way in and out. */
/**
 * iPhone photos are a grid of tiles. libheif's heif-convert puts them together; the ffmpeg in
 * the container would return a single tile. Without it (Windows dev), a newer ffmpeg does the job.
 */
async function decodeHeic(input: string, output: string, signal: AbortSignal): Promise<void> {
  try {
    await run({ cmd: "heif-convert", args: [input, output], signal });
  } catch (err) {
    if (!/is not installed/.test((err as Error).message)) throw err;
    return ffmpegImage(input, output, signal);
  }
  // a file holding several pictures comes out as name-1, name-2...: keep the first
  const first = output.replace(/\.png$/, "-1.png");
  if (fs.existsSync(first)) await fs.promises.rename(first, output);
}

async function ffmpegImage(input: string, output: string, signal: AbortSignal): Promise<void> {
  await runFfmpeg({ input, outputArgs: ["-frames:v", "1"], output, duration: null, report: () => {}, signal });
}

async function convertImage(d: ConvertJobData, dir: string, output: string, report: Report, signal: AbortSignal) {
  report({ pct: null, stage: "converting" });
  if ((GIF_VIDEO_OUTPUTS as readonly string[]).includes(d.format)) {
    // a gif becoming a video: ffmpeg reads every frame, sharp would only see the first
    const probe = await ffprobe(d.inputPath, signal);
    await runFfmpeg({ input: d.inputPath, outputArgs: ffmpegOutputArgs(d.format), output, duration: probe.duration, report, signal });
    return;
  }
  let source = d.inputPath;
  const heic = await isHeicContent(source);
  if (extensionOf(source) === "bmp" || heic) { // sharp cannot read these
    source = path.join(dir, "decoded.png");
    if (heic) await decodeHeic(d.inputPath, source, signal);
    else await ffmpegImage(d.inputPath, source, signal);
  }

  const inExt = extensionOf(source);
  // keep every frame only gif/webp -> gif/webp; any other output takes the first frame
  const animated = ["gif", "webp"].includes(inExt) && ["gif", "webp"].includes(d.format);
  let image = sharp(source, { limitInputPixels: MAX_PIXELS, animated, ...(inExt === "svg" ? { density: SVG_DPI } : {}) }).rotate(); // honour EXIF orientation
  const flat = d.format === "jpg" || d.format === "bmp" || d.format === "pdf";
  if (flat) image = image.flatten({ background: "#ffffff" }); // no alpha in jpg/bmp
  const quality = d.quality;

  switch (d.format) {
    case "jpg":
      await image.jpeg({ quality }).toFile(output);
      break;
    case "png":
      await image.png().toFile(output);
      break;
    case "webp":
      await image.webp({ quality }).toFile(output);
      break;
    case "avif":
      await image.avif({ quality }).toFile(output);
      break;
    case "gif":
      await image.gif().toFile(output);
      break;
    case "tiff":
      await image.tiff({ quality, compression: "lzw" }).toFile(output);
      break;
    case "pdf": {
      // a normalised picture on a single page, page as big as the picture
      const { data, info } = await image.png().toBuffer({ resolveWithObject: true });
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([info.width, info.height]);
      page.drawImage(await pdf.embedPng(data), { x: 0, y: 0, width: info.width, height: info.height });
      await fs.promises.writeFile(output, await pdf.save());
      break;
    }
    case "bmp": {
      const png = path.join(dir, "encoded.png");
      await image.png().toFile(png);
      await ffmpegImage(png, output, signal);
      break;
    }
    default:
      throw new Error(`no image settings for ${d.format}`);
  }
}

/** Returns the output path when it differs from `output` (a pdf with several pages becomes a zip). */
async function convertDocument(d: ConvertJobData, dir: string, output: string, title: string, report: Report, signal: AbortSignal): Promise<string | void> {
  // cwd is the (empty) output folder, so relative paths in the document find nothing
  const cwd = path.dirname(output);
  report({ pct: null, stage: "converting" });
  const inputExt = extensionOf(d.inputPath);
  if (inputExt === "pdf") {
    if (!(PDF_IMAGE_FORMATS as readonly string[]).includes(d.format)) throw new AppError("that format isn't available for this file.");
    return pdfToImages(d.inputPath, cwd, title, d.format as "jpg" | "png" | "webp", d.quality, report, signal);
  }
  const officeOnly = (OFFICE_ONLY as readonly string[]).includes(inputExt);
  if (inputExt === "doc" && (d.format === "docx" || d.format === "txt")) {
    report({ pct: null, stage: "processing" });
    await officeToPdf(d.inputPath, output, dir, signal, d.format);
    return;
  }
  if (officeOnly && d.format !== "pdf") throw new AppError("that format isn't available for this file.");
  // LibreOffice keeps the layout of Word, slides and sheets; pandoc + weasyprint cannot
  if (d.format === "pdf" && ((await findSoffice()) !== null && LIBREOFFICE_PDF_INPUTS.includes(inputExt))) {
    report({ pct: null, stage: "processing" });
    await officeToPdf(d.inputPath, output, dir, signal);
    return;
  }
  if (d.format !== "pdf") {
    await run({ cmd: "pandoc", args: pandocArgs(inputExt, d.format, d.inputPath, output, title, SAFE_FILTER), cwd, signal });
    return;
  }
  const html = path.join(dir, "document.html");
  await run({ cmd: "pandoc", args: pandocArgs(inputExt, "pdf", d.inputPath, html, title, SAFE_FILTER), cwd, signal });
  report({ pct: null, stage: "processing" });
  // data: only, so a document can't make the renderer fetch remote or local resources
  await run({ cmd: "weasyprint", args: ["--allowed-protocols", "data", html, output], signal });
}

export async function convert(
  job: Job<ConvertJobData>,
  signal: AbortSignal,
  log: (msg: string) => void,
): Promise<JobResult> {
  const d = job.data;
  const dir = await ensureJobDir(d.jobId);
  if (!isInside(jobDir(d.jobId), d.inputPath)) throw new Error("input path is outside the job folder");
  const report = progressReporter(job, (e) => log(`progress update failed: ${e.message}`));

  report({ pct: null, stage: "fetching" });
  const probe = await sniff(d, signal);

  // Outputs live in their own folder so they can never collide with the upload.
  const outDir = path.join(dir, "out");
  await fs.promises.mkdir(outDir, { recursive: true });
  const stem = sanitizeFilename(path.parse(d.originalName).name);
  const output = path.join(outDir, `${stem}.${d.format}`);

  const runners: Record<Category, () => Promise<string | void>> = {
    video: () => convertMedia(d, probe!, output, report, signal),
    audio: () => convertMedia(d, probe!, output, report, signal),
    image: () => convertImage(d, dir, output, report, signal),
    document: () => convertDocument(d, dir, output, stem, report, signal),
  };
  const produced = await runners[d.category]();

  report({ pct: null, stage: "finishing" });
  // the upload is no longer needed once the output exists
  await fs.promises.rm(d.inputPath, { force: true });
  return describeFile(dir, produced ?? output);
}
