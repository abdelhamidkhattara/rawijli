import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { getFreelancerProfile } from "@/server/services/marketplace.service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { id } = await params;
    return ok(await getFreelancerProfile(actor, id));
  });
}
