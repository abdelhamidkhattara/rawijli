import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listSandboxAccounts } from "@/server/services/connection.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    await requireAuth();
    return ok(await listSandboxAccounts(request.nextUrl.searchParams.get("kind")));
  });
}
