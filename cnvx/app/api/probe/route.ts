import { errorResponse, readJsonObject } from "../../../lib/http";
import { probeUrl } from "../../../lib/probe";
import { enforceRateLimit } from "../../../lib/ratelimit";
import { validateUrl } from "../../../lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    await enforceRateLimit(request);
    const body = await readJsonObject(request);
    const url = await validateUrl(body.url);
    return Response.json(await probeUrl(url));
  } catch (err) {
    return errorResponse(err);
  }
}
