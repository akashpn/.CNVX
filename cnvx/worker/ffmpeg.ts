import { config } from "../lib/config";
import { AppError, MSG } from "../lib/errors";
import type { JobProgress } from "../lib/types";
import { run } from "./run";

// Media files can contain playlists that point at other files or urls. Input is
// restricted to plain local files so an upload can't make ffmpeg read or fetch anything else.
// The demuxer list keeps out hls, concat and dash: a playlist renamed to .mp4 could otherwise read local files.
const DEMUXERS = "mov,matroska,avi,flv,asf,mpeg,mpegts,mp3,aac,wav,flac,ogg,aiff,gif,image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe";
export const INPUT_GUARD = ["-protocol_whitelist", "file", "-format_whitelist", DEMUXERS] as const;

export interface Probe {
  duration: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
}

export async function ffprobe(file: string, signal?: AbortSignal): Promise<Probe> {
  const { stdout } = await run({
    cmd: "ffprobe",
    args: [...INPUT_GUARD, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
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
  const audio = streams.find((s) => s.codec_type === "audio");
  const duration = Number(info.format?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    hasVideo: video !== undefined,
    hasAudio: audio !== undefined,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
  };
}

/** Throws when a probed file is longer than MAX_DURATION_MIN. */
export function assertDuration(probe: Probe): void {
  if (probe.duration !== null && probe.duration > config.maxDurationMin * 60) {
    throw new AppError(MSG.tooLong(config.maxDurationMin));
  }
}

export interface FfmpegOptions {
  input: string;
  /** Everything between -i and the output path (stream maps, encoders). */
  outputArgs: readonly string[];
  output: string;
  /** Seconds of input, for real percentages. Null = indeterminate. */
  duration: number | null;
  report: (p: JobProgress) => void;
  signal: AbortSignal;
}

/**
 * Run ffmpeg with real progress (-progress out_time_us / duration). The run is
 * stopped if the output grows past MAX_EXTRACT_MB, so a small upload can't fill the disk.
 */
export async function runFfmpeg(o: FfmpegOptions): Promise<void> {
  const maxBytes = config.maxExtractMb * 1024 * 1024;
  const guard = new AbortController();
  const onAbort = () => guard.abort(o.signal.reason);
  if (o.signal.aborted) onAbort();
  o.signal.addEventListener("abort", onAbort, { once: true });
  let tooBig = false;

  o.report({ pct: o.duration === null ? null : 0, stage: "converting" });
  try {
    await run({
      cmd: "ffmpeg",
      args: [
        "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
        "-progress", "pipe:1", "-nostats",
        ...INPUT_GUARD, "-i", o.input,
        ...o.outputArgs,
        o.output,
      ],
      signal: guard.signal,
      onLine(line, stream) {
        if (stream !== "stdout") return;
        const size = /^total_size=(\d+)$/.exec(line);
        if (size?.[1] && Number(size[1]) > maxBytes) {
          tooBig = true;
          guard.abort();
          return;
        }
        const time = /^out_time_us=(\d+)$/.exec(line); // "N/A" at the very start is ignored
        if (time?.[1] && o.duration !== null) {
          const pct = (Number(time[1]) / 1_000_000 / o.duration) * 100;
          o.report({ pct: Math.min(Math.max(pct, 0), 99), stage: "converting" });
        }
      },
    });
  } catch (err) {
    if (tooBig) throw new AppError(MSG.outputTooLarge);
    throw err;
  } finally {
    o.signal.removeEventListener("abort", onAbort);
  }
}
