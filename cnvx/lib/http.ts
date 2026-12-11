import { AppError, friendlyMessage } from "./errors";

/** JSON error response. Only friendly text goes out; the raw error is logged. */
export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    const headers: Record<string, string> = {};
    if (err.retryAfterSeconds !== undefined) headers["Retry-After"] = String(err.retryAfterSeconds);
    return Response.json({ error: err.message }, { status: err.status, headers });
  }
  console.error("[api]", err instanceof Error ? err.message.split("\n")[0] : String(err));
  return Response.json({ error: friendlyMessage(err) }, { status: 500 });
}

/** Parse a JSON object body, or throw a friendly 400. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new AppError("that request couldn't be read.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AppError("that request couldn't be read.");
  }
  return body as Record<string, unknown>;
}
