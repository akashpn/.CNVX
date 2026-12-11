import { config, PROBE_TIMEOUT_MS } from "./config";
import { AppError } from "./errors";
import { run } from "../worker/run";
import type { ProbeResult } from "./types";
import { ytdlpBaseArgs } from "./ytdlp";

interface RawFormat {
  vcodec?: string | null;
  acodec?: string | null;
}

interface RawInfo {
  _type?: string;
  title?: string;
  thumbnail?: string;
  duration?: number;
  uploader?: string;
  channel?: string;
  extractor_key?: string;
  formats?: RawFormat[];
  vcodec?: string | null;
  acodec?: string | null;
  video_ext?: string | null;
  audio_ext?: string | null;
}

const has = (codec: string | null | undefined) => codec !== undefined && codec !== null && codec !== "none";

/** Ask yt-dlp what is at a (already validated) URL. Metadata only, nothing is downloaded. */
export async function probeUrl(url: URL): Promise<ProbeResult> {
  const { stdout } = await run({
    cmd: "yt-dlp",
    args: ["-J", "--skip-download", ...ytdlpBaseArgs(), "--", url.href],
    timeoutMs: PROBE_TIMEOUT_MS,
  });

  let info: RawInfo;
  try {
    info = JSON.parse(stdout) as RawInfo;
  } catch {
    throw new Error("unable to extract: unreadable metadata");
  }
  if (info._type === "playlist") throw new Error("unable to extract: playlist");

  if (info.duration !== undefined && info.duration > config.maxDurationMin * 60) {
    throw new AppError("this is longer than we allow.");
  }

  const formats = info.formats ?? [];
  // Direct file links have no format list or codecs, only video_ext / audio_ext.
  const hasVideo = formats.length > 0 ? formats.some((f) => has(f.vcodec)) : has(info.vcodec) || has(info.video_ext);
  const hasAudio = formats.length > 0 ? formats.some((f) => has(f.acodec)) : has(info.acodec) || has(info.audio_ext) || has(info.video_ext);

  return {
    title: info.title ?? url.hostname,
    thumbnail: info.thumbnail ?? null,
    duration: info.duration ?? null,
    uploader: info.uploader ?? info.channel ?? null,
    hasVideo,
    hasAudio,
    source: info.extractor_key ?? url.hostname,
  };
}
