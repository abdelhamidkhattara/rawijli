import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { login } from "@/server/services/auth.service";
import { rateLimit } from "@/server/http/rate-limit";
import { clientIp, readJson } from "@/server/http/request";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    await rateLimit(`login:${clientIp(request)}`, 20, 60_000);
    const body = await readJson(request);
    const result = await login(body);
    return ok(result);
  });
}
