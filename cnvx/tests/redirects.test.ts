import { beforeEach, expect, it, vi } from "vitest";

// A fake network: hostnames resolve through `dnsTable`, and every http(s)
// request gets the next scripted response from `hops`.
const dnsTable: Record<string, string> = {};
let hops: Array<{ status: number; location?: string } | "error">;
let requested: string[];

vi.mock("node:dns", () => {
  const lookup = async (host: string) => {
    const address = dnsTable[host];
    if (!address) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return [{ address, family: address.includes(":") ? 6 : 4 }];
  };
  return { default: { promises: { lookup }, lookup: (h: string, _o: unknown, cb: (e: unknown, a: unknown) => void) => lookup(h).then((a) => cb(null, a), (e) => cb(e, [])) } };
});

function fakeRequest(url: URL, _opts: unknown, cb: (res: unknown) => void) {
  requested.push(url.href);
  const hop = hops.shift() ?? { status: 200 };
  const handlers: Record<string, (e?: Error) => void> = {};
  const req = {
    on: (ev: string, fn: (e?: Error) => void) => ((handlers[ev] = fn), req),
    destroy: () => {},
    end: () => {
      setTimeout(() => {
        if (hop === "error") return handlers.error?.(new Error("connection refused"));
        cb({ statusCode: hop.status, headers: hop.location ? { location: hop.location } : {}, destroy: () => {} });
      }, 0);
    },
  };
  return req;
}
vi.mock("node:http", () => ({ default: { request: fakeRequest } }));
vi.mock("node:https", () => ({ default: { request: fakeRequest } }));

const { validateUrl } = await import("../lib/validate");
const blocked = { message: "that link can't be used." };

beforeEach(() => {
  for (const k of Object.keys(dnsTable)) delete dnsTable[k];
  Object.assign(dnsTable, { "public.example": "93.184.216.34", "other.example": "93.184.216.35", "inside.example": "10.0.0.5" });
  hops = [];
  requested = [];
});

it("lets a public link with no redirects through, and returns what the user pasted", async () => {
  expect((await validateUrl("https://public.example/v")).href).toBe("https://public.example/v");
});

it("blocks a public link that redirects to the cloud metadata address", async () => {
  hops = [{ status: 302, location: "http://169.254.169.254/latest/meta-data" }];
  await expect(validateUrl("https://public.example/v")).rejects.toMatchObject(blocked);
  expect(requested).toEqual(["https://public.example/v"]); // never contacted the private address
});

it("blocks a redirect to a hostname that resolves to a private address", async () => {
  hops = [{ status: 301, location: "https://inside.example/admin" }];
  await expect(validateUrl("https://public.example/v")).rejects.toMatchObject(blocked);
});

it("blocks a private address reached on the 3rd hop", async () => {
  hops = [
    { status: 302, location: "https://other.example/a" },
    { status: 302, location: "/b" }, // relative redirect
    { status: 307, location: "http://127.0.0.1:6379/" },
  ];
  await expect(validateUrl("https://public.example/v")).rejects.toMatchObject(blocked);
  expect(requested).toHaveLength(3);
});

it("follows harmless redirects between public hosts", async () => {
  hops = [{ status: 302, location: "https://other.example/final" }, { status: 200 }];
  expect((await validateUrl("https://public.example/v")).href).toBe("https://public.example/v");
  expect(requested).toEqual(["https://public.example/v", "https://other.example/final"]);
});

it("gives up on a redirect loop", async () => {
  hops = Array.from({ length: 10 }, () => ({ status: 302, location: "https://public.example/v" }));
  await expect(validateUrl("https://public.example/v")).rejects.toMatchObject({ message: "that doesn't look like a valid link. check it and try again." });
  expect(requested.length).toBeLessThanOrEqual(6);
});

it("a host that cannot be reached is left for yt-dlp to report", async () => {
  hops = ["error"];
  expect((await validateUrl("https://public.example/v")).href).toBe("https://public.example/v");
});

it("rejects a name that does not resolve", async () => {
  await expect(validateUrl("https://nowhere.example/")).rejects.toMatchObject({ message: "that doesn't look like a valid link. check it and try again." });
});
