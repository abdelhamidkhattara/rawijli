import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listAdminFreelancers } from "@/server/services/admin.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listAdminFreelancers(actor, request.nextUrl.searchParams));
  });
}
