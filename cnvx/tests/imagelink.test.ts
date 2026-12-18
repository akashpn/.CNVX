import { beforeEach, expect, it, vi } from "vitest";

// A fake network (same idea as redirects.test.ts): names resolve through `dnsTable`,
// each request takes the next scripted answer from `answers`.
const dnsTable: Record<string, string> = {};
type Answer = { status: number; type?: string; location?: string; body?: Buffer | string; length?: number } | "error";
let answers: Answer[];
let requested: string[];

vi.mock("node:dns", () => {
  const lookup = async (host: string) => {
    const address = dnsTable[host];
    if (!address) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return [{ address, family: 4 }];
  };
  return { default: { promises: { lookup }, lookup: (h: string, _o: unknown, cb: (e: unknown, a: unknown) => void) => lookup(h).then((a) => cb(null, a), (e) => cb(e, [])) } };
});

function fakeRequest(url: URL, _opts: unknown, cb: (res: unknown) => void) {
  requested.push(url.href);
  const a = answers.shift() ?? { status: 404 };
  const handlers: Record<string, (e?: Error) => void> = {};
  const req = {
    on: (ev: string, fn: (e?: Error) => void) => ((handlers[ev] = fn), req),
    destroy: () => {},
    end: () => {
      setTimeout(() => {
        if (a === "error") return handlers.error?.(new Error("connection refused"));
        const body = Buffer.from(a.body ?? "");
        const listeners: Record<string, (c?: Buffer) => void> = {};
        const res = {
          statusCode: a.status,
          headers: { "content-type": a.type, location: a.location, "content-length": a.length !== undefined ? String(a.length) : undefined },
          destroy: () => {},
          on: (ev: string, fn: (c?: Buffer) => void) => ((listeners[ev] = fn), res),
        };
        cb(res);
        setTimeout(() => {
          if (body.length) listeners.data?.(body);
          listeners.end?.();
        }, 0);
      }, 0);
    },
  };
  return req;
}
vi.mock("node:http", () => ({ default: { request: fakeRequest } }));
vi.mock("node:https", () => ({ default: { request: fakeRequest } }));

const { findImage, previewImage } = await import("../lib/imagelink");
const base = new URL("https://site.example/post/1");

beforeEach(() => {
  for (const k of Object.keys(dnsTable)) delete dnsTable[k];
  Object.assign(dnsTable, { "site.example": "93.184.216.34", "cdn.example": "93.184.216.35", "inside.example": "10.0.0.5" });
  answers = [];
  requested = [];
});

// ---------- reading the preview picture out of a page ----------

it.each([
  [`<meta property="og:image" content="https://cdn.example/a.jpg">`, "https://cdn.example/a.jpg"],
  [`<meta content="https://cdn.example/b.jpg" property="og:image" />`, "https://cdn.example/b.jpg"], // attributes the other way round
  [`<meta name='twitter:image' content='https://cdn.example/c.jpg'>`, "https://cdn.example/c.jpg"],
  [`<META PROPERTY="OG:IMAGE" CONTENT="https://cdn.example/d.jpg">`, "https://cdn.example/d.jpg"], // upper case
  [`<meta property="og:image" content="/img/e.jpg">`, "https://site.example/img/e.jpg"], // relative address
  [`<meta property="og:image" content="https://cdn.example/f.jpg?a=1&amp;b=2">`, "https://cdn.example/f.jpg?a=1&b=2"], // &amp; decoded
  [`<meta property="og:image:secure_url" content="https://cdn.example/g.jpg">`, "https://cdn.example/g.jpg"],
])("finds the preview picture in %s", (html, expected) => {
  expect(previewImage(html, base)?.image.href).toBe(expected);
});

it("prefers og:image over twitter:image and reads og:title", () => {
  const html = `<meta name="twitter:image" content="https://cdn.example/tw.jpg"><meta property="og:image" content="https://cdn.example/og.jpg"><meta property="og:title" content="A post">`;
  expect(previewImage(html, base)).toMatchObject({ title: "A post" });
  expect(previewImage(html, base)?.image.href).toBe("https://cdn.example/tw.jpg"); // first one listed wins
});

it.each([
  "<html><body>no meta tags</body></html>",
  `<meta property="og:image" content="">`,
  `<meta property="og:image" content="javascript:alert(1)">`,
  `<meta property="og:image" content="file:///etc/passwd">`,
  `<meta property="og:image" content="data:image/png;base64,AAAA">`,
])("finds nothing usable in %s", (html) => {
  expect(previewImage(html, base)).toBeNull();
});

// ---------- fetching ----------

const png = Buffer.from("89504e470d0a1a0a0000", "hex");

it("a link that is itself an image is returned as it is", async () => {
  answers = [{ status: 200, type: "image/png", body: png }];
  const r = await findImage("https://site.example/a.png");
  expect([r.contentType, r.body.length]).toEqual(["image/png", png.length]);
});

it("a page is read for its preview picture, which is then fetched", async () => {
  answers = [
    { status: 200, type: "text/html; charset=utf-8", body: `<meta property="og:image" content="https://cdn.example/pic.jpg"><meta property="og:title" content="Nice view">` },
    { status: 200, type: "image/jpeg", body: png },
  ];
  const r = await findImage("https://site.example/post/1");
  expect(requested).toEqual(["https://site.example/post/1", "https://cdn.example/pic.jpg"]);
  expect([r.title, r.contentType]).toEqual(["Nice view", "image/jpeg"]);
});

it("a page with no picture says so", async () => {
  answers = [{ status: 200, type: "text/html", body: "<html>hello</html>" }];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "there's no image at that link." });
});

it("refuses a link that is neither an image nor a page (a zip, an exe)", async () => {
  answers = [{ status: 200, type: "application/zip", body: "PK" }];
  await expect(findImage("https://site.example/x.zip")).rejects.toMatchObject({ message: "there's no image at that link." });
});

it("refuses a preview address that is not an image", async () => {
  answers = [
    { status: 200, type: "text/html", body: `<meta property="og:image" content="https://cdn.example/not-an-image">` },
    { status: 200, type: "text/html", body: "<html></html>" },
  ];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "there's no image at that link." });
});

it("stops a huge download as soon as it passes the limit", async () => {
  answers = [{ status: 200, type: "image/jpeg", length: 900 * 1024 * 1024, body: "x" }]; // says it is 900 MB
  await expect(findImage("https://site.example/big.jpg")).rejects.toMatchObject({ message: "this is larger than we allow." });
});

it("a page bigger than 2 MB is refused, not read into memory", async () => {
  answers = [{ status: 200, type: "text/html", body: Buffer.alloc(3 * 1024 * 1024, 97) }];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "this is larger than we allow." });
});

// ---------- the safety checks ----------

it.each([
  ["a private address typed in", "http://127.0.0.1/a.png"],
  ["cloud metadata", "http://169.254.169.254/latest/meta-data"],
  ["a name that points inside", "https://inside.example/a.png"],
  ["localhost", "http://localhost/a.png"],
])("never contacts %s", async (_n, link) => {
  await expect(findImage(link)).rejects.toMatchObject({ message: "that link can't be used." });
  expect(requested).toEqual([]);
});

it("refuses a public image link that redirects to a private address", async () => {
  answers = [{ status: 302, location: "http://169.254.169.254/latest" }];
  await expect(findImage("https://site.example/a.png")).rejects.toMatchObject({ message: "that link can't be used." });
  expect(requested).toEqual(["https://site.example/a.png"]);
});

it("refuses a page whose preview picture points at a private address", async () => {
  answers = [{ status: 200, type: "text/html", body: `<meta property="og:image" content="http://10.0.0.5/secret.png">` }];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "that link can't be used." });
  expect(requested).toEqual(["https://site.example/"]); // the private address was never requested
});

it("refuses a preview picture on a name that resolves to a private address", async () => {
  answers = [{ status: 200, type: "text/html", body: `<meta property="og:image" content="https://inside.example/secret.png">` }];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "that link can't be used." });
});

it("follows a harmless redirect", async () => {
  answers = [{ status: 301, location: "https://cdn.example/final.png" }, { status: 200, type: "image/png", body: png }];
  expect((await findImage("https://site.example/a.png")).url.href).toBe("https://cdn.example/final.png");
});

it("gives up on a redirect loop", async () => {
  answers = Array.from({ length: 10 }, () => ({ status: 302, location: "https://site.example/a.png" }));
  await expect(findImage("https://site.example/a.png")).rejects.toMatchObject({ message: "that link redirects too many times." });
});

it("a page that answers with an error gives a plain message", async () => {
  answers = [{ status: 403 }];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "we couldn't open that link." });
});

it("a connection failure gives a plain message", async () => {
  answers = ["error"];
  await expect(findImage("https://site.example/")).rejects.toMatchObject({ message: "we couldn't open that link." });
});

it("probe mode (download = false) confirms an image from its headers only", async () => {
  answers = [{ status: 200, type: "image/png", body: png }];
  const r = await findImage("https://site.example/a.png", false);
  expect([r.contentType, r.body.length]).toEqual(["image/png", 0]); // nothing was downloaded
});

// ---------- text inside tags ----------

import { decodeEntities } from "../lib/imagelink";

it.each([
  ["Instagram (&#064;instagram) &#x2022; photos", "Instagram (@instagram) \u2022 photos"],
  ["Tom &amp; Jerry &quot;live&quot;", 'Tom & Jerry "live"'],
  ["it&#39;s &lt;b&gt;", "it's <b>"],
  ["&unknown; &#99999999; stays", "&unknown; &#99999999; stays"], // unknown or impossible codes are left alone
])("decodeEntities(%j)", (input, expected) => {
  expect(decodeEntities(input)).toBe(expected);
});
