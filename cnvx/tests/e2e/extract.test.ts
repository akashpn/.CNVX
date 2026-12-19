import { beforeAll, describe, expect, it } from "vitest";
import { api, download, postJson, probe, waitForJob } from "./helpers";

const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw"; // 19 second public video
const GONE = "https://www.youtube.com/watch?v=zzzzzzzzzzz";

beforeAll(async () => {
  const r = await api("/api/health").catch(() => null);
  if (!r) throw new Error("web server is not running. start it with: npm run dev:all");
});

describe("probe", () => {
  it("returns details for a public video", async () => {
    const { status, json } = await postJson("/api/probe", { url: VIDEO });
    expect(status).toBe(200);
    expect(json).toMatchObject({ title: "Me at the zoo", hasVideo: true, hasAudio: true });
    expect(json.duration).toBe(19);
    expect(json.kinds).toEqual(["video", "audio", "gif"]); // short clips can be gifs; a video link never offers images
  });
});

describe("extract: real downloads", () => {
  it("video -> playable mp4 (h264 + aac)", async () => {
    const { status, json } = await postJson("/api/extract", { url: VIDEO, kind: "video" });
    expect(status).toBe(202);
    const job = await waitForJob(json.jobId);
    expect(job.status).toBe("done");
    expect(job.name).toMatch(/\.mp4$/);
    const info = await probe(await download(json.jobId, job.name));
    expect(info.streams.map((s) => s.codec_name)).toEqual(expect.arrayContaining(["h264", "aac"]));
    expect(info.duration).toBeGreaterThan(15);
  });

  it("audio -> mp3", async () => {
    const { json } = await postJson("/api/extract", { url: VIDEO, kind: "audio" });
    const job = await waitForJob(json.jobId);
    expect(job.status).toBe("done");
    const info = await probe(await download(json.jobId, job.name));
    expect(info.streams.map((s) => s.codec_name)).toEqual(["mp3"]);
  });

  it("image is refused for a video link", async () => {
    const r = await postJson("/api/extract", { url: VIDEO, kind: "image" });
    expect([r.status, r.json]).toEqual([400, { error: "this link is a video, so there are no pictures to save. try video or audio." }]);
  });

  it("serves the file with a download header and the right type", async () => {
    const { json } = await postJson("/api/extract", { url: VIDEO, kind: "audio" });
    await waitForJob(json.jobId);
    const res = await fetch(`${process.env.CNVX_URL ?? "http://localhost:3000"}/api/download/${json.jobId}`);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

// Plain file links (no video site involved).
const FILE_MP4 = "https://www.w3schools.com/html/mov_bbb.mp4";
const FILE_MP3 = "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3";

describe("extract: links that are plain files", () => {
  it("a direct video file offers video and audio, and extracts as a playable mp4", async () => {
    const p = await postJson("/api/probe", { url: FILE_MP4 });
    expect(p.json).toMatchObject({ hasVideo: true, hasAudio: true, kinds: ["video", "audio"] });
    const { json } = await postJson("/api/extract", { url: FILE_MP4, kind: "video" });
    const job = await waitForJob(json.jobId);
    expect(job.status).toBe("done");
    expect((await probe(await download(json.jobId, job.name))).streams.map((s) => s.codec_type)).toContain("video");
  });

  it("a direct audio file offers audio only, and refuses video before downloading", async () => {
    const p = await postJson("/api/probe", { url: FILE_MP3 });
    expect(p.json).toMatchObject({ hasVideo: false, hasAudio: true, kinds: ["audio"] });
    const r = await postJson("/api/extract", { url: FILE_MP3, kind: "video" });
    expect([r.status, r.json]).toEqual([400, { error: "this link has no video. try audio instead." }]);
  });
});

describe("extract: progress and cancel", () => {
  it("reports real progress that never goes backwards", async () => {
    const { json } = await postJson("/api/extract", { url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", kind: "video" });
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) {
      const { json: s } = await api(`/api/status/${json.jobId}`);
      if (typeof s.progress === "number") seen.push(s.progress);
      if (seen.length >= 3 && seen.at(-1)! > 0) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    await api(`/api/status/${json.jobId}`, { method: "DELETE" });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it("cancel stops the job and removes its file", async () => {
    const { json } = await postJson("/api/extract", { url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", kind: "video" });
    await new Promise((r) => setTimeout(r, 4000));
    expect((await api(`/api/status/${json.jobId}`, { method: "DELETE" })).status).toBe(200);
    const job = await waitForJob(json.jobId, 20_000);
    expect(job).toMatchObject({ status: "error", error: "cancelled." });
    expect((await api(`/api/download/${json.jobId}`)).status).toBe(404);
  });
});

describe("extract: bad input gets a friendly error", () => {
  it.each([
    ["private address", { url: "http://127.0.0.1/x", kind: "video" }, 400, "that link can't be used."],
    ["cloud metadata address", { url: "http://169.254.169.254/latest", kind: "video" }, 400, "that link can't be used."],
    ["not a url", { url: "not a url", kind: "video" }, 400, "that doesn't look like a valid link. check it and try again."],
    ["file:// link", { url: "file:///etc/passwd", kind: "video" }, 400, "that doesn't look like a valid link. check it and try again."],
    ["unknown kind", { url: VIDEO, kind: "exe" }, 400, "pick what to save from this link."],
    ["missing url", { kind: "video" }, 400, "that doesn't look like a valid link. check it and try again."],
  ])("%s", async (_name, body, status, message) => {
    const r = await postJson("/api/extract", body);
    expect(r.status).toBe(status);
    expect(r.json).toEqual({ error: message });
  });

  it("malformed json", async () => {
    const r = await api("/api/extract", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("that request couldn't be read.");
  });

  it("a video that does not exist fails with a clear message", async () => {
    const { json } = await postJson("/api/extract", { url: GONE, kind: "video" });
    const job = await waitForJob(json.jobId);
    expect(job).toMatchObject({ status: "error", error: "this has been removed or doesn't exist." });
  });
});

describe("status and download safety", () => {
  it.each(["not-a-uuid", "..%2f..%2fetc", "3f2b8c1e-5a47-4d9e-9b6a-1c2d3e4f5a6b"])("unknown id %s is a plain 404", async (id) => {
    for (const route of ["status", "download"]) {
      const r = await api(`/api/${route}/${id}`);
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: "this file isn't available. it may have expired." });
    }
  });
});
