import type { RedisOptions } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config";

// One source of truth for the connection. Queue, Worker and the rate limiter
// all use these options. BullMQ requires maxRetriesPerRequest: null.
function parseRedisUrl(raw: string): RedisOptions {
  const url = new URL(raw);
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
    throw new Error("REDIS_URL must start with redis:// or rediss://");
  }
  const dbPart = url.pathname.replace(/^\//, "");
  const db = dbPart === "" ? 0 : Number(dbPart);
  if (!Number.isInteger(db) || db < 0) {
    throw new Error("REDIS_URL has an invalid database number");
  }
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db,
    tls: url.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

export const redisConnection: RedisOptions = parseRedisUrl(config.redisUrl);

// Cached on globalThis so Next.js dev reloads do not leak connections.
const globalForRedis = globalThis as unknown as { __cnvxRedis?: Redis };

export function getRedis(): Redis {
  globalForRedis.__cnvxRedis ??= new Redis(redisConnection);
  return globalForRedis.__cnvxRedis;
}
