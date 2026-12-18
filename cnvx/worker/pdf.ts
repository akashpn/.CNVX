import fs from "node:fs";
import path from "node:path";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { zipSync } from "fflate";
import sharp from "sharp";
import { AppError } from "../lib/errors";
import { MAX_PDF_PAGES } from "../lib/formats";
import type { JobProgress } from "../lib/types";

const TARGET_LONG_SIDE = 2000; // pixels: about 150 dpi on a letter page
const MAX_LONG_SIDE = 4000;

// The renderer is a WebAssembly build of PDFium: no program to install, and the
// PDF runs inside the WASM sandbox. Started once and reused.
let library: Promise<PDFiumLibrary> | undefined;
const pdfium = () => (library ??= PDFiumLibrary.init());

type Format = "jpg" | "png" | "webp";

async function encode(pixels: Uint8Array, width: number, height: number, format: Format, quality?: number): Promise<Buffer> {
  // PDFium returns 4 channels per pixel in the order sharp expects (checked with solid red / green / blue pages)
  const img = sharp(pixels, { raw: { width, height, channels: 4 } });
  if (format === "jpg") return img.flatten({ background: "#ffffff" }).jpeg({ quality }).toBuffer();
  if (format === "webp") return img.webp({ quality }).toBuffer();
  return img.png().toBuffer();
}

/**
 * Turn each page of a PDF into an image. One page gives one image; several pages
 * give one zip. Returns the path of the file that was written.
 */
export async function pdfToImages(
  input: string,
  outDir: string,
  stem: string,
  format: Format,
  quality: number | undefined,
  report: (p: JobProgress) => void,
  signal: AbortSignal,
): Promise<string> {
  const lib = await pdfium();
  let doc;
  try {
    doc = await lib.loadDocument(await fs.promises.readFile(input));
  } catch (err) {
    if (/password/i.test(String((err as Error).message))) throw new AppError("this pdf is locked with a password.");
    throw new AppError("this pdf couldn't be opened. it may be damaged.");
  }

  try {
    const total = doc.getPageCount();
    if (total === 0) throw new AppError("this pdf has no pages.");
    if (total > MAX_PDF_PAGES) throw new AppError(`this pdf has more than ${MAX_PDF_PAGES} pages. split it and try again.`);

    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < total; i++) {
      signal.throwIfAborted();
      report({ pct: (i / total) * 100, stage: "converting" });
      const page = doc.getPage(i);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      // fit the long side to ~2000px, and never let an oversized page make a giant bitmap
      const long = Math.max(originalWidth, originalHeight);
      const scale = Math.min(MAX_LONG_SIDE / long, TARGET_LONG_SIDE / long);
      const bitmap = await page.render({ scale, render: "bitmap" });
      files[`${stem}-page-${String(i + 1).padStart(3, "0")}.${format}`] = await encode(bitmap.data, bitmap.width, bitmap.height, format, quality);
    }

    const names = Object.keys(files);
    if (names.length === 1) {
      const out = path.join(outDir, `${stem}.${format}`);
      await fs.promises.writeFile(out, files[names[0]!]!);
      return out;
    }
    const out = path.join(outDir, `${stem}.zip`);
    // images are already compressed, so store them as they are
    await fs.promises.writeFile(out, zipSync(files, { level: 0 }));
    return out;
  } finally {
    doc.destroy();
  }
}
