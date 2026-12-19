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

/** Convert a Word / PowerPoint / Excel / OpenDocument file with headless LibreOffice (to pdf by default; old .doc can also become docx or txt). */
// Uploaded documents are untrusted: no macros, and no fetching what they link to.
const setting = (where: string, name: string, value: string | number) =>
  `<item oor:path="/org.openoffice.Office.${where}"><prop oor:name="${name}" oor:op="fuse"><value>${value}</value></prop></item>`;
const LOCKED_DOWN = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
${[
  setting("Common/Security/Scripting", "MacroSecurityLevel", 3),
  setting("Common/Security/Scripting", "DisableMacrosExecution", "true"),
  setting("Common/Security/Scripting", "BlockUntrustedRefererLinks", "true"),
  setting("Writer/Content/Update", "Link", 0), // never
  setting("Calc/Content/Update", "Link", 1), // never
].join("\n")}
</oor:items>
`;

export function officeToPdf(input: string, output: string, workDir: string, signal: AbortSignal, target: "pdf" | "docx" | "txt" = "pdf"): Promise<void> {
  const job = turn.then(() => convertOne(input, output, workDir, signal, target));
  turn = job.catch(() => undefined); // one failure must not block the next job
  return job;
}

async function convertOne(input: string, output: string, workDir: string, signal: AbortSignal, target: string): Promise<void> {
  const soffice = await findSoffice();
  if (!soffice) throw new AppError(MSG.generic);

  const outDir = path.join(workDir, "lo-out");
  await fs.promises.mkdir(outDir, { recursive: true });
  // A private profile per job: no shared lock files, and nothing is saved between users.
  const profile = pathToFileURL(path.join(workDir, "lo-profile")).href;

  const settings = path.join(workDir, "lo-profile", "user");
  await fs.promises.mkdir(settings, { recursive: true });
  await fs.promises.writeFile(path.join(settings, "registrymodifications.xcu"), LOCKED_DOWN);

  await run({
    cmd: soffice,
    args: ["--headless", "--norestore", "--nologo", "--nolockcheck", `-env:UserInstallation=${profile}`, "--convert-to", target === "txt" ? "txt:Text" : target, "--outdir", outDir, input],
    timeoutMs: OFFICE_TIMEOUT_MS,
    signal,
  });

  // soffice names the result after the input file (input.docx -> input.pdf)
  const produced = path.join(outDir, `${path.parse(input).name}.${target}`);
  try {
    await fs.promises.rename(produced, output);
  } catch {
    throw new Error(`libreoffice did not produce a ${target}`); // surfaces as the generic message
  }
}
