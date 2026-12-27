import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dirSize } from "../lib/files";
import { createGuardProxy } from "../lib/guardproxy";
import { limiter } from "../lib/limit";
import { receive } from "../lib/upload";
import { makeMp4Safe } from "../worker/extract";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-test-"));

it("a cancelled upload fails instead of waiting for ever", async () => {
  const stop = new AbortController();
  const part = '--B\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n\r\nxxxx';
  const body = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(part)) }); // never closes
  const request = { body, signal: stop.signal, headers: new Headers({ "content-type": "multipart/form-data; boundary=B" }) };
  const result = receive(request as unknown as Request, tmp());
  setTimeout(() => stop.abort(), 50);
  await expect(result).rejects.toThrow("couldn't be read");
});

it("adds up the files in a folder", async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "out"));
  fs.writeFileSync(path.join(dir, "a"), "123");
  fs.writeFileSync(path.join(dir, "out", "b"), "4567");
  expect(await dirSize(dir)).toBe(7);
  expect(await dirSize(path.join(dir, "missing"))).toBe(0);
});

it("limits how many run at once, and refuses past the queue", async () => {
  const slot = limiter(2, 1);
  let running = 0;
  let most = 0;
  const task = async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 20));
    running--;
  };
  const results = await Promise.allSettled([1, 2, 3, 4].map(() => slot(task)));
  expect(most).toBe(2);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "rejected"]);
});

describe("the proxy for downloaders refuses private addresses", () => {
  const listen = async () => {
    const server = createGuardProxy();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { server, port: (server.address() as net.AddressInfo).port };
  };

  it.each(["http://127.0.0.1/x", "http://169.254.169.254/latest", "http://localhost/x", "http://[::1]/x"])("plain %s", async (target) => {
    const { server, port } = await listen();
    const status = await new Promise((resolve) => http.get({ port, host: "127.0.0.1", path: target }, (res) => resolve(res.statusCode)));
    server.close();
    expect([403, 502]).toContain(status);
  });

  it.each(["127.0.0.1:443", "localhost:443", "[::1]:443", "10.0.0.1:80"])("tunnel to %s", async (target) => {
    const { server, port } = await listen();
    const reply = await new Promise<string>((resolve) => {
      const socket = net.connect(port, "127.0.0.1", () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      socket.once("data", (d) => {
        resolve(String(d));
        socket.destroy();
      });
    });
    server.close();
    expect(reply).not.toContain(" 200 ");
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

it.skipIf(!hasFfmpeg)("an mp4 is always named .mp4", async () => {
  const input = path.join(tmp(), "clip.webm");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=5", "-t", "1", input]);
  const out = await makeMp4Safe(input, () => {}, new AbortController().signal);
  expect(path.basename(out)).toBe("clip.mp4");
  expect(fs.existsSync(out)).toBe(true);
}, 60_000);
