import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AppError, MSG } from "../lib/errors";
import { findSoffice } from "../lib/tools";
import { run } from "./run";

const OFFICE_TIMEOUT_MS = 3 * 60 * 1000;

// LibreOffice is heavy (hundreds of MB of RAM) and does not like running twice
// at once, so conversions wait for their turn.
let turn: Promise<unknown> = Promise.resolve();

/** Convert a Word / PowerPoint / Excel / OpenDocument file to PDF with headless LibreOffice. */
export function officeToPdf(input: string, output: string, workDir: string, signal: AbortSignal): Promise<void> {
  const job = turn.then(() => convertOne(input, output, workDir, signal));
  turn = job.catch(() => undefined); // one failure must not block the next job
  return job;
}

async function convertOne(input: string, output: string, workDir: string, signal: AbortSignal): Promise<void> {
  const soffice = await findSoffice();
  if (!soffice) throw new AppError(MSG.generic);

  const outDir = path.join(workDir, "lo-out");
  await fs.promises.mkdir(outDir, { recursive: true });
  // A private profile per job: no shared lock files, and nothing is saved between users.
  const profile = pathToFileURL(path.join(workDir, "lo-profile")).href;

  await run({
    cmd: soffice,
    args: ["--headless", "--norestore", "--nologo", "--nolockcheck", `-env:UserInstallation=${profile}`, "--convert-to", "pdf", "--outdir", outDir, input],
    timeoutMs: OFFICE_TIMEOUT_MS,
    signal,
  });

  // soffice names the result after the input file (input.docx -> input.pdf)
  const produced = path.join(outDir, `${path.parse(input).name}.pdf`);
  try {
    await fs.promises.rename(produced, output);
  } catch {
    throw new Error("libreoffice did not produce a pdf"); // surfaces as the generic message
  }
}
