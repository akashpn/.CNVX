import { afterAll, expect, it, vi } from "vitest";

// Point the app at a Redis port nothing listens on, then call the health route directly.
vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6399");
const { GET } = await import("../app/api/health/route");
const { getRedis } = await import("../lib/redis");

afterAll(() => getRedis().disconnect());

it("answers 503 and 'down' within ~2s when Redis is unreachable (never hangs)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const start = Date.now();
  const res = await GET();
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ ok: false, redis: "down" });
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(Date.now() - start).toBeLessThan(3500);
});
