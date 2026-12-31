import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { listPublicFreelancers } from "@/server/services/marketplace.service";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    return ok(await listPublicFreelancers(request.nextUrl.searchParams));
  });
}
