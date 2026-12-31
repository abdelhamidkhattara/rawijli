import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { addPortfolio } from "@/server/services/profile.service";

export async function POST(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    return ok(await addPortfolio(actor, request), { status: 201 });
  });
}
