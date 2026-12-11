import { run } from "../worker/run";

export interface ToolStatus {
  name: string;
  available: boolean;
  version?: string;
}

const CHECKS: ReadonlyArray<{ name: string; cmd: string; args: readonly string[] }> = [
  { name: "yt-dlp", cmd: "yt-dlp", args: ["--version"] },
  { name: "ffmpeg", cmd: "ffmpeg", args: ["-version"] },
  { name: "ffprobe", cmd: "ffprobe", args: ["-version"] },
  { name: "pandoc", cmd: "pandoc", args: ["--version"] },
  { name: "weasyprint", cmd: "weasyprint", args: ["--version"] },
];

async function check(c: (typeof CHECKS)[number]): Promise<ToolStatus> {
  try {
    const { stdout } = await run({ cmd: c.cmd, args: c.args, timeoutMs: 10_000 });
    return { name: c.name, available: true, version: stdout.split("\n")[0]?.trim() };
  } catch {
    return { name: c.name, available: false }; // missing binary is a normal result here
  }
}

let cached: Promise<ToolStatus[]> | undefined;

/** Which CLI tools exist on this machine. Checked once, then cached. */
export function detectTools(): Promise<ToolStatus[]> {
  cached ??= Promise.all(CHECKS.map(check));
  return cached;
}

let cachedEncoders: Promise<Set<string>> | undefined;

/** Names of the ffmpeg encoders on this machine (empty if ffmpeg is missing). Cached. */
export function detectEncoders(): Promise<Set<string>> {
  cachedEncoders ??= run({ cmd: "ffmpeg", args: ["-hide_banner", "-encoders"], timeoutMs: 10_000 }).then(
    ({ stdout }) => {
      const names = new Set<string>();
      for (const line of stdout.split("\n")) {
        const m = /^\s*[VAS][.\w]{5}\s+(\S+)/.exec(line); // flags column, then encoder name
        if (m?.[1]) names.add(m[1]);
      }
      return names;
    },
    () => new Set<string>(), // no ffmpeg: nothing it makes is offered
  );
  return cachedEncoders;
}
