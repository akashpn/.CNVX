import { expect, it } from "vitest";
import { run } from "../worker/run";

// `node -e` is a safe, always-installed child process to test the runner with.
const node = (code: string, extra: Parameters<typeof run>[0] extends infer T ? Partial<T> : never = {}) =>
  run({ cmd: process.execPath, args: ["-e", code], ...extra });

it("captures stdout on success", async () => {
  expect((await node("console.log('hi')")).stdout.trim()).toBe("hi");
});

it("rejects with the stderr text on a non-zero exit", async () => {
  await expect(node("console.error('boom'); process.exit(3)")).rejects.toThrow("boom");
});

it("reports a missing program clearly", async () => {
  await expect(run({ cmd: "definitely-not-installed-xyz", args: [] })).rejects.toThrow("not installed");
});

it("never runs arguments through a shell", async () => {
  // if a shell were involved, "; echo PWNED" would run as a second command
  const { stdout } = await run({ cmd: process.execPath, args: ["-p", "process.argv[1]", "; echo PWNED"] });
  expect(stdout.trim()).toBe("; echo PWNED");
});

it("stops a process that runs too long", async () => {
  await expect(node("setTimeout(()=>{}, 30000)", { timeoutMs: 300 })).rejects.toThrow("took too long");
});

it("kills the process when aborted", async () => {
  const c = new AbortController();
  const p = node("setTimeout(()=>{}, 30000)", { signal: c.signal });
  setTimeout(() => c.abort(), 200);
  await expect(p).rejects.toMatchObject({ name: "AbortError" });
});

it("refuses to start if already aborted", async () => {
  const c = new AbortController();
  c.abort();
  await expect(node("1", { signal: c.signal })).rejects.toBeDefined();
});

it("splits progress lines on \\n, \\r\\n and \\r", async () => {
  const lines: string[] = [];
  await node("process.stdout.write('a\\rb\\r\\nc\\nd')", { onLine: (l) => lines.push(l) });
  expect(lines).toEqual(["a", "b", "c", "d"]);
});

it("does not pass REDIS_URL to child processes", async () => {
  process.env.REDIS_URL = "redis://secret";
  try {
    expect((await node("console.log(process.env.REDIS_URL ?? 'unset')")).stdout.trim()).toBe("unset");
  } finally {
    delete process.env.REDIS_URL;
  }
});
