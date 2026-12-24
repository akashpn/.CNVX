import { beforeEach, expect, it, vi } from "vitest";

let count = 0;
vi.mock("../lib/redis", () => ({
  getRedis: () => ({ multi: () => ({ incr: () => ({ expire: () => ({ exec: async () => [[null, ++count]] }) }) }) }),
}));

import { enforceJobQuota } from "../lib/ratelimit";

const req = new Request("http://x/", { headers: { "x-forwarded-for": "1.2.3.4" } });
beforeEach(() => { count = 0; });

it("allows the first jobs in a window", async () => {
  for (let i = 0; i < 6; i++) await expect(enforceJobQuota(req)).resolves.toBeUndefined();
});

it("refuses the seventh job with a 429", async () => {
  for (let i = 0; i < 6; i++) await enforceJobQuota(req);
  await expect(enforceJobQuota(req)).rejects.toMatchObject({ status: 429 });
});
