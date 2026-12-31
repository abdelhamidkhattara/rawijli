import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { connectSandbox } from "@/server/services/connection.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const body = await readJson(request);
    const result = await connectSandbox(actor, body);
    return ok(result.connection, { status: result.created ? 201 : 200 });
  });
}
