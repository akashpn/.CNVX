import type { ExtractKind } from "./types";

export const QUALITIES = ["best", "1080", "720", "480"] as const;

/** Output formats for extract. The first entry of each kind is the default. */
export const EXTRACT_FORMATS: Record<ExtractKind, readonly string[]> = {
  video: ["mp4", "mkv", "webm"],
  audio: ["mp3", "m4a", "opus", "wav", "flac"],
  gif: ["gif"], // a short clip as a looping gif
  image: ["jpg", "png", "webp"], // pictures found at a link; never offered for a video link
  file: ["original"], // a plain file link (pdf, docx...) saved as it is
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
  avif: "image/avif",
  tiff: "image/tiff",
  bmp: "image/bmp",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  html: "text/html; charset=utf-8",
  epub: "application/epub+zip",
  md: "text/markdown; charset=utf-8",
  zip: "application/zip",
  rtf: "application/rtf",
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeForExtension(ext: string): string {
  return MIME[ext.toLowerCase()] ?? "application/octet-stream";
}

// ---------- convert: ffmpeg ----------

const H264_AAC = [
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
  // yuv420p needs even dimensions
  "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
  "-c:a", "aac", "-b:a", "160k",
];

/** Encoder settings per output format (video containers, then audio-only). */
const FFMPEG_VIDEO: Record<string, readonly string[]> = {
  mp4: [...H264_AAC, "-movflags", "+faststart"],
  mkv: H264_AAC,
  mov: [...H264_AAC, "-movflags", "+faststart"],
  webm: ["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt", "yuv420p", "-c:v", "libvpx-vp9", "-crf", "34", "-b:v", "0", "-row-mt", "1", "-tile-columns", "2", "-deadline", "realtime", "-cpu-used", "6", "-c:a", "libopus", "-b:a", "128k"],
  avi: ["-c:v", "mpeg4", "-q:v", "5", "-c:a", "libmp3lame", "-q:a", "4"],
  gif: ["-an", "-vf", "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"],
};

const FFMPEG_AUDIO: Record<string, readonly string[]> = {
  mp3: ["-c:a", "libmp3lame", "-q:a", "2"],
  aac: ["-c:a", "aac", "-b:a", "192k"],
  m4a: ["-c:a", "aac", "-b:a", "192k"],
  wav: ["-c:a", "pcm_s16le"],
  flac: ["-c:a", "flac"],
  ogg: ["-c:a", "libvorbis", "-q:a", "5"],
  opus: ["-c:a", "libopus", "-b:a", "128k"],
};

/** A gif can also become a video: these play everywhere and are far smaller. */
export const GIF_VIDEO_OUTPUTS = ["mp4", "webm"] as const;

/** Codecs each container takes as they are, so the file can be copied instead of re-encoded. */
const COPY_OK: Record<string, { video: string[]; audio: string[] }> = {
  mp4: { video: ["h264"], audio: ["aac", "mp3"] },
  mov: { video: ["h264"], audio: ["aac", "mp3"] },
  mkv: { video: ["h264", "hevc", "vp8", "vp9", "av1"], audio: ["aac", "mp3", "opus", "vorbis", "flac", "ac3"] },
  webm: { video: ["vp8", "vp9", "av1"], audio: ["opus", "vorbis"] },
};

/** ffmpeg args that copy the streams into `format`, or null when a codec doesn't fit and the file must be re-encoded. */
export function copyArgs(format: string, videoCodec: string | null, audioCodec: string | null): string[] | null {
  const ok = COPY_OK[format];
  if (!ok || !videoCodec || !ok.video.includes(videoCodec)) return null;
  if (audioCodec !== null && !ok.audio.includes(audioCodec)) return null;
  // shortcut: 10-bit or 4:4:4 h264 is copied too, upgrade by also checking pix_fmt if odd players complain
  return ["-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", ...(format === "mp4" || format === "mov" ? ["-movflags", "+faststart"] : [])];
}

export function isAudioFormat(format: string): boolean {
  return format in FFMPEG_AUDIO;
}

/** Stream selection + encoder args for ffmpeg (everything between -i and the output path). */
export function ffmpegOutputArgs(format: string): string[] {
  const audio = FFMPEG_AUDIO[format];
  // -vn / explicit maps drop cover art and subtitle streams
  if (audio) return ["-vn", "-map", "0:a:0", ...audio];
  const video = FFMPEG_VIDEO[format];
  if (!video) throw new Error(`no ffmpeg settings for ${format}`);
  return ["-map", "0:v:0", ...(format === "gif" ? [] : ["-map", "0:a:0?"]), ...video];
}

// ---------- convert: pandoc ----------

const PANDOC_READER: Record<string, string> = {
  docx: "docx",
  md: "markdown",
  txt: "markdown",
  html: "html",
  htm: "html",
  epub: "epub",
  odt: "odt",
  rtf: "rtf",
};

const PANDOC_WRITER: Record<string, string> = {
  pdf: "html5", // rendered to pdf by weasyprint in a second step
  docx: "docx",
  txt: "plain",
  html: "html5",
  epub: "epub3",
  md: "gfm",
  rtf: "rtf",
};

// The docx and epub writers read pandoc's own data files, which --sandbox blocks.
const NEEDS_DATA_FILES = new Set(["docx", "epub"]);

/** A PDF can become pictures. One page gives one image, several pages give a zip. */
export const PDF_IMAGE_FORMATS = ["jpg", "png", "webp"] as const;
export const MAX_PDF_PAGES = 50;

/** Office files only LibreOffice can read. They can become PDF and nothing else. */
export const OFFICE_ONLY = ["doc", "ppt", "pptx", "odp", "xls", "xlsx", "ods"] as const;
/** Inputs LibreOffice renders to PDF with their layout kept (pandoc cannot do slides or sheets). */
export const LIBREOFFICE_PDF_INPUTS: readonly string[] = [...OFFICE_ONLY, "docx", "odt", "rtf", "txt"];

/**
 * Pandoc args that turn `input` into `output`. Untrusted documents must not read
 * local files or fetch urls: --sandbox blocks that, and where it can't be used
 * (see above) `safeFilter` strips the references instead.
 */
export function pandocArgs(
  inputExt: string,
  format: string,
  input: string,
  output: string,
  title: string,
  safeFilter: string,
): string[] {
  const from = PANDOC_READER[inputExt];
  const to = PANDOC_WRITER[format];
  if (!from || !to) throw new Error(`no pandoc settings for ${inputExt} -> ${format}`);
  const guard = NEEDS_DATA_FILES.has(format) ? ["--lua-filter", safeFilter] : ["--sandbox"];
  const standalone = format === "html" || format === "pdf" || format === "epub" ? ["-s", "--metadata", `title=${title}`] : [];
  return [...guard, "-f", from, "-t", to, ...standalone, "-o", output, input];
}

/** ffmpeg encoders each output needs. A format is only offered if all are present. */
export const FFMPEG_REQUIRES: Record<string, readonly string[]> = {
  mp4: ["libx264", "aac"],
  mkv: ["libx264", "aac"],
  mov: ["libx264", "aac"],
  webm: ["libvpx-vp9", "libopus"],
  avi: ["mpeg4", "libmp3lame"],
  gif: ["gif"],
  mp3: ["libmp3lame"],
  aac: ["aac"],
  m4a: ["aac"],
  wav: ["pcm_s16le"],
  flac: ["flac"],
  ogg: ["libvorbis"],
  opus: ["libopus"],
  bmp: ["bmp"], // sharp can't write bmp, ffmpeg does
};
