import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listAdminSubscriptions } from "@/server/services/subscription.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listAdminSubscriptions(actor, request.nextUrl.searchParams));
  });
}
