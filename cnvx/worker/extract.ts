import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import sharp from "sharp";
import { config } from "../lib/config";
import { AppError } from "../lib/errors";
import { dirSize, ensureJobDir, sanitizeFilename } from "../lib/files";
import { copyArgs, ffmpegOutputArgs } from "../lib/formats";
import { FILE_TYPES } from "../lib/filelink";
import { galleryImages, isGifLink, isVideoFile } from "../lib/gallery";
import { MAX_GIF_SECONDS } from "../lib/probe";
import { safeGet } from "../lib/safefetch";
import { zipSync } from "fflate";
import { findImage } from "../lib/imagelink";
import type { ExtractJobData, JobProgress, JobResult } from "../lib/types";
import { validateUrl } from "../lib/validate";
import { proxyArgs } from "../lib/guardproxy";
import { ytdlpBaseArgs } from "../lib/ytdlp";
import { ffprobe, runFfmpeg } from "./ffmpeg";
import { run } from "./run";
import { describeFile, progressReporter } from "./shared";

const BEST_HEIGHT = 1080;
const OUTPUT_TEMPLATE = "%(title).150B [%(id)s].%(ext)s";
const RESULT_FILE = ".result";

function kindArgs(data: ExtractJobData): string[] {
  const format = data.format ?? "";
  switch (data.kind) {
    case "video": {
      // "best" stops at 1080p: 4K is several times the size, takes far longer to fetch, and has to be re-encoded for mp4
      const h = `[height<=${data.quality && data.quality !== "best" ? Number(data.quality) : BEST_HEIGHT}]`;
      // among equal resolutions prefer streams the target container takes as they are
      const prefer = format === "webm" ? "res,vcodec:vp9,acodec:opus" : format === "mkv" ? "res" : "res,vcodec:h264,acodec:aac";
      return ["-f", `bv*${h}+ba/b${h}/b`, "-S", prefer, "--merge-output-format", format === "mp4" ? "mp4" : "mkv"];
    }
    case "gif":
      // a gif is small and silent: no need for more than 480p
      return ["-f", "bv*[height<=480]+ba/b[height<=480]/b", "--merge-output-format", "mp4"];
    case "audio":
      return ["-f", "ba/b", "-x", "--audio-format", format, "--audio-quality", "0"];
    case "image":
    case "file":
      throw new Error("pictures and files are fetched without yt-dlp"); // see extractImage, extractFile
  }
}

export async function extract(
  job: Job<ExtractJobData>,
  signal: AbortSignal,
  log: (msg: string) => void,
): Promise<JobResult> {
  const data = job.data;
  const dir = await ensureJobDir(data.jobId);
  const resultFile = path.join(dir, RESULT_FILE);
  const report = progressReporter(job, (e) => log(`progress update failed: ${e.message}`));

  report({ pct: null, stage: "fetching" });
  // Checked again here: the job may have waited in the queue, and DNS can change meanwhile.
  await validateUrl(data.url);
  if (data.kind === "image") return extractImage(data, dir, report);
  if (data.kind === "file") return extractFile(data, dir, report);
  if ((data.kind === "gif" || data.kind === "video") && isGifLink(new URL(data.url), null)) {
    const gif = await readyGif(data.url, dir);
    if (gif) return describeFile(dir, data.kind === "video" ? await gifToVideo(gif, data.format ?? "mp4", report, signal) : gif);
  }

  const args = [
    "--newline",
    ...ytdlpBaseArgs(),
    ...(await proxyArgs()),
    "--restrict-filenames",
    "--max-filesize", `${config.maxExtractMb}M`,
    // several pieces at once, and smaller requests: much faster on throttled sites like YouTube
    "--concurrent-fragments", "4",
    "--http-chunk-size", "10M",
    "--match-filter", `duration<=?${config.maxDurationMin * 60}`,
    "-o", path.join(dir, OUTPUT_TEMPLATE),
    "--print-to-file", "after_move:filepath", resultFile,
    ...kindArgs(data),
    "--", data.url,
  ];

  // Real progress from yt-dlp's own lines. A video is usually two downloads
  // (video + audio); each fills 0-100, so overall = (finished streams + current) / total.
  let streams = 1;
  let started = 0;
  // streamed downloads ignore --max-filesize, so watch the folder too (two streams plus the merged file)
  const tooBig = new AbortController();
  const watch = setInterval(() => {
    void dirSize(dir).then((bytes) => bytes > config.maxExtractMb * 2 * 1024 * 1024 && tooBig.abort());
  }, 2000);
  let skipped: string | undefined; // yt-dlp exits 0 when it skips a video for its size or length
  await run({
    cmd: "yt-dlp",
    args,
    cwd: dir,
    signal: AbortSignal.any([signal, tooBig.signal]),
    onLine(line) {
      if (/larger than max-filesize|does not pass filter/.test(line)) skipped = line;
      const formats = /^\[info\] .*Downloading \d+ format\(s\): (.+)$/.exec(line);
      if (formats?.[1]) {
        streams = formats[1].split("+").length;
        return;
      }
      if (line.startsWith("[download] Destination:")) {
        started++;
        return;
      }
      const pct = /^\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
      if (pct?.[1] && started > 0) {
        const overall = ((started - 1 + Number(pct[1]) / 100) / Math.max(streams, started)) * 100;
        report({ pct: Math.min(overall, 99), stage: "downloading" });
        return;
      }
      if (/^\[(Merger|ExtractAudio|VideoRemuxer|VideoConvertor|ThumbnailsConvertor|Fixup\w*|EmbedThumbnail)\]/.test(line)) {
        report({ pct: null, stage: "processing" });
      }
    },
  })
    .catch((err) => {
      throw tooBig.signal.aborted ? new AppError("this is larger than we allow.") : err;
    })
    .finally(() => clearInterval(watch));
  if (skipped) throw new Error(skipped); // friendlyMessage turns it into "too large" or "too long"

  let output = await findOutput(dir, resultFile);
  if (data.kind === "video") {
    const file = path.resolve(dir, output);
    output = data.format === "mp4" ? await makeMp4Safe(file, report, signal) : data.format === "webm" ? await makeWebm(file, report, signal) : file;
  } else if (data.kind === "gif") {
    output = await makeGif(path.resolve(dir, output), report, signal);
  }

  report({ pct: null, stage: "finishing" });
  return describeFile(dir, output);
}

const MAX_PIXELS = 100_000_000;

/** A picture at a link (or the preview picture of a page): fetch it safely, check it is really an image, save it in the format asked for. */
async function extractImage(data: ExtractJobData, dir: string, report: (p: JobProgress) => void): Promise<JobResult> {
  const format = data.format && ["jpg", "png", "webp"].includes(data.format) ? data.format : "jpg";
  report({ pct: null, stage: "downloading" });
  // a post with several pictures: fetch each (through the guarded fetch) and zip them
  const pictures = (await galleryImages(data.url)).filter((u) => !isVideoFile(u));
  if (pictures.length > 0) {
    const done = await extractGallery(pictures, format, dir, report);
    if (done) return done;
  }
  const found = await findImage(data.url);

  report({ pct: null, stage: "processing" });
  let image;
  try {
    image = sharp(found.body, { limitInputPixels: MAX_PIXELS }).rotate(); // honour EXIF orientation
    await image.metadata(); // fails here if the bytes are not an image sharp can read
  } catch (err) {
    if (/pixel limit/i.test((err as Error).message)) throw new AppError("this image is too large to process.");
    throw new AppError("there's no image at that link.");
  }
  if (format === "jpg") image = image.flatten({ background: "#ffffff" }); // no transparency in jpg
  const name = sanitizeFilename(found.title ?? path.parse(found.url.pathname).name, "image");
  const output = path.join(dir, `${name}.${format}`);
  if (format === "jpg") await image.jpeg().toFile(output);
  else if (format === "png") await image.png().toFile(output);
  else await image.webp().toFile(output);

  report({ pct: null, stage: "finishing" });
  return describeFile(dir, output);
}

/** The gif of a link that already is one (or a gif site's page showing one), saved as it is. Null: let yt-dlp try. */
async function readyGif(link: string, dir: string): Promise<string | null> {
  const found = await findImage(link).catch(() => null);
  if (!found) return null;
  // gif sites may hand out the animation as webp; a still picture here is only a preview frame
  const image = sharp(found.body, { animated: true, limitInputPixels: MAX_PIXELS });
  const { format, pages = 1 } = await image.metadata().catch(() => ({ format: undefined, pages: 1 }));
  if (format !== "gif" && !(format === "webp" && pages > 1)) return null;
  const name = sanitizeFilename(found.title ?? path.parse(found.url.pathname).name, "animation");
  const output = path.join(dir, `${name}.gif`);
  if (format === "gif") await fs.promises.writeFile(output, found.body);
  else await image.gif().toFile(output);
  return output;
}

async function gifToVideo(file: string, format: string, report: (p: JobProgress) => void, signal: AbortSignal): Promise<string> {
  const probe = await ffprobe(file, signal);
  const out = path.join(path.dirname(file), `${path.parse(file).name}.${format}`);
  report({ pct: null, stage: "converting" });
  await runFfmpeg({ input: file, outputArgs: ffmpegOutputArgs(format), output: out, duration: probe.duration, report, signal });
  await fs.promises.rm(file, { force: true });
  return out;
}

async function toFormat(body: Buffer, format: string): Promise<Buffer> {
  let image = sharp(body, { limitInputPixels: MAX_PIXELS }).rotate();
  if (format === "jpg") image = image.flatten({ background: "#ffffff" }).jpeg();
  else image = format === "png" ? image.png() : image.webp();
  return image.toBuffer();
}

/** Save a post's pictures: one picture as a file, several as a zip. Null if none of the addresses was a readable picture. */
async function extractGallery(urls: string[], format: string, dir: string, report: (p: JobProgress) => void): Promise<JobResult | null> {
  const limit = config.maxExtractMb * 1024 * 1024;
  // converted pictures and the zip live in memory, so their total is capped (a png can be far bigger than its jpg)
  const memoryCap = config.maxUploadMb * 1024 * 1024;
  let total = 0;
  let held = 0;
  const files: Record<string, Uint8Array> = {};
  for (const [i, link] of urls.entries()) {
    report({ pct: (i / urls.length) * 95, stage: "downloading" });
    try {
      const got = await safeGet(link, (t) => (t.startsWith("image/") ? limit - total : null));
      total += got.body.length;
      const picture = await toFormat(got.body, format);
      held += picture.length;
      if (held > memoryCap) throw new AppError("this is larger than we allow.");
      files[`${String(Object.keys(files).length + 1).padStart(2, "0")}.${format}`] = picture;
    } catch (err) {
      // this one was not a usable picture: skip it, keep the rest
      if (err instanceof AppError && /larger than we allow/.test(err.message)) throw err;
    }
  }
  const names = Object.keys(files);
  if (names.length === 0) return null;
  report({ pct: null, stage: "processing" });
  const out = names.length === 1 ? path.join(dir, `image.${format}`) : path.join(dir, "images.zip");
  await fs.promises.writeFile(out, names.length === 1 ? files[names[0]!]! : zipSync(files, { level: 0 })); // already compressed pictures
  report({ pct: null, stage: "finishing" });
  return describeFile(dir, out);
}

/** A plain file at a link, saved as it is. Only types on the allowlist; the body goes straight to disk. */
async function extractFile(data: ExtractJobData, dir: string, report: (p: JobProgress) => void): Promise<JobResult> {
  report({ pct: null, stage: "downloading" });
  const part = path.join(dir, "download.part");
  const sink = fs.createWriteStream(part);
  try {
    const got = await safeGet(data.url, (t) => (FILE_TYPES[t] ? config.maxExtractMb * 1024 * 1024 : null), {
      sink,
      refusal: "we couldn't find media at that link.",
    });
    let stem = "file";
    try {
      stem = path.parse(decodeURIComponent(got.url.pathname.split("/").pop() ?? "")).name || stem;
    } catch {
      // a name that is not valid percent-encoding: keep "file"
    }
    const output = path.join(dir, `${sanitizeFilename(stem, "file")}.${FILE_TYPES[got.contentType]}`);
    await fs.promises.rename(part, output);
    report({ pct: null, stage: "finishing" });
    return describeFile(dir, output);
  } catch (err) {
    sink.destroy();
    await fs.promises.rm(part, { force: true });
    throw err;
  }
}

/** The file yt-dlp produced, as listed in its result file. */
async function findOutput(dir: string, resultFile: string): Promise<string> {
  let listed: string;
  try {
    listed = await fs.promises.readFile(resultFile, "utf8");
  } catch {
    throw new AppError("we couldn't find media at that link.");
  }
  const last = listed.split(/\r?\n/).filter(Boolean).pop();
  if (!last) throw new AppError("we couldn't find media at that link.");
  return last;
}

/** Same idea for webm: copy when the streams fit, else re-encode. yt-dlp delivered an mkv. */
async function makeWebm(file: string, report: (p: JobProgress) => void, signal: AbortSignal): Promise<string> {
  const probe = await ffprobe(file, signal);
  const out = path.join(path.dirname(file), `${path.parse(file).name}.webm`);
  report({ pct: null, stage: "processing" });
  await runFfmpeg({ input: file, outputArgs: copyArgs("webm", probe.videoCodec, probe.audioCodec) ?? ffmpegOutputArgs("webm"), output: out, duration: probe.duration, report, signal });
  await fs.promises.rm(file, { force: true });
  return out;
}

/** Turn the downloaded clip into a looping gif (12 fps, at most 480px wide). */
async function makeGif(file: string, report: (p: JobProgress) => void, signal: AbortSignal): Promise<string> {
  const probe = await ffprobe(file, signal);
  if (probe.duration !== null && probe.duration > MAX_GIF_SECONDS) throw new AppError("this is too long for a gif. try video instead.");
  const out = path.join(path.dirname(file), `${path.parse(file).name}.gif`);
  report({ pct: null, stage: "converting" });
  await runFfmpeg({ input: file, outputArgs: ffmpegOutputArgs("gif"), output: out, duration: probe.duration, report, signal });
  await fs.promises.rm(file, { force: true });
  return out;
}

/**
 * yt-dlp can merge any codec into mp4, but only h264 video with aac or mp3 audio
 * plays everywhere. Anything else is re-encoded by ffmpeg (video is copied when
 * it is already h264, so a sound-only fix is fast). Returns the final path.
 */
export async function makeMp4Safe(file: string, report: (p: JobProgress) => void, signal: AbortSignal): Promise<string> {
  const probe = await ffprobe(file, signal);
  const videoOk = probe.videoCodec === "h264";
  const audioOk = probe.audioCodec === null || probe.audioCodec === "aac" || probe.audioCodec === "mp3";
  const final = path.join(path.dirname(file), `${path.parse(file).name}.mp4`);
  if (videoOk && audioOk && file === final) return file;

  const fixed = path.join(path.dirname(file), `${path.parse(file).name}.fixed.mp4`);
  const outputArgs = videoOk && audioOk
    ? ["-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart"]
    : videoOk
    ? ["-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
    : ffmpegOutputArgs("mp4");
  report({ pct: null, stage: "processing" });
  await runFfmpeg({ input: file, outputArgs, output: fixed, duration: probe.duration, report, signal });
  await fs.promises.rm(file, { force: true });
  await fs.promises.rename(fixed, final);
  return final;
}
