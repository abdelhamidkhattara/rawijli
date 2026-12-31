import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { createThread, listThreads } from "@/server/services/messaging.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listThreads(actor));
  });
}

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await createThread(actor, body);
    return ok(result, { status: result.created ? 201 : 200 });
  });
}
