import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { asUrl, fileOptions } from "../lib/client";
import { isGalleryLink } from "../lib/gallery";
import { clientIp } from "../lib/ratelimit";
import type { Capabilities } from "../lib/capabilities";
import { ffprobe } from "../worker/ffmpeg";

it("rate limit ignores what the caller puts in front of x-forwarded-for", () => {
  const req = new Request("http://x/", { headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.9" } });
  expect(clientIp(req)).toBe("203.0.113.9");
});

it("only asks gallery-dl about post sites", () => {
  expect(isGalleryLink("https://www.instagram.com/p/abc")).toBe(true);
  expect(isGalleryLink("https://x.com/a/status/1")).toBe(true);
  expect(isGalleryLink("https://en.wikipedia.org/wiki/Cat")).toBe(false);
  expect(isGalleryLink("https://notx.com/")).toBe(false);
});

it("asUrl takes links and bare domains, not prose", () => {
  expect(asUrl("https://a.com/x")).toBe("https://a.com/x");
  expect(asUrl("a.com/x")).toBe("https://a.com/x");
  expect(asUrl("hello there")).toBeNull();
  expect(asUrl("javascript:alert(1)")).toBeNull();
});

it("fileOptions offers video outputs for a gif", () => {
  const caps = { convert: { extensions: { image: ["gif"] }, formats: { image: ["png"] }, gifToVideo: ["mp4", "webm"] } } as unknown as Capabilities;
  expect(fileOptions(caps, "a.GIF")?.outputs).toEqual(["png", "mp4", "webm"]);
  expect(fileOptions(caps, "a.exe")).toBeNull();
});

const hasFfmpeg = spawnSync("ffprobe", ["-version"]).status === 0;

describe.skipIf(!hasFfmpeg)("ffmpeg input guard", () => {
  it("refuses a playlist that is points at other files", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnvx-test-"));
    try {
      spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac", path.join(dir, "secret.ts")]);
      const file = path.join(dir, "input.m3u8");
      fs.writeFileSync(file, "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nsecret.ts\n#EXT-X-ENDLIST\n");
      await expect(ffprobe(file)).rejects.toThrow(/not in the whitelist|not on whitelist/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
