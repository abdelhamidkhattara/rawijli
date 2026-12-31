import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listMarketplaceFreelancers } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listMarketplaceFreelancers(actor, request.nextUrl.searchParams));
  });
}
