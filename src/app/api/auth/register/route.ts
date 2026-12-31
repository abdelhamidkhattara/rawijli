import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { register } from "@/server/services/auth.service";
import { rateLimit } from "@/server/http/rate-limit";
import { clientIp, readJson } from "@/server/http/request";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    await rateLimit(`register:${clientIp(request)}`, 10, 60_000);
    const body = await readJson(request);
    const result = await register(body);
    return ok(result, { status: 201 });
  });
}
