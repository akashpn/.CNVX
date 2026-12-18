import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import sharp from "sharp";
import { config } from "../lib/config";
import { AppError } from "../lib/errors";
import { ensureJobDir, sanitizeFilename } from "../lib/files";
import { ffmpegOutputArgs } from "../lib/formats";
import { findImage } from "../lib/imagelink";
import type { ExtractJobData, JobProgress, JobResult } from "../lib/types";
import { validateUrl } from "../lib/validate";
import { ytdlpBaseArgs } from "../lib/ytdlp";
import { ffprobe, runFfmpeg } from "./ffmpeg";
import { run } from "./run";
import { describeFile, progressReporter } from "./shared";

const OUTPUT_TEMPLATE = "%(title).150B [%(id)s].%(ext)s";
const RESULT_FILE = ".result";

function kindArgs(data: ExtractJobData): string[] {
  const format = data.format ?? "";
  switch (data.kind) {
    case "video": {
      const h = data.quality && data.quality !== "best" ? `[height<=${Number(data.quality)}]` : "";
      return [
        "-f", `bv*${h}+ba/b${h}/b`,
        // among equal resolutions prefer h264 + aac so the mp4 plays everywhere
        "-S", "res,vcodec:h264,acodec:aac",
        "--merge-output-format", "mp4",
      ];
    }
    case "audio":
      return ["-f", "ba/b", "-x", "--audio-format", format, "--audio-quality", "0"];
    case "image":
      throw new Error("pictures are fetched without yt-dlp"); // see extractImage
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

  const args = [
    "--newline",
    ...ytdlpBaseArgs(),
    "--restrict-filenames",
    "--max-filesize", `${config.maxExtractMb}M`,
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
  await run({
    cmd: "yt-dlp",
    args,
    cwd: dir,
    signal,
    onLine(line) {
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
  });

  let output = await findOutput(dir, resultFile);
  if (data.kind === "video") output = await makeMp4Safe(path.resolve(dir, output), report, signal);

  report({ pct: null, stage: "finishing" });
  return describeFile(dir, output);
}

const MAX_PIXELS = 100_000_000;

/** A picture at a link (or the preview picture of a page): fetch it safely, check it is really an image, save it in the format asked for. */
async function extractImage(data: ExtractJobData, dir: string, report: (p: JobProgress) => void): Promise<JobResult> {
  report({ pct: null, stage: "downloading" });
  const found = await findImage(data.url);

  report({ pct: null, stage: "processing" });
  const format = data.format && ["jpg", "png", "webp"].includes(data.format) ? data.format : "jpg";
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

/**
 * yt-dlp can merge any codec into mp4, but only h264 video with aac or mp3 audio
 * plays everywhere. Anything else is re-encoded by ffmpeg (video is copied when
 * it is already h264, so a sound-only fix is fast). Returns the final path.
 */
export async function makeMp4Safe(file: string, report: (p: JobProgress) => void, signal: AbortSignal): Promise<string> {
  const probe = await ffprobe(file, signal);
  const videoOk = probe.videoCodec === "h264";
  const audioOk = probe.audioCodec === null || probe.audioCodec === "aac" || probe.audioCodec === "mp3";
  if (videoOk && audioOk) return file;

  const fixed = path.join(path.dirname(file), `${path.parse(file).name}.fixed.mp4`);
  const outputArgs = videoOk
    ? ["-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
    : ffmpegOutputArgs("mp4");
  report({ pct: null, stage: "processing" });
  await runFfmpeg({ input: file, outputArgs, output: fixed, duration: probe.duration, report, signal });
  await fs.promises.rm(file, { force: true });
  const final = file; // keep the name yt-dlp chose
  await fs.promises.rename(fixed, final);
  return final;
}
