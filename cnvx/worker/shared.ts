import fs from "node:fs";
import path from "node:path";
import type { Job } from "bullmq";
import { extensionOf, isInside } from "../lib/files";
import { mimeForExtension } from "../lib/formats";
import type { JobProgress, JobResult } from "../lib/types";

/** Report progress only when something visible changed. */
export function progressReporter(job: Job, onError: (err: Error) => void) {
  let last = "";
  return (p: JobProgress) => {
    const key = `${p.stage}:${p.pct === null ? "-" : Math.floor(p.pct)}`;
    if (key === last) return;
    last = key;
    job.updateProgress(p).catch(onError);
  };
}

/** Describe an output file, refusing anything outside the job folder. */
export async function describeFile(dir: string, file: string): Promise<JobResult> {
  const full = path.resolve(dir, file);
  if (!isInside(dir, full)) throw new Error("output path is outside the job folder");
  const { size } = await fs.promises.stat(full);
  return { path: full, name: path.basename(full), mime: mimeForExtension(extensionOf(full)), size };
}
