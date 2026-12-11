import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import { config } from "../lib/config";
import { AppError } from "../lib/errors";
import { ensureJobDir, extensionOf, isInside } from "../lib/files";
import { mimeForExtension } from "../lib/formats";
import type { ExtractJobData, ExtractKind, JobProgress, JobResult } from "../lib/types";
import { ytdlpBaseArgs } from "../lib/ytdlp";
import { run } from "./run";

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
      return ["--skip-download", "--write-thumbnail", "--convert-thumbnails", "jpg"];
  }
}

/** Report progress only when something visible changed. */
function progressReporter(job: Job, onError: (err: Error) => void) {
  let last = "";
  return (p: JobProgress) => {
    const key = `${p.stage}:${p.pct === null ? "-" : Math.floor(p.pct)}`;
    if (key === last) return;
    last = key;
    job.updateProgress(p).catch(onError);
  };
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

  report({ pct: null, stage: "finishing" });
  return describeFile(dir, await findOutput(dir, resultFile, data.kind));
}

/**
 * The file yt-dlp produced. Downloads list it in the result file; thumbnail-only
 * runs skip that step, so the one converted jpg in the job folder is the output.
 */
async function findOutput(dir: string, resultFile: string, kind: ExtractKind): Promise<string> {
  if (kind === "image") {
    const jpg = (await fs.promises.readdir(dir)).find((n) => extensionOf(n) === "jpg");
    if (!jpg) throw new AppError("there's no image to extract from that link.");
    return path.join(dir, jpg);
  }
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

async function describeFile(dir: string, reported: string): Promise<JobResult> {
  const file = path.resolve(dir, reported);
  if (!isInside(dir, file)) throw new Error("yt-dlp reported a path outside the job folder");
  const { size } = await fs.promises.stat(file);
  return { path: file, name: path.basename(file), mime: mimeForExtension(extensionOf(file)), size };
}
