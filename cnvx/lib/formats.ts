import type { ExtractKind } from "./types";

export const QUALITIES = ["best", "1080", "720", "480"] as const;

/** Output formats for extract. The first entry of each kind is the default. */
export const EXTRACT_FORMATS: Record<ExtractKind, readonly string[]> = {
  video: ["mp4"],
  audio: ["mp3", "m4a", "opus", "wav", "flac"],
  image: ["jpg"],
};

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  opus: "audio/ogg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

export function mimeForExtension(ext: string): string {
  return MIME[ext.toLowerCase()] ?? "application/octet-stream";
}
