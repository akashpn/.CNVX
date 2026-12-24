import { spawn } from "node:child_process";
import { JOB_TIMEOUT_MS } from "../lib/config";
import { AppError, MSG } from "../lib/errors";

const MAX_STDOUT_BYTES = 20 * 1024 * 1024; // yt-dlp -J on big pages is large, but bounded
const STDERR_TAIL_BYTES = 16 * 1024;

export interface RunOptions {
  cmd: string;
  args: readonly string[];
  cwd?: string;
  timeoutMs?: number;
  /** Called for every line of stdout and stderr (split on \n, \r\n and \r). */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
  /** Aborting kills the process tree and rejects with an AbortError. */
  signal?: AbortSignal;
}

export interface RunResult {
  stdout: string;
  stderr: string;
}

const isWindows = process.platform === "win32";

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (isWindows) {
    spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" }).on("error", () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // negative pid = whole process group
    } catch {
      // group already gone
    }
  }
}

function lineSplitter(emit: (line: string) => void): { push(chunk: string): void; flush(): void } {
  let pending = "";
  return {
    push(chunk) {
      const parts = (pending + chunk).split(/\r\n|\n|\r/);
      pending = parts.pop() ?? "";
      for (const line of parts) if (line !== "") emit(line);
    },
    flush() {
      if (pending !== "") emit(pending);
      pending = "";
    },
  };
}

/**
 * Run an external tool. Arguments are always an array and never go through a
 * shell. Resolves with captured output on exit code 0; otherwise rejects with
 * an Error whose message is the stderr tail (map it with friendlyMessage).
 */
export function run(options: RunOptions): Promise<RunResult> {
  const { cmd, args, cwd, timeoutMs = JOB_TIMEOUT_MS, onLine, signal } = options;

  return new Promise<RunResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("aborted", "AbortError"));
      return;
    }

    // Tools that parse untrusted files must not inherit the queue password.
    const childEnv = { ...process.env };
    delete childEnv.REDIS_URL;
    const child = spawn(cmd, [...args], {
      cwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows, // own process group so the whole tree can be killed
      windowsHide: true,
    });

    let stdout = "";
    let stdoutBytes = 0;
    let stderr = "";
    let settled = false;
    let failure: Error | null = null;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const fail = (err: Error) => {
      failure ??= err;
      killTree(child.pid);
    };

    const timer = setTimeout(() => fail(new AppError(MSG.timeout)), timeoutMs);
    const onAbort = () => fail(new DOMException("aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });

    const outLines = lineSplitter((l) => onLine?.(l, "stdout"));
    const errLines = lineSplitter((l) => onLine?.(l, "stderr"));

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes <= MAX_STDOUT_BYTES) stdout += chunk;
      outLines.push(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES);
      errLines.push(chunk);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(err.code === "ENOENT" ? new Error(`${cmd} is not installed on this machine`) : err),
      );
    });

    child.on("close", (code, sig) => {
      outLines.flush();
      errLines.flush();
      finish(() => {
        if (failure) return reject(failure);
        if (code === 0) return resolve({ stdout, stderr });
        const tail = stderr.trim() || `${cmd} exited with ${code ?? sig}`;
        reject(new Error(tail));
      });
    });
  });
}
