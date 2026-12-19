import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../lib/errors";
import { getRedis } from "../../lib/redis";
import { clientIp, enforceRateLimit } from "../../lib/ratelimit";
import { api } from "./helpers";

describe("health", () => {
  it("is ok while Redis is up", async () => {
    const r = await api("/api/health");
    expect([r.status, r.json]).toEqual([200, { ok: true, redis: "ok" }]);
    expect(r.res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("capabilities", () => {
  it("lists only formats that exist, plus limits", async () => {
    const { status, json } = await api("/api/capabilities");
    expect(status).toBe(200);
    expect(json.extract.available).toBe(true);
    expect(json.extract.formats).toEqual({ video: ["mp4", "mkv", "webm"], audio: expect.arrayContaining(["mp3"]), gif: ["gif"], image: ["jpg", "png", "webp"], file: ["original"] });
    expect(json.convert.formats.video).toContain("mp4");
    expect(json.limits).toEqual({ maxUploadMb: 100, maxDurationMin: 60, fileTtlMin: 60 });
    for (const bad of ["exe", "sh", "zip"]) expect(JSON.stringify(json.convert.extensions)).not.toContain(`"${bad}"`);
  });
});

describe("security headers", () => {
  it.each(["/api/health", "/api/capabilities", "/api/status/not-a-uuid"])("%s sends the hardening headers", async (p) => {
    const h = (await api(p)).res.headers;
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("rate limit (real Redis)", () => {
  const req = (ip: string) => new Request("http://x/", { headers: { "x-forwarded-for": ip } });
  const fresh = () => `203.0.113.${Math.floor(Math.random() * 250)}-${randomUUID()}`;

  it("allows 10 requests a minute, then 429 with a Retry-After", async () => {
    const ip = fresh();
    for (let i = 0; i < 10; i++) await enforceRateLimit(req(ip));
    const err = await enforceRateLimit(req(ip)).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 429, message: "too many requests. wait a moment and try again." });
    expect(err.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(err.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("counts each client separately", async () => {
    const a = fresh();
    for (let i = 0; i < 11; i++) await enforceRateLimit(req(a)).catch(() => {});
    await expect(enforceRateLimit(req(fresh()))).resolves.toBeUndefined();
  });

  it("uses the last address in x-forwarded-for, so a caller can't spoof it", () => {
    expect(clientIp(req("198.51.100.7, 10.0.0.1, 10.0.0.2"))).toBe("10.0.0.2");
    expect(clientIp(new Request("http://x/"))).toBe("unknown");
  });

  it("the counter expires on its own, so Redis does not fill up", async () => {
    const ip = fresh();
    await enforceRateLimit(req(ip));
    const keys = await getRedis().keys(`cnvx:rl:${ip}:*`);
    expect(keys).toHaveLength(1);
    const ttl = await getRedis().ttl(keys[0]!);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(120);
  });
});
