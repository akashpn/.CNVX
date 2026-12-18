import { afterEach, beforeEach, expect, it, vi } from "vitest";

// config.ts reads process.env once, when it is first imported, so each test
// sets the env vars and then imports a fresh copy of the module.
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return (await import("../lib/config")).config;
}

beforeEach(() => {
  for (const k of ["MAX_UPLOAD_MB", "RATE_LIMIT_PER_MIN", "REDIS_URL", "COOKIES_FILE", "PORT"]) vi.stubEnv(k, "");
});
afterEach(() => vi.unstubAllEnvs());

it("uses safe defaults when nothing is set", async () => {
  const c = await load({});
  expect(c.maxUploadMb).toBe(100);
  expect(c.rateLimitPerMin).toBe(10);
  expect(c.redisUrl).toBe("redis://127.0.0.1:6379");
  expect(c.cookiesFile).toBeUndefined();
});

it("reads valid values", async () => {
  const c = await load({ MAX_UPLOAD_MB: "5", REDIS_URL: "redis://cache:6380/2", PORT: "8080" });
  expect([c.maxUploadMb, c.port, c.redisUrl]).toEqual([5, 8080, "redis://cache:6380/2"]);
});

it.each(["abc", "0", "-5", "NaN", "Infinity"])("falls back to the default for a bad number (%s)", async (bad) => {
  expect((await load({ MAX_UPLOAD_MB: bad })).maxUploadMb).toBe(100);
});

it("treats a blank value as unset", async () => {
  expect((await load({ MAX_UPLOAD_MB: "   " })).maxUploadMb).toBe(100);
});

// redis.ts turns REDIS_URL into connection options.
async function redisOpts(url: string) {
  vi.resetModules();
  vi.stubEnv("REDIS_URL", url);
  return (await import("../lib/redis")).redisConnection;
}

it("parses a redis url and always sets maxRetriesPerRequest: null (BullMQ needs it)", async () => {
  const o = await redisOpts("redis://user:p%40ss@cache.example:6380/3");
  expect(o).toMatchObject({ host: "cache.example", port: 6380, username: "user", password: "p@ss", db: 3, maxRetriesPerRequest: null });
  expect(o.tls).toBeUndefined();
});

it("turns on tls for rediss://", async () => {
  expect((await redisOpts("rediss://cache.example:6379")).tls).toEqual({});
});

it.each(["http://cache:6379", "redis://cache/abc"])("rejects a bad REDIS_URL (%s)", async (bad) => {
  await expect(redisOpts(bad)).rejects.toThrow();
});
