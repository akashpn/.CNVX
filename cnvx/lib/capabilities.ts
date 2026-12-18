import { config } from "./config";
import { EXTRACT_FORMATS, GIF_VIDEO_OUTPUTS, FFMPEG_REQUIRES, LIBREOFFICE_PDF_INPUTS, OFFICE_ONLY, PDF_IMAGE_FORMATS, QUALITIES } from "./formats";
import { detectEncoders, detectTools } from "./tools";
import type { Category, ExtractKind } from "./types";
import { EXTENSIONS, OUTPUT_FORMATS } from "./validate";

export interface Capabilities {
  extract: { available: boolean; formats: Record<ExtractKind, readonly string[]>; qualities: readonly string[] };
  convert: {
    formats: Record<Category, readonly string[]>;
    extensions: Record<Category, readonly string[]>;
    /** For each document type, the outputs it can become on this machine. The UI shows these after a file is picked. */
    documentOutputs: Record<string, readonly string[]>;
    /** Video formats a gif can become. */
    gifToVideo: readonly string[];
  };
  limits: { maxUploadMb: number; maxDurationMin: number; fileTtlMin: number };
}

/** What this machine can actually do, from the tools and encoders found on it. */
export async function getCapabilities(): Promise<Capabilities> {
  const [tools, encoders] = await Promise.all([detectTools(), detectEncoders()]);
  const has = (name: string) => tools.some((t) => t.name === name && t.available);
  const ffmpeg = has("ffmpeg") && has("ffprobe");

  const ffmpegOk = (format: string) => ffmpeg && (FFMPEG_REQUIRES[format] ?? []).every((e) => encoders.has(e));
  const libreoffice = has("libreoffice");
  const pandocFormats = has("pandoc") ? OUTPUT_FORMATS.document.filter((f) => f !== "pdf") : [];

  // Per document type. Slides and sheets (and old .doc) can only be read by LibreOffice, so they can only become PDF.
  const documentOutputs: Record<string, readonly string[]> = {};
  for (const ext of EXTENSIONS.document) {
    if (ext === "pdf") {
      documentOutputs[ext] = PDF_IMAGE_FORMATS; // rendered in-process, needs nothing installed
      continue;
    }
    if ((OFFICE_ONLY as readonly string[]).includes(ext)) {
      documentOutputs[ext] = libreoffice ? (ext === "doc" ? ["pdf", "docx", "txt"] : ["pdf"]) : [];
      continue;
    }
    const pdf = (LIBREOFFICE_PDF_INPUTS.includes(ext) && libreoffice) || (has("pandoc") && has("weasyprint"));
    documentOutputs[ext] = [...pandocFormats, ...(pdf ? ["pdf"] : [])];
  }

  const convert: Record<Category, readonly string[]> = {
    video: OUTPUT_FORMATS.video.filter(ffmpegOk),
    audio: OUTPUT_FORMATS.audio.filter(ffmpegOk),
    // sharp ships with the app; only bmp needs ffmpeg
    image: OUTPUT_FORMATS.image.filter((f) => f !== "bmp" || ffmpegOk(f)),
    document: OUTPUT_FORMATS.document.filter((f) => Object.values(documentOutputs).some((outs) => outs.includes(f))),
  };

  // yt-dlp merges video, converts audio and converts thumbnails through ffmpeg
  const ytdlp = has("yt-dlp") && ffmpeg;
  const extractFormats: Record<ExtractKind, readonly string[]> = {
    video: ytdlp ? EXTRACT_FORMATS.video.filter((f) => f !== "webm" || ffmpegOk("webm")) : [],
    audio: ytdlp ? EXTRACT_FORMATS.audio.filter(ffmpegOk) : [],
    gif: ytdlp && ffmpegOk("gif") ? EXTRACT_FORMATS.gif : [],
    file: EXTRACT_FORMATS.file, // fetched in-process, needs no tool
    image: EXTRACT_FORMATS.image, // fetched and converted with sharp, no extra tool needed
  };

  return {
    extract: { available: ytdlp, formats: extractFormats, qualities: QUALITIES },
    convert: {
      formats: convert,
      // sharp cannot read iPhone (heic) photos, ffmpeg does it for us
      extensions: ffmpeg ? EXTENSIONS : { ...EXTENSIONS, image: EXTENSIONS.image.filter((e) => e !== "heic" && e !== "heif") },
      documentOutputs,
      gifToVideo: GIF_VIDEO_OUTPUTS.filter(ffmpegOk),
    },
    limits: { maxUploadMb: config.maxUploadMb, maxDurationMin: config.maxDurationMin, fileTtlMin: config.fileTtlMin },
  };
}
