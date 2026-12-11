import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import sharp from "sharp";
import { AppError, MSG } from "../lib/errors";
import { ensureJobDir, extensionOf, isInside, jobDir, sanitizeFilename } from "../lib/files";
import { ffmpegOutputArgs, isAudioFormat, pandocArgs } from "../lib/formats";
import type { Category, ConvertJobData, JobProgress, JobResult } from "../lib/types";
import { run } from "./run";
import { describeFile, progressReporter } from "./shared";

type Report = (p: JobProgress) => void;

const SAFE_FILTER = path.join(import.meta.dirname, "pandoc-safe.lua");

interface Probe {
  duration: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
}

async function ffprobe(file: string, signal: AbortSignal): Promise<Probe> {
  const { stdout } = await run({
    cmd: "ffprobe",
    args: ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    timeoutMs: 30_000,
    signal,
  });
  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; disposition?: { attached_pic?: number } }>;
  };
  const streams = info.streams ?? [];
  // cover art in an mp3/m4a shows up as a video stream; it is not a video
  const video = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
  const duration = Number(info.format?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    hasVideo: video !== undefined,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    videoCodec: video?.codec_name ?? null,
  };
}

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
  const ok =
    ext === "docx" || ext === "epub" || ext === "odt"
      ? buf.subarray(0, 2).toString("latin1") === "PK" // all three are zip containers
      : ext === "rtf"
        ? buf.subarray(0, 5).toString("latin1") === "{\\rtf"
        : !buf.includes(0); // md / txt / html are text
  if (!ok) throw new AppError(MSG.fileMismatch);
}

async function sniffImage(file: string, ext: string, signal: AbortSignal): Promise<void> {
  if (ext === "bmp") {
    // sharp cannot read bmp; ffprobe can
    const probe = await ffprobe(file, signal).catch(() => null);
    if (probe?.videoCodec !== "bmp") throw new AppError(MSG.fileMismatch);
    return;
  }
  try {
    await sharp(file).metadata();
  } catch {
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
      return probe;
    }
  }
}

// ---------- runners ----------

async function convertMedia(d: ConvertJobData, probe: Probe, output: string, report: Report, signal: AbortSignal) {
  report({ pct: probe.duration === null ? null : 0, stage: "converting" });
  await run({
    cmd: "ffmpeg",
    args: [
      "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
      "-progress", "pipe:1", "-nostats",
      "-i", d.inputPath,
      ...ffmpegOutputArgs(d.format),
      output,
    ],
    signal,
    onLine(line, stream) {
      if (stream !== "stdout" || probe.duration === null) return;
      const m = /^out_time_us=(\d+)$/.exec(line); // "N/A" at the very start is ignored
      if (m?.[1]) {
        const pct = (Number(m[1]) / 1_000_000 / probe.duration) * 100;
        report({ pct: Math.min(Math.max(pct, 0), 99), stage: "converting" });
      }
    },
  });
}

/** Sharp has no bmp codec, so bmp goes through ffmpeg on the way in and out. */
async function ffmpegImage(input: string, output: string, signal: AbortSignal): Promise<void> {
  await run({
    cmd: "ffmpeg",
    args: ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i", input, "-frames:v", "1", output],
    signal,
  });
}

async function convertImage(d: ConvertJobData, dir: string, output: string, report: Report, signal: AbortSignal) {
  report({ pct: null, stage: "converting" });
  let source = d.inputPath;
  if (extensionOf(source) === "bmp") {
    source = path.join(dir, "decoded.png");
    await ffmpegImage(d.inputPath, source, signal);
  }

  let image = sharp(source).rotate(); // honour EXIF orientation
  const flat = d.format === "jpg" || d.format === "bmp";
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

async function convertDocument(d: ConvertJobData, dir: string, output: string, title: string, report: Report, signal: AbortSignal) {
  // cwd is the (empty) output folder, so relative paths in the document find nothing
  const cwd = path.dirname(output);
  report({ pct: null, stage: "converting" });
  const inputExt = extensionOf(d.inputPath);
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

  const runners: Record<Category, () => Promise<void>> = {
    video: () => convertMedia(d, probe!, output, report, signal),
    audio: () => convertMedia(d, probe!, output, report, signal),
    image: () => convertImage(d, dir, output, report, signal),
    document: () => convertDocument(d, dir, output, stem, report, signal),
  };
  await runners[d.category]();

  report({ pct: null, stage: "finishing" });
  // the upload is no longer needed once the output exists
  await fs.promises.rm(d.inputPath, { force: true });
  return describeFile(dir, output);
}
