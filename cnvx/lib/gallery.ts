import { config, PROBE_TIMEOUT_MS } from "./config";
import { detectTools } from "./tools";
import { run } from "../worker/run";
import { cookieArgs } from "./ytdlp";

export const MAX_GALLERY_IMAGES = 50;

/** Direct addresses in gallery-dl's list-only output: one per line, anything else (notes, errors) is ignored. */
export function parseGalleryOutput(out: string): string[] {
  const urls = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\/\S+$/.test(l));
  return [...new Set(urls)].slice(0, MAX_GALLERY_IMAGES);
}

/**
 * The pictures of a post or carousel (X, Instagram, Reddit...). gallery-dl only lists
 * the addresses; we download them ourselves so every fetch goes through the private-address guard.
 * Empty when gallery-dl is not installed or has nothing for this link.
 */
export async function galleryImages(link: string): Promise<string[]> {
  if (!(await detectTools()).some((t) => t.name === "gallery-dl" && t.available)) return [];
  try {
    const { stdout } = await run({
      cmd: config.galleryDlPath,
      args: ["-g", "--range", `1-${MAX_GALLERY_IMAGES}`, ...cookieArgs(), "--", link],
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    return parseGalleryOutput(stdout);
  } catch {
    return []; // unsupported link or a blocked page: same as "nothing found", the picture-preview fallback follows
  }
}
