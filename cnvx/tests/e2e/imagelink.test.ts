import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { api, download, postJson, waitForJob } from "./helpers";

// httpbin serves tiny pictures at fixed addresses, so these do not depend on anyone's photos.
const PNG = "https://httpbin.org/image/png"; // 100 x 100
const JPEG = "https://httpbin.org/image/jpeg"; // 239 x 178
const WEBP = "https://httpbin.org/image/webp"; // 274 x 367
const PAGE = "https://en.wikipedia.org/wiki/Cat"; // a page whose preview picture (og:image) is a cat photo
const VIDEO_FILE = "https://www.w3schools.com/html/mov_bbb.mp4";

async function extractImage(url: string, format?: string) {
  const r = await postJson("/api/extract", { url, kind: "image", ...(format ? { format } : {}) });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  const job = await waitForJob(r.json.jobId, 90_000);
  expect(job.status, JSON.stringify(job)).toBe("done");
  return { job, path: await download(r.json.jobId, job.name) };
}

describe("a link that is a picture", () => {
  it("probe offers image only", async () => {
    const r = await postJson("/api/probe", { url: JPEG });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ hasVideo: false, hasAudio: false, kinds: ["image"] });
  });

  it.each([
    [PNG, [100, 100]],
    [JPEG, [239, 178]],
    [WEBP, [274, 367]],
  ])("%s keeps its size in every output format", async (url, size) => {
    for (const [format, sharpName] of [["jpg", "jpeg"], ["png", "png"], ["webp", "webp"]] as const) {
      const { job, path } = await extractImage(url, format);
      expect(job.name).toMatch(new RegExp(`\\.${format}$`));
      const meta = await sharp(path).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([sharpName, ...size]);
    }
  });

  it("defaults to jpg", async () => {
    expect((await extractImage(JPEG)).job.name).toMatch(/\.jpg$/);
  });
});

describe("a page that has a picture", () => {
  it("probe finds the page's preview picture", async () => {
    const r = await postJson("/api/probe", { url: PAGE });
    expect(r.json).toMatchObject({ kinds: ["image"], title: expect.stringContaining("Cat") });
    expect(r.json.thumbnail).toMatch(/^https:\/\/.+\.(jpg|jpeg|png)/i);
  });
  it("extract saves that picture", async () => {
    const { path } = await extractImage(PAGE, "jpg");
    const meta = await sharp(path).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBeGreaterThan(200);
  });
});

describe("video and audio links never offer pictures", () => {
  it("a video file link offers video and audio only", async () => {
    expect((await postJson("/api/probe", { url: VIDEO_FILE })).json.kinds).toEqual(["video", "audio", "gif"]);
  });
  it("asking for a picture from a video link is refused with a clear message", async () => {
    const r = await postJson("/api/extract", { url: VIDEO_FILE, kind: "image" });
    expect([r.status, r.json]).toEqual([400, { error: "this link is a video, so there are no pictures to save. try video or audio." }]);
  });
});

describe("plain file links", () => {
  it.each(["https://httpbin.org/robots.txt", "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"])("%s is offered as a file, not as media", async (url) => {
    const r = await postJson("/api/probe", { url });
    expect(r.json).toMatchObject({ kinds: ["file"], hasVideo: false, hasAudio: false });
  });
});

describe("links with nothing to fetch", () => {
  it("a page with no picture and no media", async () => {
    expect((await postJson("/api/probe", { url: "https://example.com/" })).json).toEqual({ error: "we couldn't find media at that link." });
    expect((await postJson("/api/extract", { url: "https://example.com/", kind: "image" })).json).toEqual({ error: "there's no image at that link." });
  });
  it.each(["https://httpbin.org/json"])("a plain %s file is not offered as video or audio", async (url) => {
    const r = await postJson("/api/probe", { url });
    expect([r.status, r.json]).toEqual([400, { error: "we couldn't find media at that link." }]);
  });
});

describe("pictures are fetched safely", () => {
  it.each([
    "http://127.0.0.1/a.png",
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost:3000/api/health",
    "http://[::1]/a.png",
  ])("never fetches %s", async (url) => {
    const r = await postJson("/api/extract", { url, kind: "image" });
    expect([r.status, r.json]).toEqual([400, { error: "that link can't be used." }]);
  });

  it("an image link that redirects to a private address is refused", async () => {
    // httpbin refuses to redirect to private addresses itself, so a plain refusal is also correct
    const r = await postJson("/api/extract", { url: "https://httpbin.org/redirect-to?url=http%3A%2F%2F127.0.0.1%2Fa.png", kind: "image" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/can't be used|couldn't open|no image/);
  });

  it("capabilities list the picture formats", async () => {
    expect((await api("/api/capabilities")).json.extract.formats.image).toEqual(["jpg", "png", "webp"]);
  });
});
