import { config, PROBE_TIMEOUT_MS } from "./config";
import { detectTools } from "./tools";
import { run } from "../worker/run";
import { proxyArgs } from "./guardproxy";
import { cookieArgs } from "./ytdlp";

export const MAX_GALLERY_IMAGES = 50;

// gallery-dl also "works" on ordinary pages, where it returns every icon. Only ask it about post sites.
const GALLERY_HOSTS = ["x.com", "twitter.com", "instagram.com", "reddit.com", "redd.it", "pinterest.com", "pin.it", "tumblr.com", "imgur.com", "flickr.com"];

export function isGalleryLink(link: string): boolean {
  const host = new URL(link).hostname.toLowerCase();
  return GALLERY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Direct addresses in gallery-dl's list-only output: one per line, anything else (notes, errors) is ignored. */
export function parseGalleryOutput(out: string): string[] {
  const urls = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\/\S+$/.test(l));
  return [...new Set(urls)].slice(0, MAX_GALLERY_IMAGES);
}

export const isVideoFile = (link: string) => /\.(mp4|webm|mov|m4v|m3u8)$/i.test(new URL(link).pathname);

/** A gif by its address, a gif site, or X's preview frame for a gif. */
export function isGifLink(link: URL, thumbnail: string | null): boolean {
  const host = link.hostname.toLowerCase();
  return /\.gifv?$/i.test(link.pathname) || /(^|\.)(giphy|tenor)\.com$/.test(host) || !!thumbnail?.includes("/tweet_video_thumb/");
}

const VIDEO_PAGES = [
  /^vimeo\.com\/(.*\/)?\d+/,
  /^dailymotion\.com\/video\//,
  /^dai\.ly\/./,
  /^(m\.)?youtube\.com\/(watch|shorts\/|live\/)/,
  /^youtu\.be\/./,
  /^streamable\.com\/./,
  /^tiktok\.com\/@[^/]+\/video\//,
  /^twitch\.tv\/videos\//,
  /^clips\.twitch\.tv\/./,
  /^(m\.)?facebook\.com\/(watch|reel\/|[^/]+\/videos\/)/,
  /^fb\.watch\/./,
];

/** Is this post a video or gif? Then its pictures are only preview frames, and must not be offered as photos. */
export function isVideoPost(link: URL, found: string[]): boolean {
  const host = link.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "v.redd.it") return true;
  // video-only sites (a direct picture address on them, like a thumbnail file, is still a picture)
  if (VIDEO_PAGES.some((p) => p.test(host + link.pathname))) return true;
  if (host === "instagram.com" && /^\/(reels?|tv)\//.test(link.pathname)) return true;
  // X names its preview frames; a list with nothing but video files has no photos either
  return found.length > 0 && found.every((u) => isVideoFile(u) || /\/(ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(u));
}

/**
 * The pictures of a post or carousel (X, Instagram, Reddit...). gallery-dl only lists
 * the addresses; we download them ourselves so every fetch goes through the private-address guard.
 * Empty when gallery-dl is not installed or has nothing for this link.
 */
export async function galleryImages(link: string): Promise<string[]> {
  if (!isGalleryLink(link)) return [];
  if (!(await detectTools()).some((t) => t.name === "gallery-dl" && t.available)) return [];
  try {
    const { stdout } = await run({
      cmd: config.galleryDlPath,
      args: ["-g", "--range", `1-${MAX_GALLERY_IMAGES}`, ...cookieArgs(), ...(await proxyArgs()), "--", link],
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    return parseGalleryOutput(stdout);
  } catch {
    return []; // unsupported link or a blocked page: same as "nothing found", the picture-preview fallback follows
  }
}
