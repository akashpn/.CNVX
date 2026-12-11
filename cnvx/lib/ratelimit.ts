import { config } from "./config";
import { AppError, MSG } from "./errors";
import { getRedis } from "./redis";

/** First hop of x-forwarded-for (Railway sits behind a proxy), or "unknown". */
export function clientIp(request: Request): string {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || "unknown";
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
