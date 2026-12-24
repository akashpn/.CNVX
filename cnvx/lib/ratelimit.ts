import { config } from "./config";
import { AppError, MSG } from "./errors";
import { getRedis } from "./redis";

/**
 * The address the proxy in front of us saw: the LAST x-forwarded-for entry. Earlier
 * entries are whatever the caller sent, so trusting them would let anyone dodge the limit.
 */
export function clientIp(request: Request): string {
  const last = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return last || "unknown";
}

/** One visitor can start only a few jobs per 10 minutes, so nobody can fill the queue alone. */
export async function enforceJobQuota(request: Request): Promise<void> {
  const now = Date.now();
  const key = `cnvx:jobs:${clientIp(request)}:${Math.floor(now / 600_000)}`;
  const results = await getRedis().multi().incr(key).expire(key, 1200).exec();
  if (Number(results?.[0]?.[1]) > config.jobsPer10Min) {
    throw new AppError(MSG.tooManyJobs, 429, 600 - Math.floor((now / 1000) % 600));
  }
}

/** Fixed window of one minute per IP. Throws a 429 with Retry-After when exceeded. */
export async function enforceRateLimit(request: Request): Promise<void> {
  const now = Date.now();
  const key = `cnvx:rl:${clientIp(request)}:${Math.floor(now / 60_000)}`;
  const results = await getRedis().multi().incr(key).expire(key, 120).exec();
  const count = Number(results?.[0]?.[1]);
  if (count > config.rateLimitPerMin) {
    throw new AppError(MSG.rateLimited, 429, 60 - Math.floor((now / 1000) % 60));
  }
}
