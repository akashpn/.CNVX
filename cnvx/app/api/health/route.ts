import { getRedis } from "../../../lib/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Railway healthcheck: the web process is up and Redis answers within 2s. */
export async function GET(): Promise<Response> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), 2000);
  });
  try {
    // maxRetriesPerRequest is null, so a dead Redis would hang without this race.
    await Promise.race([getRedis().ping(), timeout]);
    return Response.json({ ok: true, redis: "ok" }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[health] redis check failed:", (err as Error).message);
    return Response.json({ ok: false, redis: "down" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  } finally {
    clearTimeout(timer);
  }
}
