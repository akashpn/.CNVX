import { config } from "./config";
import { EXTRACT_FORMATS, FFMPEG_REQUIRES, QUALITIES } from "./formats";
import { detectEncoders, detectTools } from "./tools";
import type { Category, ExtractKind } from "./types";
import { EXTENSIONS, OUTPUT_FORMATS } from "./validate";

export interface Capabilities {
  extract: { available: boolean; formats: Record<ExtractKind, readonly string[]>; qualities: readonly string[] };
  convert: { formats: Record<Category, readonly string[]>; extensions: Record<Category, readonly string[]> };
  limits: { maxUploadMb: number; maxDurationMin: number; fileTtlMin: number };
}

/** What this machine can actually do, from the tools and encoders found on it. */
export async function getCapabilities(): Promise<Capabilities> {
  const [tools, encoders] = await Promise.all([detectTools(), detectEncoders()]);
  const has = (name: string) => tools.some((t) => t.name === name && t.available);
  const ffmpeg = has("ffmpeg") && has("ffprobe");

  const ffmpegOk = (format: string) => ffmpeg && (FFMPEG_REQUIRES[format] ?? []).every((e) => encoders.has(e));
  const pandocOk = (format: string) => has("pandoc") && (format !== "pdf" || has("weasyprint"));

  const convert: Record<Category, readonly string[]> = {
    video: OUTPUT_FORMATS.video.filter(ffmpegOk),
    audio: OUTPUT_FORMATS.audio.filter(ffmpegOk),
    // sharp ships with the app; only bmp needs ffmpeg
    image: OUTPUT_FORMATS.image.filter((f) => f !== "bmp" || ffmpegOk(f)),
    document: OUTPUT_FORMATS.document.filter(pandocOk),
  };

  // yt-dlp merges video, converts audio and converts thumbnails through ffmpeg
  const ytdlp = has("yt-dlp") && ffmpeg;
  const extractFormats: Record<ExtractKind, readonly string[]> = {
    video: ytdlp ? EXTRACT_FORMATS.video : [],
    audio: ytdlp ? EXTRACT_FORMATS.audio.filter(ffmpegOk) : [],
    image: ytdlp ? EXTRACT_FORMATS.image : [],
  };

  return {
    extract: { available: ytdlp, formats: extractFormats, qualities: QUALITIES },
    convert: { formats: convert, extensions: EXTENSIONS },
    limits: { maxUploadMb: config.maxUploadMb, maxDurationMin: config.maxDurationMin, fileTtlMin: config.fileTtlMin },
  };
}
