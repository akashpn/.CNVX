import { config, PROBE_TIMEOUT_MS } from "./config";
import { AppError, explainWalled, friendlyMessage, MSG } from "./errors";
import { run } from "../worker/run";
import type { ExtractKind, ProbeResult } from "./types";
import { FILE_TYPES } from "./filelink";
import { limiter } from "./limit";
import { proxyArgs } from "./guardproxy";
import { galleryImages, isGifLink, isVideoFile, isVideoPost } from "./gallery";
import { contentTypeOf, findImage, isMediaType } from "./imagelink";
import { ytdlpBaseArgs } from "./ytdlp";

export const MAX_GIF_SECONDS = 60;

/** A clip can be a gif if it has video and is short. Unknown length is allowed: the worker measures the real one. */
export function canBeGif(hasVideo: boolean, duration: number | null | undefined): boolean {
  return hasVideo && (duration == null || duration <= MAX_GIF_SECONDS);
}

// The page probes a link, then the extract route probes it again: asking the site twice costs seconds.
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; result: ProbeResult }>();
// each check can start yt-dlp and gallery-dl (about 100 MB each) and the server has 1 GB
const probeSlot = limiter(3, 20);

interface RawFormat {
  vcodec?: string | null;
  acodec?: string | null;
  video_ext?: string | null;
  audio_ext?: string | null;
}

interface RawInfo {
  /** yt-dlp sets this when the link is a plain file and not a page on a known site. */
  direct?: boolean;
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

/**
 * What is at a (already validated) link? Video and audio are asked of yt-dlp. If there
 * is none, the link may be a picture, or a page with one (Instagram, Reddit, a plain
 * .jpg). Metadata only, nothing big is downloaded. A link that has video never offers images.
 */
export async function probeUrl(url: URL): Promise<ProbeResult> {
  const hit = cache.get(url.href);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  let result = await probeSlot(() => probeFresh(url)).catch((err) => {
    throw explainWalled(url, err);
  });
  if (isGifLink(url, result.thumbnail)) result = { ...result, hasVideo: true, hasAudio: false, kinds: ["gif", "video"], count: undefined };
  cache.set(url.href, { at: Date.now(), result });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!); // oldest first
  return result;
}

async function probeFresh(url: URL): Promise<ProbeResult> {
  let mediaError: unknown;
  let media: { result: ProbeResult; direct: boolean } | undefined;
  try {
    media = await probeMedia(url);
  } catch (err) {
    mediaError = err;
  }
  // yt-dlp calls every plain file link "a direct video", even a .png, so for those the
  // link's real content type decides. Pages that merely contain a video are not checked: video wins.
  const mayBePicture = !media || !(media.result.hasVideo || media.result.hasAudio) || media.direct;
  if (media && !mayBePicture) return media.result;
  // a post or carousel: gallery-dl lists its pictures
  // (skipped for a plain file link: gallery-dl would just list the file itself)
  const listed = media?.direct ? [] : await galleryImages(url.href);
  if (isVideoPost(url, listed)) throw videoFailed(mediaError);
  const pictures = listed.filter((u) => !isVideoFile(u));
  if (pictures.length > 0) {
    return {
      title: fileNameOf(new URL(pictures[0]!)) ?? url.hostname,
      thumbnail: pictures[0]!,
      duration: null,
      uploader: null,
      hasVideo: false,
      hasAudio: false,
      kinds: ["image"],
      count: pictures.length,
      source: url.hostname,
    };
  }
  try {
    const img = await findImage(url.href, false);
    if (isVideoPost(url, [img.url.href])) throw videoFailed(mediaError);
    return {
      title: img.title ?? fileNameOf(img.url) ?? url.hostname,
      thumbnail: img.url.href,
      duration: null,
      uploader: null,
      hasVideo: false,
      hasAudio: false,
      kinds: ["image"],
      source: url.hostname,
    };
  } catch (imageError) {
    if (imageError instanceof VideoFailed) throw imageError;
    const file = await fileProbe(url);
    if (file) return file;
    if (media && (media.result.hasVideo || media.result.hasAudio)) {
      // A plain file link: yt-dlp assumes every one is a video, even a .pdf or .json. Trust it only if the server says it is media.
      if (media.direct) {
        const type = await contentTypeOf(url.href).catch(() => "");
        if (type && !isMediaType(type)) throw new AppError("we couldn't find media at that link.");
      }
      return media.result;
    }
    // nothing there either. yt-dlp's reason, if it is a useful one; else why the page could not be read
    if (mediaError && friendlyMessage(mediaError) !== MSG.generic) throw mediaError;
    throw imageError instanceof AppError ? imageError : new AppError("we couldn't find media at that link.");
  }
}

class VideoFailed extends AppError {}

/** Say why the video could not be had, if yt-dlp gave a reason worth repeating. */
function videoFailed(mediaError: unknown): AppError {
  const reason = mediaError ? friendlyMessage(mediaError) : MSG.generic;
  return new VideoFailed(reason === MSG.generic ? "we couldn't get the video from that link. try again later." : reason);
}

/** A plain pdf, document or sheet at the link (decided by its content type), or null. */
async function fileProbe(url: URL): Promise<ProbeResult | null> {
  const type = await contentTypeOf(url.href).catch(() => "");
  if (!FILE_TYPES[type]) return null;
  return {
    title: fileNameOf(url) ?? url.hostname,
    thumbnail: null,
    duration: null,
    uploader: null,
    hasVideo: false,
    hasAudio: false,
    kinds: ["file"],
    source: url.hostname,
  };
}

function fileNameOf(url: URL): string | null {
  try {
    return decodeURIComponent(url.pathname.split("/").pop() ?? "") || null;
  } catch {
    return null; // a name that is not valid percent-encoding
  }
}

async function probeMedia(url: URL): Promise<{ result: ProbeResult; direct: boolean }> {
  const { stdout } = await run({
    cmd: "yt-dlp",
    args: ["-J", "--skip-download", ...ytdlpBaseArgs(), ...(await proxyArgs()), "--", url.href],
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
  // A plain file link (a bare .mp4) lists its format with no codecs, only an extension, so
  // fall back to the extension, and assume a video file has sound.
  const fmtVideo = (f: RawFormat) => has(f.vcodec) || has(f.video_ext);
  const fmtAudio = (f: RawFormat) => has(f.acodec) || has(f.audio_ext) || (f.vcodec == null && f.acodec == null && has(f.video_ext));
  const hasVideo = formats.length > 0 ? formats.some(fmtVideo) : fmtVideo(info);
  const hasAudio = formats.length > 0 ? formats.some(fmtAudio) : fmtAudio(info);
  // short clips (X, Reddit, Tenor gifs) can also be saved as a looping gif
  const gif = canBeGif(hasVideo, info.duration);
  const kinds: ExtractKind[] = [...(hasVideo ? ["video" as const] : []), ...(hasAudio ? ["audio" as const] : []), ...(gif ? ["gif" as const] : [])];

  return {
    direct: info.direct === true,
    result: {
      title: info.title ?? url.hostname,
      thumbnail: info.thumbnail ?? null,
      duration: info.duration ?? null,
      uploader: info.uploader ?? info.channel ?? null,
      hasVideo,
      hasAudio,
      kinds,
      source: info.extractor_key ?? url.hostname,
    },
  };
}
