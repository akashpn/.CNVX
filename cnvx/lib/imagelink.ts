import { config } from "./config";
import { AppError } from "./errors";
import { safeGet } from "./safefetch";

const MAX_PAGE_BYTES = 2 * 1024 * 1024;

const NAMED: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };

/** Turn &amp; &quot; &#064; &#x2022; and friends back into characters. */
export const decodeEntities = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    const code = dec !== undefined ? Number(dec) : hex !== undefined ? parseInt(hex, 16) : undefined;
    if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    return NAMED[name!.toLowerCase()] ?? whole;
  });

/** The value of one attribute inside a tag, quoted either way. */
function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

/** The picture a web page offers for link previews (og:image, twitter:image), made into a full address. */
export function previewImage(html: string, base: URL): { image: URL; title: string | null } | null {
  let image: string | null = null;
  let title: string | null = null;
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    const content = attr(tag, "content");
    if (!content) continue;
    if ((key === "og:image" || key === "og:image:url" || key === "og:image:secure_url") && !image) image = content;
    else if (key === "twitter:image" && !image) image = content;
    else if (key === "og:title" && !title) title = content;
  }
  if (!image) return null;
  try {
    const url = new URL(image, base);
    return url.protocol === "http:" || url.protocol === "https:" ? { image: url, title } : null;
  } catch {
    return null;
  }
}

export interface FoundImage {
  /** The image's own address. */
  url: URL;
  title: string | null;
  body: Buffer;
  contentType: string;
}

const isImageType = (type: string) => type.startsWith("image/");

/** The content type a link answers with, read from the headers only (nothing is downloaded). */
export async function contentTypeOf(link: string): Promise<string> {
  return (await safeGet(link, () => 0)).contentType;
}

/** True for what a plain file link can be if it is really media (not a pdf, json, text, zip...). */
export const isMediaType = (type: string) =>
  /^(video|audio)\//.test(type) || type === "application/octet-stream" || type === "binary/octet-stream" || /ogg|mpegurl|mp4/.test(type);

/**
 * Get the picture behind a link: the link may be the image itself, or a page
 * whose preview image we fetch. Every fetch is checked against private addresses.
 */
export async function findImage(link: string, download = true): Promise<FoundImage> {
  // when only checking (download = false) an image is confirmed from its headers, not downloaded
  const imageLimit = download ? config.maxExtractMb * 1024 * 1024 : 0;
  const first = await safeGet(link, (t) => (isImageType(t) ? imageLimit : t === "text/html" || t === "application/xhtml+xml" ? MAX_PAGE_BYTES : null));
  if (isImageType(first.contentType)) {
    return { url: first.url, title: null, body: first.body, contentType: first.contentType };
  }

  const found = previewImage(first.body.toString("utf8"), first.url);
  if (!found) throw new AppError("there's no image at that link.");
  const img = await safeGet(found.image.href, (t) => (isImageType(t) ? imageLimit : null));
  return { url: img.url, title: found.title, body: img.body, contentType: img.contentType };
}
